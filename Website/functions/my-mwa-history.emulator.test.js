const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  S = require('./my-mwa-history');
test(
  'owned history paginates all records, reconciles shared sources and denies OTP/stale/other-person access',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-history' }, 'history-' + randomUUID()),
      db = getFirestore(app),
      suffix = randomUUID(),
      uid = 'u-' + suffix,
      personId = 'p-' + suffix,
      memberId = 'm-' + suffix,
      email = 'own-' + suffix + '@example.invalid',
      who = { uid, email, passwordAuthenticated: true },
      options = { enabled: true },
      now = Date.now(),
      stamp = new Date(now).toISOString(),
      date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Australia/Sydney',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date(now));
    try {
      await db
        .doc('_communityAccountLinks/' + uid)
        .set({
          status: 'active',
          personId,
          verifiedContacts: { email },
          passwordSetupRequired: false
        });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid, personId });
      await db
        .doc('communityPeople/' + personId)
        .set({ profile: { email, firstName: 'Synthetic' } });
      await db
        .doc('memberships/' + memberId)
        .set({ personId, status: 'ceased', membershipNumber: 'PRIVATE-MEMBER-NUMBER' });
      const batch = db.batch();
      for (let i = 0; i < 25; i++) {
        const id = suffix + '-' + String(i).padStart(3, '0'),
          referenceId = 'ref-' + id;
        batch.set(db.doc('_membershipPaymentAllocations/' + id), {
          personId,
          membershipId: memberId,
          amountCents: 14000,
          currency: 'AUD',
          method: i === 4 ? 'stripe' : 'cash',
          ...(i === 4 ? { mode: 'test' } : {}),
          referenceId,
          verifiedAt: stamp,
          verifiedBy: 'PRIVATE-OFFICER',
          notes: 'PRIVATE-ALLOCATION-NOTES'
        });
        batch.set(db.doc('_membershipPaymentReferences/' + referenceId), {
          method: i === 4 ? 'stripe' : 'cash',
          ...(i === 4 ? { mode: 'test' } : {}),
          sourceTotalCents: 28000,
          allocatedCents: 14000,
          receivedDate: date,
          verifiedAt: stamp,
          reference: 'PRIVATE-RECEIPT-REFERENCE',
          payerEmail: 'OTHER-PAYER@example.invalid',
          notes: 'PRIVATE-REFERENCE-NOTES',
          ...(i === 2 ? { refunded: true } : {}),
          ...(i === 3 ? { financialReviewRequired: true } : {})
        });
      }
      batch.set(db.doc('_membershipPaymentAllocations/other-' + suffix), {
        personId: 'other-person',
        membershipId: 'other-member',
        amountCents: 99999
      });
      await batch.commit();
      await assert.rejects(() => S.list(db, who, { accountUid: 'other' }, options), {
        status: 409
      });
      await assert.rejects(
        () => S.list(db, { ...who, passwordAuthenticated: false }, { accountUid: uid }, options),
        { status: 403 }
      );
      await assert.rejects(
        () => S.list(db, { ...who, email: 'stale@example.invalid' }, { accountUid: uid }, options),
        { status: 403 }
      );
      const first = await S.list(db, who, { accountUid: uid }, options);
      assert.equal(first.items.length, 20);
      assert.ok(first.next);
      assert.equal(first.accountUid, uid);
      assert.equal(first.items[0].status, 'source-confirmed');
      assert.equal(first.items[2].status, 'requires-review');
      assert.equal(first.items[3].status, 'requires-review');
      assert.equal(first.items[4].status, 'sandbox-record');
      const second = await S.list(db, who, { accountUid: uid, after: first.next }, options);
      assert.equal(second.items.length, 5);
      assert.equal(second.next, null);
      assert.equal(new Set([...first.items, ...second.items].map((v) => v.id)).size, 25);
      assert.doesNotMatch(
        JSON.stringify(first),
        /PRIVATE-|OTHER-PAYER|28000|99999|personId|verifiedBy|notes|referenceId/
      );
      const id = first.items[0].id,
        refId = 'ref-' + id;
      await db
        .doc('_membershipPaymentAllocations/shared-' + suffix)
        .set({
          personId: 'another-person',
          membershipId: 'another-member',
          referenceId: refId,
          method: 'cash',
          amountCents: 100,
          currency: 'AUD',
          verifiedAt: stamp
        });
      assert.equal(
        (await S.list(db, who, { accountUid: uid }, options)).items[0].status,
        'requires-review'
      );
      await db.doc('_membershipPaymentReferences/' + refId).update({ allocatedCents: 14100 });
      assert.equal(
        (await S.list(db, who, { accountUid: uid }, options)).items[0].status,
        'source-confirmed'
      );
      await db.doc('_communityPersonAccounts/' + personId).update({ uid: 'another-uid' });
      await assert.rejects(() => S.list(db, who, { accountUid: uid }, options), { status: 403 });
      await db.doc('_communityPersonAccounts/' + personId).update({ uid });
      await db.doc('_communityAccountLinks/' + uid).update({ identityAssistancePending: true });
      await assert.rejects(() => S.list(db, who, { accountUid: uid }, options), { status: 403 });
      await assert.rejects(() => S.list(db, who, { accountUid: uid }, { enabled: false }), {
        status: 503
      });
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
