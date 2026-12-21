'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Public = require('./competition-public');
const { handle } = require('./competitions-api');
const records = [
  {
    id: 'draft-id',
    slug: 'draft-example',
    status: 'draft',
    publicVisibility: false,
    config: {
      name: 'Private Draft',
      description: 'Private instructions',
      contactEmail: 'private@example.org'
    },
    adminUids: ['secret-uid']
  },
  {
    id: 'published-id',
    slug: 'public-example',
    status: 'coming-soon',
    publicVisibility: true,
    config: {
      name: 'Public Example',
      type: 'photography',
      description: 'Public details',
      terms: 'Public terms',
      schedule: { announcement: '2027-01-01T00:00:00.000Z' },
      eligibility: { audience: 'public' },
      faq: [{ question: 'Who?', answer: 'Anyone' }],
      categories: [{ id: 'adult', name: 'Adults', eligibilityOverride: { membersOnly: false } }]
    },
    adminUids: ['secret-uid'],
    createdBy: 'secret-uid'
  }
];
const db = {
  collection: () => ({
    where(field, op, value) {
      assert.equal(op, '==');
      return {
        limit: () => ({
          get: async () => ({
            size: records.filter((record) => record[field] === value).length,
            docs: records
              .filter((record) => record[field] === value)
              .map((record) => ({ id: record.id, data: () => record }))
          })
        })
      };
    }
  })
};
test('public competition projection omits private administration fields and drafts', async () => {
  const listed = await Public.list(db);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].name, 'Public Example');
  const detail = await Public.get(db, 'public-example');
  assert.equal(detail.terms, 'Public terms');
  assert.deepEqual(detail.categories, [{ id: 'adult', name: 'Adults' }]);
  assert.equal(JSON.stringify(detail).includes('secret-uid'), false);
  assert.equal(JSON.stringify(detail).includes('createdBy'), false);
  assert.equal(await Public.get(db, 'draft-example'), null);
});
test('public read API needs no admin token but draft remains unavailable', async () => {
  async function call(path) {
    let status = 200,
      body;
    const res = {
      set() {
        return this;
      },
      status(value) {
        status = value;
        return this;
      },
      json(value) {
        body = value;
        return this;
      }
    };
    await handle(
      { method: 'GET', path: '/api/competitions' + path, body: {}, get: () => '' },
      res,
      {
        db,
        getAuth: () => ({
          verifyIdToken: async () => {
            throw Error('should not run');
          }
        }),
        origins: new Set()
      }
    );
    return { status, body };
  }
  assert.equal((await call('/public')).body.items.length, 1);
  assert.equal((await call('/public/public-example')).body.competition.name, 'Public Example');
  assert.equal((await call('/public/draft-example')).status, 404);
  assert.equal((await call('/detail?id=draft-id')).status, 401);
});
