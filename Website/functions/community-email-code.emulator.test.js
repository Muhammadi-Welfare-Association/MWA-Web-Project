const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth'),
  C = require('./community-email-code'),
  Store = require('./my-mwa-store');
test(
  'emailed codes verify a sign-up or add an email to a mobile account without merging anyone',
  {
    timeout: 120000,
    skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST
  },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-auth' }, 'email-code-' + randomUUID()),
      db = getFirestore(app),
      auth = getAuth(app),
      tag = randomUUID().slice(0, 8),
      mail = (n) => `${n}-${tag}@example.invalid`,
      phone = () => '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
      uids = [],
      sent = [];
    let now = Date.now();
    const options = (extra = {}) => ({
      enabled: true,
      key: 'k'.repeat(40),
      now,
      network: tag,
      deliver: async (message) => sent.push(message),
      ...extra
    });
    const code = () => /code is (\d{6})/.exec(sent.at(-1).body)[1],
      wrong = () => (code() === '111111' ? '222222' : '111111');
    async function user(input) {
      const created = await auth.createUser(input);
      uids.push(created.uid);
      return created.uid;
    }
    async function mobileAccount(name) {
      const mobile = phone(),
        uid = await user({ phoneNumber: mobile }),
        who = { uid, email: '', mobile, passwordAuthenticated: true };
      await Store.activate(db, who, {
        privacyAccepted: true,
        profile: { firstName: name, lastName: 'Synthetic' }
      });
      return who;
    }
    const link = async (uid) => (await db.doc('_communityAccountLinks/' + uid).get()).data();
    const bad = (status) => ({ status });
    try {
      // Sign-up: wrong codes are counted, the right one verifies only this address.
      const email = mail('new'),
        uid = await user({ email, password: 'synthetic-bootstrap-1' }),
        who = { uid, pendingEmail: email };
      await assert.rejects(C.send(db, who, {}, options({ enabled: false })), bad(503));
      await assert.rejects(C.send(db, who, {}, options({ key: 'short' })), bad(503));
      await C.send(db, who, { email: mail('ignored') }, options());
      assert.equal(sent.at(-1).to, email);
      const stored = await db.collection('_communityRequests').where('uid', '==', uid).get();
      assert.ok(!JSON.stringify(stored.docs.map((d) => d.data())).includes(code()));
      await assert.rejects(C.send(db, who, {}, options()), bad(429));
      await assert.rejects(C.confirm(db, auth, who, { code: wrong() }, options()), bad(400));
      assert.equal((await auth.getUser(uid)).emailVerified, false);
      await assert.rejects(
        C.confirm(db, auth, { ...who, uid: 'someone-else' }, { code: code() }, options()),
        bad(400)
      );
      await C.confirm(db, auth, who, { code: code() }, options());
      assert.equal((await auth.getUser(uid)).emailVerified, true);
      await assert.rejects(C.confirm(db, auth, who, { code: code() }, options()), bad(400));

      // Expiry and the five-attempt limit.
      const limited = mail('limited'),
        limitedWho = {
          uid: await user({ email: limited, password: 'synthetic-bootstrap-2' }),
          pendingEmail: limited
        };
      await C.send(db, limitedWho, {}, options());
      await assert.rejects(
        C.confirm(db, auth, limitedWho, { code: code() }, options({ now: now + C.TTL + 1 })),
        bad(400)
      );
      for (let i = 0; i < C.ATTEMPTS; i++)
        await assert.rejects(
          C.confirm(db, auth, limitedWho, { code: wrong() }, options()),
          bad(400)
        );
      await assert.rejects(C.confirm(db, auth, limitedWho, { code: code() }, options()), bad(400));
      assert.equal((await auth.getUser(limitedWho.uid)).emailVerified, false);
      for (let i = 1; i < 5; i++) {
        now += C.RESEND + 1;
        await C.send(db, limitedWho, {}, options());
      }
      now += C.RESEND + 1;
      await assert.rejects(C.send(db, limitedWho, {}, options()), bad(429));

      // A failed delivery is reported and its code can never be used.
      const failed = mail('failed'),
        failedWho = {
          uid: await user({ email: failed, password: 'synthetic-bootstrap-3' }),
          pendingEmail: failed
        };
      let lost;
      await assert.rejects(
        C.send(
          db,
          failedWho,
          {},
          options({
            network: tag + '-2',
            deliver: async (message) => {
              lost = /code is (\d{6})/.exec(message.body)[1];
              throw Error('synthetic');
            }
          })
        ),
        bad(503)
      );
      await assert.rejects(C.confirm(db, auth, failedWho, { code: lost }, options()), bad(400));

      // An admin's email is verified like any other; their admin record is not touched.
      const adminMail = mail('officer'),
        adminWho = {
          uid: await user({ email: adminMail, password: 'synthetic-bootstrap-4' }),
          pendingEmail: adminMail
        },
        grant = { uid: 'officer', modules: ['membership-admin'] };
      await db.doc('adminAllowlist/' + adminMail).set(grant);
      await C.send(db, adminWho, {}, options({ network: tag + '-2' }));
      await C.confirm(db, auth, adminWho, { code: code() }, options());
      assert.equal((await auth.getUser(adminWho.uid)).emailVerified, true);
      assert.deepEqual((await db.doc('adminAllowlist/' + adminMail).get()).data(), grant);
      assert.equal((await db.doc('users/' + adminWho.uid).get()).exists, false);

      // Mobile-first account adds its first email; person and mobile are retained.
      const account = await mobileAccount('Mobile'),
        added = mail('added'),
        before = await link(account.uid);
      await assert.rejects(
        C.send(db, { ...account, passwordAuthenticated: false }, { email: added }, options()),
        bad(403)
      );
      await C.send(db, account, { email: added }, options({ network: tag + '-2' }));
      assert.equal((await link(account.uid)).verifiedContacts.email, '');
      const result = await C.confirm(db, auth, account, { code: code() }, options());
      assert.equal(result.signInRequired, true);
      const after = await link(account.uid);
      assert.deepEqual(after.verifiedContacts, { email: added, mobile: account.mobile });
      assert.equal(after.personId, before.personId);
      const native = await auth.getUser(account.uid);
      assert.equal(native.email, added);
      assert.equal(native.emailVerified, true);
      assert.equal((await Store.session(db, { ...account, email: added })).contacts.email, added);

      // Someone else's email: same answer when sending, and review only after the code is proven.
      const other = await mobileAccount('Other');
      const reply = await C.send(db, other, { email: added }, options({ network: tag + '-3' }));
      assert.deepEqual(Object.keys(reply), ['ok', 'expiresAt', 'resendAt']);
      assert.equal(
        (await C.confirm(db, auth, other, { code: code() }, options())).status,
        'assisted-review'
      );
      assert.equal((await auth.getUser(other.uid)).email, undefined);
      assert.equal((await link(other.uid)).verifiedContacts.email, '');
      assert.equal((await link(other.uid)).identityAssistancePending, true);
      assert.equal((await link(account.uid)).verifiedContacts.email, added);
    } finally {
      await auth.deleteUsers(uids).catch(() => {});
      await deleteApp(app);
    }
  }
);
