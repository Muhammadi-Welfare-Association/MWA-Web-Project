const test = require('node:test'),
  assert = require('node:assert/strict');
const A = require('./enquiries-api'),
  G = require('./enquiries-gmail'),
  C = require('./enquiries-core');

test('mailbox POST actions enforce MWA origin allowlist and reject retired OAuth mutations', async () => {
  const custom = 'https://refreshed.muhammadiwelfare.org.au',
    origins = new Set([C.SITE, custom]);
  const db = {
    doc: (path) => ({
      get: async () => ({
        exists: true,
        data: () => (path.startsWith('users/') ? { role: 'admin', email: C.OWNER } : {})
      })
    })
  };
  const getAuth = () => ({
    verifyIdToken: async () => ({
      uid: 'owner',
      email: C.OWNER,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    })
  });
  let calls = 0;
  const original = G.mailboxAction;
  G.mailboxAction = async (_db, _actor, input) => {
    calls++;
    if (['configure', 'connect', 'disconnect'].includes(input.action))
      throw C.fault(410, 'Managed in Secret Manager.');
    return { ok: true };
  };
  const run = async (origin, action) => {
    const req = {
      path: '/api/enquiries/mailbox',
      method: 'POST',
      body: { action },
      is: () => true,
      get: (key) => (key === 'Origin' ? origin : key === 'Authorization' ? 'Bearer test' : null)
    };
    const res = {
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
      json(value) {
        this.body = value;
        return this;
      }
    };
    await A.handle(req, res, { db, getAuth, origins });
    return res;
  };
  try {
    assert.equal((await run(custom, 'retry-notifications')).code, 200);
    assert.equal(calls, 1);
    assert.equal((await run(C.SITE, 'retry-notifications')).code, 200);
    assert.equal(calls, 2);
    assert.equal((await run('https://unrelated.example', 'retry-notifications')).code, 403);
    assert.equal(calls, 2);
    assert.equal((await run(C.SITE, 'connect')).code, 410);
    assert.equal(calls, 3);
    assert.equal((await run(custom, 'configure')).code, 410);
    assert.equal(calls, 4);
  } finally {
    G.mailboxAction = original;
  }
});
