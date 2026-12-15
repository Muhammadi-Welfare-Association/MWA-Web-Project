const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { handle, normalizeSubPath } = require('./expenses-api');
const { OWNER_EMAIL } = require('./adminAccess');

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));

  function makeSnap(id, data) {
    return {
      id,
      exists: data !== undefined,
      data: () => (data !== undefined ? { ...data } : undefined)
    };
  }

  function makeDocRef(docPath) {
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      id,
      path: docPath,
      async get() {
        return makeSnap(id, store.get(docPath));
      },
      async set(data) {
        store.set(docPath, { ...data });
      },
      async update(patch) {
        const cur = store.get(docPath) || {};
        store.set(docPath, { ...cur, ...patch });
      }
    };
  }

  function makeQuery(colPath, filters = [], order = null, max = null) {
    return {
      where(field, op, value) {
        return makeQuery(colPath, [...filters, { field, op, value }], order, max);
      },
      orderBy(field, dir = 'asc') {
        return makeQuery(colPath, filters, { field, dir }, max);
      },
      limit(n) {
        return makeQuery(colPath, filters, order, n);
      },
      async get() {
        const prefix = colPath + '/';
        let rows = [];
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          rows.push({ id: rest, data: { ...val } });
        }
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data[f.field] === f.value);
        }
        if (order) {
          rows.sort((a, b) => {
            const av = String(a.data[order.field] || '');
            const bv = String(b.data[order.field] || '');
            return order.dir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        return {
          forEach(cb) {
            for (const r of rows) cb(makeSnap(r.id, r.data));
          }
        };
      }
    };
  }

  return {
    store,
    doc(docPath) {
      return makeDocRef(docPath);
    },
    collection(colPath) {
      let autoCounter = 0;
      const base = makeQuery(colPath);
      return {
        ...base,
        doc(id) {
          const docId = id || `auto_${++autoCounter}_${Date.now()}`;
          return makeDocRef(`${colPath}/${docId}`);
        }
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data) {
          writes.push(() => store.set(ref.path, { ...data }));
        },
        update(ref, patch) {
          writes.push(() => {
            const cur = store.get(ref.path) || {};
            store.set(ref.path, { ...cur, ...patch });
          });
        }
      };
      const result = await fn(tx);
      for (const w of writes) w();
      return result;
    }
  };
}

function createReq({
  method = 'GET',
  path: reqPath = '/api/expenses/me',
  headers = {},
  body = undefined,
  query = {}
} = {}) {
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
  return {
    method,
    path: reqPath,
    body,
    query,
    get(name) {
      return lowerHeaders[String(name).toLowerCase()];
    },
    is(type) {
      const ct = lowerHeaders['content-type'] || '';
      return ct.toLowerCase().includes(String(type).toLowerCase());
    }
  };
}

function createRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    }
  };
  return res;
}

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au', 'http://127.0.0.1:5174']);

function createMockAuth(tokensByBearer) {
  return () => ({
    async verifyIdToken(token) {
      const decoded = tokensByBearer[token];
      if (!decoded) throw new Error('Invalid token');
      return decoded;
    }
  });
}

test('normalizeSubPath handles both Hosting /api/expenses/* and direct emulator paths', () => {
  assert.equal(normalizeSubPath('/api/expenses/me'), '/me');
  assert.equal(normalizeSubPath('/api/expenses/access/'), '/access');
  assert.equal(normalizeSubPath('/me'), '/me');
  assert.equal(normalizeSubPath('/audit/'), '/audit');
});

