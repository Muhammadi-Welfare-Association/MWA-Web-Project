const test = require('node:test'),
  assert = require('node:assert/strict');
const S = require('./mwa-ai-settings');
const { LIMITS, usageDay } = require('./mwa-ai-usage');
const OWNER = 'admin@muhammadiwelfare.org.au';
const token = { uid: 'owner', email: OWNER, email_verified: true };
const actor = { uid: 'owner', token };
function database() {
  const data = new Map([['users/owner', { role: 'admin', email: OWNER }]]),
    audit = [];
  const ref = (path) => ({
    path,
    get: async () => ({ exists: data.has(path), data: () => data.get(path) })
  });
  return {
    data,
    audit,
    doc: ref,
    collection: () => ({ doc: () => ({ audit: true }) }),
    runTransaction: async (fn) =>
      fn({
        get: (r) => r.get(),
        set: (r, value) => data.set(r.path, value),
        create: (r, value) => audit.push(value)
      })
  };
}
function response() {
  const res = { code: 200, set() {} };
  res.status = (code) => ((res.code = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
}
test('on until changed; a change is saved, audited and protected from stale saves', async () => {
  const db = database(),
    now = Date.now();
  db.data.set('_mwaAiUsage/global', { day: usageDay(now), count: 12 });
  const first = await S.view(db, actor, now);
  assert.deepEqual([first.enabled, first.revision], [true, 0]);
  assert.deepEqual(first.usage, { today: 12, limit: LIMITS.site });
  const saved = await S.save(db, actor, { enabled: false, revision: 0 }, now);
  assert.deepEqual([saved.enabled, saved.revision], [false, 1]);
  assert.equal(db.audit.length, 1);
  assert.equal(db.audit[0].action, 'khadim.disabled');
  assert.equal(db.audit[0].userId, 'owner');
  await assert.rejects(S.save(db, actor, { enabled: true, revision: 0 }, now), { status: 409 });
  await assert.rejects(S.save(db, actor, { enabled: 'yes', revision: 1 }, now), { status: 400 });
  assert.equal(db.audit.length, 1);
});
test('people without Tools & Automation access can neither view nor change the switch', async () => {
  const db = database(),
    other = { uid: 'x', token: { uid: 'x', email: 'x@example.org', email_verified: true } };
  await assert.rejects(S.view(db, other), { status: 403 });
  await assert.rejects(S.save(db, other, { enabled: false, revision: 0 }), { status: 403 });
  assert.equal(db.data.has(S.PATH), false);
});
test('public status returns one boolean; the admin route needs sign-in and the MWA origin', async () => {
  const db = database();
  db.data.set(S.PATH, { enabled: false, revision: 3, updatedBy: 'owner' });
  assert.deepEqual((await S.status(db, response())).body, { enabled: false });
  const request = (method, headers = {}) => ({
    method,
    get: (name) => headers[name],
    is: () => true,
    body: { enabled: true, revision: 3 }
  });
  const deps = { db, origins: new Set(['https://mwa.test']), getAuth: () => assert.fail('auth') };
  assert.equal((await S.handle(request('GET'), response(), deps)).code, 401);
  const foreign = request('POST', { Origin: 'https://evil.test', Authorization: 'Bearer x' });
  assert.equal((await S.handle(foreign, response(), deps)).code, 403);
});
