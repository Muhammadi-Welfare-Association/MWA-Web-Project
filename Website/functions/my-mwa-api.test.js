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

test('CMS cannot broker member Stripe checkout or reconciliation', async () => {
  for (const path of [
    '/renewal/payment/checkout',
    '/renewal/payment/reconcile',
    '/payment/checkout',
    '/payment/reconcile',
    '/reinstatement/payment/checkout',
    '/reinstatement/payment/reconcile'
  ]) {
    const e = env();
    e.req.path = '/api/my-mwa' + path;
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 404);
    assert.equal(e.reads, 0);
  }
});
