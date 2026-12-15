const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { createRequire } = require('node:module'),
  path = require('node:path'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth'),
  S = require('./community-email-contact'),
  Store = require('./my-mwa-store'),
  Model = require('./my-mwa-model'),
  P = require('./community-password'),
  M = require('./community-identity');
const clientRequire = createRequire(path.resolve(__dirname, '../package.json')),
  { initializeApp: clientApp, deleteApp: deleteClient } = clientRequire('firebase/app'),
  Auth = clientRequire('firebase/auth');
test(
  'real native verified email changes preserve mobile/email accounts, reject collisions/stale intents and revoke old sessions',
  {
    timeout: 120000,
    skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST
  },
  async () => {
    const projectId = 'demo-mwa-auth',
      apiKey = 'local-emulator-key',
      name = 'email-contact-' + randomUUID(),
      app = initializeApp({ projectId }, name),
      db = getFirestore(app),
      admin = getAuth(app),
      client = clientApp({ projectId, apiKey, authDomain: 'localhost' }, name),
      auth = Auth.getAuth(client),
      host = process.env.FIREBASE_AUTH_EMULATOR_HOST,
      password = 'Native-Managed-Password-2026',
      uids = [];
    Auth.connectAuthEmulator(auth, 'http://' + host, { disableWarnings: true });
    const options = { enabled: true },
      oldFlag = process.env.MWA_COMMUNITY_EMAIL_CONTACT_ENABLED;
    process.env.MWA_COMMUNITY_EMAIL_CONTACT_ENABLED = 'true';
    async function login(identifier) {
      const result = await P.login(
        db,
        admin,
        { identifier, password },
        { enabled: true, apiKey, network: name }
      );
      await Auth.signInWithCustomToken(auth, result.customToken);
      const token = await admin.verifyIdToken(await auth.currentUser.getIdToken(true), true);
      return {
        who: Model.identity(token, await admin.getUser(token.uid), { recent: true }),
        token
      };
    }
    async function route(action, body) {
      const bearer = await auth.currentUser.getIdToken(true),
        res = {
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
        };
      await require('./my-mwa-api').handle(
        {
          method: 'POST',
          path: '/api/my-mwa/email-contact/' + action,
          body: { accountUid: auth.currentUser.uid, ...body },
          ip: '127.0.0.1',
          is: () => true,
          get: (k) =>
            ({
              Origin: 'https://example.invalid',
              'X-Firebase-AppCheck': 'local-only',
              Authorization: 'Bearer ' + bearer
            })[k]
        },
        res,
        {
          db,
          getAuth: () => admin,
          origins: new Set(['https://example.invalid']),
          getAppCheck: () => ({ verifyToken: async () => ({ appId: 'local-only' }) })
        }
      );
      return res;
    }
    try {
      for (const mobileFirst of [true, false]) {
        const oldEmail = mobileFirst
            ? randomUUID() + '@mwa-login.invalid'
            : 'old-' + randomUUID() + '@example.invalid',
          newEmail = 'new-' + randomUUID() + '@example.invalid',
          mobile = mobileFirst ? '+61412345004' : '',
          user = await admin.createUser({
            email: oldEmail,
            emailVerified: !mobileFirst,
            password,
            ...(mobile ? { phoneNumber: mobile } : {})
          }),
          uid = user.uid;
        uids.push(uid);
        await Store.activate(
          db,
          { uid, email: mobileFirst ? '' : oldEmail, mobile, passwordAuthenticated: true },
          { privacyAccepted: true, profile: { firstName: 'Verified Email', lastName: 'Synthetic' } }
        );
        if (mobileFirst)
          await db
            .doc('_communityAccountLinks/' + uid)
            .update({ passwordCredentialMode: 'mobile-alias', credentialAlias: oldEmail });
        const before = (await db.doc('_communityAccountLinks/' + uid).get()).data(),
          personId = before.personId,
          op = { email: newEmail, operationId: randomUUID(), confirmed: true };
        let signed = await login(mobile || oldEmail);
        await assert.rejects(
          () => S.prepare(db, admin, { ...signed.who, passwordAuthenticated: false }, op, options),
          { status: 403 }
        );
        assert.equal((await route('prepare', { ...op, accountUid: 'another-uid' })).code, 409);
        const prepared = await route('prepare', op);
        assert.equal(prepared.code, 200, JSON.stringify(prepared.body));
        assert.equal((await route('prepare', op)).body.replayed, true);
        assert.equal(
          (await db.doc('communityPeople/' + personId).get()).data().profile.email,
          mobileFirst ? '' : oldEmail
        );
        assert.equal(
          (
            await route('prepare', {
              ...op,
              email: 'other@example.invalid',
              operationId: randomUUID()
            })
          ).code,
          409
        );
        // Native Firebase verifies ownership before changing the existing UID's email; it keeps the managed password.
        await Auth.verifyBeforeUpdateEmail(auth.currentUser, newEmail);
        const codes = await (
            await fetch(`http://${host}/emulator/v1/projects/${projectId}/oobCodes`)
          ).json(),
          code = codes.oobCodes.find(
            (v) => v.newEmail === newEmail && v.requestType === 'VERIFY_AND_CHANGE_EMAIL'
          );
        assert.ok(code, JSON.stringify(codes));
        await Auth.applyActionCode(auth, code.oobCode);
        assert.equal((await admin.getUserByEmail(newEmail)).uid, uid);
        await assert.rejects(
          () => S.complete(db, admin, signed.who, { confirmed: true }, options),
          { status: mobileFirst ? 400 : 403 }
        );
        signed = await login(newEmail);
        assert.equal(signed.who.uid, uid);
        if (!mobileFirst)
          await assert.rejects(() => Store.session(db, signed.who), { status: 403 });
        const tokenBefore = await auth.currentUser.getIdToken(true);
        // Auth emulator revocation timestamps have whole-second resolution.
        await new Promise((resolve) => setTimeout(resolve, 1100));
        const complete = await route('complete', { confirmed: true });
        assert.equal(complete.code, 200, JSON.stringify(complete.body));
        await assert.rejects(() => admin.verifyIdToken(tokenBefore, true), {
          code: 'auth/id-token-revoked'
        });
        const link = (await db.doc('_communityAccountLinks/' + uid).get()).data(),
          person = (await db.doc('communityPeople/' + personId).get()).data();
        assert.equal(link.personId, personId);
        assert.equal(link.verifiedContacts.email, newEmail);
        assert.equal(link.credentialAlias, undefined);
        assert.equal(person.profile.email, newEmail);
        if (!mobileFirst)
          assert.equal(
            (await db.doc('_communityLoginIdentifiers/' + M.hash(['email', oldEmail])).get())
              .exists,
            false
          );
        assert.equal(
          (await db.doc('_communityLoginIdentifiers/' + M.hash(['email', newEmail])).get()).data()
            .uid,
          uid
        );
        signed = await login(newEmail);
        assert.equal((await Store.session(db, signed.who)).accountStatus, 'active');
        assert.equal((await route('complete', { confirmed: true })).body.replayed, true);
        if (mobileFirst) assert.equal((await login(mobile)).who.uid, uid);
        const history = await db
          .collection('_communityContactHistory')
          .where('personId', '==', personId)
          .get();
        assert.equal(history.size, 1);
        assert.equal(history.docs[0].data().replacement, newEmail);
        const contactJob = (
          await db.doc('_communityRequests/' + M.hash(['email-contact-intent', uid])).get()
        ).data();
        assert.equal(JSON.stringify(contactJob).includes(password), false);
        signed = await login(newEmail);
        const collision = 'collision-' + randomUUID() + '@example.invalid',
          other = await admin.createUser({ email: collision, password, emailVerified: true });
        uids.push(other.uid);
        await assert.rejects(
          () =>
            S.prepare(
              db,
              admin,
              signed.who,
              { ...op, email: collision, operationId: randomUUID() },
              options
            ),
          { status: 409 }
        );
        const shared = 'shared-' + randomUUID() + '@example.invalid';
        await db
          .doc('_communityContactIndex/' + M.hash(['email', shared]))
          .set({ personIds: ['another-person'] });
        await assert.rejects(
          () =>
            S.prepare(
              db,
              admin,
              signed.who,
              { ...op, email: shared, operationId: randomUUID() },
              options
            ),
          { status: 409 }
        );
        const later = 'later-' + randomUUID() + '@example.invalid';
        if (mobile) {
          // The mobile was verified moments ago, so replacing the email has to wait.
          await assert.rejects(
            () =>
              S.prepare(
                db,
                admin,
                signed.who,
                { ...op, email: later, operationId: randomUUID() },
                options
              ),
            { status: 409, message: /can be changed from/ }
          );
          await db
            .doc('_communityAccountLinks/' + uid)
            .update({ 'contactVerifiedAt.mobile': '2026-01-01T00:00:00.000Z' });
        }
        await S.prepare(
          db,
          admin,
          signed.who,
          { ...op, email: later, operationId: randomUUID() },
          options
        );
        await admin.updateUser(uid, { email: later, emailVerified: true });
        signed = await login(later);
        await assert.rejects(
          () =>
            S.complete(
              db,
              admin,
              signed.who,
              { confirmed: true },
              { ...options, now: Date.now() + 25 * 60 * 60000 }
            ),
          { status: 409 }
        );
        await db.doc('communityPeople/' + personId).update({ revision: person.revision + 10 });
        await assert.rejects(
          () => S.complete(db, admin, signed.who, { confirmed: true }, options),
          { status: 409 }
        );
        assert.equal(
          (await db.doc('_communityAccountLinks/' + uid).get()).data().verifiedContacts.email,
          newEmail
        );
      }
    } finally {
      if (oldFlag === undefined) delete process.env.MWA_COMMUNITY_EMAIL_CONTACT_ENABLED;
      else process.env.MWA_COMMUNITY_EMAIL_CONTACT_ENABLED = oldFlag;
      await Auth.signOut(auth);
      for (const uid of uids) await admin.deleteUser(uid);
      await deleteClient(client);
      await db.terminate();
      await deleteApp(app);
    }
  }
);
