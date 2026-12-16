const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { createRequire } = require('node:module');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth'),
  { randomUUID } = require('node:crypto');
const clientRequire = createRequire(path.resolve(__dirname, '../package.json')),
  { initializeApp: clientApp, deleteApp: deleteClient } = clientRequire('firebase/app'),
  Auth = clientRequire('firebase/auth');
const { handle } = require('./my-mwa-api');
test(
  'real local Auth email verification, password broker and phone linking keep one UID',
  { skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const projectId = 'demo-mwa-auth',
      apiKey = 'local-emulator-key',
      name = 'auth-flow-' + randomUUID(),
      app = initializeApp({ projectId }, name),
      db = getFirestore(app),
      admin = getAuth(app),
      client = clientApp({ projectId, apiKey, authDomain: 'localhost' }, name),
      auth = Auth.getAuth(client),
      host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    Auth.connectAuthEmulator(auth, 'http://' + host, { disableWarnings: true });
    const email = 'synthetic-' + randomUUID() + '@example.invalid',
      password = 'Local-Only-Test-Password-2026',
      origin = 'https://example.invalid';
    async function route(action, body, token) {
      const req = {
          path: '/api/my-mwa/' + action,
          method: body ? 'POST' : 'GET',
          body,
          ip: '127.0.0.1',
          is: () => true,
          get: (key) =>
            ({
              Origin: origin,
              'X-Firebase-AppCheck': 'emulator-fixture',
              Authorization: token ? 'Bearer ' + token : ''
            })[key]
        },
        res = {
          code: 200,
          set() {
            return this;
          },
          status(code) {
            this.code = code;
            return this;
          },
          json(body) {
            this.body = body;
            return this;
          }
        };
      await handle(req, res, {
        db,
        getAuth: () => admin,
        origins: new Set([origin]),
        getAppCheck: () => ({ verifyToken: async () => ({ appId: 'local-fixture' }) }),
        allowPasswordLogin: true,
        gatewayConfig: { enabled: true, apiKey }
      });
      return res;
    }
    try {
      const created = await Auth.createUserWithEmailAndPassword(
          auth,
          email,
          'Local-Bootstrap-Test-Only-2026'
        ),
        uid = created.user.uid;
      await admin.verifyIdToken(await created.user.getIdToken(true), true);
      const unverified = await route(
        'activate',
        { privacyAccepted: true, profile: { firstName: 'Real Auth', lastName: 'Synthetic' } },
        await created.user.getIdToken(true)
      );
      assert.equal(unverified.code, 403);
      await Auth.sendEmailVerification(created.user);
      const codes = await (
          await fetch(`http://${host}/emulator/v1/projects/${projectId}/oobCodes`)
        ).json(),
        code = codes.oobCodes.find(
          (row) => row.email === email && row.requestType === 'VERIFY_EMAIL'
        );
      assert.ok(code);
      await Auth.applyActionCode(auth, code.oobCode);
      await created.user.reload();
      let result = await route(
        'activate',
        { privacyAccepted: true, profile: { firstName: 'Real Auth', lastName: 'Synthetic' } },
        await created.user.getIdToken(true)
      );
      assert.equal(result.code, 200);
      result = await route('session', null, await created.user.getIdToken(true));
      assert.equal(result.body.accountStatus, 'password-required');
      assert.equal(result.body.passwordSetupRequired, true);
      assert.equal(result.body.profile, undefined);
      await Auth.updatePassword(created.user, password);
      let login = await route('password-login', { identifier: email, password });
      assert.equal(login.code, 200);
      await Auth.signInWithCustomToken(auth, login.body.customToken);
      assert.equal(auth.currentUser.uid, uid);
      await route('credential-ready', {}, await auth.currentUser.getIdToken(true));
      result = await route('session', null, await auth.currentUser.getIdToken(true));
      assert.equal(result.body.accountStatus, 'active');
      assert.equal(result.body.kind, 'non-member');
      assert.equal(result.body.membership, undefined);
      assert.deepEqual(result.body.benefits, []);
      const phone = '+61412345001';
      const send = await fetch(
        `http://${host}/identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phoneNumber: phone, recaptchaToken: 'emulator-only' })
        }
      );
      assert.equal(send.ok, true);
      const sms = await send.json();
      const records = await (
          await fetch(`http://${host}/emulator/v1/projects/${projectId}/verificationCodes`)
        ).json(),
        verification = records.verificationCodes.find((row) => row.phoneNumber === phone);
      assert.ok(verification);
      // The Node SDK omits phone credential helpers; exercise the real emulator REST link.
      const linked = await fetch(
        `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            idToken: await auth.currentUser.getIdToken(true),
            sessionInfo: sms.sessionInfo,
            code: verification.code
          })
        }
      );
      assert.equal(linked.ok, true);
      assert.equal((await linked.json()).localId, uid);
      login = await route('password-login', { identifier: email, password });
      assert.equal(login.code, 200);
      await Auth.signInWithCustomToken(auth, login.body.customToken);
      result = await route('link-mobile', {}, await auth.currentUser.getIdToken(true));
      assert.equal(result.code, 200);
      assert.equal(result.body.ok, true);
      login = await route('password-login', { identifier: '0412345001', password });
      assert.equal(login.code, 200);
      await Auth.signInWithCustomToken(auth, login.body.customToken);
      assert.equal(auth.currentUser.uid, uid);
      result = await route('session', null, await auth.currentUser.getIdToken(true));
      assert.equal(result.body.accountStatus, 'active');
      const users = await admin.listUsers();
      assert.equal(users.users.filter((row) => row.uid === uid).length, 1);
      assert.equal(users.users.length, 1);
      const wrong = await route('password-login', {
        identifier: email,
        password: 'Wrong-Password'
      });
      assert.equal(wrong.code, 401);
      assert.equal(wrong.body.customToken, undefined);
      const changedPassword = 'Local-Changed-Password-Test-2026';
      await Auth.updatePassword(auth.currentUser, changedPassword);
      const oldMobile = await route('password-login', { identifier: phone, password });
      assert.equal(oldMobile.code, 401);
      const newMobile = await route('password-login', {
        identifier: phone,
        password: changedPassword
      });
      assert.equal(newMobile.code, 200);
      await Auth.signInWithCustomToken(auth, newMobile.body.customToken);
      assert.equal(auth.currentUser.uid, uid);
      const newEmail = await route('password-login', {
        identifier: email,
        password: changedPassword
      });
      assert.equal(newEmail.code, 200);
    } finally {
      await Auth.signOut(auth);
      await deleteClient(client);
      await db.terminate();
      await deleteApp(app);
    }
  }
);
