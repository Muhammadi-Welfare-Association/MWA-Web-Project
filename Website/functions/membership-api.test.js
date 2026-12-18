const test = require('node:test'),
  assert = require('node:assert/strict');
const { handle } = require('./membership-api');
function env(modules = ['membership-community']) {
  const token = {
    uid: 'u',
    email: 'test@example.invalid',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  };
  const docs = {
    'users/u': { email: token.email, role: 'admin' },
    ['adminAllowlist/' + token.email]: { uid: 'u', modules }
  };
  const db = {
    doc: (path) => ({ get: async () => ({ exists: !!docs[path], data: () => docs[path] }) }),
    collection: () => {
      throw Error('Unauthorised data read');
    }
  };
  const req = {
    path: '/api/membership/people',
    method: 'GET',
    query: {},
    get: (key) => ({ Authorization: 'Bearer synthetic', Origin: 'https://example.invalid' })[key],
    is: () => true
  };
  const res = {
    code: 200,
    headers: {},
    set(k, v) {
      this.headers[k] = v;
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
  return {
    req,
    res,
    options: {
      db,
      getAuth: () => ({
        verifyIdToken: async (value, revocation) => {
          assert.equal(revocation, true);
          return token;
        }
      }),
      origins: new Set(['https://example.invalid'])
    },
    docs
  };
}
test('unauthenticated, legacy, expired and wrong-scope callers cannot read membership PII', async () => {
  for (const modules of [
    [],
    ['members'],
    ['tools-automation'],
    ['membership-admin'],
    ['membership-export'],
    undefined
  ]) {
    const e = env(modules);
    if (modules === undefined) delete e.docs['adminAllowlist/test@example.invalid'].modules;
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 403);
    assert.match(e.res.body.error, /access/i);
    assert.equal(e.res.headers['Cache-Control'], 'no-store');
  }
  const e = env();
  e.req.get = () => '';
  await handle(e.req, e.res, e.options);
  assert.equal(e.res.code, 401);
  const expired = env();
  expired.docs['adminAllowlist/test@example.invalid'].accessExpiresAt = new Date(0);
  await handle(expired.req, expired.res, expired.options);
  assert.equal(expired.res.code, 403);
});
test('mutation requires allowed origin, JSON and bounded payload; no unexpected errors leak', async () => {
  for (const change of [
    { get: () => '' },
    { is: () => false },
    { body: { rows: 'x'.repeat(500001) } }
  ]) {
    const e = env();
    Object.assign(e.req, { method: 'POST' }, change);
    await handle(e.req, e.res, e.options);
    assert.ok([403, 413].includes(e.res.code));
  }
  const e = env();
  await handle(e.req, e.res, e.options);
  assert.equal(e.res.code, 503);
  assert.doesNotMatch(e.res.body.error, /Unauthorised data read/);
});

test('large workbook upload is isolated, bounded and default-off', async () => {
  const direct = env(['membership-community', 'membership-admin']);
  direct.req.path = '/api/membership/import-staging/upload';
  direct.req.method = 'POST';
  direct.req.body = {};
  await handle(direct.req, direct.res, direct.options);
  assert.equal(direct.res.code, 404);
  const dedicated = env(['membership-community', 'membership-admin']);
  dedicated.req.path = '/api/membership/import-staging/upload';
  dedicated.req.method = 'POST';
  dedicated.req.body = { workbookBase64: 'x'.repeat(3000001) };
  dedicated.options.allowImportUpload = true;
  await handle(dedicated.req, dedicated.res, dedicated.options);
  assert.equal(dedicated.res.code, 413);
  await assert.rejects(require('./import-staging').stage(null, {}, {}, { enabled: false }), {
    status: 503
  });
});

test('CMS cannot broker membership payment actions', async () => {
  for (const path of [
    '/payments/manual-preview',
    '/payments/late-fee-waiver-preview',
    '/payments/late-fee-waiver',
    '/payments/daily-dues-members',
    '/payments/daily-dues-preview',
    '/payments/renewal-dues',
    '/payments/renewal-reviews',
    '/payments/renewals',
    '/payments/renewal-preview',
    '/payments/renewal-issue',
    '/payments',
    '/payments/verify-manual',
    '/payments/close-stripe',
    '/payments/fee-review-preview',
    '/payments/fee-review',
    '/reinstatements',
    '/reinstatements/preview',
    '/reinstatements/issue',
    '/reinstatements/verify-manual',
    '/reinstatements/approve'
  ]) {
    const e = env(['membership-finance']);
    e.docs['adminAllowlist/test@example.invalid'].membershipOffice = 'treasurer';
    e.req.path = '/api/membership' + path;
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 404);
  }
});

test('CMS cannot broker resource-isolated reviewed import actions', async () => {
  for (const path of ['row-preview', 'row-commit', 'batch-preview', 'batch-commit']) {
    const e = env(['membership-community', 'membership-admin']);
    e.req.path = '/api/membership/import-staging/' + path;
    e.req.method = 'POST';
    e.req.body = {};
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 404);
  }
});

