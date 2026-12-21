'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { handle } = require('./competitions-api');
const { digest } = require('./competition-judge-registration');
test('invited verified judge registers without an admin team grant', async () => {
  const email = 'judge@example.org',
    id = 'contest',
    path = 'competitionJudgeAssignments/' + id + '/judges/' + digest(email);
  const records = new Map([
    ['competitions/' + id, { status: 'eligibility-review', config: { name: 'Logo Design' } }],
    [
      path,
      { email, active: true, status: 'invited', revision: 1, inviteExpiresAt: Date.now() + 100000 }
    ]
  ]);
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: records.has(path),
    data: () => records.get(path)
  });
  const db = {
    doc: (path) => ({ path, get: async () => snap(path) }),
    collection: (path) => ({ doc: () => db.doc(path + '/audit-' + records.size) }),
    runTransaction: async (work) =>
      work({
        get: async (ref) => snap(ref.path),
        update: (ref, data) => records.set(ref.path, { ...records.get(ref.path), ...data }),
        create: (ref, data) => records.set(ref.path, data)
      })
  };
  const getAuth = () => ({
    verifyIdToken: async (token) => ({
      uid: 'judge-uid',
      email: token === 'wrong' ? 'other@example.org' : email,
      email_verified: true
    })
  });
  async function call(pathname, method = 'GET', body = {}, token = 'judge') {
    const req = {
      path: '/api/competitions' + pathname.split('?')[0],
      method,
      body,
      query: { id },
      get: (name) =>
        name === 'Authorization'
          ? 'Bearer ' + token
          : name === 'Origin'
            ? 'https://refreshed.muhammadiwelfare.org.au'
            : '',
      is: () => true
    };
    const res = {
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
    };
    await handle(req, res, {
      db,
      getAuth,
      origins: new Set(['https://refreshed.muhammadiwelfare.org.au'])
    });
    return res;
  }
  assert.equal((await call('/judge-invitation?id=contest')).body.invitation.status, 'invited');
  assert.equal((await call('/judge-invitation?id=contest', 'GET', {}, 'wrong')).code, 404);
  const accepted = await call('/judge-declaration', 'POST', {
    id,
    hasConflict: false,
    details: '',
    agree: true
  });
  assert.equal(accepted.code, 200);
  assert.equal(accepted.body.invitation.status, 'accepted');
  assert.equal(records.get(path).declaredBy, 'judge-uid');
  records.set('competitions/' + id, {
    ...records.get('competitions/' + id),
    status: 'initial-judging'
  });
  const image = await call('/judge-image?id=contest');
  assert.equal(image.code, 400);
  assert.match(image.body.error, /valid reviewed entry/);
});
