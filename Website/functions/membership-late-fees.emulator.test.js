const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence'),
  L = require('./membership-late-fees');
test(
  'daily dues preview uses original approved rates, source-bound recorded bills, Sydney dates and protected finance access',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-daily' }, 'daily-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-08-03T01:00:00Z'),
      actor = (uid) => ({
        uid,
        token: {
          uid,
          email: uid + '@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      }),
      officer = actor('officer'),
      election = actor('election');
    try {
      for (const a of [officer, election]) {
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
        await db.doc('adminAllowlist/' + a.token.email).set({
          uid: a.uid,
          modules: a === officer ? ['membership-finance'] : ['membership-election'],
          ...(a === officer ? { membershipOffice: 'treasurer' } : {})
        });
      }
      const membershipId = 'm',
        personId = 'p',
        periodId = E.hash([membershipId, 2027]),
        version = {
          ...F.Policy.baseline,
          versionId: 'rate-2027',
          effectiveFromYear: 2027,
          dailyLateFeeCents: 125,
          lateFeeNotice: {
            minimumCalendarMonths: 6,
            dailyRateCents: 125,
            firstApplicableYear: 2027,
            notifiedOn: '2026-12-01',
            sourceReference: 'Synthetic member notice evidence',
            verifiedBy: 'treasurer',
            verifiedAt: '2026-12-01T01:00:00Z'
          }
        },
        fee = F.quote('ordinary', 2027, 'renewal', [version]),
        period = {
          periodId,
          membershipId,
          personId,
          startDate: fee.period.startDate,
          endDate: fee.period.endDate,
          feeSnapshot: fee,
          expectedCents: 14000,
          verifiedPaidCents: 0,
          paymentStatus: 'awaiting-payment',
          billingDecisionId: 'bill'
        };
      await db.doc('_membershipFeeVersions/' + version.versionId).set(version);
      await db
        .doc('memberships/m')
        .set({ personId, status: 'suspended', category: 'ordinary', membershipNumber: '0007' });
      await db.doc('communityPeople/p').set({
        profile: { firstName: 'Synthetic', lastName: 'Member', email: 'PRIVATE@example.invalid' }
      });
      await db.doc('membershipPeriods/' + periodId).set(period);
      await db.doc('_membershipDecisions/bill').set({
        state: 'fee-issued',
        category: 'ordinary',
        membershipId,
        personId,
        periodId,
        feeSnapshot: fee
      });
      await assert.rejects(L.preview(db, election, { membershipId }, { now }), { status: 403 });
      const before = (await db.doc('membershipPeriods/' + periodId).get()).data();
      const july = await L.preview(
        db,
        officer,
        { membershipId },
        { now: Date.parse('2027-07-31T13:59:59Z') }
      );
      assert.equal(july.lateFeeCents, 0);
      const august = await L.preview(
        db,
        officer,
        { membershipId },
        { now: Date.parse('2027-07-31T14:00:00Z') }
      );
      assert.equal(august.lateFeeCents, 125);
      const value = await L.preview(
        db,
        officer,
        { membershipId, dailyRateCents: 1, asOfDate: '2099-01-01' },
        { now }
      );
      assert.equal(value.totalDueCents, 14375);
      assert.equal(value.items[0].chargeableDays, 3);
      assert.equal(value.collectionEnabled, false);
      assert.doesNotMatch(JSON.stringify(value), /PRIVATE|receipt|reviewedBy/);
      assert.equal((await L.members(db, officer)).items.length, 1);
      await db
        .doc('membershipFeeSchedules/2027')
        .set({ versionId: 'newer-rate', effectiveFromYear: 2027 });
      await db
        .doc('_membershipFeeVersions/newer-rate')
        .set({ ...version, versionId: 'newer-rate', dailyLateFeeCents: 999 });
      assert.equal((await L.preview(db, officer, { membershipId }, { now })).totalDueCents, 14375);
      assert.deepEqual((await db.doc('membershipPeriods/' + periodId).get()).data(), before);
      const october = await L.preview(
        db,
        officer,
        { membershipId },
        { now: Date.parse('2027-10-01T01:00:00Z') }
      );
      assert.equal(october.complete, true);
      assert.equal(october.totalDueCents, 21625);
      assert.equal(october.items[0].chargeableDays, 61);
      assert.equal(october.items[0].assessedThrough, '2027-09-30');
      await db.doc('membershipPeriods/' + periodId).update({ financialReviewRequired: true });
      const held = await L.preview(db, officer, { membershipId }, { now });
      assert.equal(held.complete, false);
      assert.equal(held.items[0].reason, 'source-evidence-review-required');
      await db.doc('adminAllowlist/' + officer.token.email).update({ membershipOffice: '' });
      await assert.rejects(L.preview(db, officer, { membershipId }, { now }), { status: 403 });
      assert.equal((await db.collection('_membershipPaymentAllocations').get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