test('OPTIONS preflight allows MWA origin (204) and rejects unknown origin (403)', async () => {
  const db = createMockDb();
  const getAuth = createMockAuth({});

  const okRes = createRes();
  await handle(
    createReq({
      method: 'OPTIONS',
      headers: { Origin: 'https://refreshed.muhammadiwelfare.org.au' }
    }),
    okRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(okRes.statusCode, 204);
  assert.equal(
    okRes.headers['Access-Control-Allow-Origin'],
    'https://refreshed.muhammadiwelfare.org.au'
  );

  const badRes = createRes();
  await handle(
    createReq({ method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
    badRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(badRes.statusCode, 403);
});

test('GET /api/expenses/me returns 401 when unauthenticated and resolves principal + sorted portfolios when authenticated', async () => {
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'users/uid-owner': { role: 'admin', email: OWNER_EMAIL },
    'departments/dept-youth': { name: 'Youth & Education', color: '#2563eb' },
    'departments/dept-events': { name: 'Events & Programs', color: '#0f766e' }
  });
  const getAuth = createMockAuth({
    ownerTok: {
      uid: 'uid-owner',
      email: OWNER_EMAIL,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  });

  const unauthRes = createRes();
  await handle(createReq({ path: '/api/expenses/me' }), unauthRes, {
    db,
    getAuth,
    origins: ORIGINS
  });
  assert.equal(unauthRes.statusCode, 401);

  const okRes = createRes();
  await handle(
    createReq({
      path: '/api/expenses/me',
      headers: { Authorization: 'Bearer ownerTok' }
    }),
    okRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.environment, 'uat');
  assert.equal(okRes.body.principal.isOwner, true);
  assert.deepEqual(okRes.body.principal.roles, ['super_admin']);
  assert.deepEqual(
    okRes.body.portfolios.map((p) => p.id),
    ['dept-events', 'dept-youth']
  );
});

test('GET & POST /api/expenses/access enforce RBAC, auditor read-only, anti-self-escalation, and 409 revision conflicts', async () => {
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'users/uid-treas': { role: 'admin', email: 'treasurer@mwa.test' },
    'users/uid-aud': { role: 'admin', email: 'auditor@mwa.test' },
    'adminAllowlist/treasurer@mwa.test': {
      email: 'treasurer@mwa.test',
      uid: 'uid-treas',
      modules: ['expenses']
    },
    'adminAllowlist/auditor@mwa.test': {
      email: 'auditor@mwa.test',
      uid: 'uid-aud',
      modules: ['expenses']
    },
    '_expensesUat_access/treasurer@mwa.test': {
      email: 'treasurer@mwa.test',
      uid: 'uid-treas',
      displayName: 'MWA Treasurer',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      portfolioIds: [],
      revision: 1,
      version: 1
    },
    '_expensesUat_access/auditor@mwa.test': {
      email: 'auditor@mwa.test',
      uid: 'uid-aud',
      displayName: 'MWA Auditor',
      status: 'active',
      claimantEligible: false,
      roles: ['auditor'],
      portfolioIds: [],
      revision: 1,
      version: 1
    },
    '_expensesUat_access/vol@mwa.test': {
      email: 'vol@mwa.test',
      uid: 'uid-vol',
      displayName: 'MWA Volunteer',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1,
      version: 1
    }
  });

  const getAuth = createMockAuth({
    treasTok: {
      uid: 'uid-treas',
      email: 'treasurer@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    audTok: {
      uid: 'uid-aud',
      email: 'auditor@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    volTok: {
      uid: 'uid-vol',
      email: 'vol@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  });

  // Volunteer cannot read /access
  const volRes = createRes();
  await handle(
    createReq({ path: '/api/expenses/access', headers: { Authorization: 'Bearer volTok' } }),
    volRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(volRes.statusCode, 403);

  // Auditor gets read-only access (canManage: false) and cannot POST
  const audGet = createRes();
  await handle(
    createReq({ path: '/api/expenses/access', headers: { Authorization: 'Bearer audTok' } }),
    audGet,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(audGet.statusCode, 200);
  assert.equal(audGet.body.canManage, false);
  assert.equal(audGet.body.items.length, 3);

  const audPost = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/access',
      headers: {
        Authorization: 'Bearer audTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        email: 'new@mwa.test',
        status: 'active',
        roles: ['volunteer'],
        claimantEligible: true
      }
    }),
    audPost,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(audPost.statusCode, 403);

  // Treasurer cannot self-escalate to president
  const selfEsc = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/access',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        email: 'treasurer@mwa.test',
        status: 'active',
        claimantEligible: true,
        roles: ['treasurer', 'president'],
        expectedRevision: 1
      }
    }),
    selfEsc,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(selfEsc.statusCode, 403);
  assert.equal(selfEsc.body.code, 'self-escalation-blocked');

  // Treasurer creates a new Portfolio Manager + Volunteer claimant
  const createOk = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/access',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        email: 'pm@mwa.test',
        displayName: 'Events Lead',
        status: 'active',
        claimantEligible: true,
        roles: ['portfolio_manager'],
        portfolioIds: ['dept-events'],
        expectedRevision: 0,
        note: 'Initial UAT onboarding'
      }
    }),
    createOk,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(createOk.statusCode, 200);
  assert.equal(createOk.body.ok, true);
  assert.equal(createOk.body.item.revision, 1);
  assert.deepEqual(createOk.body.item.portfolioIds, ['dept-events']);

  // Stale expectedRevision returns 409 revision-conflict
  const conflictRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/access',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        email: 'pm@mwa.test',
        displayName: 'Events Lead',
        status: 'suspended',
        claimantEligible: true,
        roles: ['portfolio_manager'],
        portfolioIds: ['dept-events'],
        expectedRevision: 0
      }
    }),
    conflictRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(conflictRes.statusCode, 409);
  assert.equal(conflictRes.body.code, 'revision-conflict');

  // Auditor can inspect the financeAudit entry written for pm@mwa.test
  const auditRes = createRes();
  await handle(
    createReq({
      path: '/api/expenses/audit',
      headers: { Authorization: 'Bearer audTok' },
      query: { entityType: 'expenseAccess', entityId: 'pm@mwa.test' }
    }),
    auditRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(auditRes.statusCode, 200);
  assert.equal(auditRes.body.items.length, 1);
  assert.equal(auditRes.body.items[0].entityId, 'pm@mwa.test');
  assert.equal(auditRes.body.items[0].action, 'access.created');
  assert.equal(auditRes.body.items[0].note, 'Initial UAT onboarding');
});

