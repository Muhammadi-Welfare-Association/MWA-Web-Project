const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  B = require('./membership-renewal-billing'),
  R = require('./membership-renewal-payments'),
  S = require('./membership-stripe'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence'),
  G = require('./membership-guest-payments'),
  Receipts = require('./membership-receipts'),
  N = require('./membership-notifications'),
  Follow = require('./membership-fee-follow-up'),
  Gmail = require('./enquiries-gmail');
const MAIL = ['GMAIL_OAUTH_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_SECRET', 'GMAIL_OAUTH_REFRESH_TOKEN'];
const FLAGS = [
  'MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED',
  'MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED',
  'MWA_MEMBERSHIP_RECEIPTS_ENABLED',
  'MWA_MEMBERSHIP_FEE_FOLLOW_UP_ENABLED'
];
test(
  'a membership fee can be paid without signing in, for the right member, once and at the recorded amount',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const before = FLAGS.map((k) => process.env[k]);
    FLAGS.forEach((k) => (process.env[k] = 'true'));
    const app = initializeApp(
        { projectId: 'demo-mwa-guest-' + randomUUID().slice(0, 8) },
        'guest-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-04-02T01:00:00Z'),
      site = 'https://refreshed.muhammadiwelfare.org.au',
      actor = {
        uid: 'treasurer',
        token: {
          uid: 'treasurer',
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    let network = 0;
    const base = () => ({
      now,
      site,
      network: 'n' + ++network,
      enabled: true,
      mode: 'test',
      allowTestActivation: true
    });
    async function seed(name, { profile, uid = null, bill = true } = {}) {
      const membershipId = 'm-' + name,
        personId = 'p-' + name,
        priorId = E.hash([membershipId, 2026]),
        joinedAt = '2026-07-01T02:00:00Z',
        details = {
          firstName: 'Ali',
          lastName: 'Hussain',
          email: name + '@example.invalid',
          mobile: '',
          ...profile
        },
        member = {
          membershipId,
          personId,
          membershipNumber: '000-' + name,
          category: 'ordinary',
          status: 'active',
          admissionDecisionId: 'admission-' + name,
          currentPeriodId: priorId,
          joinedAt
        };
      await Promise.all([
        db.doc('memberships/' + membershipId).set(member),
        db.doc('membershipPeriods/' + priorId).set({
          periodId: priorId,
          membershipId,
          personId,
          startDate: '2026-07-01',
          endDate: '2027-06-30',
          feeSnapshot: F.quote('ordinary', 2026, 'new-member'),
          expectedCents: 14000,
          verifiedPaidCents: 14000,
          paymentStatus: 'verified'
        }),
        db.doc('_membershipDecisions/' + member.admissionDecisionId).set({
          state: 'approved',
          category: 'ordinary',
          admissionType: 'ordinary-payment-activation',
          membershipId,
          personId,
          paymentVerified: true,
          periodId: priorId,
          createdAt: joinedAt
        }),
        db.doc('communityPeople/' + personId).set({ personId, profile: details }),
        db.doc('_communityMembershipIndex/' + personId).set({ membershipId }),
        db.doc('_membershipNumbers/' + E.hash(member.membershipNumber)).set({ membershipId })
      ]);
      for (const hash of M.contactHashes(details)) {
        const ref = db.doc('_communityContactIndex/' + hash),
          old = (await ref.get()).data()?.personIds || [];
        await ref.set({ personIds: [...old, personId].sort() });
      }
      if (uid) {
        await db.doc('_communityPersonAccounts/' + personId).set({ uid });
        await db.doc('_communityAccountLinks/' + uid).set({
          uid,
          personId,
          status: 'active',
          verifiedContacts: { email: details.email }
        });
      }
      let periodId = null;
      if (bill) {
        const preview = await B.preview(db, actor, { membershipId }, { now });
        periodId = (
          await B.issue(
            db,
            actor,
            {
              membershipId,
              proposalHash: preview.proposalHash,
              reviewed: true,
              notes: 'Verified annual renewal.',
              requestId: randomUUID()
            },
            { now, enabled: true }
          )
        ).periodId;
      }
      return { membershipId, personId, uid, periodId, email: details.email, member };
    }
    // Pretend Stripe: sessions stay open until paid or expired.
    const sessions = new Map(),
      created = [];
    const sdk = {
      checkout: {
        sessions: {
          create: async (p) => {
            created.push(p);
            const total = p.line_items.reduce((n, l) => n + l.price_data.unit_amount, 0),
              id = 'cs_' + created.length,
              s = {
                id,
                livemode: false,
                mode: 'payment',
                metadata: p.metadata,
                client_reference_id: p.client_reference_id,
                currency: 'aud',
                amount_total: total,
                amount_subtotal: total,
                status: 'open',
                payment_status: 'unpaid',
                payment_intent: null,
                url: 'https://checkout.stripe.com/c/pay/' + id
              };
            sessions.set(id, s);
            return s;
          },
          retrieve: async (id) => sessions.get(id),
          expire: async (id) => {
            const s = sessions.get(id);
            if (s.status !== 'open') throw Error('Not open');
            s.status = 'expired';
          }
        }
      }
    };
    const pay = (id) => {
      const s = sessions.get(id);
      Object.assign(s, {
        status: 'complete',
        payment_status: 'paid',
        url: null,
        payment_intent: {
          id: 'pi_' + id,
          livemode: false,
          status: 'succeeded',
          currency: 'aud',
          amount: s.amount_total,
          amount_received: s.amount_total,
          metadata: s.metadata,
          latest_charge: {
            id: 'ch_' + id,
            livemode: false,
            paid: true,
            captured: true,
            currency: 'aud',
            amount: s.amount_total,
            payment_intent: 'pi_' + id,
            payment_method_details: { card: { last4: '4242' } },
            created: Math.floor(now / 1000)
          }
        }
      });
    };
    const zahra = { name: 'Zahra Khan', email: 'zahra@example.invalid' },
      statusToken = (p) => /membershipFee=([^#]+)#donate$/.exec(p.success_url)[1],
      find = (contact, surname = 'Hussain') => G.lookup(db, { contact, surname }, base());
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-finance'], membershipOffice: 'treasurer' });

      // Search: full contact plus surname; a masked name and the amount, nothing else.
      const a = await seed('a', { profile: { mobile: '0491570006' } }),
        found = await find('0491 570 006', '  hussain ');
      assert.deepEqual(
        { ...found, token: typeof found.token },
        {
          found: true,
          token: 'string',
          member: 'Ali H.',
          period: found.period,
          totalCents: 14000,
          currency: 'AUD'
        }
      );
      assert.equal((await find(a.email)).member, 'Ali H.');
      const stored = JSON.stringify(
        (await db.collection('_membershipFeeTokens').get()).docs.map((d) => [d.id, d.data()])
      );
      assert.equal(stored.includes(found.token), false);

      // Everything that cannot be paid online gives one identical answer.
      const neutral = { found: false, message: G.NEUTRAL };
      await seed('nobill', { bill: false });
      const suspended = await seed('suspended');
      await db
        .doc('memberships/' + suspended.membershipId)
        .update({ status: 'suspended', suspensionDecisionId: 'disciplinary' });
      await db.doc('_membershipDecisions/disciplinary').set({
        state: 'suspended',
        reason: 'conduct',
        membershipId: suspended.membershipId
      });
      const ceased = await seed('ceased');
      await db.doc('memberships/' + ceased.membershipId).update({ status: 'ceased' });
      await seed('twin1', { profile: { mobile: '0491570110' } });
      await seed('twin2', { profile: { firstName: 'Reza', mobile: '0491570110' } });
      for (const [contact, surname] of [
        [a.email, 'Khan'],
        ['nobody@example.invalid', 'Hussain'],
        ['nobill@example.invalid', 'Hussain'],
        [suspended.email, 'Hussain'],
        [ceased.email, 'Hussain'],
        ['0491570110', 'Hussain']
      ])
        assert.deepEqual(await find(contact, surname), neutral, contact);
      // Family sharing a contact but not a surname is still one exact person.
      await seed('spouse', { profile: { lastName: 'Rizvi', mobile: '0491570006' } });
      assert.equal((await find('0491570006')).member, 'Ali H.');
      await assert.rejects(find('not-a-contact'), { status: 400 });
      await assert.rejects(find(a.email, ' '), { status: 400 });

      // Guessing is limited per contact and per network.
      for (let i = 0; i < 10; i++) await find('guess@example.invalid', 'Name' + i);
      await assert.rejects(find('guess@example.invalid'), { status: 429 });
      const one = { ...base(), network: 'attacker' };
      for (let i = 0; i < 20; i++)
        await G.lookup(db, { contact: `try${i}@example.invalid`, surname: 'X' }, one);
      await assert.rejects(G.lookup(db, { contact: a.email, surname: 'Hussain' }, one), {
        status: 429
      });

      // The browser cannot set the amount, and an expired search cannot be used.
      await assert.rejects(
        G.checkout(db, { ...zahra, email: 'bad', token: found.token }, sdk, base()),
        { status: 400 }
      );
      const changed = await G.checkout(
        db,
        { ...zahra, token: found.token, totalCents: 100 },
        sdk,
        base()
      );
      assert.equal(changed.status, 'amount-changed');
      assert.equal(changed.totalCents, 14000);
      assert.equal(created.length, 0);
      await assert.rejects(
        G.checkout(db, { ...zahra, token: found.token, totalCents: 14000 }, sdk, {
          ...base(),
          now: now + 31 * 60000
        }),
        { status: 409 }
      );

      // Payment for someone else: total only on Stripe, receipt address prefilled, bill settled.
      const input = { ...zahra, token: found.token, totalCents: 14000 },
        ready = await G.checkout(db, input, sdk, base());
      assert.deepEqual(Object.keys(ready).sort(), ['status', 'url']);
      assert.equal(created[0].customer_email, zahra.email);
      assert.equal(created[0].line_items.length, 1);
      assert.equal(created[0].line_items[0].price_data.unit_amount, 14000);
      assert.equal(/Ali|Hussain|Zahra/.test(JSON.stringify(created[0])), false);
      // The same payer returning reuses the open page.
      assert.equal((await G.checkout(db, input, sdk, base())).url, ready.url);
      assert.equal(created.length, 1);
      const token = statusToken(created[0]);
      assert.deepEqual(await G.status(db, { token }, sdk, base()), { status: 'processing' });
      pay('cs_1');
      assert.deepEqual(await G.status(db, { token }, sdk, base()), {
        status: 'paid',
        receipt: true
      });
      assert.deepEqual(await G.status(db, { token }, sdk, base()), {
        status: 'paid',
        receipt: true
      });
      const period = (await db.doc('membershipPeriods/' + a.periodId).get()).data();
      assert.equal(period.verifiedPaidCents, 14000);
      assert.equal(period.paymentStatus, 'verified');
      const checkout = (
        await db.doc('_membershipStripeCheckouts/' + R.key(a.periodId)).get()
      ).data();
      assert.equal(checkout.status, 'settled');
      assert.deepEqual(checkout.payer, zahra);
      assert.equal(checkout.uid, null);
      // Paid: the member keeps the same record, and nothing more can be paid.
      assert.deepEqual((await db.doc('memberships/' + a.membershipId).get()).data(), a.member);
      assert.deepEqual(await find(a.email), neutral);
      await assert.rejects(G.checkout(db, input, sdk, base()), { status: 409 });
      assert.equal(created.length, 1);
      assert.equal((await db.collection('donations').get()).size, 0);

      // One receipt with one number, sent to both people, each seeing only part of the other.
      const mail = [];
      let failPayer = true;
      const send = async (_, m) => {
        if (failPayer && m.to === zahra.email) {
          failPayer = false;
          throw Error('Temporary');
        }
        mail.push(m);
        return { gmailId: 'g' + mail.length };
      };
      const all = async () =>
        (await db.collection('_membershipReceipts').get()).docs.map((d) => ({
          id: d.id,
          ...d.data()
        }));
      assert.equal((await all()).length, 1);
      await Receipts.run(db, { now, send });
      assert.deepEqual(
        mail.map((m) => m.to),
        [a.email]
      );
      assert.equal((await all())[0].state, 'retry');
      await Receipts.run(db, { now: now + 1000, send });
      assert.equal(mail.length, 1);
      await Receipts.run(db, { now: now + 600000, send });
      await Receipts.run(db, { now: now + 9000000, send });
      assert.deepEqual(
        mail.map((m) => m.to),
        [a.email, zahra.email]
      );
      assert.equal((await all())[0].state, 'complete');
      assert.match(mail[0].body, /Member: Ali Hussain[^]*ending [^]*Paid by: Zahra K\./);
      assert.match(mail[1].body, /Paid for: Ali H\.[^]*Card ending 4242/);
      assert.doesNotMatch(mail[1].body, /Hussain/);
      for (const m of mail) assert.match(m.body, /MWA-TEST-2027-000001/);

      // Private link: one bill only, dead once paid, and only its hash is stored.
      const l = await seed('link', { uid: 'u-link' }),
        link = await G.createLink(db, l.periodId, { now });
      assert.equal((await db.doc('_membershipFeeTokens/' + link).get()).exists, false);
      assert.equal((await db.doc('_membershipFeeTokens/' + G.tokenId(link)).get()).exists, true);
      assert.equal((await G.open(db, { token: link }, base())).member, 'Ali H.');
      await assert.rejects(G.open(db, { token: 'short' }, base()), { status: 400 });
      const who = { uid: l.uid, email: l.email, passwordAuthenticated: true };
      const own = await S.checkout(db, who, sdk, { ...base(), renewal: true });
      assert.equal(own.status, 'checkout-ready');
      assert.equal('attemptId' in own, false);
      assert.equal(created.at(-1).customer_email, undefined);
      // A relative starting to pay closes the member's unpaid page: never two open at once.
      const guestInput = { ...zahra, token: link, totalCents: 14000 },
        second = await G.checkout(db, guestInput, sdk, base());
      assert.equal(sessions.get('cs_2').status, 'expired');
      assert.notEqual(second.url, own.url);
      assert.equal([...sessions.values()].filter((s) => s.status === 'open').length, 1);
      // Paid on the first page at the last moment: it is recorded and no second page opens.
      pay('cs_3');
      const late = await S.checkout(db, who, sdk, { ...base(), renewal: true });
      assert.equal(late.paymentVerified, true);
      assert.equal(sessions.size, 3);
      assert.deepEqual(await G.open(db, { token: link }, base()), {
        found: false,
        message: G.LINK_CLOSED
      });
      await assert.rejects(G.createLink(db, l.periodId, { now }), { status: 409 });

      // Refund after payment is held for an officer, and the payer is told only to contact MWA.
      sessions.get('cs_3').payment_intent.latest_charge.amount_refunded = 14000;
      const guestCheckout = (
        await db.doc('_membershipStripeCheckouts/' + R.key(l.periodId)).get()
      ).data();
      await S.fulfill(db, guestCheckout.applicationId, sessions.get('cs_3'), guestCheckout, base());
      assert.deepEqual(await G.status(db, { token: statusToken(created[2]) }, sdk, base()), {
        status: 'review'
      });

      // A member paying with the email on their record gets one copy; with a shared address, the
      // member's copy waits for the Secretary instead of reaching someone else.
      const settle = async (contact, payer, surname) => {
        const f = await find(contact, surname);
        await G.checkout(db, { ...payer, token: f.token, totalCents: 14000 }, sdk, base());
        pay('cs_' + created.length);
        await G.status(db, { token: statusToken(created.at(-1)) }, sdk, base());
      };
      await Receipts.run(db, { now: now + 9000000, send });
      mail.length = 0;
      const self = await seed('self');
      await settle(self.email, { name: 'Ali Hussain', email: self.email.toUpperCase() });
      await Receipts.run(db, { now: now + 9000000, send });
      assert.equal(mail.length, 1);
      assert.match(mail[0].body, /Member: Ali Hussain[^]*Paid by: Ali Hussain/);
      mail.length = 0;
      await seed('fam1', { profile: { email: 'family@example.invalid', lastName: 'One' } });
      await seed('fam2', { profile: { email: 'family@example.invalid', lastName: 'Two' } });
      await settle('family@example.invalid', zahra, 'One');
      await Receipts.run(db, { now: now + 9000000, send });
      assert.deepEqual(
        mail.map((m) => m.to),
        [zahra.email]
      );
      const held = (await all()).find((x) => x.personId === 'p-fam1');
      assert.deepEqual(held.copies.member, { state: 'not-sent', reason: 'shared-email' });
      const numbers = (await all()).map((x) => x.number);
      assert.equal(new Set(numbers).size, numbers.length);

      // Reminders: a member with no account is emailed a working private link; one with no usable
      // email is not, and neither is anyone who has paid.
      const remind = Date.parse('2027-05-01T01:00:00Z'),
        plain = await seed('plain');
      await seed('noemail', { profile: { email: '', mobile: '0491570157' } });
      await N.prepare(db, { enabled: true, now: remind });
      const jobs = (await db.collection('_membershipNotificationOutbox').get()).docs,
        queued = jobs.map((d) => d.data().personId);
      assert.ok(queued.includes(plain.personId));
      for (const id of ['p-noemail', 'p-fam2', a.personId, self.personId])
        assert.equal(queued.includes(id), false, id);
      const reminders = [];
      await N.deliver(db, jobs.find((d) => d.data().personId === plain.personId).id, {
        enabled: true,
        now: remind,
        lookupUser: async () => {
          throw Error('There is no account to look up.');
        },
        send: async (_, m) => {
          reminders.push(m);
          return { gmailId: 'r' };
        }
      });
      assert.equal(reminders[0].to, plain.email);
      assert.doesNotMatch(reminders[0].body, /my-mwa/);
      const sentLink = /#membership-fee=([A-Za-z0-9_-]{43})\n/.exec(reminders[0].body)[1];
      assert.equal(
        (await G.open(db, { token: sentLink }, { ...base(), now: remind })).totalCents,
        14000
      );

      // Another person's payer details start a new page; the abandoned one reports expired.
      const x = await seed('switch'),
        t = (await find(x.email)).token,
        pick = (who) => G.checkout(db, { ...who, token: t, totalCents: 14000 }, sdk, base());
      await pick(zahra);
      await pick({ name: 'Omar Said', email: 'omar@example.invalid' });
      assert.deepEqual(await G.status(db, { token: statusToken(created.at(-2)) }, sdk, base()), {
        status: 'expired'
      });

      // Officers see who still owes a fee. Only the Secretary may record calls or handle receipts.
      const officer = async (office, modules = ['membership-admin']) => {
          const uid = 'o-' + office,
            email = office + '@officers.example.invalid';
          await db.doc('users/' + uid).set({ role: 'admin', email });
          await db.doc('adminAllowlist/' + email).set({ uid, modules, membershipOffice: office });
          return {
            uid,
            token: {
              uid,
              email,
              email_verified: true,
              firebase: { sign_in_provider: 'google.com' }
            }
          };
        },
        secretary = await officer('secretary'),
        president = await officer('president'),
        plainAdmin = await officer('none'),
        read = async (who = secretary, at = now) => {
          const v = await Follow.list(db, who, { now: at });
          return { ...v, of: (id) => v.items.find((i) => i.periodId === id) };
        };
      await assert.rejects(Follow.list(db, plainAdmin, { now }), { status: 403 });
      const seen = await read(president),
        quiet = await db
          .collection('membershipPeriods')
          .where('personId', '==', 'p-noemail')
          .where('startDate', '==', '2027-07-01')
          .get(),
        quietId = quiet.docs[0].id;
      assert.equal(seen.canUpdate, false);
      assert.equal(seen.of(quietId).onPhoneList, true);
      assert.equal(seen.of(quietId).emailState, 'no-email');
      assert.equal(seen.of(quietId).mobile, '0491570157');
      assert.equal(seen.of(quietId).callState, 'before-due');
      assert.equal(seen.of(plain.periodId).onPhoneList, false);
      assert.equal(seen.of(plain.periodId).mobile, null);
      assert.equal(seen.of(plain.periodId).hasAccount, false);
      assert.equal(seen.of(plain.periodId).lastReminder.state, 'sent');
      assert.equal(seen.of(a.periodId), undefined);
      const call = {
        periodId: quietId,
        requestId: 'call-one',
        calledOn: '2027-04-02',
        result: 'will-pay'
      };
      await assert.rejects(Follow.recordCall(db, president, call, { now }), { status: 403 });
      await assert.rejects(
        Follow.recordCall(db, secretary, { ...call, calledOn: '2027-04-03' }, { now }),
        { status: 400 }
      );
      await assert.rejects(
        Follow.recordCall(db, secretary, { ...call, result: 'card 4242' }, { now }),
        { status: 400 }
      );
      await Promise.all([
        Follow.recordCall(db, secretary, call, { now }),
        Follow.recordCall(db, secretary, call, { now })
      ]);
      assert.equal((await db.collection('_membershipFeeCalls').get()).size, 1);
      assert.equal((await read()).of(quietId).callState, 'done');
      assert.equal(
        (await read(secretary, Date.parse('2027-07-05T01:00:00Z'))).of(quietId).callState,
        'grace'
      );
      await assert.rejects(
        Follow.recordCall(
          db,
          secretary,
          { ...call, periodId: a.periodId, requestId: 'x1' },
          { now }
        ),
        { status: 409 }
      );

      // The receipt that could not go to a shared address waits for the Secretary.
      const waiting = (await read()).receipts.find((x) => x.number === held.number);
      assert.deepEqual(waiting.copies, [
        { copy: 'member', state: 'not-sent', reason: 'shared-email' }
      ]);
      await assert.rejects(
        Follow.receipt(db, president, { receiptId: waiting.receiptId, copy: 'member' }, { now }),
        { status: 403 }
      );
      const { html } = await Follow.receipt(
        db,
        secretary,
        { receiptId: waiting.receiptId, copy: 'member' },
        { now }
      );
      assert.match(html, /Ali One/);
      assert.doesNotMatch(html, /Khan|cid:/);
      const saved = await Follow.receiptPdf(
        db,
        secretary,
        { receiptId: waiting.receiptId, copy: 'member' },
        { now }
      );
      assert.equal(saved.filename, `MWA-receipt-${held.number}.pdf`);
      assert.equal(Buffer.from(saved.pdf, 'base64').subarray(0, 5).toString(), '%PDF-');
      for (const [actor, input, status] of [
        [president, { receiptId: waiting.receiptId, copy: 'member' }, 403],
        [secretary, { receiptId: waiting.receiptId, copy: 'own' }, 400]
      ])
        await assert.rejects(Follow.receiptPdf(db, actor, input, { now }), { status });
      await Follow.receiptHandled(
        db,
        secretary,
        { receiptId: waiting.receiptId, how: 'printed' },
        { now }
      );
      assert.equal(
        (await read()).receipts.some((x) => x.receiptId === waiting.receiptId),
        false
      );

      // A returned reminder moves the member to the phone list until a later one gets through.
      const realFetch = global.fetch,
        mailEnv = Object.fromEntries(MAIL.map((k) => [k, process.env[k]]));
      MAIL.forEach((k) => (process.env[k] = 'synthetic'));
      let raw;
      global.fetch = async (url, options = {}) => ({
        ok: true,
        status: 200,
        json: async () => {
          if (String(url).includes('oauth2')) return { access_token: 't', expires_in: 3600 };
          if (String(url).includes('/send')) {
            raw = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
            return { id: 'sent1' };
          }
          return {};
        }
      });
      try {
        await Gmail.sendServiceNotice(db, {
          to: plain.email,
          subject: 'Reminder',
          body: 'Fee due',
          key: 'bounce-test',
          service: 'membership'
        });
      } finally {
        global.fetch = realFetch;
        MAIL.forEach((k) =>
          mailEnv[k] === undefined ? delete process.env[k] : (process.env[k] = mailEnv[k])
        );
      }
      const bounce = (values = {}) => {
        const headers = {
          From: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
          Subject: 'Delivery Status Notification (Failure)',
          'X-Failed-Recipients': plain.email,
          'In-Reply-To': /Message-ID: (<[^>]+>)/.exec(raw)[1],
          ...values
        };
        return Gmail.importMessage(db, {
          id: 'b',
          threadId: 'no-such-thread',
          payload: { headers: Object.entries(headers).map(([n, value]) => ({ name: n, value })) }
        });
      };
      for (const harmless of [
        { From: 'stranger@example.com' },
        { Subject: 'Delivery Status Notification (Delay)' },
        { 'X-Failed-Recipients': 'someone.else@example.com' },
        { 'In-Reply-To': '<made-up@example.com>' }
      ])
        await bounce(harmless);
      assert.equal((await db.collection('_membershipEmailProblems').get()).size, 0);
      assert.equal(await bounce(), true);
      // Reminder clocks in this test run ahead of the real one that stamps the returned mail.
      await Follow.problemRef(db, plain.email).set({ at: '2027-05-02T00:00:00.000Z' });
      assert.equal((await read()).of(plain.periodId).emailState, 'undeliverable');
      assert.equal((await read()).of(plain.periodId).onPhoneList, true);
      await Follow.problemRef(db, plain.email).set({ at: '2027-04-20T00:00:00.000Z' });
      assert.equal((await read()).of(plain.periodId).emailState, 'ok');

      const tidy = await G.cleanup(db, now + 3 * 86400000);
      assert.ok(tidy.removed > 0);
      assert.equal((await db.doc('_membershipFeeTokens/' + G.tokenId(link)).get()).exists, true);

      // Switched off: nothing answers.
      process.env[FLAGS[1]] = 'false';
      await assert.rejects(find(a.email), { status: 503 });
    } finally {
      FLAGS.forEach((k, i) =>
        before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])
      );
      await deleteApp(app);
    }
  }
);
