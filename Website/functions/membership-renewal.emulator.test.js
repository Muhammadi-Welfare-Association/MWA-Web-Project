const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  R = require('./membership-renewal'),
  F = require('./membership-fees'),
  P = require('./membership-fees-model'),
  E = require('./membership-payment-evidence');
test(
  'renewal preview selects next-year policy, preserves current-year evidence and rechecks own identity',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-renewal' }, 'renewal-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-03-31T13:00:00Z'),
      actor = {
        uid: 'treasurer',
        token: {
          uid: 'treasurer',
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      who = { uid: 'member-uid', email: 'member@example.invalid' },
      periodId = E.hash(['member', 2026]);
    const record = {
        id: 'member',
        membershipId: 'member',
        personId: 'person',
        membershipNumber: '0007',
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'admitted',
        currentPeriodId: periodId,
        joinedAt: '2001-03-12'
      },
      period = {
        periodId,
        membershipId: 'member',
        personId: 'person',
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified'
      },
      decision = {
        state: 'approved',
        membershipId: 'member',
        personId: 'person',
        category: 'ordinary',
        paymentVerified: true,
        periodId,
        createdAt: '2026-07-01T00:00:00Z'
      };
    const view = (options = {}) => R.own(db, record, { who, now, ...options });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, membershipOffice: 'treasurer', modules: ['membership-finance'] });
      const { id, ...stored } = record;
      await db.doc('memberships/member').set(stored);
      await db.doc('_membershipDecisions/admitted').set(decision);
      await db.doc('communityPeople/person').set({
        personId: 'person',
        profile: { firstName: 'Synthetic', lastName: 'Member' },
        revision: 1
      });
      await db.doc('_communityPersonAccounts/person').set({ uid: who.uid });
      await db
        .doc('_communityAccountLinks/' + who.uid)
        .set({ personId: 'person', status: 'active', verifiedContacts: { email: who.email } });
      await db.doc('membershipPeriods/' + periodId).set(period);
      const baseline = await view();
      assert.equal(baseline.status, 'open');
      assert.equal(baseline.opensOn, '2027-04-01');
      assert.equal(baseline.period.label, '2027-2028');
      assert.equal(baseline.annualFeeCents, 14000);
      assert.equal(baseline.paymentAvailable, false);
      const input = {
        effectiveFromYear: 2027,
        annualFee: '160',
        joiningFeeEnabled: true,
        joiningFee: '25',
        openingDaysBeforeYearEnd: 30,
        approvalReference: 'Approved future policy',
        notes: 'Future renewal setting.',
        authorityAttested: true,
        requestId: randomUUID(),
        revision: 0
      };
      await F.save(db, actor, input, { now, enabled: true });
      const future = await view();
      assert.equal(future.opensOn, '2027-05-31');
      assert.equal(future.status, 'scheduled');
      assert.equal(future.annualFeeCents, 16000);
      assert.equal(future.financialEligibilityGranted, false);
      const legacy = { ...input, revision: 1, requestId: randomUUID(), annualFee: '170' };
      delete legacy.openingDaysBeforeYearEnd;
      await F.save(db, actor, legacy, { now, enabled: true });
      const inherited = await view();
      assert.equal(inherited.openingDaysBeforeYearEnd, 30);
      assert.equal(inherited.annualFeeCents, 17000);
      await assert.rejects(
        F.save(
          db,
          actor,
          { ...input, revision: 2, requestId: randomUUID(), openingDaysBeforeYearEnd: 366 },
          { now, enabled: true }
        ),
        { status: 400 }
      );
      assert.deepEqual((await db.doc('membershipPeriods/' + periodId).get()).data(), period);
      assert.deepEqual((await db.doc('_membershipDecisions/admitted').get()).data(), decision);
      assert.deepEqual((await db.doc('memberships/member').get()).data(), stored);
      await db.doc('membershipPeriods/' + periodId).update({ financialReviewRequired: true });
      assert.equal((await view()).status, 'current-year-review-required');
      await db.doc('membershipPeriods/' + periodId).set(period);
      await db.doc('membershipPeriods/' + E.hash(['member', 2027])).set({ membershipId: 'member' });
      assert.equal((await view()).status, 'next-period-review-required');
      await db.doc('membershipPeriods/' + E.hash(['member', 2027])).delete();
      await assert.rejects(view({ who: { uid: 'other', email: who.email } }), { status: 403 });
      await db.doc('_communityAccountLinks/' + who.uid).update({ identityAssistancePending: true });
      await assert.rejects(view(), { status: 403 });
      await db
        .doc('_communityAccountLinks/' + who.uid)
        .update({ identityAssistancePending: false });
      await db.doc('memberships/member').update({ status: 'ceased' });
      await assert.rejects(view(), { status: 409 });
      assert.equal((await db.collection('membershipPeriods').get()).size, 1);
      for (const name of [
        'membershipApplications',
        'membershipReinstatements',
        '_membershipPaymentAllocations',
        '_membershipStripeCheckouts'
      ])
        assert.equal((await db.collection(name).get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
