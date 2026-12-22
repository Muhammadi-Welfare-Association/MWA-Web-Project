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
    },
    where(field, operator, value) {
      assert.equal(operator, '==');
      return {
        limit(max) {
          return { kind: 'query', path, field, value, max };
        }
      };
    }
  });
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: data.has(path),
    data: () => data.get(path)
  });
  db.runTransaction = async (callback) =>
    callback({
      get: async (ref) =>
        ref.kind === 'query'
          ? (() => {
              const docs = [...data.entries()]
                .filter(
                  ([path, value]) =>
                    path.startsWith(ref.path + '/') &&
                    !path.slice(ref.path.length + 1).includes('/') &&
                    value[ref.field] === ref.value
                )
                .slice(0, ref.max)
                .map(([path]) => snap(path));
              return { docs, size: docs.length };
            })()
          : snap(ref.path),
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
  assert.equal((await call('/publish', { id })).code, 400);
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

test('Super Admin publishes an immutable snapshot and opens only a ready configured stage', async () => {
  const { data, call } = harness(),
    full = {
      ...config,
      description: 'A community challenge.',
      instructions: 'Submit an original photo.',
      terms: 'Entrants accept the rules.',
      contactEmail: 'admin@muhammadiwelfare.org.au',
      stages: ['draft', 'coming-soon', 'submission-open', 'submission-closed', 'completed'],
      schedule: {
        submissionOpen: '2026-01-01T00:00:00.000Z',
        submissionClose: '2099-01-01T00:00:00.000Z'
      }
    };
  const created = await call('/create', { config: full }),
    id = created.body.id;
  assert.equal((await call('/publish', { id, revision: 1, confirmName: 'Wrong name' })).code, 400);
  const published = await call('/publish', { id, revision: 1, confirmName: full.name });
  assert.equal(published.code, 200);
  assert.equal(published.body.status, 'coming-soon');
  assert.equal(published.body.configVersion, 1);
  assert.equal(published.body.publicVisibility, true);
  assert.equal(data.get('competitionConfigs/' + id + '/versions/1').config.name, full.name);
  assert.equal((await call('/publish', { id, revision: 1, confirmName: full.name })).code, 409);
  assert.equal(
    (await call('/advance', { id, revision: 2, next: 'submission-open', reason: '' })).code,
    409
  );
  data.set('registrationForms/form-1', {
    competitionId: id,
    competitionPhase: 'submission',
    published: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    fields: [{ id: 'photo', type: 'image' }]
  });
  const opened = await call('/advance', { id, revision: 2, next: 'submission-open', reason: '' });
  assert.equal(opened.code, 200);
  assert.equal(opened.body.status, 'submission-open');
  assert.equal(
    (await call('/advance', { id, revision: 3, next: 'completed', reason: '' })).code,
    400
  );
  assert.equal(data.get('competitionConfigs/' + id + '/versions/1').config.name, full.name);
});

test('published public wording is versioned, audited and restricted to Super Admin', async () => {
  const { data, call } = harness(),
    full = {
      ...config,
      description: 'First description',
      instructions: 'First instructions',
      terms: 'First terms',
      contactEmail: 'admin@muhammadiwelfare.org.au',
      schedule: {
        submissionOpen: new Date(Date.now() + 3_600_000).toISOString(),
        submissionClose: new Date(Date.now() + 86_400_000).toISOString()
      },
      stages: ['draft', 'coming-soon', 'submission-open']
    };
  const created = await call('/create', { config: full }),
    id = created.body.id;
  assert.equal((await call('/publish', { id, revision: 1, confirmName: full.name })).code, 200);
  const change = {
    id,
    revision: 2,
    confirmName: full.name,
    description: 'Corrected description',
    instructions: 'Test entries only.',
    terms: 'Testing only. No prize will be awarded.'
  };
  assert.equal((await call('/wording', { ...change, confirmName: 'wrong' })).code, 400);
  const saved = await call('/wording', change);
  assert.equal(saved.code, 200);
  assert.equal(saved.body.configVersion, 2);
  assert.equal(saved.body.revision, 3);
  assert.equal(data.get('competitionConfigs/' + id + '/versions/1').config.terms, 'First terms');
  assert.equal(data.get('competitionConfigs/' + id + '/versions/2').config.terms, change.terms);
  assert.equal(data.get('competitions/' + id).config.terms, change.terms);
  assert.equal((await call('/wording', change)).code, 409);
  assert(
    [...data.values()].some((value) => value?.action === 'competition.public_wording_updated')
  );
  const other = harness('coordinator@example.org');
  other.data.set('competitions/' + id, data.get('competitions/' + id));
  assert.equal((await other.call('/wording', { ...change, revision: 3 })).code, 403);
});
