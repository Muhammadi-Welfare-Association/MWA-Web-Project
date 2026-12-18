const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Dashboard = require('./membership-dashboard');
test(
  'the dashboard counts only what each officer may open and never shows a partial number',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-dashboard' }, 'dashboard-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-08-10T01:00:00Z'),
      put = (path, value) => db.doc(path).set(value);
    async function officer(id, modules, membershipOffice) {
      const email = id + '@example.invalid';
      await put('users/' + id, { role: 'admin', email });
      await put('adminAllowlist/' + email, {
        uid: id,
        modules,
        ...(membershipOffice ? { membershipOffice } : {})
      });
      return {
        uid: id,
        token: {
          uid: id,
          email,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    }
    async function member(id, values = {}, paid) {
      await put('memberships/' + id, {
        membershipId: id,
        personId: 'p-' + id,
        membershipNumber: 'PRIVATE-' + id,
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'd-' + id,
        currentPeriodId: 'y-' + id,
        ...values
      });
      await put('_membershipDecisions/d-' + id, {
        state: 'approved',
        category: 'ordinary',
        membershipId: id,
        personId: 'p-' + id,
        periodId: 'y-' + id,
        paymentVerified: true
      });
      await put('membershipPeriods/y-' + id, {
        periodId: 'y-' + id,
        membershipId: id,
        personId: 'p-' + id,
        startDate: '2027-07-01',
        endDate: '2028-06-30',
        expectedCents: 14000,
        verifiedPaidCents: paid ? 14000 : 0,
        paymentStatus: paid ? 'verified' : 'awaiting-payment',
        feeSnapshot: { purpose: 'renewal' }
      });
    }
    async function payment(id, membershipId, receivedDate, mode, extra = {}) {
      await put('_membershipPaymentReferences/r-' + id, {
        method: 'stripe',
        mode,
        sourceTotalCents: 14000,
        allocatedCents: 14000,
        receivedDate,
        ...extra
      });
      await put('_membershipPaymentAllocations/a-' + id, {
        referenceId: 'r-' + id,
        membershipId,
        amountCents: 14000,
        currency: 'AUD',
        method: 'stripe',
        mode
      });
    }
    const referee = (n, category = 'ordinary') => ({
        referrerMembershipId: 'ref-' + n,
        referrerCategorySnapshot: category,
        verificationStatus: 'verified',
        nominationSource: 'applicant'
      }),
      counts = (view) => Object.fromEntries(view.actions.map((a) => [a.id, a.count]));
    try {
      const secretary = await officer(
          'secretary',
          ['membership-community', 'membership-admin', 'membership-approval', 'enquiries'],
          'secretary'
        ),
        treasurer = await officer('treasurer', ['membership-finance'], 'treasurer'),
        approver = await officer('approver', ['membership-approval']),
        community = await officer('community', ['membership-community']),
        outsider = await officer('outsider', ['members', 'membership-drive']);
      await member('paid', {}, true);
      await member('unpaid');
      await member('suspended', { status: 'suspended' });
      await member('ended', { status: 'ceased' });
      await member('copy', { status: 'duplicate' });
      await member('test', { syntheticTestActivation: { testOnly: true } }, true);
      await member('honorary', { category: 'honorary' }, true);
      await member('odd', { status: 'review-required' });
      await payment('now', 'paid', '2027-07-02', 'live');
      await payment('last-year', 'paid', '2027-06-30', 'live');
      await payment('sandbox', 'paid', '2027-07-03', 'test');
      await payment('refunded', 'unpaid', '2027-07-04', 'live', { refunded: true });
      const application = (id, state, referrals = []) =>
        put('membershipApplications/' + id, { state, referrals, meetingRequired: false });
      await application('a1', 'referral_assistance_required', [referee(1)]);
      await application('a2', 'pending_referral_verification', [referee(1), referee(2)]);
      await application('a3', 'ready_for_approval', [referee(1), referee(2)]);
      await application('a4', 'approved_pending_payment');
      await application('a5', 'withdrawn');
      for (const [id, applicationId] of [
        ['e1', 'rn_1'],
        ['e2', 'rn_1'],
        ['e3', 'rn_2']
      ])
        await put('_membershipPaymentExceptions/' + id, { applicationId, status: 'needs-review' });
      await put('_communityClaimReviews/c1', { status: 'pending' });
      await put('_communityClaimReviews/c2', { status: 'awaiting-member' });
      await put('_communityClaimReviews/c3', { status: 'awaiting-approval', expiresAt: now - 1 });
      await put('_communityReviewQueue/q1', { status: 'open', grants: ['enquiries'] });
      await put('_communityReviewQueue/q2', { status: 'open', grants: ['niaz'] });
      await put('_communityAccountMerges/m1', { status: 'waiting', expiresAt: now + 1000 });
      await put('_communityAccountMerges/m2', {
        status: 'waiting',
        expiresAt: now + 1000,
        fees: { status: 'waiting' }
      });
      await put('_communityAccountMerges/m3', { status: 'waiting', expiresAt: now - 1 });
      await put('_communityAccountMerges/m4', { status: 'approved', undo: { status: 'waiting' } });
      const view = (who) => Dashboard.view(db, who, { now });
      const first = await view(secretary);
      assert.equal(first.asOf, '2027-08-10T01:00:00.000Z');
      assert.deepEqual(counts(first), {
        'needs-referees': 1,
        'secretary-checks': 1,
        'ec-decision': 1,
        'approved-unpaid': 1,
        'unpaid-fees': 2,
        'standing-calls': 0,
        'payments-on-hold': 2,
        'identity-requests': 1,
        'community-review': 1,
        'merges-treasurer': 1,
        'merges-admin': 2
      });
      assert.deepEqual(first.membership.value, {
        total: 4,
        paid: 1,
        notPaid: 1,
        suspended: 1,
        noFee: 1,
        ended: 1,
        needsChecking: 1
      });
      assert.equal(first.fees, null, 'money needs Finance access');
      const money = await view(treasurer);
      assert.deepEqual(money.fees.value, {
        since: '2027-07-01',
        receivedCents: 14000,
        paymentsNotIncluded: 1,
        owingCents: 28000,
        feesNotIncluded: 0
      });
      assert.equal(money.membership, null);
      assert.deepEqual(Object.keys(counts(money)), ['payments-on-hold', 'merges-treasurer']);
      assert.equal(money.actions[1].page, 'merge-fees');
      assert.deepEqual(Object.keys(counts(await view(approver))), [
        'needs-referees',
        'secretary-checks',
        'ec-decision',
        'approved-unpaid'
      ]);
      const limited = await view(community);
      assert.deepEqual(counts(limited), { 'identity-requests': 1, 'community-review': 0 });
      assert.equal(limited.membership, null);
      await assert.rejects(view(outsider), { status: 403 });
      assert.doesNotMatch(JSON.stringify([first, money]), /PRIVATE|p-paid|@example/);
      // Too many records: that count alone says it could not be finished.
      for (let start = 0; start < 5001; start += 500) {
        const batch = db.batch();
        for (let i = start; i < Math.min(start + 500, 5001); i++)
          batch.set(db.doc('_communityReviewQueue/many-' + i), { status: 'open', grants: [] });
        await batch.commit();
      }
      const errors = console.error;
      console.error = () => {};
      try {
        const partial = await view(secretary),
          line = partial.actions.find((a) => a.id === 'community-review');
        assert.deepEqual(line, { id: 'community-review', page: 'review', unavailable: true });
        assert.equal(counts(partial)['identity-requests'], 1);
        assert.equal(partial.membership.value.total, 4);
      } finally {
        console.error = errors;
      }
      const audits = await db
        .collection('auditLog')
        .where('action', '==', 'membership.dashboard_viewed')
        .get();
      assert.equal(audits.size, 5);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
