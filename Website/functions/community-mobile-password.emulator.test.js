const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth'),
  { randomUUID } = require('node:crypto'),
  { createRequire } = require('node:module'),
  path = require('node:path'),
  S = require('./community-mobile-password'),
  Store = require('./my-mwa-store'),
  Model = require('./my-mwa-model'),
  P = require('./community-password'),
  M = require('./community-identity');
const clientRequire = createRequire(path.resolve(__dirname, '../package.json')),
  { initializeApp: clientApp, deleteApp: deleteClient } = clientRequire('firebase/app'),
  Auth = clientRequire('firebase/auth');
test(
  'mobile-first setup and recovery preserve one UID/person, never store credentials, serialize changes and protect email/admin/reviewed identities',
  {
    timeout: 120000,
    skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST
  },
  async () => {
    const projectId = 'demo-mwa-auth',
      name = 'mobile-first-' + randomUUID(),
      app = initializeApp({ projectId }, name),
      db = getFirestore(app),
      admin = getAuth(app),
      apiKey = 'local-emulator-key',
      client = clientApp({ projectId, apiKey, authDomain: 'localhost' }, name),
      auth = Auth.getAuth(client),
      host = process.env.FIREBASE_AUTH_EMULATOR_HOST,
      phone = '+61412345002',
      password = 'First-Managed-Password-2026',
      next = 'Recovered-Managed-Password-2026';
    Auth.connectAuthEmulator(auth, 'http://' + host, { disableWarnings: true });
    const previousFlag = process.env.MWA_COMMUNITY_MOBILE_PASSWORD_ENABLED;
    process.env.MWA_COMMUNITY_MOBILE_PASSWORD_ENABLED = 'true';
    let nativeToken;
    const fixtureUids = new Set();
    async function sms(number = phone) {
      const response = await fetch(
          `http://${host}/identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: number, recaptchaToken: 'emulator-only' })
          }
        ),
        sent = await response.json(),
        codes = await (
          await fetch(`http://${host}/emulator/v1/projects/${projectId}/verificationCodes`)
        ).json(),
        code = codes.verificationCodes.find((v) => v.sessionInfo === sent.sessionInfo);
      assert.ok(code);
      // The Node entry omits phone credentials; the real emulator REST API issues a native phone token.
      const sign = await fetch(
        `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionInfo: sent.sessionInfo, code: code.code })
        }
      );
      assert.equal(sign.ok, true);
      const signed = await sign.json();
      nativeToken = signed.idToken;
      const token = await admin.verifyIdToken(signed.idToken, true),
        user = await admin.getUser(token.uid);
      fixtureUids.add(token.uid);
      return {
        ...Model.identity(token, user, { recent: true }),
        provider: token.firebase.sign_in_provider,
        authTime: token.auth_time
      };
    }
    async function route(body, backend = admin) {
      const req = {
          path: '/api/my-mwa/mobile-password',
          method: 'POST',
          body,
          ip: '127.0.0.1',
          is: () => true,
          get: (key) =>
            ({
              Origin: 'https://example.invalid',
              Authorization: 'Bearer ' + nativeToken,
              'X-Firebase-AppCheck': 'local-fixture'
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
      await require('./my-mwa-api').handle(req, res, {
        db,
        getAuth: () => backend,
        origins: new Set(['https://example.invalid']),
        getAppCheck: () => ({ verifyToken: async () => ({ appId: 'fixture' }) }),
        allowPasswordLogin: true
      });
      return res;
    }
    let createdUid;
    async function resetSyntheticLimits() {
      await db
        .doc(
          '_communityPasswordLimits/' + M.hash(['identifier', 'mobile-credential:' + createdUid])
        )
        .delete();
    }
    try {
      let who = await sms();
      const uid = who.uid;
      createdUid = uid;
      await Store.activate(db, who, {
        privacyAccepted: true,
        profile: { firstName: 'Mobile', lastName: 'Synthetic' }
      });
      const linkRef = db.doc('_communityAccountLinks/' + uid),
        before = (await linkRef.get()).data(),
        personId = before.personId,
        personBefore = (await db.doc('communityPeople/' + personId).get()).data();
      assert.equal((await Store.session(db, who)).accountStatus, 'password-required');
      assert.equal((await admin.getUser(uid)).email, undefined);
      const value = {
        action: 'setup',
        confirmed: true,
        operationId: 'setup-' + randomUUID(),
        password
      };
      await assert.rejects(S.change(db, admin, who, value, { enabled: false }), { status: 503 });
      let release, started;
      const gate = new Promise((r) => {
          release = r;
        }),
        ready = new Promise((r) => {
          started = r;
        });
      let updates = 0;
      const controlled = {
        getUser: admin.getUser.bind(admin),
        verifyIdToken: admin.verifyIdToken.bind(admin),
        updateUser: async (...args) => {
          updates++;
          started();
          await gate;
          return admin.updateUser(...args);
        },
        revokeRefreshTokens: admin.revokeRefreshTokens.bind(admin)
      };
      const first = route(value, controlled);
      await Promise.race([
        ready,
        first.then((r) => assert.equal(r.code, 200, JSON.stringify(r.body)))
      ]);
      await assert.rejects(
        S.change(db, controlled, who, value, { enabled: true, network: 'local-test' }),
        { status: 409 }
      );
      await assert.rejects(
        S.change(
          db,
          controlled,
          who,
          { ...value, operationId: 'concurrent-other' },
          { enabled: true, network: 'local-test' }
        ),
        { status: 409 }
      );
      release();
      const initial = await first;
      assert.equal(initial.code, 200);
      assert.equal(initial.body.signInRequired, true);
      assert.equal(updates, 1);
      const user = await admin.getUser(uid);
      assert.equal(user.uid, uid);
      assert.equal(user.phoneNumber, phone);
      assert.equal(user.emailVerified, false);
      assert.match(user.email, /@mwa-login\.invalid$/);
      assert.equal((await linkRef.get()).data().verifiedContacts.email, '');
      let login = await P.login(
        db,
        admin,
        { identifier: phone, password },
        { enabled: true, apiKey }
      );
      await Auth.signInWithCustomToken(auth, login.customToken);
      assert.equal(auth.currentUser.uid, uid);
      let token = await admin.verifyIdToken(await auth.currentUser.getIdToken(true), true);
      await Store.credentialReady(db, Model.identity(token, await admin.getUser(uid)));
      assert.equal(
        (await Store.session(db, Model.identity(token, await admin.getUser(uid)))).kind,
        'non-member'
      );
      assert.equal((await linkRef.get()).data().personId, personId);
      await resetSyntheticLimits();
      who = await sms();
      assert.equal(
        (await S.change(db, admin, who, value, { enabled: true, network: 'local-test' })).replayed,
        true
      );
      await new Promise((r) => setTimeout(r, 1100));
      const oldToken = await auth.currentUser.getIdToken(true);
      const recovery = {
        action: 'recover',
        confirmed: true,
        operationId: 'recover-' + randomUUID(),
        password: next
      };
      await S.change(db, admin, who, recovery, { enabled: true, network: 'local-test' });
      await assert.rejects(admin.verifyIdToken(oldToken, true));
      await assert.rejects(
        P.login(db, admin, { identifier: phone, password }, { enabled: true, apiKey }),
        { status: 401 }
      );
      login = await P.login(
        db,
        admin,
        { identifier: phone, password: next },
        { enabled: true, apiKey }
      );
      await Auth.signInWithCustomToken(auth, login.customToken);
      assert.equal(auth.currentUser.uid, uid);
      assert.equal((await admin.getUser(uid)).email, user.email);
      assert.deepEqual((await db.doc('communityPeople/' + personId).get()).data(), personBefore);
      const operations = await db.collection('_communityRequests').get(),
        audit = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify([...operations.docs, ...audit.docs].map((d) => d.data())),
        /First-Managed-Password|Recovered-Managed-Password|passwordHash/
      );
      await resetSyntheticLimits();
      who = await sms();
      await linkRef.update({ identityAssistancePending: true });
      await assert.rejects(
        S.change(db, admin, who, { ...recovery, operationId: 'held' }, { enabled: true }),
        { status: 409 }
      );
      await linkRef.update({ identityAssistancePending: false });
      await db.doc('users/' + uid).set({ role: 'admin' });
      await assert.rejects(
        S.change(db, admin, who, { ...recovery, operationId: 'admin' }, { enabled: true }),
        { status: 409 }
      );
      await db.doc('users/' + uid).delete();
      await admin.updateUser(uid, {
        email: 'verified-' + uid + '@example.invalid',
        emailVerified: true
      });
      await assert.rejects(
        S.change(
          db,
          admin,
          who,
          { ...recovery, operationId: 'email-protected' },
          { enabled: true }
        ),
        { status: 409 }
      );
      assert.equal((await admin.getUser(uid)).emailVerified, true);
      assert.equal((await linkRef.get()).data().personId, personId);
      const resumedWho = await sms('+61412345003');
      await Store.activate(db, resumedWho, {
        privacyAccepted: true,
        profile: { firstName: 'Resume', lastName: 'Synthetic' }
      });
      const resumeValue = {
          action: 'setup',
          confirmed: true,
          operationId: 'resume-' + randomUUID(),
          password: 'Resume-Managed-Password-2026'
        },
        clock = Date.now(),
        broken = {
          getUser: admin.getUser.bind(admin),
          updateUser: async () => {
            throw Error('Synthetic provider interruption');
          },
          revokeRefreshTokens: admin.revokeRefreshTokens.bind(admin)
        };
      await assert.rejects(
        S.change(db, broken, resumedWho, resumeValue, { enabled: true, now: clock }),
        /Synthetic provider interruption/
      );
      const jobId = M.hash([
          'mobile-credential-operation',
          resumedWho.uid,
          resumeValue.operationId
        ]),
        reserved = (await db.doc('_communityRequests/' + jobId).get()).data();
      assert.equal(reserved.state, 'processing');
      await assert.rejects(
        S.change(db, admin, resumedWho, resumeValue, { enabled: true, now: clock + 1000 }),
        { status: 409 }
      );
      await S.change(db, admin, resumedWho, resumeValue, { enabled: true, now: clock + 60000 });
      assert.equal((await admin.getUser(resumedWho.uid)).email, reserved.alias);
      assert.equal(
        (await db.doc('_communityAccountLinks/' + resumedWho.uid).get()).data().personId,
        reserved.personId
      );
      assert.equal((await db.doc('_communityRequests/' + jobId).get()).data().state, 'complete');
      const allOperations = await db.collection('_communityRequests').get();
      assert.doesNotMatch(
        JSON.stringify(allOperations.docs.map((d) => d.data())),
        /First-Managed-Password|Recovered-Managed-Password|Resume-Managed-Password|passwordHash/
      );
    } finally {
      if (previousFlag === undefined) delete process.env.MWA_COMMUNITY_MOBILE_PASSWORD_ENABLED;
      else process.env.MWA_COMMUNITY_MOBILE_PASSWORD_ENABLED = previousFlag;
      await Auth.signOut(auth);
      for (const uid of fixtureUids) await admin.deleteUser(uid);
      await deleteClient(client);
      await deleteApp(app);
    }
  }
);
