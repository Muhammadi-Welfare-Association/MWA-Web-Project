const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  B = require('./membership-renewal-billing'),
  F = require('./membership-fees-model'),
  Fees = require('./membership-fees'),
  E = require('./membership-payment-evidence'),
  N = require('./membership-notifications');
test(
  'reviewed renewal bills freeze approved fees once, preserve current rights and reject stale or unverified sources',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-renewal-billing' },
        'renewal-billing-' + randomUUID()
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
      const personId = 'p-' + id,
        memberId = 'm-' + id,
        uid = 'u-' + id,
        periodId = E.hash([memberId, 2026]),
        member = {
          membershipId: memberId,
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
          membershipId: memberId,
          personId,
          startDate: '2026-07-01',
          endDate: '2027-06-30',
          expectedCents: 14000,
          verifiedPaidCents: 14000,
          paymentStatus: 'verified',
          feeSnapshot: F.quote('ordinary', 2026, 'new-member')
        },
        decision = {
          state: 'approved',
          category: 'ordinary',
          membershipId: memberId,
          personId,
          paymentVerified: true,
          periodId
        };
      await db.doc('memberships/' + memberId).set(member);
      await db.doc('membershipPeriods/' + periodId).set(period);
      await db.doc('_membershipDecisions/' + member.admissionDecisionId).set(decision);
      await db
        .doc('communityPeople/' + personId)
        .set({ personId, profile: { firstName: 'Synthetic', lastName: id } });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId: memberId });
      await db
        .doc('_membershipNumbers/' + E.hash(member.membershipNumber))
        .set({ membershipId: memberId });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid });
      await db
        .doc('_communityAccountLinks/' + uid)
        .set({ status: 'active', personId, verifiedContacts: { email: uid + '@example.invalid' } });
      return { memberId, member, period, decision, personId, uid };
    }
    const preview = (c) => B.preview(db, actor, { membershipId: c.memberId }, { now });
    const input = (c, p) => ({
      membershipId: c.memberId,
      proposalHash: p.proposalHash,
      reviewed: true,
      notes: 'Verified current year and next-year annual fee.',
      requestId: randomUUID()
    });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db.doc('adminAllowlist/' + actor.token.email).set({
        uid: actor.uid,
        modules: ['membership-finance', 'membership-approval'],
        membershipOffice: 'treasurer'
      });
      const c = await seed('first');
      await assert.rejects(
        B.preview(
          db,
          actor,
          { membershipId: c.memberId },
          { now: Date.parse('2027-03-31T12:59:59Z') }
        ),
        { status: 409 }
      );
      const p = await preview(c);
      assert.equal(p.feeSnapshot.totalCents, 14000);
      assert.equal(p.feeSnapshot.joiningFeeCents, 0);
      assert.equal(p.window.opensOn, '2027-04-01');
      assert.equal((await db.collection('membershipPeriods').get()).size, 1);
      const Eligibility = require('./membership-eligibility'),
        ep = await Eligibility.preview(db, actor, { membershipId: c.memberId }, { now });
      await Eligibility.save(
        db,
        actor,
        {
          membershipId: c.memberId,
          operationId: 'before-renewal',
          sourceDigest: ep.sourceDigest,
          ordinaryMemberSince: '2001-03-12',
          ordinaryTenureVerified: true,
          allMoneyDuePaid: true,
          goodStandingConfirmed: true,
          goodStandingSince: '2001-03-12',
          sourceReference: 'Original register and financial accounts',
          notes: 'Reviewed current rights.'
        },
        { now, enabled: true }
      );
      const eb = await db.runTransaction((tx) => Eligibility.context(db, tx, c.memberId, { now }));
      assert.equal(
        require('./membership-eligibility-model').assessment({ ...eb, admitted: true, now }).voting
          .status,
        'eligible'
      );
      const value = input(c, p);
      await assert.rejects(B.issue(db, actor, value, { now, enabled: false }), { status: 503 });
      const results = await Promise.all([
        B.issue(db, actor, value, { now, enabled: true }),
        B.issue(db, actor, value, { now, enabled: true })
      ]);
      assert.equal(results[0].periodId, results[1].periodId);
      assert.equal(results.filter((v) => v.replayed).length, 1);
      const bill = (await db.doc('membershipPeriods/' + results[0].periodId).get()).data();
      assert.equal(bill.verifiedPaidCents, 0);
      assert.equal(bill.expectedCents, 14000);
      assert.equal(bill.paymentStatus, 'awaiting-payment');
      const ea = await db.runTransaction((tx) => Eligibility.context(db, tx, c.memberId, { now }));
      assert.equal(ea.sourceDigest, eb.sourceDigest);
      assert.equal(
        require('./membership-eligibility-model').assessment({ ...ea, admitted: true, now }).voting
          .status,
        'eligible'
      );
      assert.equal(
        require('./membership-eligibility-model').assessment({ ...ea, admitted: true, now })
          .officeHolding.status,
        'eligible'
      );
      const own = await require('./membership-renewal').own(
        db,
        { ...c.member, id: c.memberId },
        { now, who: { uid: c.uid, email: c.uid + '@example.invalid' } }
      );
      assert.equal(own.status, 'issued-awaiting-payment');
      assert.equal(own.issued, true);
      assert.equal(own.annualFeeCents, 14000);
      assert.equal(own.paymentAvailable, false);
      assert.equal(JSON.stringify(own).includes(value.notes), false);
      assert.deepEqual((await db.doc('memberships/' + c.memberId).get()).data(), c.member);
      assert.deepEqual(
        (await db.doc('membershipPeriods/' + c.period.periodId).get()).data(),
        c.period
      );
      assert.deepEqual(
        (await db.doc('_membershipDecisions/' + c.member.admissionDecisionId).get()).data(),
        c.decision
      );
      await assert.rejects(
        B.issue(db, actor, { ...value, requestId: randomUUID() }, { now, enabled: true }),
        { status: 409 }
      );
      await assert.rejects(
        B.issue(db, actor, { ...value, notes: 'different' }, { now, enabled: true }),
        { status: 409 }
      );
      assert.equal((await N.prepare(db, { enabled: true, now })).queued, 1);
      const stale = await seed('stale'),
        old = await preview(stale);
      await Fees.save(
        db,
        actor,
        {
          effectiveFromYear: 2027,
          annualFee: '160.00',
          joiningFeeEnabled: true,
          joiningFee: '25.00',
          openingDaysBeforeYearEnd: 90,
          approvalReference: 'Approved future fees',
          notes: 'Synthetic fee policy',
          authorityAttested: true,
          requestId: randomUUID(),
          revision: 0
        },
        { now, enabled: true }
      );
      await assert.rejects(B.issue(db, actor, input(stale, old), { now, enabled: true }), {
        status: 409
      });
      const fresh = await preview(stale);
      assert.equal(fresh.feeSnapshot.totalCents, 16000);
      assert.equal(fresh.feeSnapshot.joiningFeeCents, 0);
      await B.issue(db, actor, input(stale, fresh), { now, enabled: true });
      assert.equal(
        (await db.doc('membershipPeriods/' + results[0].periodId).get()).data().expectedCents,
        14000
      );
      const hold = await seed('held'),
        hp = await preview(hold);
      await db
        .doc('_communityAccountLinks/' + hold.uid)
        .update({ identityAssistancePending: true });
      await assert.rejects(B.issue(db, actor, input(hold, hp), { now, enabled: true }), {
        status: 409
      });
      await db
        .doc('_communityAccountLinks/' + hold.uid)
        .update({ identityAssistancePending: false });
      await db
        .doc('membershipPeriods/' + hold.period.periodId)
        .update({ financialReviewRequired: true });
      await assert.rejects(preview(hold), { status: 409 });
      const arrears = await seed('arrears');
      await db.doc('membershipPeriods/older-arrears').set({
        periodId: 'older-arrears',
        membershipId: arrears.memberId,
        personId: arrears.personId,
        startDate: '2026-01-01',
        endDate: '2026-06-30',
        feeSnapshot: { currency: 'AUD' },
        expectedCents: 14000,
        verifiedPaidCents: 0,
        paymentStatus: 'unpaid'
      });
      await assert.rejects(preview(arrears), { status: 409 });
      // Pre-launch synthetic test members: billable only by officer review with a live fixture.
      const T = require('./membership-test-activation');
      async function synthetic(id, fixtureOverrides = {}) {
        const s = await seed(id),
          evidence = { testOnly: true, fixtureId: T.fixtureId(s.uid), permitId: 'permit-' + id };
        await db.doc('memberships/' + s.memberId).update({ syntheticTestActivation: evidence });
        const person = (await db.doc('communityPeople/' + s.personId).get()).data(),
          account = (await db.doc('_communityAccountLinks/' + s.uid).get()).data();
        if (fixtureOverrides !== null)
          await db.doc('_membershipTestFixtures/' + evidence.fixtureId).set({
            schema: 'mwa-synthetic-membership-fixture-v1',
            active: true,
            synthetic: true,
            projectId: db.projectId,
            uid: s.uid,
            personId: s.personId,
            membershipId: s.memberId,
            approvedBy: 'mwa-infra-op-1',
            approvedAt: new Date(now - 3600000).toISOString(),
            expiresAt: new Date(now + 86400000).toISOString(),
            identityHash: T.identityHash(person, account),
            ...fixtureOverrides
          });
        return s;
      }
      await assert.rejects(preview(await synthetic('syn-nofixture', null)), { status: 409 });
      await assert.rejects(preview(await synthetic('syn-revoked', { active: false })), {
        status: 409
      });
      await assert.rejects(
        preview(await synthetic('syn-expired', { expiresAt: new Date(now - 1).toISOString() })),
        { status: 409 }
      );
      const syn = await synthetic('syn-ok'),
        sp = await preview(syn);
      assert.equal(sp.feeSnapshot.totalCents > 0, true);
      // Automatic issuance never bills a synthetic member.
      await assert.rejects(
        db.runTransaction((tx) => B.source(db, tx, { membershipId: syn.memberId }, now)),
        { status: 409 }
      );
      const issued = await B.issue(db, actor, input(syn, sp), { now, enabled: true }),
        synPeriod = (await db.doc('membershipPeriods/' + issued.periodId).get()).data(),
        synBill = (await db.doc('_membershipDecisions/' + issued.billingDecisionId).get()).data();
      assert.equal(synPeriod.syntheticTestBilling.testOnly, true);
      assert.equal(synBill.syntheticTestBilling.fixtureId, T.fixtureId(syn.uid));
      assert.equal(
        require('./membership-notification-plan').candidates(
          { ...syn.member, membershipId: syn.memberId },
          synPeriod,
          synBill,
          [],
          { now, opensOn: '2027-04-01' }
        ).reason,
        'synthetic-test'
      );
      const original = await seed('imported');
      await db
        .doc('_membershipDecisions/' + original.member.admissionDecisionId)
        .update({ paymentVerified: false });
      await assert.rejects(preview(original), { status: 409 });
      const list = await B.list(db, actor);
      assert.equal(
        list.items.some((r) => r.membershipId === c.memberId),
        true
      );
      assert.equal(JSON.stringify(list).includes('@example.invalid'), false);
      assert.equal(JSON.stringify(list).includes('Verified current year'), false);
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(B.list(db, actor), { status: 403 });
      await assert.rejects(B.issue(db, actor, value, { now, enabled: true }), { status: 403 });
      await db.doc('adminAllowlist/' + actor.token.email).update({
        membershipOffice: 'treasurer',
        modules: ['membership-admin', 'tools-automation']
      });
      await assert.rejects(preview(stale), { status: 403 });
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