test('GET/POST /api/expenses/payees/me and /payees/verify enforce AES-256-GCM masking, dual-control, and zero plaintext', async () => {
  const testKey = 'v1:' + 'a'.repeat(64);
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'users/uid-treas': { role: 'admin', email: 'treasurer@mwa.test' },
    'users/uid-pres': { role: 'admin', email: 'president@mwa.test' },
    'users/uid-aud': { role: 'admin', email: 'auditor@mwa.test' },
    'adminAllowlist/treasurer@mwa.test': {
      email: 'treasurer@mwa.test',
      uid: 'uid-treas',
      modules: ['expenses']
    },
    'adminAllowlist/president@mwa.test': {
      email: 'president@mwa.test',
      uid: 'uid-pres',
      modules: ['expenses']
    },
    'adminAllowlist/auditor@mwa.test': {
      email: 'auditor@mwa.test',
      uid: 'uid-aud',
      modules: ['expenses']
    },
    '_expensesUat_access/treasurer@mwa.test': {
      email: 'treasurer@mwa.test',
      uid: 'uid-treas',
      displayName: 'MWA Treasurer',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      portfolioIds: [],
      revision: 1,
      version: 1
    },
    '_expensesUat_access/president@mwa.test': {
      email: 'president@mwa.test',
      uid: 'uid-pres',
      displayName: 'MWA President',
      status: 'active',
      claimantEligible: true,
      roles: ['president'],
      portfolioIds: [],
      revision: 1,
      version: 1
    },
    '_expensesUat_access/auditor@mwa.test': {
      email: 'auditor@mwa.test',
      uid: 'uid-aud',
      displayName: 'MWA Auditor',
      status: 'active',
      claimantEligible: false,
      roles: ['auditor'],
      portfolioIds: [],
      revision: 1,
      version: 1
    },
    '_expensesUat_access/vol@mwa.test': {
      email: 'vol@mwa.test',
      uid: 'uid-vol',
      displayName: 'MWA Volunteer',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1,
      version: 1
    }
  });

  const getAuth = createMockAuth({
    treasTok: {
      uid: 'uid-treas',
      email: 'treasurer@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    presTok: {
      uid: 'uid-pres',
      email: 'president@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    audTok: {
      uid: 'uid-aud',
      email: 'auditor@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    volTok: {
      uid: 'uid-vol',
      email: 'vol@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  });

  // Volunteer submits own bank details
  const volSave = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/me',
      headers: {
        Authorization: 'Bearer volTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        accountHolder: 'Fatima Zahra',
        bsb: '062-456',
        accountNumber: '98767890',
        displayName: 'MWA Volunteer',
        expectedVersion: 0
      }
    }),
    volSave,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(volSave.statusCode, 200);
  assert.equal(volSave.body.item.maskedBsb, '***-456');
  assert.equal(volSave.body.item.maskedAccountNumber, '****7890');
  assert.equal(volSave.body.item.verificationStatus, 'pending_verification');
  assert.equal(volSave.body.item.encryptedPayload, undefined);
  assert.doesNotMatch(JSON.stringify(volSave.body), /062-456|98767890|Fatima Zahra/);

  // Zero plaintext anywhere in Firestore store (vault doc + financeAudit)
  const fullStoreJson = JSON.stringify(Array.from(db.store.entries()));
  assert.doesNotMatch(fullStoreJson, /062-456|98767890|Fatima Zahra/);

  // Treasurer submits own bank details and attempts self-verification -> 403
  const treasSave = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/me',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        accountHolder: 'Ali Hassan',
        bsb: '062-111',
        accountNumber: '11223344',
        expectedVersion: 0
      }
    }),
    treasSave,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(treasSave.statusCode, 200);

  const selfVerify = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/verify',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        payeeId: treasSave.body.item.id,
        decision: 'verify',
        expectedVersion: 1
      }
    }),
    selfVerify,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(selfVerify.statusCode, 403);
  assert.equal(selfVerify.body.code, 'self-payee-verification-blocked');

  // Auditor can list masked payees read-only (canVerify: false) but cannot verify
  const audList = createRes();
  await handle(
    createReq({ path: '/api/expenses/payees', headers: { Authorization: 'Bearer audTok' } }),
    audList,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(audList.statusCode, 200);
  assert.equal(audList.body.canVerify, false);
  assert.equal(audList.body.items.length, 2);
  assert.doesNotMatch(JSON.stringify(audList.body), /062-456|98767890|062-111|11223344/);

  // Independent Office Bearer (President) verifies Volunteer's bank details
  const presVerify = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/verify',
      headers: {
        Authorization: 'Bearer presTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        payeeId: volSave.body.item.id,
        decision: 'verify',
        note: 'Confirmed via phone',
        expectedVersion: 1
      }
    }),
    presVerify,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(presVerify.statusCode, 200);
  assert.equal(presVerify.body.item.verificationStatus, 'verified');
  assert.equal(presVerify.body.item.verifiedByEmail, 'president@mwa.test');

  // Volunteer editing bank details resets status back to pending_verification
  const volEdit = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/me',
      headers: {
        Authorization: 'Bearer volTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        accountHolder: 'Fatima Zahra',
        bsb: '062-789',
        accountNumber: '55443322',
        expectedVersion: 2
      }
    }),
    volEdit,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(volEdit.statusCode, 200);
  assert.equal(volEdit.body.item.verificationStatus, 'pending_verification');
  assert.equal(volEdit.body.item.verifiedByEmail, null);
  assert.equal(volEdit.body.item.maskedBsb, '***-789');

  // Rejecting without reason returns 400; rejecting with reason sets suspended
  const badReject = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/verify',
      headers: {
        Authorization: 'Bearer presTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        payeeId: volSave.body.item.id,
        decision: 'reject',
        note: '',
        expectedVersion: 3
      }
    }),
    badReject,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(badReject.statusCode, 400);

  const okReject = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payees/verify',
      headers: {
        Authorization: 'Bearer presTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        payeeId: volSave.body.item.id,
        decision: 'reject',
        note: 'BSB mismatch on phone confirmation',
        expectedVersion: 3
      }
    }),
    okReject,
    { db, getAuth, origins: ORIGINS, payeeKey: () => testKey }
  );
  assert.equal(okReject.statusCode, 200);
  assert.equal(okReject.body.item.verificationStatus, 'suspended');
  assert.equal(okReject.body.item.rejectionReason, 'BSB mismatch on phone confirmation');
});

test('expensesApi in Website/functions/index.js is isolated and binds ONLY MWA_EXPENSES_PAYEE_KEY', () => {
  const src = readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const match = /exports\.expensesApi\s*=\s*onRequest\(\s*\{([\s\S]*?)\},/.exec(src);
  assert.ok(match, 'exports.expensesApi onRequest block must exist');
  assert.match(match[1], /region:\s*'australia-southeast1'/);
  assert.match(match[1], /secrets:\s*\[\s*expensesPayeeKey\s*\]/);
  assert.doesNotMatch(match[1], /posterAccessKey|galleryAccessKey|mailSecrets/);
});
