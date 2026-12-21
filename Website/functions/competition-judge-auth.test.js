'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const A = require('./competition-judge-auth'),
  R = require('./competition-judge-registration');
const id = 'contest',
  email = 'judge@example.org',
  secret = 's'.repeat(40);
function harness() {
  const records = new Map([
    ['competitions/' + id, { status: 'eligibility-review', config: { name: 'MWA Logo Design' } }],
    [
      R.ref({ doc: (path) => ({ path }) }, id, email).path,
      { email, active: true, status: 'invited', inviteExpiresAt: Date.now() + 60000 }
    ]
  ]);
  const snap = (path) => ({ exists: records.has(path), data: () => records.get(path) });
  const db = {
    doc: (path) => ({ path, get: async () => snap(path) }),
    runTransaction: async (work) =>
      work({
        get: async (ref) => snap(ref.path),
        set: (ref, value) => records.set(ref.path, value)
      })
  };
  const links = [],
    mails = [],
    auth = {
      generateSignInWithEmailLink: async (to, settings) => {
        links.push({ to, settings });
        return 'https://firebase.example/link?oobCode=hidden';
      }
    };
  const send = async (_db, mail) => {
    mails.push(mail);
  };
  return { db, records, auth, links, mails, send };
}
test('only an active invited judge receives a one-time link without email in return URL', async () => {
  const h = harness();
  assert.deepEqual(
    await A.start(h.db, h.auth, { competitionId: id, email }, '203.0.113.1', secret, h.send),
    { ok: true }
  );
  assert.equal(h.links.length, 1);
  assert.equal(h.links[0].to, email);
  assert.equal(h.links[0].settings.handleCodeInApp, true);
  assert.equal(h.links[0].settings.url.includes(email), false);
  assert.match(h.mails[0].body, /one-time link/);
  const other = await A.start(
    h.db,
    h.auth,
    { competitionId: id, email: 'other@example.org' },
    '203.0.113.2',
    secret,
    h.send
  );
  assert.deepEqual(other, { ok: true });
  assert.equal(h.mails.length, 1);
  h.records.get(R.ref(h.db, id, email).path).active = false;
  await A.start(h.db, h.auth, { competitionId: id, email }, '203.0.113.3', secret, h.send);
  assert.equal(h.mails.length, 1);
  h.records.get(R.ref(h.db, id, email).path).active = true;
  h.records.get(R.ref(h.db, id, email).path).inviteExpiresAt = Date.now() - 1;
  await A.start(h.db, h.auth, { competitionId: id, email }, '203.0.113.4', secret, h.send);
  assert.equal(h.mails.length, 1);
  const closed = harness();
  closed.records.get('competitions/' + id).status = 'cancelled';
  await A.start(
    closed.db,
    closed.auth,
    { competitionId: id, email },
    '203.0.113.5',
    secret,
    closed.send
  );
  assert.equal(closed.mails.length, 0);
});
test('rate limiting stops repeated requests before sending', async () => {
  const h = harness();
  for (let n = 0; n < 3; n++)
    await A.start(h.db, h.auth, { competitionId: id, email }, '203.0.113.' + n, secret, h.send);
  await assert.rejects(
    A.start(h.db, h.auth, { competitionId: id, email }, '203.0.113.9', secret, h.send),
    (error) => error.status === 429
  );
  assert.equal(h.mails.length, 3);
});
test('route requires site origin, JSON and App Check', async () => {
  const h = harness();
  const req = {
    method: 'POST',
    path: '/api/competitions/judge-auth/start',
    body: { competitionId: id, email },
    ip: '203.0.113.1',
    get: (name) =>
      name === 'Origin'
        ? 'https://refreshed.muhammadiwelfare.org.au'
        : name === 'X-Firebase-AppCheck'
          ? 'attested'
          : '',
    is: () => true
  };
  const makeRes = () => ({
    code: 200,
    set() {
      return this;
    },
    status(value) {
      this.code = value;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    }
  });
  const deps = {
    db: h.db,
    getAuth: () => h.auth,
    origins: new Set(['https://refreshed.muhammadiwelfare.org.au']),
    secret,
    verifyAppCheck: async (token) => {
      if (token !== 'attested')
        throw Object.assign(Error('Security check required.'), { status: 403 });
    },
    sendEmail: h.send
  };
  let res = makeRes();
  await A.handle(req, res, deps);
  assert.equal(res.code, 200);
  assert.equal(h.mails.length, 1);
  res = makeRes();
  await A.handle(
    { ...req, get: (name) => (name === 'Origin' ? 'https://evil.example' : req.get(name)) },
    res,
    deps
  );
  assert.equal(res.code, 403);
  res = makeRes();
  await A.handle(
    { ...req, get: (name) => (name === 'X-Firebase-AppCheck' ? '' : req.get(name)) },
    res,
    deps
  );
  assert.equal(res.code, 403);
});
