const test = require('node:test'),
  assert = require('node:assert/strict'),
  { handle } = require('./my-mwa-api');
function env() {
  const req = {
      path: '/api/my-mwa/activate',
      method: 'POST',
      body: {},
      is: () => true,
      get: (key) =>
        ({
          Origin: 'https://example.invalid',
          Authorization: 'Bearer synthetic',
          'X-Firebase-AppCheck': 'synthetic-app'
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
  const token = {
    uid: 'u',
    email: 'u@example.invalid',
    email_verified: false,
    firebase: { sign_in_provider: 'password' }
  };
  let reads = 0;
  return {
    req,
    res,
    token,
    get reads() {
      return reads;
    },
    options: {
      origins: new Set(['https://example.invalid']),
      db: {
        doc() {
          reads++;
          throw Error('No unauthorised data reads');
        }
      },
      getAuth: () => ({
        verifyIdToken: async (_, revoked) => {
          assert.equal(revoked, true);
          return token;
        },
        getUser: async () => ({ uid: 'u', email: token.email, emailVerified: false })
      }),
      getAppCheck: () => ({ verifyToken: async () => ({ appId: 'synthetic' }) })
    }
  };
}
test('registration rejects missing App Check, anonymous/unverified identity and cross-origin JSON', async () => {
  for (const change of ['appcheck', 'origin', 'unverified', 'invalidapp']) {
    const e = env();
    if (change === 'appcheck')
      e.req.get = (key) =>
        key === 'X-Firebase-AppCheck'
          ? ''
          : key === 'Origin'
            ? 'https://example.invalid'
            : 'Bearer synthetic';
    if (change === 'origin') e.req.get = () => '';
    if (change === 'invalidapp')
      e.options.getAppCheck = () => ({
        verifyToken: async () => {
          throw Error('invalid');
        }
      });
    await handle(e.req, e.res, e.options);
    assert.ok([401, 403].includes(e.res.code));
    assert.equal(e.reads, 0);
    assert.doesNotMatch(e.res.body.error, /No unauthorised/);
  }
});

test('CMS cannot broker member Stripe checkout, reconciliation or emailed codes', async () => {
  for (const path of [
    '/renewal/payment/checkout',
    '/renewal/payment/reconcile',
    '/payment/checkout',
    '/payment/reconcile',
    '/reinstatement/payment/checkout',
    '/reinstatement/payment/reconcile',
    '/email-code/send',
    '/email-code/confirm',
    '/recovery/start',
    '/recovery/confirm'
  ]) {
    const e = env();
    e.req.path = '/api/my-mwa' + path;
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 404);
    assert.equal(e.reads, 0);
  }
});

test('signed-out recovery still needs website verification and is off by default', async () => {
  for (const verified of [false, true]) {
    const e = env(),
      get = e.req.get;
    e.req.path = '/api/my-mwa/recovery/start';
    e.req.body = { code: 'ABCDE-FGHJK-23456', email: 'new@example.invalid' };
    e.options.allowEmailCode = true;
    e.options.emailCode = { key: 'k'.repeat(40) };
    if (!verified) e.req.get = (key) => (key === 'X-Firebase-AppCheck' ? '' : get(key));
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, verified ? 503 : 401);
    assert.equal(e.reads, 0);
  }
});

test('password gateway accepts only allowlisted runtime config and uses the trusted GFE hop for rate limiting', async () => {
  const P = require('./community-password'),
    original = P.login,
    e = env();
  let captured;
  e.req.path = '/api/my-mwa/password-login';
  e.req.headers = { 'x-forwarded-for': '198.51.100.77, 203.0.113.88' };
  e.req.ip = '198.51.100.77';
  e.req.body = { identifier: 'user@example.invalid', password: 'RAW-PASSWORD' };
  e.options.allowPasswordLogin = true;
  e.options.gatewayConfig = {
    enabled: true,
    apiKey: 'runtime-key',
    unexpected: 'must-not-propagate',
    password: 'must-not-propagate'
  };
  P.login = async (_db, _auth, _body, options) => {
    captured = options;
    return { customToken: 'synthetic' };
  };
  try {
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 200);
    assert.equal(captured.network, '203.0.113.88');
    assert.equal(captured.apiKey, 'runtime-key');
    assert.equal(captured.unexpected, undefined);
    assert.equal(captured.password, undefined);
    assert.equal(e.reads, 0);
  } finally {
    P.login = original;
  }
});

test('CMS cannot broker mobile-only credential writes', async () => {
  const e = env();
  e.req.path = '/api/my-mwa/mobile-password';
  await handle(e.req, e.res, e.options);
  assert.equal(e.res.code, 404);
  assert.equal(e.reads, 0);
});
