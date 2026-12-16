const test = require('node:test'),
  assert = require('node:assert/strict'),
  G = require('./membership-guest-payments');
const site = 'https://refreshed.muhammadiwelfare.org.au';
async function call(overrides = {}, args = {}) {
  const headers = { Origin: site, 'X-Firebase-AppCheck': 'good', ...overrides.headers },
    res = {
      code: 200,
      set() {},
      status(n) {
        this.code = n;
        return this;
      },
      json(v) {
        this.body = v;
        return this;
      }
    };
  await G.handle(
    {
      method: 'POST',
      path: '/api/membership-fee/find',
      body: { contact: 'a@example.invalid', surname: 'X' },
      get: (k) => headers[k],
      is: () => true,
      ...overrides
    },
    res,
    {
      origins: new Set([site]),
      getAppCheck: () => ({
        verifyToken: async (t) => {
          if (t !== 'good') throw Error('bad token');
        }
      }),
      db: {
        doc() {
          throw Error('SECRET internal detail');
        }
      },
      ...args
    }
  );
  return res;
}
test('names are masked to a first name and surname initial', () => {
  assert.equal(G.maskedName({ firstName: 'Ali', lastName: 'Hussain' }), 'Ali H.');
  assert.equal(
    G.maskedName({ firstName: 'Ali', preferredName: 'Abu', lastName: 'hussain' }),
    'Abu H.'
  );
  assert.equal(G.maskedName({}), 'Member');
});
test('only the MWA website, with its security check, can use fee payment, and only when switched on', async () => {
  const flags = [
      'MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED',
      'MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED'
    ],
    before = flags.map((k) => process.env[k]);
  try {
    flags.forEach((k) => delete process.env[k]);
    assert.equal((await call()).code, 503);
    flags.forEach((k) => (process.env[k] = 'true'));
    assert.equal((await call({ method: 'GET' })).code, 405);
    assert.equal((await call({ headers: { Origin: 'https://evil.example' } })).code, 403);
    assert.equal((await call({ headers: { 'X-Firebase-AppCheck': '' } })).code, 401);
    assert.equal((await call({ body: { contact: 'x'.repeat(5000) } })).code, 400);
    assert.equal((await call({ path: '/api/membership-fee/other' })).code, 404);
    assert.equal((await call({ path: '/api/membership-fee/checkout' })).code, 503);
    const hidden = await call();
    assert.equal(hidden.code, 503);
    assert.doesNotMatch(hidden.body.error, /SECRET/);
  } finally {
    flags.forEach((k, i) =>
      before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])
    );
  }
});
