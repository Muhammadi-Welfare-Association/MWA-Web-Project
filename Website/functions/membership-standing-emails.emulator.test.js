const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence'),
  M = require('./community-identity'),
  Standing = require('./membership-standing-automation'),
  Emails = require('./membership-standing-emails'),
  FollowUp = require('./membership-fee-follow-up'),
  Bounces = require('./membership-mail-bounces');
const ON = {
  MWA_MEMBERSHIP_STANDING_EMAILS_ENABLED: 'true',
  MWA_MEMBERSHIP_FEE_FOLLOW_UP_ENABLED: 'true',
  MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED: 'true',
  MWA_MEMBERSHIP_DAILY_FEES_ENABLED: 'true',
  MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED: undefined
};
test(
  'a suspension and an ending are each emailed once; anyone who cannot be emailed is phoned',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const saved = Object.fromEntries(Object.keys(ON).map((k) => [k, process.env[k]])),
      set = (values) => {
        for (const [k, v] of Object.entries(values))
          v === undefined ? delete process.env[k] : (process.env[k] = v);
      },
      app = initializeApp({ projectId: 'demo-mwa-standing-emails' }, 'standing-' + randomUUID()),
      db = getFirestore(app),
      data = async (path) => (await db.doc(path).get()).data(),
      august = Date.parse('2027-08-01T00:00:00Z'),
      october = Date.parse('2027-10-01T00:00:00Z'),
      secretary = {
        uid: 'secretary',
        token: {
          uid: 'secretary',
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    set(ON);
    async function seed(n, { email, account = true, test = false } = {}) {
      const membershipId = 'm-' + n,
        personId = 'p-' + n,
        uid = 'u-' + n,
        priorId = E.hash([membershipId, 2026]),
        periodId = E.hash([membershipId, 2027]),
        fee = F.quote('ordinary', 2027, 'renewal'),
        number = '000-' + n;
      await db.doc('memberships/' + membershipId).set({
        membershipId,
        personId,
        membershipNumber: number,
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'admit-' + n,
        currentPeriodId: priorId,
        joinedAt: '2026-07-01T01:00:00Z',
        ...(test ? { syntheticTestActivation: { testOnly: true } } : {})
      });
      await db.doc('communityPeople/' + personId).set({
        profile: {
          firstName: 'Synthetic',
          lastName: n,
          mobile: '0491570156',
          ...(email ? { email } : {})
        }
      });
      if (email)
        await db
          .doc('_communityContactIndex/' + M.hash(['email', email]))
          .set({ personIds: [personId] });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId });
      await db.doc('_membershipNumbers/' + E.hash(number)).set({ membershipId });
      if (account) {
        await db.doc('_communityPersonAccounts/' + personId).set({ uid });
        await db.doc('_communityAccountLinks/' + uid).set({
          uid,
          personId,
          status: 'active',
          verifiedContacts: email ? { email } : { mobile: '+61491570156' }
        });
      }
      await db.doc('_membershipDecisions/admit-' + n).set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'ordinary-payment-activation',
        membershipId,
        personId,
        periodId: priorId,
        paymentVerified: true,
        createdAt: '2026-07-01T01:00:00Z'
      });
      await db.doc('membershipPeriods/' + priorId).set({
        periodId: priorId,
        membershipId,
        personId,
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified',
        feeSnapshot: F.quote('ordinary', 2026, 'new-member')
      });
      await db.doc('_membershipDecisions/bill-' + n).set({
        state: 'fee-issued',
        category: 'ordinary',
        membershipId,
        personId,
        periodId,
        admissionDecisionId: 'admit-' + n,
        previousCurrentPeriodId: priorId,
        feeSnapshot: fee,
        createdAt: '2027-04-01T01:00:00Z'
      });
      await db.doc('membershipPeriods/' + periodId).set({
        periodId,
        membershipId,
        personId,
        startDate: '2027-07-01',
        endDate: '2028-06-30',
        feeSnapshot: fee,
        expectedCents: fee.totalCents,
        verifiedPaidCents: 0,
        paymentStatus: 'awaiting-payment',
        billingDecisionId: 'bill-' + n
      });
      return { membershipId, personId, periodId };
    }
    const stand = (now) => Standing.run(db, { enabled: true, now, batchSize: 50 }),
      jobs = async () =>
        (await db.collection(Emails.COLLECTION).get()).docs.map((d) => ({ ...d.data(), id: d.id })),
      job = async (m, kind) =>
        (await jobs()).find((j) => j.membershipId === m.membershipId && j.kind === kind),
      sent = [],
      send = async (_db, mail) => (sent.push(mail), { gmailId: 'g' + sent.length }),
      list = async () => (await FollowUp.list(db, secretary, { now: october })).standing;
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: secretary.token.email });
      await db.doc('adminAllowlist/' + secretary.token.email).set({
        uid: secretary.uid,
        modules: ['membership-admin'],
        membershipOffice: 'secretary'
      });
      // Switched off: the change is made, and is not emailed later either.
      process.env.MWA_MEMBERSHIP_STANDING_EMAILS_ENABLED = 'false';
      const early = await seed('early', { email: 'early@example.invalid' });
      await stand(august);
      assert.equal((await data('memberships/m-early')).status, 'suspended');
      assert.deepEqual(await Emails.run(db, { now: august, send }), { disabled: true });
      set(ON);
      const a = await seed('a', { email: 'a@example.invalid' }),
        noEmail = await seed('none', { account: false }),
        real = await seed('test', { email: 't@example.invalid', test: true });
      await stand(august);
      for (const m of [a, noEmail])
        assert.equal((await data('memberships/' + m.membershipId)).status, 'suspended');
      assert.equal((await jobs()).length, 2, 'no early or test member');
      await stand(august + 3600000);
      assert.equal((await jobs()).length, 2, 'a second run queues nothing');
      await Emails.run(db, { now: august, send });
      await Emails.run(db, { now: august + 3600000, send });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].to, 'a@example.invalid');
      assert.match(sent[0].subject, /suspended/);
      assert.match(sent[0].body, /suspended on 1 August 2027/);
      assert.match(sent[0].body, /Annual fee for 2027-2028: \$140\.00/);
      assert.match(sent[0].body, /not paid before 1 October 2027/);
      assert.doesNotMatch(sent[0].body, /#membership-fee=/, 'no link while online payment is off');
      assert.equal((await job(a, 'suspended')).state, 'sent');
      assert.deepEqual(
        (await list()).map((i) => [i.name, i.kind, i.reason, i.mobile]),
        [['Synthetic none', 'suspended', 'no-email', '0491570156']]
      );
      // Returned mail puts the member on the same list.
      await db.doc('_membershipServiceNotices/n').set({
        messageId: '<standing@example.invalid>',
        recipientHash: M.hash(['email', 'a@example.invalid']),
        standingEmail: (await job(a, 'suspended')).id
      });
      const headers = {
        From: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
        Subject: 'Delivery Status Notification (Failure)',
        'X-Failed-Recipients': 'a@example.invalid',
        'In-Reply-To': '<standing@example.invalid>'
      };
      assert.equal(
        await Bounces.record(db, {
          payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) }
        }),
        true
      );
      assert.equal((await list()).length, 2);
      // Only the Secretary marks someone as told, and only once.
      const mark = (input, who = secretary) => FollowUp.standingHandled(db, who, input),
        noticeId = (await job(a, 'suspended')).id;
      await assert.rejects(mark({ noticeId, how: 'guessed' }), { status: 400 });
      await db
        .doc('adminAllowlist/' + secretary.token.email)
        .update({ membershipOffice: 'treasurer' });
      await assert.rejects(mark({ noticeId, how: 'phoned' }), { status: 403 });
      await db
        .doc('adminAllowlist/' + secretary.token.email)
        .update({ membershipOffice: 'secretary' });
      assert.deepEqual(await mark({ noticeId, how: 'phoned' }), {
        handled: true,
        replayed: false
      });
      assert.equal((await mark({ noticeId, how: 'phoned' })).replayed, true);
      assert.equal((await list()).length, 1);
      // A private link is included only while the bill can be paid online.
      set({ MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED: 'true' });
      await seed('b', { email: 'b@example.invalid', account: false });
      const paid = await seed('paid', { email: 'paid@example.invalid' });
      await stand(august);
      await db.doc('memberships/' + paid.membershipId).update({ status: 'active' });
      sent.length = 0;
      await Emails.run(db, { now: august + 60000, send });
      assert.deepEqual(
        sent.map((m) => m.to),
        ['b@example.invalid'],
        'someone who has since paid is not emailed'
      );
      assert.match(sent[0].body, /\/#membership-fee=[A-Za-z0-9_-]{43}\n/);
      assert.equal((await job(paid, 'suspended')).reason, 'membership-changed');
      assert.equal((await job(paid, 'suspended')).phone, undefined);
      await db.doc('memberships/' + paid.membershipId).delete();
      // Straight to ended: only the ending email. Also an uncertain send is never repeated.
      const late = await seed('late', { email: 'late@example.invalid' });
      await stand(october);
      assert.equal((await data('memberships/m-late')).status, 'ceased');
      assert.equal(await job(late, 'suspended'), undefined);
      assert.ok(await job(early, 'ended'), 'the earlier member is told about the ending');
      sent.length = 0;
      let tries = 0;
      await Emails.run(db, {
        now: october,
        send: async (_db, mail) => {
          if (mail.to !== 'late@example.invalid') return send(_db, mail);
          tries++;
          throw Object.assign(Error('uncertain'), { deliveryUncertain: true });
        }
      });
      await Emails.run(db, { now: october + 86400000, send });
      assert.equal(tries, 1);
      assert.equal((await job(late, 'ended')).state, 'attention');
      const ended = sent.find((m) => m.to === 'b@example.invalid');
      assert.match(ended.subject, /has ended/);
      assert.match(ended.body, /ended on 1 October 2027/);
      assert.doesNotMatch(ended.body, /membership-fee=/);
      assert.match(ended.body, /contact the Membership Secretary/);
      assert.match(sent.find((m) => m.to === 'early@example.invalid').body, /Sign in to My MWA/);
      // The old suspension notice drops off once the membership has ended.
      const last = await list();
      assert.equal(
        last.every((i) => i.kind === 'ended'),
        true
      );
      assert.deepEqual(last.map((i) => [i.name, i.reason]).sort(), [
        ['Synthetic a', 'undeliverable'],
        ['Synthetic late', 'attention'],
        ['Synthetic none', 'no-email']
      ]);
      assert.equal(await job(real, 'ended'), undefined, 'test members are never emailed');
      const notice = Emails.compose(
        { ...(await job(a, 'ended')), feeCents: 14000, lateFeeCents: 250 },
        { firstName: 'Ali\n<b>' }
      );
      assert.match(notice.body, /^Assalamu Alaikum Ali b,\n/);
      assert.match(notice.body, /Late fee: \$2\.50\nTotal: \$142\.50/);
    } finally {
      set(saved);
      await db.terminate();
      await deleteApp(app);
    }
  }
);
