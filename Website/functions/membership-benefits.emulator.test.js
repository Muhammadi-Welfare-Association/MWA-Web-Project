const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  B = require('./membership-benefits');
test(
  'approved benefits are immutable, retry safe, finance protected and never inferred from unverified paid flags',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-benefits' }, 'benefits-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-01-02T01:00:00Z'),
      actor = {
        uid: 'treasurer',
        token: {
          uid: 'treasurer',
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      who = { uid: 'member', email: 'member@example.invalid', passwordAuthenticated: true };
    try {
      await db.doc('users/treasurer').set({ role: 'admin', email: actor.token.email });
      const grant = db.doc('adminAllowlist/' + actor.token.email);
      await grant.set({
        uid: actor.uid,
        membershipOffice: 'treasurer',
        modules: ['membership-finance']
      });
      const base = {
          id: 'b',
          title: 'Approved access',
          description: 'PRIVATE MEMBER BENEFIT',
          module: 'documents',
          eligibility: 'paid-current',
          categories: ['ordinary'],
          effectiveFrom: '2027-01-01',
          effectiveUntil: null,
          displayOrder: 0,
          enabled: true,
          promotion: false,
          url: '/member-documents',
          discountRule: { kind: 'none', value: 0 }
        },
        input = {
          operationId: 'save1',
          revision: 0,
          approved: true,
          approvalReference: 'PRIVATE EC REF',
          items: [base, { ...base, id: 'admitted', eligibility: 'admitted' }]
        };
      await assert.rejects(B.save(db, actor, input, { now, enabled: false }), { status: 503 });
      await B.save(db, actor, input, { now, enabled: true });
      assert.equal((await B.save(db, actor, input, { now, enabled: true })).replayed, true);
      await assert.rejects(
        B.save(db, actor, { ...input, approvalReference: 'different' }, { now, enabled: true }),
        { status: 409 }
      );
      await assert.rejects(
        B.save(db, actor, { ...input, operationId: 'stale' }, { now, enabled: true }),
        { status: 409 }
      );
      const record = {
        id: 'm',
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
        .set({ profile: { firstName: 'Synthetic', lastName: 'Member' } });
      await db.doc('_communityPersonAccounts/p').set({ uid: 'member' });
      await db
        .doc('_communityAccountLinks/member')
        .set({ personId: 'p', status: 'active', verifiedContacts: { email: who.email } });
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
      let result = await B.own(db, record, { who, now, enabled: true });
      assert.deepEqual(
        result.map((v) => v.id),
        ['admitted']
      );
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
        receivedDate: '2027-01-01'
      });
      await db.doc('membershipPeriods/period').update({ allocationIds: ['a'] });
      result = await B.own(db, record, { who, now, enabled: true });
      assert.deepEqual(result.map((v) => v.id).sort(), ['admitted', 'b']);
      assert.doesNotMatch(
        JSON.stringify(result),
        /discountRule|approvalReference|PRIVATE EC REF|allocation/
      );
      await db.doc('_membershipPaymentReferences/ref').update({ refunded: true });
      assert.deepEqual(
        (await B.own(db, record, { who, now, enabled: true })).map((v) => v.id),
        ['admitted']
      );
      await assert.rejects(
        B.own(db, record, { who: { ...who, uid: 'other' }, now, enabled: true }),
        { status: 403 }
      );
      await db.doc('_communityAccountLinks/member').update({ identityAssistancePending: true });
      await assert.rejects(B.own(db, record, { who, now, enabled: true }), { status: 403 });
      assert.deepEqual(await B.own(db, record, { who, now, enabled: false }), []);
      await grant.update({ modules: ['membership-admin'] });
      await assert.rejects(B.list(db, actor), { status: 403 });
      await assert.rejects(B.save(db, actor, input, { now, enabled: true }), { status: 403 });
      await grant.update({ modules: ['membership-finance'], membershipOffice: null });
      await assert.rejects(B.list(db, actor), { status: 403 });
    } finally {
      await deleteApp(app);
    }
  }
);