test('election history requires its explicit grant and grants no finance or eligibility-edit access', async () => {
  for (const modules of [
    [],
    ['members'],
    ['membership-admin'],
    ['membership-approval'],
    ['tools-automation']
  ])
    for (const path of ['/election-members', '/election-history']) {
      const e = env(modules);
      e.req.path = '/api/membership' + path;
      e.req.method = path === '/election-history' ? 'POST' : 'GET';
      e.req.body = { membershipId: 'm' };
      await handle(e.req, e.res, e.options);
      assert.equal(e.res.code, 403);
    }
  for (const path of ['/fee-settings', '/eligibility']) {
    const e = env(['membership-election']);
    e.req.path = '/api/membership' + path;
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 403);
  }
});

test('manual previews and EC waiver actions require protected financial authority', async () => {
  for (const modules of [
    [],
    ['members'],
    ['membership-admin'],
    ['membership-election'],
    ['membership-finance']
  ])
    for (const path of [
      '/payments/manual-preview',
      '/payments/late-fee-waiver-preview',
      '/payments/late-fee-waiver'
    ]) {
      const e = env(modules);
      e.options.allowPayments = true;
      e.req.path = '/api/membership' + path;
      e.req.method = 'POST';
      e.req.body = {};
      await handle(e.req, e.res, e.options);
      assert.equal(e.res.code, 403);
    }
});

test('recruitment endpoints require their explicit drive grant', async () => {
  for (const modules of [
    [],
    ['members'],
    ['membership-admin'],
    ['membership-finance'],
    ['membership-community']
  ])
    for (const path of ['/drive', '/drive/history', '/drive/record']) {
      const e = env(modules);
      e.req.path = '/api/membership' + path;
      if (path.endsWith('record')) {
        e.req.method = 'POST';
        e.req.body = {};
      }
      await handle(e.req, e.res, e.options);
      assert.equal(e.res.code, 403);
    }
});

test('exports are isolated from CMS; benefits and sensitive exports never inherit other modules', async () => {
  const isolated = env(['membership-export']);
  isolated.req.path = '/api/membership/exports';
  isolated.req.method = 'POST';
  await handle(isolated.req, isolated.res, isolated.options);
  assert.equal(isolated.res.code, 404);
  for (const modules of [
    [],
    ['members'],
    ['membership-admin'],
    ['membership-community'],
    ['membership-drive'],
    ['tools-automation']
  ])
    for (const path of ['/benefits', '/exports']) {
      const e = env(modules);
      e.options.allowExport = true;
      e.req.path = '/api/membership' + path;
      if (path === '/exports') {
        e.req.method = 'POST';
        e.req.body = { scope: 'complete', confirmed: true, purpose: 'Audit' };
      }
      await handle(e.req, e.res, e.options);
      assert.equal(e.res.code, 403);
    }
});

test('recruitment results need the Membership Drive grant, and the older report scopes are gone', async () => {
  const call = async (path, scope, modules) => {
    const e = env(modules);
    e.req.path = '/api/membership' + path;
    e.req.query = scope ? { scope } : {};
    await handle(e.req, e.res, e.options);
    return e.res.code;
  };
  for (const modules of [[], ['members'], ['tools-automation'], ['membership-admin']])
    assert.equal(await call('/reports', 'drive', modules), 403);
  for (const scope of ['membership', 'finance', undefined])
    assert.equal(await call('/reports', scope, ['membership-admin', 'membership-finance']), 400);
  // The dashboard needs a membership grant that has something to count.
  for (const modules of [[], ['members'], ['tools-automation'], ['membership-export']])
    assert.equal(await call('/dashboard', null, modules), 403);
});

test('CMS cannot broker staged review XLSX downloads', async () => {
  const e = env(['membership-community', 'membership-admin']);
  e.req.path = '/api/membership/import-staging/error-workbook';
  e.req.method = 'POST';
  e.req.body = { jobId: 'j', confirmed: true, purpose: 'Review' };
  await handle(e.req, e.res, e.options);
  assert.equal(e.res.code, 404);
});

test('bulk profile correction routes stay isolated from CMS and share the dedicated private import service', async () => {
  for (const path of ['corrections-preview', 'corrections-commit']) {
    const e = env(['membership-community', 'membership-admin']);
    e.req.path = '/api/membership/import-staging/' + path;
    e.req.method = 'POST';
    e.req.body = { jobId: 'job', references: ['ref'] };
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 404);
  }
  const fs = require('node:fs'),
    hosting = JSON.parse(
      fs.readFileSync(require('node:path').join(__dirname, '../firebase.json'), 'utf8')
    ),
    web = hosting.hosting.find((h) => h.target === 'website') || hosting.hosting[0];
  for (const path of ['corrections-preview', 'corrections-commit'])
    assert.equal(
      web.rewrites.find((r) => r.source === '/api/membership/import-staging/' + path).function
        .functionId,
      'membershipImportApi'
    );
});

test('excess return routes are isolated from CMS and require protected Finance', async () => {
  for (const route of [
    'excess-returns',
    'excess-return-preview',
    'excess-return-record',
    'stripe-excess-inspect',
    'stripe-excess-record',
    'historical-late-preview',
    'historical-late-record',
    'duplicate-receipt-preview',
    'duplicate-receipt-certify'
  ]) {
    const e = env(['membership-admin']);
    e.req.path = '/api/membership/payments/' + route;
    e.req.method = route === 'excess-returns' ? 'GET' : 'POST';
    e.req.body = {};
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 404);
    e.options.allowPayments = true;
    e.res.code = 200;
    await handle(e.req, e.res, e.options);
    assert.equal(e.res.code, 403);
  }
});
