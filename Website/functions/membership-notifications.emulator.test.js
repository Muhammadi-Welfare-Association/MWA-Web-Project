const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  N = require('./membership-notifications'),
  Fees = require('./membership-fees-model'),
  E = require('./membership-payment-evidence');
test(
  'renewal reminder queue is private, duplicate-safe and stops for verified payment even after queueing',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-membership-notifications' },
        'reminder-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-04-01T01:00:00Z'),
      fee = Fees.quote('ordinary', 2027, 'renewal'),
      pid = E.hash(['member', 2027]),
      member = {
        membershipId: 'member',
        personId: 'person',
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'admission',
        membershipNumber: '0007'
      },
      period = {
        periodId: pid,
        membershipId: 'member',
        personId: 'person',
        feeSnapshot: fee,
        startDate: fee.period.startDate,
        endDate: fee.period.endDate,
        expectedCents: 14000,
        verifiedPaidCents: 0,
        paymentStatus: 'unpaid',
        billingDecisionId: 'billing'
      },
      user = {
        uid: 'uid',
        email: 'verified@example.invalid',
        emailVerified: true,
        disabled: false
      };
    let sends = 0;
    try {
      await db.doc('memberships/member').set(member);
      await db.doc('membershipPeriods/' + pid).set(period);
      await db.doc('_membershipDecisions/admission').set({
        state: 'approved',
        category: 'ordinary',
        membershipId: 'member',
        personId: 'person'
      });
      await db.doc('_membershipDecisions/billing').set({
        state: 'fee-issued',
        category: 'ordinary',
        membershipId: 'member',
        personId: 'person',
        periodId: pid,
        feeSnapshot: fee
      });
      await db
        .doc('communityPeople/person')
        .set({ personId: 'person', profile: { firstName: 'Synthetic', lastName: 'Member' } });
      await db.doc('_communityPersonAccounts/person').set({ uid: 'uid' });
      await db
        .doc('_communityAccountLinks/uid')
        .set({ status: 'active', personId: 'person', verifiedContacts: { email: user.email } });
      assert.equal((await N.prepare(db, { enabled: false, now })).disabled, true);
      const prepared = await N.prepare(db, { enabled: true, now });
      assert.equal(prepared.queued, 1);
      assert.equal((await N.prepare(db, { enabled: true, now })).queued, 0);
      const job = (await db.collection('_membershipNotificationOutbox').get()).docs[0];
      assert.equal(JSON.stringify(job.data()).includes(user.email), false);
      const result = await N.deliver(db, job.id, {
        enabled: true,
        now,
        lookupUser: async () => {
          await db
            .doc('membershipPeriods/' + pid)
            .update({ verifiedPaidCents: 14000, paymentStatus: 'verified' });
          return user;
        },
        send: async () => {
          sends++;
          return { gmailId: 'test' };
        }
      });
      assert.equal(result.suppressed, true);
      assert.equal(result.reason, 'paid');
      assert.equal(sends, 0);
      assert.equal((await job.ref.get()).data().state, 'suppressed');
      assert.equal((await N.prepare(db, { enabled: true, now })).queued, 0);
      await db.doc('membershipPeriods/' + pid).set(period);
      const next = Date.parse('2027-05-01T01:00:00Z');
      assert.equal((await N.prepare(db, { enabled: true, now: next })).queued, 1);
      const jobs = await db
        .collection('_membershipNotificationOutbox')
        .where('state', '==', 'pending')
        .get();
      const second = jobs.docs[0];
      const sent = await N.deliver(db, second.id, {
        enabled: true,
        now: next,
        lookupUser: async () => user,
        send: async (_, notice) => {
          sends++;
          assert.equal(notice.to, user.email);
          assert.equal(notice.service, 'membership');
          assert.match(notice.body, /140\.00/);
          return { gmailId: 'synthetic-mail' };
        }
      });
      assert.equal(sent.sent, true);
      await N.deliver(db, second.id, {
        enabled: true,
        now: next,
        lookupUser: async () => user,
        send: async () => {
          throw Error('must not resend');
        }
      });
      assert.equal(sends, 1);
      assert.equal((await db.collection('_membershipPaymentAllocations').get()).size, 0);
      assert.deepEqual((await db.doc('memberships/member').get()).data(), member);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
