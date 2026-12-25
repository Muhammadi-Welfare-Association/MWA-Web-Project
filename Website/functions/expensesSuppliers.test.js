'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPrincipal } = require('./expensesRbac');
const { expensesCollection } = require('./expensesNamespace');
const { normalizeAustralianAbn, isValidAustralianAbn } = require('./expensesSchema');
const {
  formatAbnDisplay,
  listSuppliers,
  saveSupplier,
  updateSupplierStatus,
  findDuplicateSupplierInvoices
} = require('./expensesSuppliers');
const { verifyOrRejectPayee } = require('./expensesPayeeVault');
const { saveClaim, getClaimDetail } = require('./expensesClaims');
const { listApprovalQueue } = require('./expensesApprovals');
const { handle } = require('./expenses-api');

const TEST_ENV = { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' };
const TEST_KEY = 'v1:' + Buffer.alloc(32, 7).toString('base64');

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]));

  function matchesWhere(data, filters) {
    return filters.every(([field, op, value]) => {
      if (op === '==') return data?.[field] === value;
      if (op === 'in') return Array.isArray(value) && value.includes(data?.[field]);
      return true;
    });
  }

  function makeSnap(colPath, filters = [], limitVal = null) {
    const prefix = `${colPath}/`;
    const docs = [];
    for (const [k, v] of store.entries()) {
      if (!k.startsWith(prefix)) continue;
      const id = k.slice(prefix.length);
      if (id.includes('/')) continue;
      if (!matchesWhere(v, filters)) continue;
      docs.push({ id, data: () => structuredClone(v) });
    }
    const sliced = limitVal ? docs.slice(0, limitVal) : docs;
    return {
      empty: sliced.length === 0,
      size: sliced.length,
      docs: sliced,
      forEach(fn) {
        sliced.forEach(fn);
      }
    };
  }

  function makeQuery(colPath, filters = [], limitVal = null) {
    return {
      _colPath: colPath,
      _filters: filters,
      _limit: limitVal,
      where(field, op, value) {
        return makeQuery(colPath, [...filters, [field, op, value]], limitVal);
      },
      orderBy() {
        return makeQuery(colPath, filters, limitVal);
      },
      limit(n) {
        return makeQuery(colPath, filters, n);
      },
      async get() {
        return makeSnap(colPath, filters, limitVal);
      }
    };
  }

  function doc(path) {
    return {
      _path: path,
      id: path.split('/').pop(),
      async get() {
        const exists = store.has(path);
        return {
          id: path.split('/').pop(),
          exists,
          data: () => (exists ? structuredClone(store.get(path)) : undefined)
        };
      },
      async set(val) {
        store.set(path, structuredClone(val));
      },
      async update(val) {
        const prev = store.get(path) || {};
        store.set(path, { ...prev, ...structuredClone(val) });
      },
      async delete() {
        store.delete(path);
      }
    };
  }

  return {
    _store: store,
    doc,
    collection(colPath) {
      return {
        ...makeQuery(colPath),
        doc(id) {
          const docId = id || `auto_${store.size + 1}`;
          return doc(`${colPath}/${docId}`);
        }
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(target) {
          if (target && typeof target.get === 'function') return target.get();
          return { exists: false, data: () => undefined };
        },
        set(ref, val) {
          store.set(ref._path, structuredClone(val));
        },
        delete(ref) {
          store.delete(ref._path);
        }
      };
      return fn(tx);
    }
  };
}

function makePrincipal(role, email, uid, extra = {}) {
  return buildPrincipal({
    uid,
    email,
    isAdmin: role !== 'volunteer',
    accessDoc: {
      status: 'active',
      claimantEligible: true,
      roles: [role],
      portfolioIds: extra.portfolioIds || []
    }
  });
}

