const test = require('node:test'),
  assert = require('node:assert/strict');
const C = require('./enquiries-core'),
  A = require('./enquiries-api'),
  G = require('./enquiries-gmail');

test('Gmail OAuth secrets are defined via Secret Manager, cached in-memory only, and isolated from Firestore', async () => {
  assert.deepEqual(
    G.mailSecrets.map((s) => s.name),
    ['GMAIL_OAUTH_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_SECRET', 'GMAIL_OAUTH_REFRESH_TOKEN']
  );
  const prevId = process.env.GMAIL_OAUTH_CLIENT_ID,
    prevSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET,
    prevRefresh = process.env.GMAIL_OAUTH_REFRESH_TOKEN,
    prevFetch = global.fetch;
  let tokenCalls = 0,
    dbWrites = 0;
  const db = {
    doc: () => ({
      set: async () => {
        dbWrites++;
      },
      update: async () => {
        dbWrites++;
      },
      get: async () => ({ data: () => ({}) })
    })
  };
  try {
    G.resetTokenCache();
    delete process.env.GMAIL_OAUTH_CLIENT_ID;
    delete process.env.GMAIL_OAUTH_CLIENT_SECRET;
    delete process.env.GMAIL_OAUTH_REFRESH_TOKEN;
    await assert.rejects(G.tokenFor(db), (e) => e.status === 409);

    process.env.GMAIL_OAUTH_CLIENT_ID = 'synthetic.apps.googleusercontent.com';
    process.env.GMAIL_OAUTH_CLIENT_SECRET = 'synthetic-client-secret';
    process.env.GMAIL_OAUTH_REFRESH_TOKEN = 'synthetic-refresh-token';
    global.fetch = async (url) => {
      tokenCalls++;
      assert.equal(String(url), 'https://oauth2.googleapis.com/token');
      return {
        ok: true,
        json: async () => ({ access_token: 'mem-access-token', expires_in: 3600 })
      };
    };
    assert.equal(await G.tokenFor(db, { now: 1000 }), 'mem-access-token');
    assert.equal(await G.tokenFor(db, { now: 2000 }), 'mem-access-token');
    assert.equal(tokenCalls, 1, 'second call reuses in-memory access token');
    assert.equal(dbWrites, 0, 'no OAuth tokens are ever written to Firestore');

    // invalid_grant clears cache and marks non-secret connection status disconnected
    G.resetTokenCache();
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant' })
    });
    await assert.rejects(G.tokenFor(db, { now: 3000 }), (e) => e.oauthError === 'invalid_grant');
    assert.equal(dbWrites, 1);
  } finally {
    G.resetTokenCache();
    global.fetch = prevFetch;
    if (prevId === undefined) delete process.env.GMAIL_OAUTH_CLIENT_ID;
    else process.env.GMAIL_OAUTH_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.GMAIL_OAUTH_CLIENT_SECRET;
    else process.env.GMAIL_OAUTH_CLIENT_SECRET = prevSecret;
    if (prevRefresh === undefined) delete process.env.GMAIL_OAUTH_REFRESH_TOKEN;
    else process.env.GMAIL_OAUTH_REFRESH_TOKEN = prevRefresh;
  }
});

test('in-app OAuth callback and credential upload actions are retired (410) and status omits secrets', async () => {
  const actor = {
    uid: 'oauth-owner',
    email: C.OWNER,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  };
  const origins = new Set([C.SITE]);
  const db = {
    doc: (path) => ({
      get: async () => ({
        exists: true,
        data: () =>
          path.startsWith('users/')
            ? { role: 'admin', email: actor.email }
            : {
                connected: true,
                mailbox: C.DEFAULT_MAILBOX,
                lastSyncedAt: '2026-12-09T00:00:00.000Z'
              }
      })
    }),
    collection: () => ({
      where: () => ({ count: () => ({ get: async () => ({ data: () => ({ count: 0 }) }) }) })
    })
  };
  const auth = () => ({ verifyIdToken: async () => actor });
  const response = () => ({
    code: 200,
    headers: {},
    status(code) {
      this.code = code;
      return this;
    },
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    }
  });

  let res = response();
  await A.handle({ path: '/api/enquiries/oauth/callback', method: 'GET', get: () => null }, res, {
    db,
    getAuth: auth,
    origins
  });
  assert.equal(res.code, 410);
  assert.equal(res.headers['Cache-Control'], 'no-store');

  for (const action of ['configure', 'connect', 'disconnect']) {
    res = response();
    await A.handle(
      {
        path: '/api/enquiries/mailbox',
        method: 'POST',
        is: () => true,
        get: (name) =>
          name === 'Origin' ? C.SITE : name === 'Authorization' ? 'Bearer token' : null,
        body: { action }
      },
      res,
      { db, getAuth: auth, origins }
    );
    assert.equal(res.code, 410, `expected 410 for retired action ${action}`);
  }

  res = response();
  await A.handle(
    {
      path: '/api/enquiries/mailbox',
      method: 'GET',
      is: () => true,
      get: (name) => (name === 'Authorization' ? 'Bearer token' : null)
    },
    res,
    { db, getAuth: auth, origins }
  );
  assert.equal(res.code, 200);
  assert.equal(res.body.managedVia, 'secret-manager');
  assert.equal(res.body.sender, C.DEFAULT_MAILBOX);
  assert.equal(res.body.refreshToken, undefined);
  assert.equal(res.body.clientSecret, undefined);
  assert.equal(res.body.callback, undefined);
});

test('websiteCmsApi does not bind Gmail OAuth secrets while mail workers do', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const indexSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const donationsSrc = fs.readFileSync(path.join(__dirname, 'donations-runtime.js'), 'utf8');
  const cmsMatch = indexSrc.match(/exports\.websiteCmsApi\s*=\s*onRequest\(\s*\{([^}]+)\}/);
  assert.ok(cmsMatch, 'websiteCmsApi definition found');
  assert.doesNotMatch(cmsMatch[1], /mailSecrets|GMAIL_OAUTH/);
  assert.match(indexSrc, /exports\.enquiriesMailWorker\s*=[\s\S]*?secrets:\s*mailSecrets/);
  assert.match(indexSrc, /exports\.niazNotificationWorker\s*=[\s\S]*?secrets:\s*mailSecrets/);
  assert.match(
    donationsSrc,
    /exports\.donationSandboxWorker\s*=[\s\S]*?secrets:\s*\[\s*key\s*,\s*manageSecret\s*,\s*\.\.\.mailSecrets\s*\]/
  );
  const donationApiMatch = donationsSrc.match(
    /exports\.donationSandboxApi\s*=\s*onRequest\(\s*\{([^}]+)\}/
  );
  assert.ok(donationApiMatch, 'donationSandboxApi definition found');
  assert.doesNotMatch(donationApiMatch[1], /mailSecrets|GMAIL_OAUTH/);
});
