const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const S = require('./my-mwa-store'),
  A = require('./membership-application'),
  R = require('./membership-review'),
  Emails = require('./membership-applicant-emails'),
  Bounces = require('./membership-mail-bounces'),
  Gmail = require('./enquiries-gmail'),
  Meeting = require('./membership-meeting'),
  Form = require('./membership-application-form');
const FLAG = 'MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED',
  MAIL = ['GMAIL_OAUTH_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_SECRET', 'GMAIL_OAUTH_REFRESH_TOKEN'];
test(
  'each application step emails the verified applicant once, and only while it is still true',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const saved = Object.fromEntries([FLAG, ...MAIL].map((k) => [k, process.env[k]])),
      app = initializeApp({ projectId: 'demo-mwa-applicant-emails' }, 'emails-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'secretary',
        token: {
          uid: 'secretary',
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      who = (n) => ({
        uid: 'user-' + n,
        email: n + '@example.invalid',
        mobile: '+6149' + String(1000000 + n.charCodeAt(0) * 100 + n.length),
        passwordAuthenticated: true
      }),
      activate = (n) =>
        S.activate(db, who(n), {
          privacyAccepted: true,
          profile: { firstName: n, lastName: 'Synthetic', suburb: 'Test' }
        }),
      form = {
        address: { street: '1 Test Street', suburb: 'Kemps Creek', postcode: '2178' },
        age: 40,
        nswResidentSince: '2010-01-01',
        previousMember: false,
        expelled: false,
        organisations: [],
        declarations: Object.fromEntries(Form.DECLARATIONS.map((key) => [key, true])),
        signedName: 'Synthetic Person'
      },
      outbox = async (applicationId, kind) =>
        (
          await db.collection(Emails.COLLECTION).where('applicationId', '==', applicationId).get()
        ).docs.filter((d) => !kind || d.data().kind === kind),
      state = async (applicationId, kind) =>
        (await outbox(applicationId, kind)).map((d) => [d.data().state, d.data().reason || null]);
    let mail = [],
      user = {};
    const options = (extra = {}) => ({
      now: Date.now() + 1000,
      lookupUser: async (uid) => ({
        uid,
        email: uid.replace('user-', '') + '@example.invalid',
        emailVerified: true,
        disabled: false,
        ...user
      }),
      send: async (_db, notice) => (mail.push(notice), { gmailId: 'g' + mail.length }),
      ...extra
    });
    const run = (extra) => ((mail = []), Emails.run(db, options(extra)));
    async function seedMember(n) {
      await activate(n);
      const personId = (await db.doc('_communityAccountLinks/' + who(n).uid).get()).data().personId,
        id = 'member-' + n;
      await db.doc('memberships/' + id).set({
        category: 'ordinary',
        personId,
        membershipNumber: 'M-' + n,
        status: 'approved',
        admissionDecisionId: 'admit-' + n
      });
      await db
        .doc('_membershipDecisions/admit-' + n)
        .set({ state: 'approved', category: 'ordinary', personId, membershipId: id });
      return id;
    }
    const current = async (id) => (await db.doc('membershipApplications/' + id).get()).data(),
      change = async (id, slot, ref, status) =>
        R.referral(db, actor, {
          applicationId: id,
          revision: (await current(id)).revision,
          slot,
          referrerMembershipId: ref,
          status,
          notes: 'PRIVATE-NOTE',
          eligibilityAttested: status === 'verified'
        }),
      decide = async (id, decision, membershipNumber) => {
        const input = {
          applicationId: id,
          revision: (await current(id)).revision,
          decision,
          membershipNumber,
          ecResolutionDate: Meeting.sydneyToday(),
          ecResolutionReference: 'EC-TEST',
          reason: 'PRIVATE-REASON'
        };
        await R.decide(db, actor, input);
        return input;
      };
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, membershipOffice: 'secretary', modules: ['membership-admin'] });
      const refs = [
          await seedMember('refone'),
          await seedMember('second'),
          await seedMember('third')
        ],
        apply = async (n, count = 2) => {
          await activate(n);
          return (
            await A.submit(db, who(n), {
              privacy: { version: 1, accepted: true },
              pathway: ['assistance_needed', 'one_known', 'two_known'][count],
              referrerMembershipIds: refs.slice(0, count),
              form
            })
          ).applicationId;
        };
      // Switched off: the application works and nothing is queued.
      delete process.env[FLAG];
      const off = await apply('quiet');
      assert.equal((await outbox(off)).length, 0);
      assert.deepEqual(await run(), { disabled: true });

      process.env[FLAG] = 'true';
      const a = await apply('amina');
      assert.equal(
        (
          await A.submit(db, who('amina'), {
            privacy: { version: 1, accepted: true },
            pathway: 'two_known',
            referrerMembershipIds: refs.slice(0, 2),
            form
          })
        ).replayed,
        true
      );
      assert.equal((await outbox(a, 'received')).length, 1);
      await Promise.all([run(), Emails.run(db, options())]);
      assert.deepEqual(await state(a, 'received'), [['sent', null]]);
      assert.equal(mail.length, 1);
      assert.equal(mail[0].to, 'amina@example.invalid');
      assert.match(mail[0].body, /Assalamu Alaikum amina,/);
      await run();
      assert.equal(mail.length, 0);

      // Two refusals in a row, or a corrected note, make one email.
      await change(a, 1, refs[0], 'not_verified');
      await change(a, 2, refs[1], 'not_verified');
      await change(a, 1, refs[0], 'not_verified');
      assert.equal((await outbox(a, 'referee')).length, 1);
      await run();
      assert.equal(mail.length, 1);
      assert.match(mail[0].subject, /needs another step/);
      assert.doesNotMatch(JSON.stringify(mail), /PRIVATE|refone|second/);
      await decide(a, 'reject');
      await run();
      assert.match(mail[0].body, /has not approved it at this time/);
      assert.doesNotMatch(JSON.stringify(mail), /PRIVATE/);

      // A refusal corrected before the email leaves is never mentioned.
      const b = await apply('bilal');
      await change(b, 1, refs[0], 'not_verified');
      await change(b, 1, refs[0], 'pending');
      await run();
      assert.deepEqual(
        mail.map((m) => m.subject),
        ['We have received your MWA membership application']
      );
      assert.deepEqual(await state(b, 'referee'), [['not-sent', 'application-moved-on']]);

      // Approval: current amounts, once, and not again for a repeated request.
      const c = await apply('celine');
      await change(c, 1, refs[0], 'verified');
      await change(c, 2, refs[1], 'verified');
      const approval = await decide(c, 'approve', '0042');
      assert.equal((await R.decide(db, actor, approval)).replayed, true);
      await run();
      assert.deepEqual(await state(c, 'received'), [['not-sent', 'application-moved-on']]);
      assert.equal(mail.length, 1);
      assert.match(mail[0].body, /Total: \$140\.00/);

      // Switched off in Notifications, then an account that no longer matches.
      const rule = db.doc('_notificationRules/membership.application-received');
      await rule.set({
        ruleId: rule.id,
        revision: 1,
        enabled: false,
        channels: ['email'],
        schedule: null
      });
      const d = await apply('dawud', 0);
      await run();
      assert.deepEqual(await state(d), [['not-sent', 'switched-off']]);
      await rule.delete();
      const e = await apply('eliza', 1);
      user = { email: 'changed@example.invalid' };
      await run();
      user = {};
      assert.deepEqual(await state(e), [['not-sent', 'verified-account-required']]);

      // Clear failures are retried; an uncertain one stops for an officer.
      const f = await apply('farid');
      const fail = (extra) => ({
        send: async () => {
          throw Object.assign(Error('synthetic'), extra);
        }
      });
      await run(fail({}));
      assert.deepEqual(await state(f), [['retry', null]]);
      await run();
      assert.equal(mail.length, 0);
      await run({ ...fail({ deliveryUncertain: true }), now: Date.now() + 600000 });
      assert.deepEqual(await state(f), [['attention', null]]);
      await run({ now: Date.now() + 9000000 });
      assert.equal(mail.length, 0);

      // The Secretary's list: open applications short of referees, longest waiting first.
      const waiting = async () =>
        (await R.list(db, actor, '', 'needs-referees')).items.map((i) => [
          i.applicationId,
          i.refereesNeeded
        ]);
      assert.deepEqual(await waiting(), [
        [d, 2],
        [e, 1]
      ]);
      const contact = (applicationId, by = actor) =>
          Emails.requestContact(db, by, { applicationId }),
        helper = {
          uid: 'helper',
          token: { ...actor.token, uid: 'helper', email: 'h@example.invalid' }
        };
      await db.doc('users/helper').set({ role: 'admin', email: helper.token.email });
      await db
        .doc('adminAllowlist/' + helper.token.email)
        .set({ uid: 'helper', modules: ['membership-admin'] });
      await assert.rejects(contact(d, helper), { status: 403 });
      await assert.rejects(contact('missing'), { status: 409 });
      for (const done of [a, c, f]) await assert.rejects(contact(done), { status: 409 });
      delete process.env[FLAG];
      await assert.rejects(contact(d), { status: 409, message: /switched off/ });
      process.env[FLAG] = 'true';
      // A double click makes one email.
      const clicks = await Promise.allSettled([contact(d), contact(d)]);
      assert.deepEqual(clicks.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
      await run();
      assert.equal(mail.length, 1);
      assert.equal(mail[0].to, 'dawud@example.invalid');
      assert.match(mail[0].body, /needs two referees/);
      assert.deepEqual(await state(d, 'contact'), [['sent', null]]);
      // A referee found before the email leaves stops it.
      await contact(e);
      await decide(e, 'reject');
      await run();
      assert.deepEqual(await state(e, 'contact'), [['not-sent', 'application-moved-on']]);
      assert.deepEqual(await waiting(), [[d, 2]]);

      // Through the real sender: a returned email is matched to its application.
      const g = await apply('ghazi'),
        realFetch = global.fetch;
      let raw;
      MAIL.forEach((k) => (process.env[k] = 'synthetic'));
      Gmail.resetTokenCache();
      global.fetch = async (url, request) => ({
        ok: true,
        status: 200,
        json: async () => {
          if (String(url).includes('oauth2')) return { access_token: 't', expires_in: 3600 };
          if (String(url).includes('/send')) {
            raw = Buffer.from(JSON.parse(request.body).raw, 'base64url').toString();
            return { id: 'sent1' };
          }
          return {};
        }
      });
      try {
        await run({ send: Gmail.sendServiceNotice });
      } finally {
        global.fetch = realFetch;
        Gmail.resetTokenCache();
      }
      assert.deepEqual(await state(g), [['sent', null]]);
      const headers = {
        From: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
        Subject: 'Delivery Status Notification (Failure)',
        'X-Failed-Recipients': 'ghazi@example.invalid',
        'In-Reply-To': /Message-ID: (<[^>]+>)/i.exec(raw)[1]
      };
      assert.equal(
        await Bounces.record(db, {
          payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) }
        }),
        true
      );
      assert.deepEqual(await state(g), [['not-sent', 'undeliverable']]);

      const list = await R.list(db, actor),
        seen = list.items.find((i) => i.applicationId === g);
      assert.deepEqual(
        seen.emails.map((m) => [m.kind, m.state, m.reason]),
        [['received', 'not-sent', 'undeliverable']]
      );
      assert.deepEqual(list.items.find((i) => i.applicationId === off).emails, []);
    } finally {
      for (const [k, v] of Object.entries(saved))
        v === undefined ? delete process.env[k] : (process.env[k] = v);
      await db.terminate();
      await deleteApp(app);
    }
  }
);