function createMockReqRes({
  method = 'GET',
  path = '/api/expenses/suppliers',
  query = {},
  body = null,
  origin = 'https://muhammadiwelfare.org.au',
  token = 'tok-treasurer'
}) {
  const headers = new Map();
  const req = {
    method,
    path,
    query,
    body,
    get(name) {
      const lower = name.toLowerCase();
      if (lower === 'origin') return origin;
      if (lower === 'authorization') return token ? `Bearer ${token}` : '';
      return '';
    },
    is(type) {
      return type === 'application/json' && body !== null;
    }
  };
  let statusCode = 200;
  let jsonBody = null;
  const res = {
    set(k, v) {
      headers.set(k, v);
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(payload) {
      jsonBody = payload;
      return res;
    },
    end() {
      return res;
    }
  };
  return {
    req,
    res,
    getStatus: () => statusCode,
    getJson: () => jsonBody
  };
}

test('ATO 11-digit ABN modulus-89 checksum validation accepts valid ABNs and rejects invalid ones', () => {
  // Official ATO valid ABN examples
  assert.equal(normalizeAustralianAbn('51 824 753 556'), '51824753556');
  assert.equal(normalizeAustralianAbn('53-004-085-616'), '53004085616');
  assert.equal(isValidAustralianAbn('51 824 753 556'), true);
  assert.equal(isValidAustralianAbn('53004085616'), true);
  assert.equal(formatAbnDisplay('51824753556'), '51 824 753 556');

  // Optional blank ABN returns null
  assert.equal(normalizeAustralianAbn(null), null);
  assert.equal(normalizeAustralianAbn('   '), null);

  // Bad checksum (last digit altered)
  assert.equal(isValidAustralianAbn('51 824 753 557'), false);
  assert.throws(
    () => normalizeAustralianAbn('51 824 753 557'),
    (err) => err.status === 400 && err.code === 'invalid-abn-checksum'
  );

  // Wrong length
  assert.throws(
    () => normalizeAustralianAbn('5182475355'),
    (err) => err.status === 400 && err.code === 'invalid-abn'
  );
  assert.throws(
    () => normalizeAustralianAbn('ABC12345678'),
    (err) => err.status === 400 && err.code === 'invalid-abn'
  );
});

test('VS-15 supplier lifecycle: create with encrypted bank, duplicate ABN 409, dual-control verify, archive/reactivate', async () => {
  const db = createMockDb();
  const treasurer = makePrincipal('treasurer', 'treasurer@mwa.test', 'u-tr');
  const president = makePrincipal('president', 'president@mwa.test', 'u-pr');
  const volunteer = makePrincipal('volunteer', 'volunteer@mwa.test', 'u-vol');

  // Create supplier with valid ATO ABN and encrypted bank details
  const created = await saveSupplier(db, {
    actor: treasurer,
    name: 'Sydney Catering Co Pty Ltd',
    abn: '51 824 753 556',
    defaultCategory: 'Catering & Hospitality',
    contactEmail: 'accounts@sydneycatering.com.au',
    contactPhone: '02 9123 4567',
    notes: 'Net 14 days',
    bankDetails: {
      accountHolder: 'Sydney Catering Co Pty Ltd',
      bsb: '062-000',
      accountNumber: '12345678'
    },
    idempotencyKey: 'sup-create-1',
    rawSecret: TEST_KEY,
    env: TEST_ENV
  });

  const sup = created.supplier;
  assert.equal(sup.abn, '51824753556');
  assert.equal(sup.abnFormatted, '51 824 753 556');
  assert.equal(sup.status, 'active');
  assert.ok(sup.payeeVaultId);
  assert.equal(sup.payeeSummary.verificationStatus, 'pending_verification');
  assert.equal(sup.payeeSummary.maskedBsb, '***-000');
  assert.equal(sup.payeeSummary.maskedAccountNumber, '****5678');
  assert.equal(sup.payeeSummary.canVerifyByActor, false); // Treasurer edited it -> dual-control blocked

  // Ensure plaintext bank secrets are NEVER stored on supplier or financeAudit
  const rawSupDoc = db._store.get(`${expensesCollection('suppliers', TEST_ENV)}/${sup.id}`);
  assert.equal(JSON.stringify(rawSupDoc).includes('12345678'), false);
  assert.equal(JSON.stringify(rawSupDoc).includes('062-000'), false);

  // Reject duplicate ABN on a second active supplier
  await assert.rejects(
    () =>
      saveSupplier(db, {
        actor: treasurer,
        name: 'Duplicate ABN Vendor',
        abn: '51824753556',
        env: TEST_ENV
      }),
    (err) => err.status === 409 && err.code === 'duplicate-abn'
  );

  // Self-verification blocked for Treasurer; independent President succeeds
  await assert.rejects(
    () =>
      verifyOrRejectPayee(db, {
        actor: treasurer,
        payeeId: sup.payeeVaultId,
        decision: 'verify',
        expectedVersion: 1,
        env: TEST_ENV
      }),
    (err) => err.status === 403 && err.code === 'self-payee-verification-blocked'
  );

  const verified = await verifyOrRejectPayee(db, {
    actor: president,
    payeeId: sup.payeeVaultId,
    decision: 'verify',
    note: 'Matched against tax invoice PDF',
    expectedVersion: 1,
    env: TEST_ENV
  });
  assert.equal(verified.verificationStatus, 'verified');
  assert.equal(verified.verifiedByEmail, 'president@mwa.test');

  // Volunteer sees active suppliers with masked bank status and no internal notes
  const volList = await listSuppliers(db, volunteer, { env: TEST_ENV });
  assert.equal(volList.canManage, false);
  assert.equal(volList.items.length, 1);
  assert.equal(volList.items[0].notes, null);
  assert.equal(volList.items[0].payeeSummary.verificationStatus, 'verified');

  // Archive hides from volunteer but stays visible to Treasurer; reactivate restores
  const archived = await updateSupplierStatus(db, {
    actor: treasurer,
    supplierId: sup.id,
    status: 'archived',
    reason: 'Seasonal contract ended',
    expectedVersion: sup.version,
    env: TEST_ENV
  });
  assert.equal(archived.supplier.status, 'archived');

  const volListAfterArchive = await listSuppliers(db, volunteer, { env: TEST_ENV });
  assert.equal(volListAfterArchive.items.length, 0);

  const reactivated = await updateSupplierStatus(db, {
    actor: treasurer,
    supplierId: sup.id,
    status: 'active',
    reason: 'Re-engaged for Ramadan',
    expectedVersion: archived.supplier.version,
    env: TEST_ENV
  });
  assert.equal(reactivated.supplier.status, 'active');
});

test('VS-15 duplicate supplier-invoice detection, acknowledgement gate on submit & Pending Approvals flagging', async () => {
  const db = createMockDb();
  const treasurer = makePrincipal('treasurer', 'treasurer@mwa.test', 'u-tr');
  const president = makePrincipal('president', 'president@mwa.test', 'u-pr');
  const volunteer = makePrincipal('volunteer', 'volunteer@mwa.test', 'u-vol');

  const { supplier } = await saveSupplier(db, {
    actor: treasurer,
    name: 'Halal Print Hub',
    abn: '53 004 085 616',
    bankDetails: {
      accountHolder: 'Halal Print Hub Pty Ltd',
      bsb: '062-111',
      accountNumber: '87654321'
    },
    rawSecret: TEST_KEY,
    env: TEST_ENV
  });
  await verifyOrRejectPayee(db, {
    actor: president,
    payeeId: supplier.payeeVaultId,
    decision: 'verify',
    expectedVersion: 1,
    env: TEST_ENV
  });

  // Seed first submitted claim with supplierId + invoiceNumber
  const draft1 = await saveClaim(db, {
    actor: volunteer,
    mode: 'draft',
    settlementMode: 'direct_supplier_invoice',
    portfolioId: 'dept-events',
    description: 'Banners batch 1',
    incurredDate: '2026-12-01',
    supplierId: supplier.id,
    invoiceNumber: 'INV-2026-0099',
    lineItems: [{ category: 'Printing & Stationery', description: 'Banners', amountCents: 15000 }],
    env: TEST_ENV
  });
  assert.equal(draft1.claim.supplierId, supplier.id);
  assert.equal(draft1.claim.payeeVaultId, supplier.payeeVaultId);
  assert.equal(draft1.claim.constitutionalGate.payeeVerified, true);

  // Attach a receipt to draft1 so it can submit
  db._store.set(`${expensesCollection('attachments', TEST_ENV)}/att-1`, {
    id: 'att-1',
    expenseId: draft1.claim.id,
    kind: 'tax_invoice',
    status: 'active',
    sizeBytes: 1024
  });
  const submitted1 = await saveClaim(db, {
    actor: volunteer,
    claimId: draft1.claim.id,
    mode: 'submit',
    settlementMode: 'direct_supplier_invoice',
    portfolioId: 'dept-events',
    description: 'Banners batch 1',
    incurredDate: '2026-12-01',
    supplierId: supplier.id,
    invoiceNumber: 'INV-2026-0099',
    lineItems: [{ category: 'Printing & Stationery', description: 'Banners', amountCents: 15000 }],
    expectedVersion: draft1.claim.version,
    env: TEST_ENV
  });
  assert.equal(submitted1.claim.status, 'submitted');

  // Case/whitespace-insensitive duplicate detection finds claim 1
  const matches = await findDuplicateSupplierInvoices(db, {
    supplierId: supplier.id,
    invoiceNumber: '  inv-2026-0099 ',
    excludeClaimId: null,
    includeReviewerDetails: false,
    env: TEST_ENV
  });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].claimNumber, submitted1.claim.claimNumber);
  assert.equal(matches[0].claimantEmail, undefined); // Redacted for non-reviewers

  // Second claim with same supplier + invoiceNumber fails submit without acknowledgement (409)
  const draft2 = await saveClaim(db, {
    actor: volunteer,
    mode: 'draft',
    settlementMode: 'direct_supplier_invoice',
    portfolioId: 'dept-events',
    description: 'Banners batch 2 (instalment)',
    incurredDate: '2026-12-02',
    supplierId: supplier.id,
    invoiceNumber: 'inv-2026-0099',
    lineItems: [{ category: 'Printing & Stationery', description: 'Part 2', amountCents: 10000 }],
    env: TEST_ENV
  });
  db._store.set(`${expensesCollection('attachments', TEST_ENV)}/att-2`, {
    id: 'att-2',
    expenseId: draft2.claim.id,
    kind: 'tax_invoice',
    status: 'active',
    sizeBytes: 1024
  });

  await assert.rejects(
    () =>
      saveClaim(db, {
        actor: volunteer,
        claimId: draft2.claim.id,
        mode: 'submit',
        settlementMode: 'direct_supplier_invoice',
        portfolioId: 'dept-events',
        description: 'Banners batch 2 (instalment)',
        incurredDate: '2026-12-02',
        supplierId: supplier.id,
        invoiceNumber: 'inv-2026-0099',
        lineItems: [
          { category: 'Printing & Stationery', description: 'Part 2', amountCents: 10000 }
        ],
        expectedVersion: draft2.claim.version,
        duplicateInvoiceAcknowledged: false,
        env: TEST_ENV
      }),
    (err) => err.status === 409 && err.code === 'duplicate-invoice-acknowledgement-required'
  );

  // Submitting WITH explicit acknowledgement succeeds and flags both claims in Pending Approvals & Detail
  const submitted2 = await saveClaim(db, {
    actor: volunteer,
    claimId: draft2.claim.id,
    mode: 'submit',
    settlementMode: 'direct_supplier_invoice',
    portfolioId: 'dept-events',
    description: 'Banners batch 2 (instalment)',
    incurredDate: '2026-12-02',
    supplierId: supplier.id,
    invoiceNumber: 'inv-2026-0099',
    lineItems: [{ category: 'Printing & Stationery', description: 'Part 2', amountCents: 10000 }],
    expectedVersion: draft2.claim.version,
    duplicateInvoiceAcknowledged: true,
    env: TEST_ENV
  });
  assert.equal(submitted2.claim.duplicateInvoiceAcknowledged, true);
  assert.equal(submitted2.claim.duplicateInvoiceWarningCount, 1);

  const queue = await listApprovalQueue(db, treasurer, { view: 'needs_review', env: TEST_ENV });
  const entry2 = queue.items.find((x) => x.claim.id === submitted2.claim.id);
  assert.ok(entry2);
  assert.equal(entry2.duplicateInvoices.length, 1);
  assert.equal(entry2.duplicateInvoices[0].claimNumber, submitted1.claim.claimNumber);

  const detail2 = await getClaimDetail(db, treasurer, submitted2.claim.id, { env: TEST_ENV });
  assert.equal(detail2.duplicateInvoices.length, 1);
  assert.equal(detail2.duplicateInvoices[0].claimantEmail, 'volunteer@mwa.test');
});

