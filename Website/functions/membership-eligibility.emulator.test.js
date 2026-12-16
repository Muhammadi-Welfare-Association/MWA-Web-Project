const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const Service = require('./membership-eligibility'),
  Policy = require('./membership-eligibility-model'),
  Portal = require('./my-mwa-store'),
  Fee = require('./membership-fees-model');
test(
  'eligibility review is private, role-rechecked, idempotent, source-bound and cannot bypass membership tenure',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-eligibility' }, 'eligibility-' + randomUUID()),
      db = getFirestore(app),
      now = Date.now(),
      today = Fee.sydneyDate(now),
      start = Number(today.slice(0, 4)) - 3 + today.slice(4),
      joinedAt = start + 'T01:00:00Z';
    const actor = {
        uid: 'officer',
        token: {
          uid: 'officer',
          email: 'officer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      who = { uid: 'member-user', email: 'member@example.invalid', passwordAuthenticated: true };
    try {
      await db.doc('users/officer').set({ role: 'admin', email: actor.token.email });
      await db.doc('adminAllowlist/' + actor.token.email).set({
        uid: actor.uid,
        membershipOffice: 'treasurer',
        modules: ['membership-finance', 'membership-approval']
      });
      await db
        .doc('communityPeople/p')
        .set({ profile: { firstName: 'Synthetic', lastName: 'Member' } });
      await db.doc('_communityAccountLinks/' + who.uid).set({
        personId: 'p',
        uid: who.uid,
        status: 'active',
        verifiedContacts: { email: who.email }
      });
      await db.doc('_communityPersonAccounts/p').set({ uid: who.uid });
      await db.doc('memberships/m').set({
        personId: 'p',
        category: 'ordinary',
        status: 'active',
        membershipNumber: '0007',
        admissionDecisionId: 'admit',
        currentPeriodId: 'period',
        joinedAt
      });
      await db.doc('_membershipDecisions/admit').set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'reviewed-historical-admission',
        membershipId: 'm',
        personId: 'p',
        paymentVerified: true,
        periodId: 'period'
      });
      const p = Fee.period(Fee.currentYear(now));
      await db.doc('membershipPeriods/period').set({
        periodId: 'period',
        membershipId: 'm',
        personId: 'p',
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified',
        feeSnapshot: Fee.quote('ordinary', p.startYear, 'renewal'),
        startDate: p.startDate,
        endDate: p.endDate
      });
      assert.equal((await Portal.session(db, who)).governance.voting.status, 'review_required');
      const preview = await Service.preview(db, actor, { membershipId: 'm' }, { now }),
        body = {
          membershipId: 'm',
          operationId: 'review-1',
          sourceDigest: preview.sourceDigest,
          ordinaryMemberSince: start,
          ordinaryTenureVerified: true,
          allMoneyDuePaid: true,
          goodStandingConfirmed: true,
          goodStandingSince: start,
          sourceReference: 'Register and all MWA accounts reviewed',
          notes: 'PRIVATE REVIEW NOTES',
          standingHistoryReviewed: true
        };
      await assert.rejects(Service.save(db, actor, body, { now, enabled: false }), { status: 503 });
      const results = await Promise.all([
        Service.save(db, actor, body, { now, enabled: true }),
        Service.save(db, actor, body, { now, enabled: true })
      ]);
      assert.equal(results[0].reviewId, results[1].reviewId);
      assert.equal((await db.collection('_membershipEligibilityHistory').get()).size, 1);
      const session = await Portal.session(db, who);
      assert.equal(session.governance.voting.status, 'eligible');
      assert.equal(session.governance.ecElectionVoting.status, 'eligible');
      assert.equal(session.governance.officeHolding.status, 'eligible');
      assert.doesNotMatch(
        JSON.stringify(session),
        /PRIVATE REVIEW NOTES|all MWA accounts reviewed|reviewedBy|sourceDigest/
      );
      assert.deepEqual(session.benefits, []);
      const future = Fee.period(p.startYear + 1);
      await db.doc('membershipPeriods/future').set({
        periodId: 'future',
        membershipId: 'm',
        personId: 'p',
        expectedCents: 14000,
        verifiedPaidCents: 0,
        paymentStatus: 'issued',
        feeSnapshot: Fee.quote('ordinary', future.startYear, 'renewal'),
        startDate: future.startDate,
        endDate: future.endDate
      });
      const futurePreview = await Service.preview(db, actor, { membershipId: 'm' }, { now });
      await Service.save(
        db,
        actor,
        { ...body, operationId: 'future-bill-not-due', sourceDigest: futurePreview.sourceDigest },
        { now, enabled: true }
      );
      assert.equal((await Portal.session(db, who)).governance.voting.status, 'eligible');
      await db.doc('membershipPeriods/owed').set({
        periodId: 'owed',
        membershipId: 'm',
        personId: 'p',
        expectedCents: 100,
        verifiedPaidCents: 0,
        paymentStatus: 'issued',
        feeSnapshot: { currency: 'AUD' },
        startDate: p.startDate,
        endDate: p.endDate
      });
      const owed = await Service.preview(db, actor, { membershipId: 'm' }, { now });
      await assert.rejects(
        Service.save(
          db,
          actor,
          { ...body, operationId: 'cannot-clear-debt', sourceDigest: owed.sourceDigest },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      await db.doc('membershipPeriods/owed').delete();
      const liveHead = (await db.doc('_membershipEligibilityReviews/m').get()).data();
      await db
        .doc('_membershipEligibilityReviews/m')
        .update({ sourceReference: 'Unsealed altered source' });
      assert.notEqual((await Portal.session(db, who)).governance.voting.status, 'eligible');
      await db.doc('_membershipEligibilityReviews/m').set(liveHead);
      await db.doc('membershipPeriods/period').update({ financialReviewRequired: true });
      const stale = await Portal.session(db, who);
      assert.notEqual(stale.governance.voting.status, 'eligible');
      await assert.rejects(
        Service.save(db, actor, { ...body, operationId: 'stale-review' }, { now, enabled: true }),
        { status: 409 }
      );
      await db.doc('membershipPeriods/period').update({ financialReviewRequired: false });
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(Service.preview(db, actor, { membershipId: 'm' }, { now }), {
        status: 403
      });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ membershipOffice: 'treasurer', modules: ['membership-finance'] });
      await assert.rejects(
        Service.save(db, actor, { ...body, operationId: 'no-approval' }, { now, enabled: true }),
        { status: 403 }
      );
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-finance', 'membership-approval'] });
      await db.doc('memberships/m').update({
        reinstatedAt: new Date(now - 86400000).toISOString(),
        admissionDecisionId: 'reinstate'
      });
      await db.doc('_membershipDecisions/reinstate').set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'ordinary-reinstatement',
        membershipId: 'm',
        personId: 'p',
        paymentVerified: true,
        periodId: 'period',
        createdAt: new Date(now - 86400000).toISOString()
      });
      const ri = await Service.preview(db, actor, { membershipId: 'm' }, { now });
      await assert.rejects(
        Service.save(
          db,
          actor,
          { ...body, operationId: 'bridge-gap', sourceDigest: ri.sourceDigest },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      const r = await Portal.session(db, who);
      assert.equal(r.governance.voting.reason, 'reinstatement-voting-tenure-unresolved');
      assert.equal(r.governance.officeHolding.status, 'not_yet_eligible');
      await db.doc('memberships/m').update({ status: 'ceased' });
      assert.equal((await Portal.session(db, who)).governance, undefined);
      for (const collection of ['membershipApplications', 'payments', 'donations'])
        assert.equal((await db.collection(collection).get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
