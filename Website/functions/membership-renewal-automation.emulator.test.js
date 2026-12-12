const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  A = require('./membership-renewal-automation'),
  B = require('./membership-renewal-billing'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence'),
  N = require('./membership-notifications'),
  Fees = require('./membership-fees');
test(
  'automatic renewal batches resume, freeze clear bills once and send exceptions to protected officer review',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-renewal-automation' },
        'auto-renewal-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-04-01T01:00:00Z'),
      actor = {
        uid: 'treasurer',
        token: {
          uid: 'treasurer',
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    async function seed(id) {
      const membershipId = 'm-' + id,
        personId = 'p-' + id,
        uid = 'u-' + id,
        periodId = E.hash([membershipId, 2026]),
        member = {
          membershipId,
          personId,
          category: 'ordinary',
          status: 'active',
          membershipNumber: '000-' + id,
          admissionDecisionId: 'admission-' + id,
          currentPeriodId: periodId,
          joinedAt: '2001-03-12'
        },
        period = {
          periodId,
          membershipId,
          personId,
          startDate: '2026-07-01',
          endDate: '2027-06-30',
          feeSnapshot: F.quote('ordinary', 2026, 'new-member'),
          expectedCents: 14000,
          verifiedPaidCents: 14000,
          paymentStatus: 'verified'
        };
      await db.doc('memberships/' + membershipId).set(member);
      await db.doc('membershipPeriods/' + periodId).set(period);
      await db.doc('_membershipDecisions/' + member.admissionDecisionId).set({
        state: 'approved',
        category: 'ordinary',
        membershipId,
        personId,
        paymentVerified: true,
        periodId
      });
      await db
        .doc('communityPeople/' + personId)
        .set({ personId, profile: { firstName: 'Synthetic', lastName: id } });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId });
      await db.doc('_membershipNumbers/' + E.hash(member.membershipNumber)).set({ membershipId });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid });
      await db
        .doc('_communityAccountLinks/' + uid)
        .set({ status: 'active', personId, verifiedContacts: { email: uid + '@example.invalid' } });
      return { membershipId, personId, uid, member, period };
    }
    const run = (options) => A.run(db, { enabled: true, now, batchSize: 2, ...options });
    async function cycle() {
      let result;
      do {
        result = await run();
        assert.notEqual(result.busy, true);
      } while (result.hasMore);
    }
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-finance'], membershipOffice: 'treasurer' });
      assert.deepEqual(await A.run(null, { enabled: false }), { disabled: true });
      assert.deepEqual(await run({ now: Date.parse('2027-03-31T12:59:59Z') }), { closed: true });
      assert.equal((await db.collection('_membershipRenewalAutomation').get()).size, 0);
      await assert.rejects(run({ batchSize: 0 }), { status: 400 });
      const clear = await seed('01-clear'),
        held = await seed('02-held'),
        arrears = await seed('03-arrears'),
        unknown = await seed('04-unknown'),
        manual = await seed('05-manual'),
        honorary = await seed('06-honorary'),
        pending = await seed('07-pending');
      await db
        .doc('_communityAccountLinks/' + held.uid)
        .update({ identityAssistancePending: true });
      await db
        .doc('membershipPeriods/' + arrears.period.periodId)
        .update({ verifiedPaidCents: 0, paymentStatus: 'unpaid' });
      await db
        .doc('membershipPeriods/' + E.hash([unknown.membershipId, 2027]))
        .set({ membershipId: unknown.membershipId });
      await db.doc('memberships/' + honorary.membershipId).update({ category: 'honorary' });
      await db
        .doc('memberships/' + pending.membershipId)
        .update({ status: 'approved_pending_payment' });
      const mp = await B.preview(db, actor, { membershipId: manual.membershipId }, { now }),
        mr = await B.issue(
          db,
          actor,
          {
            membershipId: manual.membershipId,
            proposalHash: mp.proposalHash,
            reviewed: true,
            notes: 'Verified manually before the automatic scan.',
            requestId: randomUUID()
          },
          { now, enabled: true }
        );
      const first = await run();
      assert.equal(first.processed, 2);
      assert.equal(first.issued, 1);
      assert.equal(first.review, 1);
      assert.equal(first.hasMore, true);
      const state = (await db.doc('_membershipRenewalAutomation/2027').get()).data();
      assert.equal(state.cursor, held.membershipId);
      const future = {
        effectiveFromYear: 2027,
        annualFee: '160',
        joiningFeeEnabled: true,
        joiningFee: '25',
        openingDaysBeforeYearEnd: 90,
        approvalReference: 'Approved future annual fee',
        notes: 'Synthetic policy version.',
        authorityAttested: true,
        requestId: randomUUID(),
        revision: 0
      };
      await Fees.save(db, actor, future, { now, enabled: true });
      await Promise.all([run(), run()]);
      await cycle();
      const pid = E.hash([clear.membershipId, 2027]),
        bill = (await db.doc('membershipPeriods/' + pid).get()).data(),
        decision = (await db.doc('_membershipDecisions/' + bill.billingDecisionId).get()).data();
      assert.equal(bill.expectedCents, 14000);
      assert.equal(bill.verifiedPaidCents, 0);
      assert.equal(decision.issuanceMode, 'automatic-clear-renewal');
      assert.equal(decision.issuedBy, 'membership-renewal-automation');
      assert.equal(decision.reviewedBy, undefined);
      assert.equal(decision.feeSnapshot.joiningFeeCents, 0);
      assert.deepEqual(
        (await db.doc('memberships/' + clear.membershipId).get()).data(),
        clear.member
      );
      assert.deepEqual(
        (await db.doc('membershipPeriods/' + clear.period.periodId).get()).data(),
        clear.period
      );
      assert.equal(
        (await db.doc('membershipPeriods/' + mr.periodId).get()).data().expectedCents,
        14000
      );
      const reviews = await A.reviews(db, actor);
      assert.equal(reviews.items.length, 3);
      assert.equal(
        reviews.items.find((r) => r.membershipId === held.membershipId).reasonCode,
        'account-review-required'
      );
      assert.equal(
        reviews.items.find((r) => r.membershipId === arrears.membershipId).reasonCode,
        'current-payment-review-required'
      );
      assert.equal(
        reviews.items.find((r) => r.membershipId === unknown.membershipId).reasonCode,
        'existing-period-review-required'
      );
      assert.equal(JSON.stringify(reviews).includes('@example.invalid'), false);
      assert.equal(JSON.stringify(reviews).includes('Verified manually'), false);
      assert.equal((await N.prepare(db, { enabled: true, now })).queued, 2);
      await db
        .doc('_communityAccountLinks/' + held.uid)
        .update({ identityAssistancePending: false });
      await cycle();
      const repaired = (
        await db.doc('membershipPeriods/' + E.hash([held.membershipId, 2027])).get()
      ).data();
      assert.equal(repaired.expectedCents, 16000);
      assert.equal(
        (await B.reviewRef(db, held.membershipId, 2027).get()).data().state,
        'resolved-bill-issued'
      );
      await db.doc('membershipPeriods/' + arrears.period.periodId).set(arrears.period);
      const ap = await B.preview(db, actor, { membershipId: arrears.membershipId }, { now });
      await B.issue(
        db,
        actor,
        {
          membershipId: arrears.membershipId,
          proposalHash: ap.proposalHash,
          reviewed: true,
          notes: 'Resolved receipt reconciliation and checked annual fee.',
          requestId: randomUUID()
        },
        { now, enabled: true }
      );
      assert.equal(
        (await B.reviewRef(db, arrears.membershipId, 2027).get()).data().state,
        'resolved-bill-issued'
      );
      assert.equal((await A.reviews(db, actor)).items.length, 1);
      const before = (await db.collection('membershipPeriods').get()).size;
      await cycle();
      assert.equal((await db.collection('membershipPeriods').get()).size, before);
      assert.equal((await db.doc('membershipPeriods/' + pid).get()).data().expectedCents, 14000);
      assert.equal((await db.doc('_membershipRenewalAutomation/2027').get()).data().leaseUntil, 0);
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(A.reviews(db, actor), { status: 403 });
      await db.doc('adminAllowlist/' + actor.token.email).update({
        membershipOffice: 'treasurer',
        modules: ['membership-admin', 'tools-automation']
      });
      await assert.rejects(A.reviews(db, actor), { status: 403 });
      const privateId = 'synthetic.email@example.invalid';
      await db.doc('memberships/' + privateId).set({ category: 'ordinary', status: 'active' });
      await cycle();
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-finance'] });
      const privateReview = (await A.reviews(db, actor)).items;
      assert.equal(JSON.stringify(privateReview).includes(privateId), false);
      assert.equal(
        privateReview.some(
          (r) => r.membershipId === null && r.reasonCode === 'identity-review-required'
        ),
        true
      );
      const audits = (await db.collection('auditLog').get()).docs.map((d) => d.data());
      assert.equal(JSON.stringify(audits).includes(privateId), false);
      const zero = await seed('08-zero-history');
      await db.doc('membershipPeriods/unknown-zero').set({
        periodId: 'unknown-zero',
        membershipId: zero.membershipId,
        personId: zero.personId,
        startDate: '2026-01-01',
        endDate: '2026-06-30',
        feeSnapshot: { currency: 'AUD' },
        expectedCents: 0,
        verifiedPaidCents: 0,
        paymentStatus: 'unknown'
      });
      await cycle();
      assert.equal(
        (await db.doc('membershipPeriods/' + E.hash([zero.membershipId, 2027])).get()).exists,
        false
      );
      assert.equal(
        (await B.reviewRef(db, zero.membershipId, 2027).get()).data().reasonCode,
        'dues-review-required'
      );
      const marker = (await db.doc('_membershipRenewalAutomation/2027').get()).data();
      await db
        .doc('membershipFeeSchedules/2027')
        .set({ effectiveFromYear: 2027, versionId: 'missing-version' });
      await assert.rejects(run(), { status: 409 });
      assert.deepEqual((await db.doc('_membershipRenewalAutomation/2027').get()).data(), marker);
      for (const name of [
        '_membershipPaymentAllocations',
        '_membershipStripeCheckouts',
        'membershipApplications'
      ])
        assert.equal((await db.collection(name).get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
