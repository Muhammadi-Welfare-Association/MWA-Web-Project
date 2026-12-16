const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  H = require('./membership-history'),
  S = require('./membership-eligibility'),
  Fees = require('./membership-fees-model');
test(
  'election officers can inspect standing history and eligibility without contacts or finances; new history invalidates clearance',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-history' }, 'history-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-06-01T01:00:00Z'),
      actor = (uid) => ({
        uid,
        token: {
          uid,
          email: uid + '@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      }),
      election = actor('election'),
      officer = actor('officer'),
      legacy = actor('legacy');
    try {
      for (const a of [election, officer, legacy]) {
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
        await db.doc('adminAllowlist/' + a.token.email).set({
          uid: a.uid,
          modules:
            a === election
              ? ['membership-election']
              : a === officer
                ? ['membership-finance', 'membership-approval']
                : ['members'],
          ...(a === officer ? { membershipOffice: 'secretary' } : {})
        });
      }
      await db.doc('communityPeople/p').set({
        profile: {
          firstName: 'Synthetic',
          lastName: 'Voter',
          email: 'PRIVATE@example.invalid',
          mobile: 'PRIVATE'
        }
      });
      await db.doc('memberships/m').set({
        personId: 'p',
        membershipNumber: '0007',
        category: 'ordinary',
        status: 'active',
        joinedAt: '2023-01-01',
        admissionDecisionId: 'admit',
        currentPeriodId: 'period'
      });
      await db.doc('_membershipDecisions/admit').set({
        state: 'approved',
        admissionType: 'reviewed-historical-admission',
        membershipId: 'm',
        personId: 'p',
        category: 'ordinary',
        periodId: 'period',
        paymentVerified: true
      });
      await db.doc('membershipPeriods/period').set({
        periodId: 'period',
        membershipId: 'm',
        personId: 'p',
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        feeSnapshot: Fees.quote('ordinary', 2026, 'renewal'),
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified'
      });
      const p = await S.preview(db, officer, { membershipId: 'm' }, { now }),
        body = {
          membershipId: 'm',
          operationId: 'original-review',
          sourceDigest: p.sourceDigest,
          ordinaryMemberSince: '2023-01-01',
          ordinaryTenureVerified: true,
          allMoneyDuePaid: true,
          goodStandingConfirmed: true,
          goodStandingSince: '2023-01-01',
          sourceReference: 'PRIVATE source',
          notes: 'PRIVATE notes'
        };
      await S.save(db, officer, body, { now, enabled: true });
      let view = await H.view(db, election, { membershipId: 'm' }, { now });
      assert.equal(view.assessment.voting.status, 'eligible');
      assert.equal(view.history.events.length, 0);
      assert.doesNotMatch(
        JSON.stringify(view),
        /PRIVATE|14000|verifiedPaid|sourceReference|reviewedBy|personId/
      );
      assert.equal((await H.list(db, election)).items[0].membershipNumber, '0007');
      await assert.rejects(H.list(db, legacy), { status: 403 });
      await assert.rejects(S.preview(db, election, { membershipId: 'm' }, { now }), {
        status: 403
      });
      await assert.rejects(require('./membership-fees').read(db, election, { now }), {
        status: 403
      });
      await db.doc('_membershipDecisions/suspension').set({
        state: 'suspended',
        membershipId: 'm',
        personId: 'p',
        reason: 'annual-fee-nonpayment',
        effectiveDate: '2026-08-01',
        notes: 'PRIVATE'
      });
      view = await H.view(db, election, { membershipId: 'm' }, { now });
      assert.equal(view.history.events.length, 1);
      assert.equal(view.assessment.voting.reason, 'standing-history-review-required');
      assert.equal((await db.doc('_membershipDecisions/suspension').get()).data().notes, 'PRIVATE');
      await db.doc('_membershipDecisions/lift').set({
        state: 'approved',
        admissionType: 'ordinary-renewal-payment',
        membershipId: 'm',
        personId: 'p',
        liftedSuspensionDecisionId: 'suspension',
        createdAt: '2026-09-01T01:00:00Z'
      });
      view = await H.view(db, election, { membershipId: 'm' }, { now });
      assert.equal(view.history.events[0].endedOn, '2026-09-01');
      assert.notEqual(view.assessment.voting.status, 'eligible');
      const fresh = await S.preview(db, officer, { membershipId: 'm' }, { now });
      await assert.rejects(
        S.save(
          db,
          officer,
          { ...body, operationId: 'unacknowledged', sourceDigest: fresh.sourceDigest },
          { now, enabled: true }
        ),
        { status: 400 }
      );
      await S.save(
        db,
        officer,
        {
          ...body,
          operationId: 'history-reviewed',
          sourceDigest: fresh.sourceDigest,
          standingHistoryReviewed: true
        },
        { now, enabled: true }
      );
      assert.equal(
        (await H.view(db, election, { membershipId: 'm' }, { now })).assessment.voting.status,
        'eligible'
      );
      await db
        .doc('memberships/m')
        .update({ status: 'suspended', suspensionDecisionId: 'current' });
      await db.doc('_membershipDecisions/current').set({
        state: 'suspended',
        membershipId: 'm',
        personId: 'p',
        effectiveDate: '2027-08-01',
        reason: 'annual-fee-nonpayment'
      });
      view = await H.view(db, election, { membershipId: 'm' }, { now });
      assert.equal(view.assessment.voting.status, 'not_eligible');
      assert.equal(view.history.events.length, 3);
      await db.doc('adminAllowlist/' + election.token.email).update({ modules: [] });
      await assert.rejects(H.view(db, election, { membershipId: 'm' }, { now }), { status: 403 });
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
