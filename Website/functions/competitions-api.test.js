'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { handle } = require('./competitions-api');
function harness(email = 'admin@muhammadiwelfare.org.au') {
  const data = new Map([['users/owner', { role: 'admin', email }]]),
    db = {};
  if (email !== 'admin@muhammadiwelfare.org.au')
    data.set('adminAllowlist/' + email, { uid: 'owner', modules: ['competitions'] });
  db.doc = (path) => ({
    path,
    async get() {
      return snap(path);
    },
    id: path.split('/').at(-1)
  });
  db.collection = (path) => ({
    doc(id = Math.random().toString(36).slice(2)) {
      return db.doc(path + '/' + id);
    }
  });
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: data.has(path),
    data: () => data.get(path)
  });
  db.runTransaction = async (callback) =>
    callback({
      get: async (ref) => snap(ref.path),
      create(ref, value) {
        assert(!data.has(ref.path));
        data.set(ref.path, value);
      },
      update(ref, value) {
        assert(data.has(ref.path));
        data.set(ref.path, { ...data.get(ref.path), ...value });
      }
    });
  const getAuth = () => ({
    verifyIdToken: async () => ({
      uid: 'owner',
      email,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    })
  });
  const call = async (path, body, authorization = 'Bearer test') => {
    const req = {
        path: '/api/competitions' + path,
        method: 'POST',
        body,
        get(name) {
          return name === 'Authorization'
            ? authorization
            : name === 'Origin'
              ? 'https://refreshed.muhammadiwelfare.org.au'
              : '';
        },
        is: () => true
      },
      res = {
        code: 200,
        set() {
          return this;
        },
        status(v) {
          this.code = v;
          return this;
        },
        json(v) {
          this.body = v;
          return this;
        }
      };
    await handle(req, res, {
      db,
      getAuth,
      origins: new Set(['https://refreshed.muhammadiwelfare.org.au'])
    });
    return res;
  };
  return { data, call };
}
const config = {
  name: 'Photography Competition',
  type: 'photography',
  method: 'online-submission'
};
test('draft create/save is audited, revision-safe and never publishes', async () => {
  const { data, call } = harness();
  const created = await call('/create', { config });
  assert.equal(created.code, 201);
  assert.equal(created.body.status, 'draft');
  assert.equal(created.body.publicVisibility, false);
  assert.equal(created.body.configVersion, 0);
  const id = created.body.id,
    updated = await call('/save', {
      id,
      revision: 1,
      config: { ...config, name: 'Updated Photography Competition' }
    });
  assert.equal(updated.code, 200);
  assert.equal(updated.body.revision, 2);
  assert.equal(data.get('competitions/' + id).config.name, 'Updated Photography Competition');
  assert.equal((await call('/save', { id, revision: 1, config })).code, 409);
  assert.equal((await call('/publish', { id })).code, 404);
  assert.equal([...data.keys()].filter((key) => key.startsWith('auditLog/')).length, 2);
});
test('admin authentication and configuration validation happen before creation', async () => {
  const { data, call } = harness();
  assert.equal((await call('/create', { config }, '')).code, 401);
  assert.equal(
    (await call('/create', { config: { ...config, scoring: { judging: 60, voting: 40 } } })).code,
    400
  );
  assert.equal([...data.keys()].filter((key) => key.startsWith('competitions/')).length, 0);
});
test('non-Super Admin can edit only competitions assigned to that account', async () => {
  const { data, call } = harness('coordinator@example.org');
  const own = await call('/create', { config });
  assert.equal(own.code, 201);
  assert.deepEqual(own.body.adminUids, ['owner']);
  const foreignId = 'another-competition';
  data.set('competitions/' + foreignId, { ...own.body, adminUids: ['someone-else'] });
  assert.equal((await call('/save', { id: foreignId, revision: 1, config })).code, 404);
  assert.equal((await call('/save', { id: own.body.id, revision: 1, config })).code, 200);
});
