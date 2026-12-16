const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  S = require('./membership-card');
test(
  'five-minute financial membership cards reveal status only and recheck refunds, ownership, suspension, identity and expiry',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-card' }, 'card-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-01-02T01:00:00Z'),
      who = { uid: 'member', email: 'member@example.invalid', passwordAuthenticated: true },
      options = { now, active: true, network: 'synthetic-card' },
      oldFlag = process.env.MWA_MEMBERSHIP_CARD_ENABLED;
    try {
      const record = {
        personId: 'p',
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'admit',
        currentPeriodId: 'period',
        membershipNumber: '0001',
        joinedAt: '2027-01-01T01:00:00Z'
      };
      await db.doc('memberships/m').set(record);
      await db
        .doc('communityPeople/p')
        .set({ profile: { firstName: 'Synthetic', lastName: 'Private Name', email: who.email } });
      await db.doc('_communityPersonAccounts/p').set({ uid: who.uid });
      await db.doc('_communityAccountLinks/' + who.uid).set({
        personId: 'p',
        status: 'active',
        passwordSetupRequired: false,
        verifiedContacts: { email: who.email }
      });
      await db.doc('_membershipDecisions/admit').set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'ordinary-payment-activation',
        membershipId: 'm',
        personId: 'p',
        applicationId: 'application',
        periodId: 'period',
        paymentVerified: true,
        createdAt: record.joinedAt
      });
      await db.doc('membershipPeriods/period').set({
        periodId: 'period',
        membershipId: 'm',
        personId: 'p',
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified',
        feeSnapshot: { currency: 'AUD' },
        allocationIds: []
      });
      await assert.rejects(() => S.issue(db, who, { accountUid: who.uid }, options), {
        status: 409
      });
      await db.doc('_membershipPaymentAllocations/a').set({
        membershipId: 'm',
        personId: 'p',
        applicationId: 'application',
        amountCents: 14000,
        currency: 'AUD',
        method: 'cash',
        referenceId: 'ref',
        verifiedAt: record.joinedAt
      });
      await db.doc('_membershipPaymentReferences/ref').set({
        method: 'cash',
        sourceTotalCents: 14000,
        allocatedCents: 14000,
        receivedDate: '2027-01-01',
        verifiedAt: record.joinedAt
      });
      await db.doc('membershipPeriods/period').update({ allocationIds: ['a'] });
      await assert.rejects(
        () =>
          S.issue(db, { ...who, passwordAuthenticated: false }, { accountUid: who.uid }, options),
        { status: 403 }
      );
      await assert.rejects(() => S.issue(db, who, { accountUid: 'another' }, options), {
        status: 409
      });
      await assert.rejects(
        () => S.issue(db, who, { accountUid: who.uid }, { ...options, active: false }),
        { status: 503 }
      );
      await db.doc('memberships/m').update({ membershipNumber: 1 });
      await assert.rejects(() => S.issue(db, who, { accountUid: who.uid }, options), {
        status: 409
      });
      await db.doc('memberships/m').update({ membershipNumber: '0001' });
      const card = await S.issue(db, who, { accountUid: who.uid }, options);
      assert.equal(card.name, 'Synthetic Private Name');
      assert.equal(card.membershipNumber, '0001');
      assert.match(card.token, /^[a-f0-9]{64}$/);
      const stored = await db
        .collection('_communityRequests')
        .where('kind', '==', 'membership-card')
        .get();
      assert.equal(stored.size, 1);
      assert.equal(JSON.stringify(stored.docs[0].data()).includes(card.token), false);
      assert.equal((await S.verify(db, { token: card.token }, options)).valid, true);
      assert.equal(
        (await S.verify(db, { token: card.token }, { ...options, now: card.expiresAt })).valid,
        false
      );
      assert.equal((await S.verify(db, { token: 'bad' }, options)).valid, false);
      assert.equal((await S.verify(db, { token: 'f'.repeat(64) }, options)).valid, false);
      const fresh = await S.issue(db, who, { accountUid: who.uid }, options);
      assert.equal((await S.verify(db, { token: card.token }, options)).valid, false);
      const result = await S.verify(db, { token: fresh.token }, options);
      assert.equal(result.valid, true);
      assert.deepEqual(Object.keys(result).sort(), ['checkedAt', 'expiresAt', 'valid']);
      assert.doesNotMatch(
        JSON.stringify(result),
        /Private|0001|email|personId|membershipId|amount|token|member@example/
      );
      await db.doc('_membershipPaymentReferences/ref').update({ refunded: true });
      assert.equal((await S.verify(db, { token: fresh.token }, options)).valid, false);
      await db.doc('_membershipPaymentReferences/ref').update({ refunded: false });
      await db.doc('memberships/m').update({ status: 'suspended' });
      assert.equal((await S.verify(db, { token: fresh.token }, options)).valid, false);
      await db.doc('memberships/m').update({ status: 'active' });
      await db.doc('_communityAccountLinks/' + who.uid).update({ identityAssistancePending: true });
      assert.equal((await S.verify(db, { token: fresh.token }, options)).valid, false);
      await db.doc('_communityAccountLinks/' + who.uid).update({
        identityAssistancePending: false,
        verifiedContacts: { email: 'changed@example.invalid' }
      });
      assert.equal((await S.verify(db, { token: fresh.token }, options)).valid, false);
      await assert.rejects(
        () => S.verify(db, { token: fresh.token }, { ...options, active: false }),
        { status: 503 }
      );
      process.env.MWA_MEMBERSHIP_CARD_ENABLED = 'true';
      // Public route still requires Origin + AppCheck but intentionally needs no Auth bearer or directory access.
      const res = {
          code: 200,
          set() {
            return this;
          },
          status(n) {
            this.code = n;
            return this;
          },
          json(v) {
            this.body = v;
            return this;
          }
        },
        req = {
          path: '/api/my-mwa/card/verify',
          method: 'POST',
          body: { token: 'e'.repeat(64) },
          is: () => true,
          ip: '127.0.0.1',
          get: (key) =>
            ({ Origin: 'https://example.invalid', 'X-Firebase-AppCheck': 'local-only' })[key]
        };
      await require('./my-mwa-api').handle(req, res, {
        db,
        getAuth: () => {
          throw Error('Public verification must not query Auth');
        },
        origins: new Set(['https://example.invalid']),
        getAppCheck: () => ({ verifyToken: async () => ({ appId: 'local-only' }) })
      });
      assert.equal(res.code, 200);
      assert.equal(res.body.valid, false);
      assert.deepEqual(Object.keys(res.body).sort(), ['checkedAt', 'valid']);
      assert.equal(
        (await db.collection('_communityRequests').where('kind', '==', 'membership-card').get())
          .size,
        1
      );
    } finally {
      if (oldFlag === undefined) delete process.env.MWA_MEMBERSHIP_CARD_ENABLED;
      else process.env.MWA_MEMBERSHIP_CARD_ENABLED = oldFlag;
      await db.terminate();
      await deleteApp(app);
    }
  }
);
