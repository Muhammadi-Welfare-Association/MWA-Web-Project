const test = require('node:test'),
  assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  F = require('./membership-fees'),
  Model = require('./membership-fees-model');
test(
  'restricted future fee editing is audited, immutable, idempotent and cannot change current charges',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-fees' }, 'fees-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2026-12-11T00:00:00Z');
    const actor = (uid, email) => ({
        uid,
        token: { uid, email, email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      }),
      treasurer = actor('treasurer', 'treasurer@example.invalid'),
      ordinary = actor('ordinary', 'ordinary@example.invalid'),
      owner = actor('owner', 'admin@muhammadiwelfare.org.au');
    const input = {
      effectiveFromYear: 2027,
      annualFee: '160.00',
      dailyLateFee: '10.00',
      lateFeeNoticeOn: '2026-12-01',
      lateFeeNoticeReference: 'Synthetic member notice sent on 1 December',
      lateFeeNoticeVerified: true,
      joiningFeeEnabled: true,
      joiningFee: '25.00',
      approvalReference: 'AGM annual / EC joining resolution',
      notes: 'Future schedule only.',
      authorityAttested: true,
      requestId: 'fees-1',
      revision: 0
    };
    try {
      for (const a of [treasurer, ordinary, owner])
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
      await db.doc('adminAllowlist/' + treasurer.token.email).set({
        uid: treasurer.uid,
        membershipOffice: 'treasurer',
        modules: ['membership-finance']
      });
      await db.doc('adminAllowlist/' + ordinary.token.email).set({
        uid: ordinary.uid,
        displayName: 'President',
        modules: ['membership-admin', 'membership-finance', 'membership-export']
      });
      await assert.rejects(F.read(db, ordinary, { now }), { status: 403 });
      await assert.rejects(F.save(db, ordinary, input, { now, enabled: true }), { status: 403 });
      await assert.rejects(F.save(db, treasurer, input, { now, enabled: false }), { status: 503 });
      const baseline = await F.read(db, treasurer, { now });
      assert.equal(baseline.current.totalCents, 14000);
      assert.equal(baseline.honorary.totalCents, 0);
      assert.equal(baseline.revision, 0);
      assert.equal(baseline.lateFeePolicy.dailyRateCents, 0);
      assert.equal(baseline.lateFeePolicy.assessmentEnabled, false);
      await assert.rejects(
        F.save(
          db,
          treasurer,
          {
            ...input,
            lateFeeNoticeOn: undefined,
            lateFeeNoticeReference: undefined,
            lateFeeNoticeVerified: undefined
          },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      const results = await Promise.all([
        F.save(db, treasurer, input, { now, enabled: true }),
        F.save(db, treasurer, input, { now, enabled: true })
      ]);
      assert.equal(results[0].versionId, results[1].versionId);
      assert.equal((await db.collection('_membershipFeeVersions').get()).size, 1);
      const first = (await db.doc('_membershipFeeVersions/' + results[0].versionId).get()).data(),
        quote = Model.quote('ordinary', 2027, 'new-member', [first]);
      assert.equal(quote.totalCents, 18500);
      assert.equal(first.dailyLateFeeCents, 1000);
      assert.equal(first.lateFeeNotice.minimumCalendarMonths, 6);
      assert.equal(first.lateFeeNotice.notifiedOn, '2026-12-01');
      await assert.rejects(
        F.save(
          db,
          treasurer,
          { ...input, requestId: 'late-notice', revision: 1, lateFeeNoticeOn: '2027-02-02' },
          { now: Date.parse('2027-06-01T01:00:00Z'), enabled: true }
        ),
        { status: 409 }
      );
      await assert.rejects(
        F.save(
          db,
          treasurer,
          {
            ...input,
            requestId: 'rate-increase',
            revision: 1,
            dailyLateFee: '11.00',
            lateFeeNoticeOn: undefined,
            lateFeeNoticeReference: undefined,
            lateFeeNoticeVerified: undefined
          },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      await assert.rejects(
        F.save(db, treasurer, { ...input, annualFee: '170.00' }, { now, enabled: true }),
        { status: 409 }
      );
      await assert.rejects(
        F.save(
          db,
          treasurer,
          { ...input, requestId: 'stale', annualFee: '170.00' },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      await F.save(
        db,
        treasurer,
        {
          ...input,
          requestId: 'fees-2',
          revision: 1,
          annualFee: '170.00',
          dailyLateFee: undefined,
          lateFeeNoticeOn: undefined,
          lateFeeNoticeReference: undefined,
          lateFeeNoticeVerified: undefined,
          joiningFeeEnabled: false
        },
        { now, enabled: true }
      );
      const updated = await F.read(db, treasurer, { now });
      assert.equal(updated.current.totalCents, 14000);
      assert.equal(updated.schedules[0].dailyLateFeeCents, 1000);
      assert.equal(updated.lateFeePolicy.dailyRateCents, 0);
      assert.equal(
        Model.quote('ordinary', 2027, 'new-member', updated.schedules).totalCents,
        17000
      );
      assert.equal(quote.totalCents, 18500);
      assert.deepEqual(
        (await db.doc('_membershipFeeVersions/' + first.versionId).get()).data(),
        first
      );
      assert.equal((await db.collection('_membershipFeeVersions').get()).size, 2);
      await assert.rejects(
        F.save(
          db,
          treasurer,
          { ...input, requestId: 'retro', revision: 2, effectiveFromYear: 2026 },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      await db.doc('adminAllowlist/' + treasurer.token.email).update({ membershipOffice: '' });
      await assert.rejects(F.read(db, treasurer, { now }), { status: 403 });
      assert.equal((await F.read(db, owner, { now })).current.totalCents, 14000);
      const audit = await db
        .collection('auditLog')
        .where('action', '==', 'membership.fee_schedule_recorded')
        .get();
      assert.equal(audit.size, 2);
      for (const a of audit.docs) assert.equal(a.data().approvalReference, undefined);
      for (const collection of [
        'memberships',
        'membershipPeriods',
        'membershipApplications',
        'payments',
        'donations'
      ])
        assert.equal((await db.collection(collection).get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
