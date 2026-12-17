const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const R = require('./membership-receipts'),
  S = require('./my-mwa-store');
async function person(db, uid, mobile) {
  const who = { uid, email: uid + '@example.invalid', mobile, passwordAuthenticated: true };
  await S.activate(db, who, {
    privacyAccepted: true,
    profile: {
      firstName: 'Synthetic',
      lastName: uid,
      email: who.email,
      mobile,
      suburb: 'Kemps Creek'
    }
  });
  return { who, personId: (await S.session(db, who)).personId };
}
const receipt = (personId, membershipId, extra = {}) => ({
  kind: 'renewal',
  personId,
  membershipId,
  allocationIds: [],
  period: { startDate: '2026-07-01', endDate: '2027-06-30' },
  amountCents: 12000,
  items: [{ label: 'Annual membership fee', cents: 12000 }],
  fullyPaid: true,
  paidOn: '2026-08-01',
  payer: null,
  test: false,
  copies: { member: { state: 'sent' } },
  ...extra
});
test(
  'members list and download only their own membership receipts',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-own-receipts' }, randomUUID()),
      db = getFirestore(app),
      on = { enabled: true };
    try {
      const me = await person(db, 'member', '+61491570160'),
        other = await person(db, 'other', '+61491570161');
      await db.doc('memberships/m-me').set({ personId: me.personId, membershipNumber: 'SYN-0101' });
      await db
        .doc('memberships/m-other')
        .set({ personId: other.personId, membershipNumber: 'SYN-0102' });
      await db
        .doc('_membershipReceipts/r1')
        .set(receipt(me.personId, 'm-me', { number: 'MWA-M-2026-000001' }));
      await db.doc('_membershipReceipts/r2').set(
        receipt(me.personId, 'm-me', {
          number: 'MWA-M-2027-000002',
          paidOn: '2027-07-02',
          payer: { name: 'Synthetic member', email: 'member@example.invalid' },
          cardLast4: '4242'
        })
      );
      await db
        .doc('_membershipReceipts/r3')
        .set(receipt(me.personId, 'm-me', { number: 'MWA-M-2026-000003', voidedAt: '2026-09-01' }));
      // Not issued yet, a test receipt for a real member, and someone else's receipt.
      await db.doc('_membershipReceipts/r4').set(receipt(me.personId, 'm-me'));
      await db
        .doc('_membershipReceipts/r5')
        .set(receipt(me.personId, 'm-me', { number: 'MWA-TEST-2026-000001', test: true }));
      await db
        .doc('_membershipReceipts/r6')
        .set(receipt(other.personId, 'm-other', { number: 'MWA-M-2026-000006' }));

      await assert.rejects(R.own(db, me.who, { enabled: false }), { status: 503 });
      const { items, accountUid } = await R.own(db, me.who, on);
      assert.equal(accountUid, me.who.uid);
      assert.deepEqual(
        items.map((r) => [r.receiptId, r.valid]),
        [
          ['r2', true],
          ['r3', false],
          ['r1', true]
        ]
      );
      const own = await R.ownPdf(db, me.who, { receiptId: 'r2' }, on);
      assert.equal(own.filename, 'MWA-receipt-MWA-M-2027-000002.pdf');
      assert.equal(Buffer.from(own.pdf, 'base64').subarray(0, 5).toString(), '%PDF-');
      for (const [who, id, status] of [
        [me.who, 'r3', 409],
        [me.who, 'r4', 404],
        [me.who, 'r5', 404],
        [me.who, 'r6', 404],
        [other.who, 'r1', 404],
        [me.who, '../r1', 400]
      ])
        await assert.rejects(R.ownPdf(db, who, { receiptId: id }, on), { status });
      // A test member sees test receipts.
      await db.doc('memberships/m-me').update({ syntheticTestActivation: true });
      assert.ok((await R.own(db, me.who, on)).items.some((r) => r.receiptId === 'r5'));
      const audit = await db
        .collection('auditLog')
        .where('action', '==', 'membership.own_receipt_downloaded')
        .get();
      assert.equal(audit.size, 1);
    } finally {
      await deleteApp(app);
    }
  }
);