test('VS-15 HTTP API RBAC: Treasurer can write suppliers, Auditor/Volunteer read-only, duplicate-check endpoint works', async () => {
  const accessCol = expensesCollection('access', TEST_ENV);
  const db = createMockDb({
    [`${accessCol}/treasurer@mwa.test`]: {
      email: 'treasurer@mwa.test',
      uid: 'u-tr',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer']
    },
    [`${accessCol}/auditor@mwa.test`]: {
      email: 'auditor@mwa.test',
      uid: 'u-aud',
      status: 'active',
      claimantEligible: false,
      roles: ['auditor']
    },
    [`${accessCol}/volunteer@mwa.test`]: {
      email: 'volunteer@mwa.test',
      uid: 'u-vol',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer']
    }
  });

  const tokenUsers = {
    'tok-treasurer': {
      uid: 'u-tr',
      email: 'treasurer@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    'tok-auditor': {
      uid: 'u-aud',
      email: 'auditor@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    'tok-volunteer': {
      uid: 'u-vol',
      email: 'volunteer@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  };
  const getAuth = () => ({
    async verifyIdToken(tok) {
      if (!tokenUsers[tok]) throw new Error('invalid');
      return tokenUsers[tok];
    }
  });
  const origins = new Set(['https://muhammadiwelfare.org.au']);

  // Treasurer creates a supplier via HTTP POST /api/expenses/suppliers
  const createCall = createMockReqRes({
    method: 'POST',
    path: '/api/expenses/suppliers',
    body: { name: 'NSW Event Audio', abn: '51 824 753 556' },
    token: 'tok-treasurer'
  });
  await handle(createCall.req, createCall.res, {
    db,
    getAuth,
    origins,
    payeeKey: TEST_KEY,
    env: TEST_ENV
  });
  assert.equal(createCall.getStatus(), 200);
  const supId = createCall.getJson().supplier.id;
  assert.ok(supId);

  // Auditor is blocked from writing (403) but can read (200)
  const audWrite = createMockReqRes({
    method: 'POST',
    path: '/api/expenses/suppliers',
    body: { name: 'Blocked Vendor' },
    token: 'tok-auditor'
  });
  await handle(audWrite.req, audWrite.res, { db, getAuth, origins, env: TEST_ENV });
  assert.equal(audWrite.getStatus(), 403);

  const audRead = createMockReqRes({
    method: 'GET',
    path: '/api/expenses/suppliers',
    token: 'tok-auditor'
  });
  await handle(audRead.req, audRead.res, { db, getAuth, origins, env: TEST_ENV });
  assert.equal(audRead.getStatus(), 200);
  assert.equal(audRead.getJson().canManage, false);
  assert.equal(audRead.getJson().items.length, 1);

  // Volunteer can call GET /api/expenses/claims/duplicate-check
  const dupCall = createMockReqRes({
    method: 'GET',
    path: '/api/expenses/claims/duplicate-check',
    query: { supplierId: supId, invoiceNumber: 'INV-123' },
    token: 'tok-volunteer'
  });
  await handle(dupCall.req, dupCall.res, { db, getAuth, origins, env: TEST_ENV });
  assert.equal(dupCall.getStatus(), 200);
  assert.equal(dupCall.getJson().hasDuplicates, false);
});
