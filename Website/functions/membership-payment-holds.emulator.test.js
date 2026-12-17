const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const H = require('./membership-payment-holds'),
  B = require('./membership-renewal-billing'),
  E = require('./membership-payment-evidence'),
  Events = require('./membership-payment-events'),
  F = require('./membership-fees-model'),
  Portal = require('./my-mwa-store'),
  R = require('./membership-renewal-payments'),
  RI = require('./membership-reinstatement'),
  RS = require('./membership-reinstatement-stripe'),
  Receipts = require('./membership-receipts'),
  S = require('./membership-stripe'),
  Standing = require('./membership-standing-automation');
const FLAGS = [
  'MWA_MEMBERSHIP_PAYMENT_HOLDS_ENABLED',
  'MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED',
  'MWA_MEMBERSHIP_REINSTATEMENT_ENABLED',
  'MWA_MEMBERSHIP_RECEIPTS_ENABLED'
];
const person = (uid, name) => ({
  uid,
  token: {
    uid,
    name,
    email: uid + '@example.invalid',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
});
const treasurer = person('treasurer', 'Tara Treasurer'),
  president = person('president', 'Pat President'),
  secretary = person('secretary', 'Sam Secretary'),
  superAdmin = person('super', 'Sue Super');
superAdmin.token.email = require('./adminAccess').OWNER_EMAIL;
async function setup(project) {
  FLAGS.forEach((k) => (process.env[k] = 'true'));
  const app = initializeApp({ projectId: project }, project + randomUUID()),
    db = getFirestore(app);
  for (const [actor, office, modules] of [
    [treasurer, 'treasurer', ['membership-finance']],
    [president, 'president', ['membership-admin', 'membership-approval', 'membership-finance']],
    [secretary, 'secretary', ['membership-admin']],
    // Even with an office recorded, the Super Admin account only views.
    [superAdmin, 'president', ['membership-finance', 'membership-admin']]
  ]) {
    await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
    await db
      .doc('adminAllowlist/' + actor.token.email)
      .set({ uid: actor.uid, membershipOffice: office, modules });
  }
  const data = async (path) => (await db.doc(path).get()).data();
  return {
    db,
    data,
    end: async () => {
      FLAGS.forEach((k) => delete process.env[k]);
      await deleteApp(app);
    }
  };
}
/** A paid Stripe page, and a stand-in for Stripe whose answers the test can change. */
function payment(checkout, serial) {
  const total = checkout.totalCents,
    metadata = {
      integration: S.TAG,
      applicationId: checkout.applicationId,
      attemptId: checkout.attemptId,
      feeHash: checkout.feeHash
    },
    session = {
      id: checkout.sessionId,
      livemode: false,
      mode: 'payment',
      metadata,
      client_reference_id: checkout.applicationId,
      currency: 'aud',
      amount_total: total,
      amount_subtotal: total,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: {
        id: 'pi_' + serial,
        livemode: false,
        status: 'succeeded',
        currency: 'aud',
        amount: total,
        amount_received: total,
        metadata,
        latest_charge: {
          id: 'ch_' + serial,
          livemode: false,
          paid: true,
          captured: true,
          currency: 'aud',
          amount: total,
          payment_intent: 'pi_' + serial
        }
      }
    },
    charge = session.payment_intent.latest_charge,
    stripe = {
      disputeRows: [],
      refundRows: [],
      checkout: { sessions: { retrieve: async () => session } },
      disputes: { list: async () => ({ data: stripe.disputeRows, has_more: false }) },
      refunds: { list: async () => ({ data: stripe.refundRows, has_more: false }) }
    };
  return {
    session,
    charge,
    stripe,
    refund(amount) {
      charge.amount_refunded = amount;
      charge.refunded = amount === total;
      stripe.refundRows = [{ id: 're_' + serial, status: 'succeeded', amount }];
    },
    dispute(status, id = 'dp_' + serial) {
      charge.disputed = true;
      stripe.disputeRows = [
        ...stripe.disputeRows.filter((d) => d.id !== id),
        { id, status, amount: total }
      ];
    }
  };
}
const flow = (db, options) => {
  const held = async () => (await H.list(db, president, options)).items,
    one = async () => {
      const items = await held();
      assert.equal(items.length, 1);
      return items[0];
    };
  return {
    held,
    one,
    propose: async (stripe, outcome, actor = treasurer) =>
      H.propose(
        db,
        actor,
        stripe,
        { holdId: (await one()).holdId, outcome, reason: 'Checked with the bank.' },
        options
      ),
    decide: async (stripe, actor = president, decision = 'approve') => {
      const item = await one();
      return H.decide(
        db,
        actor,
        stripe,
        {
          holdId: item.holdId,
          proposalId: item.proposal?.proposalId,
          decision,
          reason: 'Reviewed.'
        },
        options
      );
    }
  };
};
test(
  'a first payment on hold needs two officers, and a returned one goes back to waiting for payment',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { db, data, end } = await setup('demo-mwa-holds-first'),
      now = Date.now(),
      date = F.sydneyDate(now),
      at = new Date(now).toISOString(),
      feeSnapshot = F.quote('ordinary', F.currentYear(now), 'new-member', []),
      options = { mode: 'test', allowTestActivation: true, now },
      { held, one, propose, decide } = flow(db, options);
    try {
      const meeting = {
          status: 'completed',
          method: 'in-person',
          attested: true,
          meetingDate: date,
          notes: 'Known to the Secretary.',
          recordedBy: 'secretary',
          recordedAt: at,
          revision: 1
        },
        referrals = [1, 2].map((n) => ({
          slot: n,
          referrerMembershipId: 'ref-' + n,
          referrerPersonId: 'refperson-' + n,
          referrerNameSnapshot: 'Referee ' + n,
          referrerCategorySnapshot: 'ordinary',
          verificationStatus: 'verified',
          eligibilityAttested: true,
          verificationNotes: 'Checked.',
          verifiedBy: 'secretary',
          verifiedAt: at,
          meetingRevision: 1
        })),
        profile = { firstName: 'Amina', lastName: 'Synthetic', mobile: '0491570156' },
        who = { uid: 'uid-one', email: 'one@example.invalid', passwordAuthenticated: true };
      await db.doc('membershipApplications/app-one').set({
        category: 'ordinary',
        state: 'approved_pending_payment',
        revision: 5,
        applicantPersonId: 'person-one',
        applicantUid: who.uid,
        membershipId: 'member-one',
        feeSnapshot,
        secretaryMeeting: meeting,
        referrals,
        profileSnapshot: profile
      });
      await db.doc('communityPeople/person-one').set({ profile });
      await db.doc('memberships/member-one').set({
        personId: 'person-one',
        membershipNumber: '000-one',
        membershipId: 'member-one',
        category: 'ordinary',
        status: 'approved_pending_payment',
        applicationId: 'app-one',
        admissionDecisionId: 'ec-one',
        feeSnapshot
      });
      await db.doc('_membershipDecisions/ec-one').set({
        state: 'approved_pending_payment',
        category: 'ordinary',
        admissionType: 'ordinary-ec-approval',
        personId: 'person-one',
        membershipId: 'member-one',
        applicationId: 'app-one',
        feeSnapshot,
        createdAt: at,
        secretaryMeeting: Object.fromEntries(
          ['method', 'meetingDate', 'recordedBy', 'recordedAt', 'revision'].map((k) => [
            k,
            meeting[k]
          ])
        ),
        referees: referrals.map((r) => ({
          membershipId: r.referrerMembershipId,
          personId: r.referrerPersonId,
          category: r.referrerCategorySnapshot,
          name: r.referrerNameSnapshot,
          verifiedBy: r.verifiedBy,
          verifiedAt: r.verifiedAt
        }))
      });
      await db.doc('_communityAccountLinks/uid-one').set({
        status: 'active',
        personId: 'person-one',
        uid: who.uid,
        verifiedContacts: { email: who.email }
      });
      await db.doc('_communityPersonAccounts/person-one').set({ uid: who.uid });
      await db.doc('_communityMembershipIndex/person-one').set({ membershipId: 'member-one' });
      await db.doc('_membershipNumbers/' + E.hash('000-one')).set({ membershipId: 'member-one' });
      await db
        .doc('_membershipApplicantIndex/person-one')
        .set({ applicationId: 'app-one', state: 'approved_pending_payment' });
      const page = async (serial) => {
          const checkout = {
            applicationId: 'app-one',
            uid: who.uid,
            attemptId: 'attempt-' + serial,
            feeHash: E.hash(feeSnapshot),
            totalCents: 14000,
            sessionId: 'cs_' + serial,
            status: 'open',
            mode: 'test'
          };
          await db.doc('_membershipStripeCheckouts/app-one').set(checkout);
          return payment(checkout, serial);
        },
        saved = () => data('_membershipStripeCheckouts/app-one'),
        fulfill = async (p) => S.fulfill(db, 'app-one', p.session, await saved(), options);
      const before = await data('memberships/member-one');
      // Not counted: an open dispute before activation.
      const p = await page('first');
      p.dispute('needs_response');
      assert.equal((await fulfill(p)).status, 'payment-review-required');
      assert.equal((await one()).counted, false);
      await assert.rejects(propose(p.stripe, 'accept'), /not finished the dispute/);
      await assert.rejects(propose(p.stripe, 'returned'), { status: 409 });
      p.dispute('won');
      for (const actor of [president, secretary, superAdmin])
        await assert.rejects(propose(p.stripe, 'accept', actor), { status: 403 });
      await assert.rejects(decide(p.stripe), /proposal changed/);
      await propose(p.stripe, 'accept');
      for (const actor of [treasurer, superAdmin])
        await assert.rejects(decide(p.stripe, actor), { status: 403 });
      const viewer = await H.list(db, superAdmin, options);
      assert.deepEqual([viewer.canPropose, viewer.canDecide], [false, false]);
      assert.equal(viewer.items[0].proposal.name, 'Tara Treasurer');
      // Refusing keeps it on hold, with the reason shown.
      assert.equal((await decide(p.stripe, secretary, 'refuse')).refused, true);
      assert.match((await one()).latestNote.text, /Not approved: Reviewed/);
      assert.equal((await one()).proposal, null);
      await H.addNote(
        db,
        treasurer,
        { holdId: (await one()).holdId, reason: 'Waiting for the bank letter.' },
        options
      );
      assert.equal((await one()).latestNote.text, 'Waiting for the bank letter.');
      // The Treasurer keeps their access but changes office: still two different people, yet no.
      await propose(p.stripe, 'accept');
      const entry = db.doc('adminAllowlist/' + treasurer.token.email);
      await entry.update({ membershipOffice: 'president' });
      await assert.rejects(decide(p.stripe, treasurer), /your own proposal/);
      await entry.update({ membershipOffice: '' });
      await assert.rejects(decide(p.stripe), /no longer Treasurer/);
      await entry.update({ membershipOffice: 'treasurer' });
      // Stripe changed between the two steps.
      p.dispute('needs_response', 'dp_second');
      await assert.rejects(decide(p.stripe), /Stripe’s record changed/);
      p.stripe.disputeRows = p.stripe.disputeRows.filter((d) => d.id !== 'dp_second');
      // Officers can never force it: the member's record must also match.
      await db.doc('membershipApplications/app-one').update({ referrals: [] });
      const stuck = await decide(p.stripe);
      assert.equal(stuck.stillHeld, true);
      assert.ok(stuck.reason.length > 10);
      assert.equal((await data('memberships/member-one')).status, 'approved_pending_payment');
      assert.ok((await one()).detail);
      await db.doc('membershipApplications/app-one').update({ referrals });
      await propose(p.stripe, 'accept');
      assert.equal((await decide(p.stripe)).stillHeld, undefined);
      assert.equal((await held()).length, 0);
      assert.equal((await data('memberships/member-one')).status, 'active');
      assert.equal((await Portal.session(db, who)).kind, 'member');
      const referenceId = E.hash(['stripe', 'test', 'pi_first']),
        allocationId = E.hash([referenceId, 'app-one']),
        source = await data('_membershipPaymentReferences/' + referenceId);
      // The dispute MWA won does not bring the hold back; a new one does.
      const event = async (id, objectId, type = 'charge.dispute.closed') => {
        const ref = db.doc('_membershipStripeEvents/' + id);
        await ref.set({ type, objectId, livemode: false, status: 'pending' });
        await Events.processEvent(
          db,
          {
            ...p.stripe,
            checkout: {
              sessions: {
                ...p.stripe.checkout.sessions,
                list: async () => ({ data: [p.session], has_more: false })
              }
            },
            disputes: { ...p.stripe.disputes, retrieve: async () => ({ charge: p.charge }) },
            charges: { retrieve: async () => p.charge },
            paymentIntents: { retrieve: async () => p.session.payment_intent }
          },
          ref,
          options
        );
      };
      await fulfill(p);
      await event('evt_old', 'dp_first');
      assert.equal((await held()).length, 0);
      p.dispute('needs_response', 'dp_new');
      await event('evt_new', 'dp_new', 'charge.dispute.created');
      assert.equal((await one()).counted, true);
      // Won again: accepting a counted payment only lifts the hold.
      p.dispute('won', 'dp_new');
      await propose(p.stripe, 'accept');
      await decide(p.stripe, secretary);
      assert.equal((await Portal.session(db, who)).financialStatus, 'paid-current-period');
      // Part of the money back is not enough.
      p.refund(4000);
      await fulfill(p);
      await assert.rejects(propose(p.stripe, 'returned'), /all of the money/);
      await assert.rejects(propose(p.stripe, 'accept'), /Only part/);
      p.refund(14000);
      await propose(p.stripe, 'returned');
      const receiptId = (await db.collection('_membershipReceipts').get()).docs[0].id;
      assert.deepEqual(await decide(p.stripe), {
        holdId: H.holdId('app-one', 'cs_first'),
        outcome: 'returned',
        counted: true
      });
      const after = await data('memberships/member-one');
      assert.equal(after.status, 'approved_pending_payment');
      assert.equal(after.admissionDecisionId, 'ec-one');
      assert.equal(after.membershipNumber, before.membershipNumber);
      assert.equal(after.joinedAt, undefined);
      assert.equal((await db.collection('membershipPeriods').get()).size, 0);
      assert.equal((await data('_membershipReferrerSearch/member-one')) || null, null);
      const index = await data('_membershipApplicantIndex/person-one');
      assert.equal(index.paymentDue.totalCents, 14000);
      assert.notEqual((await Portal.session(db, who)).canReadMemberDetails, true);
      // The original payment is kept and marked; its receipt can no longer be given out.
      const kept = await data('_membershipPaymentReferences/' + referenceId);
      assert.equal(kept.reference, source.reference);
      assert.equal(kept.refunded, true);
      assert.ok((await data('_membershipPaymentAllocations/' + allocationId)).reversedAt);
      assert.ok((await data('_membershipReceipts/' + receiptId)).voidedAt);
      const sent = [];
      await Receipts.deliver(db, receiptId, { now, send: async (_, m) => sent.push(m) });
      assert.equal(sent.length, 0);
      // A late Stripe message about the returned payment changes nothing.
      await fulfill(p);
      assert.equal((await held()).length, 0);
      // The Secretary is reminded to phone; nobody is emailed.
      const reminder = (await H.list(db, secretary, options)).returned;
      assert.equal(reminder.length, 1);
      assert.equal(reminder[0].mobile, '0491570156');
      await assert.rejects(H.phoned(db, superAdmin, { holdId: reminder[0].holdId }, options), {
        status: 403
      });
      await H.phoned(db, secretary, { holdId: reminder[0].holdId }, options);
      assert.equal((await H.list(db, secretary, options)).returned.length, 0);
      const history = await db
        .collection('_membershipPaymentHolds/' + reminder[0].holdId + '/history')
        .get();
      const reversal = history.docs.map((d) => d.data()).find((d) => d.reversal);
      assert.equal(reversal.by.name, 'Pat President');
      assert.equal(reversal.proposal.by.name, 'Tara Treasurer');
      assert.equal(Object.keys(reversal.reversal.periods).length, 1);
      // And the same approval can be paid again.
      const again = await page('again');
      assert.equal((await fulfill(again)).activated, true);
      assert.equal((await Portal.session(db, who)).financialStatus, 'paid-current-period');
      assert.equal((await data('memberships/member-one')).membershipNumber, '000-one');
      process.env.MWA_MEMBERSHIP_PAYMENT_HOLDS_ENABLED = 'false';
      await assert.rejects(H.list(db, treasurer, options), { status: 503 });
    } finally {
      await end();
    }
  }
);
test(
  'a returned renewal is unpaid again and the membership never ends by itself',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { db, data, end } = await setup('demo-mwa-holds-renewal'),
      april = Date.parse('2027-04-01T01:00:00Z'),
      july = Date.parse('2027-07-02T01:00:00Z'),
      august = Date.parse('2027-08-20T01:00:00Z'),
      october = Date.parse('2027-10-05T01:00:00Z');
    async function seed(name) {
      const membershipId = 'm-' + name,
        personId = 'p-' + name,
        uid = 'u-' + name,
        priorId = E.hash([membershipId, 2026]),
        member = {
          membershipId,
          personId,
          membershipNumber: '000-' + name,
          category: 'ordinary',
          status: 'active',
          admissionDecisionId: 'admission-' + name,
          currentPeriodId: priorId,
          joinedAt: '2026-07-01T02:00:00Z'
        };
      await db.doc('memberships/' + membershipId).set(member);
      await db.doc('membershipPeriods/' + priorId).set({
        periodId: priorId,
        membershipId,
        personId,
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        feeSnapshot: F.quote('ordinary', 2026, 'new-member'),
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified'
      });
      await db.doc('_membershipDecisions/' + member.admissionDecisionId).set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'ordinary-payment-activation',
        membershipId,
        personId,
        paymentVerified: true,
        periodId: priorId,
        createdAt: member.joinedAt
      });
      await db
        .doc('communityPeople/' + personId)
        .set({ personId, profile: { firstName: 'Synthetic', lastName: name } });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId });
      await db.doc('_membershipNumbers/' + E.hash(member.membershipNumber)).set({ membershipId });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid });
      await db.doc('_communityAccountLinks/' + uid).set({
        uid,
        personId,
        status: 'active',
        verifiedContacts: { email: uid + '@example.invalid' }
      });
      const preview = await B.preview(db, treasurer, { membershipId }, { now: april }),
        bill = await B.issue(
          db,
          treasurer,
          {
            membershipId,
            proposalHash: preview.proposalHash,
            reviewed: true,
            notes: 'Verified annual renewal.',
            requestId: randomUUID()
          },
          { now: april, enabled: true }
        );
      return { membershipId, uid, member, periodId: bill.periodId };
    }
    const options = (now) => ({ mode: 'test', allowTestActivation: true, now }),
      pay = async (c, serial, now) => {
        const key = R.key(c.periodId),
          checkout = {
            target: 'renewal',
            applicationId: key,
            periodId: c.periodId,
            uid: c.uid,
            attemptId: 'attempt-' + serial,
            feeHash: E.hash((await data('membershipPeriods/' + c.periodId)).feeSnapshot),
            totalCents: 14000,
            annualFeeCents: 14000,
            joiningFeeCents: 0,
            periodLabel: '2027-2028',
            sessionId: 'cs_' + serial,
            status: 'open',
            mode: 'test',
            createdAt: new Date(now).toISOString()
          };
        await db.doc('_membershipStripeCheckouts/' + key).set(checkout);
        const p = payment(checkout, serial);
        p.fulfill = async (when) =>
          S.fulfill(
            db,
            key,
            p.session,
            await data('_membershipStripeCheckouts/' + key),
            options(when)
          );
        assert.equal((await p.fulfill(now)).paymentVerified, true);
        return p;
      },
      giveBack = async (p, now) => {
        const { propose, decide } = flow(db, options(now));
        p.refund(14000);
        assert.equal((await p.fulfill(now)).status, 'payment-review-required');
        await propose(p.stripe, 'returned');
        return decide(p.stripe, secretary);
      };
    try {
      const c = await seed('one'),
        paths = ['memberships/' + c.membershipId, 'membershipPeriods/' + c.periodId],
        [member, period] = paths;
      const unpaid = await data(period);
      // Paid ahead, then returned before the year starts: still a member, fee unpaid.
      const first = await pay(c, 'ahead', april);
      await giveBack(first, april);
      assert.deepEqual(await data(member), c.member);
      const back = await data(period);
      assert.equal(back.verifiedPaidCents, 0);
      assert.equal(back.paymentStatus, unpaid.paymentStatus);
      assert.equal(back.financialReviewRequired, undefined);
      // Paid again and started; returned in August: suspended from that day.
      const second = await pay(c, 'second', april);
      assert.equal((await second.fulfill(july)).activated, true);
      assert.equal((await data(member)).currentPeriodId, c.periodId);
      // A late message about the first payment must not mark the second.
      await S.fulfill(
        db,
        R.key(c.periodId),
        first.session,
        await data('_membershipStripeCheckouts/' + R.key(c.periodId)),
        options(july)
      );
      assert.equal((await data(period)).financialReviewRequired, undefined);
      await giveBack(second, august);
      const suspended = await data(member);
      assert.equal(suspended.status, 'suspended');
      assert.equal(suspended.currentPeriodId, c.member.currentPeriodId);
      assert.equal(suspended.joinedAt, c.member.joinedAt);
      const suspension = await data('_membershipDecisions/' + suspended.suspensionDecisionId);
      assert.equal(suspension.effectiveDate, '2027-08-20');
      assert.equal(suspension.returnedPayment, true);
      // After 1 October it is still only suspended, and can still be paid.
      const standing = async () =>
        db
          .doc('_membershipPaymentState/standing-automation')
          .delete()
          .then(() => Standing.run(db, { enabled: true, now: october }));
      await standing();
      assert.equal((await data(member)).status, 'suspended');
      const waiting = (await H.list(db, secretary, options(october))).returned.find(
        (r) => r.canEnd
      );
      assert.ok(waiting);
      const third = await pay(c, 'third', october);
      const restored = await data(member);
      assert.equal(restored.status, 'active');
      assert.equal(restored.currentPeriodId, c.periodId);
      assert.equal(
        (await data('_membershipDecisions/' + restored.admissionDecisionId))
          .liftedSuspensionDecisionId,
        suspended.suspensionDecisionId
      );
      assert.equal(
        (await H.list(db, secretary, options(october))).returned.some((r) => r.canEnd),
        false
      );
      // Returned once more: only an officer's decision lets the membership end.
      await giveBack(third, october);
      const end = (await H.list(db, president, options(october))).returned.find((r) => r.canEnd),
        body = { holdId: end.holdId, reason: 'Phoned twice; they do not wish to pay.' };
      await assert.rejects(H.allowEnd(db, treasurer, body, options(october)), { status: 403 });
      await H.allowEnd(db, president, body, options(october));
      await standing();
      assert.equal((await data(member)).status, 'ceased');
      // A bill for a later year was built on this one, so undoing it here is refused.
      const d = await seed('later'),
        paid = await pay(d, 'later', april);
      await db.doc('membershipPeriods/next').set({
        membershipId: d.membershipId,
        startDate: '2028-07-01',
        endDate: '2029-06-30'
      });
      paid.refund(14000);
      await paid.fulfill(april);
      await assert.rejects(
        flow(db, options(april)).propose(paid.stripe, 'returned'),
        /Something recorded later/
      );
    } finally {
      await end();
    }
  }
);
test(
  'a returned payment for a membership return can be paid again before or after approval',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { db, data, end } = await setup('demo-mwa-holds-return'),
      now = Date.now(),
      year = F.currentYear(now),
      oldYear = year - 2,
      options = { mode: 'test', allowTestActivation: true, now },
      { one, propose, decide } = flow(db, options);
    try {
      const who = { uid: 'uid-r', email: 'r@example.invalid', passwordAuthenticated: true },
        periodId = E.hash(['member-r', oldYear]),
        feeSnapshot = {
          currency: 'AUD',
          category: 'ordinary',
          purpose: 'renewal',
          annualFeeCents: 12000,
          joiningFeeCents: 0,
          totalCents: 12000,
          period: {
            startYear: oldYear,
            label: oldYear + '-' + (oldYear + 1),
            startDate: oldYear + '-07-01',
            endDate: oldYear + 1 + '-06-30'
          },
          feeVersionId: 'reviewed-historical-fee'
        },
        ids = { membershipId: 'member-r', personId: 'person-r', category: 'ordinary' };
      await db
        .doc('communityPeople/person-r')
        .set({ profile: { firstName: 'Rida', lastName: 'Synthetic' } });
      await db.doc('_communityAccountLinks/uid-r').set({
        uid: who.uid,
        personId: 'person-r',
        status: 'active',
        verifiedContacts: { email: who.email }
      });
      await db.doc('_communityPersonAccounts/person-r').set({ uid: who.uid });
      await db.doc('memberships/member-r').set({
        personId: 'person-r',
        membershipNumber: '000-r',
        category: 'ordinary',
        status: 'ceased',
        admissionDecisionId: 'cease-r',
        joinedAt: '2020-01-01T00:00:00Z'
      });
      await db
        .doc('_membershipDecisions/admit-r')
        .set({ ...ids, state: 'approved', createdAt: '2020-01-01T00:00:00Z' });
      await db.doc('_membershipDecisions/cease-r').set({
        ...ids,
        state: 'ceased',
        reason: 'annual-fee-nonpayment',
        effectiveDate: oldYear + '-10-01',
        overduePeriodId: periodId,
        previousAdmissionDecisionId: 'admit-r'
      });
      await db.doc('_communityMembershipIndex/person-r').set({ membershipId: 'member-r' });
      await db.doc('_membershipNumbers/' + E.hash('000-r')).set({ membershipId: 'member-r' });
      await db
        .doc('_membershipDecisions/bill-r')
        .set({ ...ids, state: 'fee-issued', periodId, feeSnapshot });
      await db.doc('membershipPeriods/' + periodId).set({
        ...ids,
        startDate: feeSnapshot.period.startDate,
        endDate: feeSnapshot.period.endDate,
        feeSnapshot,
        expectedCents: 12000,
        verifiedPaidCents: 0,
        paymentStatus: 'awaiting-payment',
        billingDecisionId: 'bill-r',
        allocationIds: []
      });
      const periodBefore = await data('membershipPeriods/' + periodId);
      const { requestId } = await RI.submit(
          db,
          who,
          { explanation: 'I was away and ask to return after clearing my dues.' },
          { enabled: true, now }
        ),
        preview = await RI.preview(db, president, { requestId, revision: 1 }, { now });
      await RI.issue(
        db,
        president,
        {
          requestId,
          revision: 1,
          proposalHash: preview.proposalHash,
          reviewed: true,
          notes: 'Verified recorded dues.',
          operationId: randomUUID()
        },
        { enabled: true, now }
      );
      const key = RI.target(requestId),
        request = 'membershipReinstatements/' + requestId;
      let current, serial;
      const sdk = {
          checkout: {
            sessions: {
              create: async (v) => {
                const total = v.line_items.reduce((n, p) => n + p.price_data.unit_amount, 0);
                current = payment(
                  { ...v.metadata, sessionId: 'cs_' + serial, totalCents: total },
                  serial
                );
                current.session.metadata = current.session.payment_intent.metadata = v.metadata;
                return current.session;
              },
              retrieve: async () => current.session
            }
          }
        },
        pay = async (name) => {
          serial = name;
          const result = await RS.checkout(db, who, sdk, { ...options, enabled: true });
          assert.equal(result.paymentVerified, true);
          return { p: current, result };
        },
        giveBack = async (p) => {
          p.refund(26000);
          await S.fulfill(
            db,
            key,
            p.session,
            await data('_membershipStripeCheckouts/' + key),
            options
          );
          const item = await one();
          assert.equal(item.target, 'return');
          assert.equal(item.amountCents, 26000);
          assert.equal(item.counted, true);
          await propose(p.stripe, 'returned');
          await decide(p.stripe);
        };
      // Before approval: back to waiting for payment, dues exactly as they were.
      await giveBack((await pay('r-one')).p);
      assert.equal((await data(request)).state, 'awaiting_payment');
      assert.equal((await data('memberships/member-r')).status, 'ceased');
      assert.deepEqual(await data('membershipPeriods/' + periodId), periodBefore);
      assert.equal((await db.collection('membershipPeriods').get()).size, 1);
      // Paid again and approved, then returned: suspended until paid.
      const second = await pay('r-two');
      assert.equal(second.result.activated, false);
      await RI.approve(
        db,
        president,
        {
          requestId,
          revision: (await data(request)).revision,
          approved: true,
          notes: 'Explanation and paid dues reviewed.'
        },
        { enabled: true, now }
      );
      const active = await data('memberships/member-r');
      assert.equal(active.status, 'active');
      await giveBack(second.p);
      const suspended = await data('memberships/member-r');
      assert.equal(suspended.status, 'suspended');
      assert.equal(suspended.membershipNumber, '000-r');
      const own = await Portal.session(db, who);
      assert.equal(own.canReadMemberDetails, false);
      assert.equal(own.action, 'reinstate');
      assert.equal(own.reinstatement.state, 'awaiting_payment');
      assert.equal(own.reinstatement.dues.totalCents, 26000);
      // Paying again lifts it without a second approval.
      const third = await pay('r-three');
      assert.equal(third.result.activated, true);
      const restored = await data('memberships/member-r');
      assert.equal(restored.status, 'active');
      assert.equal(restored.returnedPaymentRequestId, undefined);
      assert.equal((await Portal.session(db, who)).financialStatus, 'paid-current-period');
      assert.equal((await data(request)).state, 'reinstated');
    } finally {
      await end();
    }
  }
);
