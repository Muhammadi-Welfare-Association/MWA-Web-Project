'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const { PDFDocument } = require('pdf-lib');
const { OWNER_EMAIL } = require('./adminAccess');
const { handle } = require('./expenses-api');
const { saveClaim } = require('./expensesClaims');
const { reviewClaim, recordConstitutionalEvidence } = require('./expensesApprovals');
const { upsertOwnVolunteerPayee, verifyOrRejectPayee } = require('./expensesPayeeVault');
const { buildPrincipal } = require('./expensesRbac');
const {
  generateTransferStatementPdf,
  previewTransferStatementQueue
} = require('./expensesTransferStatements');

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);
const TEST_PAYEE_KEY = 'v1:' + 'b'.repeat(64);

function extractVectorPdfText(pdfBuffer) {
  // Decompress FlateDecode content streams and decode pdf-lib WinAnsi hex strings (<...> Tj)
  // joined by spaces so wrapped multi-line table cells match full phrases cleanly.
  const decodedStrings = [];
  const raw = pdfBuffer;
  const streamMarker = Buffer.from('stream');
  const endMarker = Buffer.from('endstream');
  let offset = 0;
  while (offset < raw.length) {
    const start = raw.indexOf(streamMarker, offset);
    if (start === -1) break;
    let dataStart = start + streamMarker.length;
    if (raw[dataStart] === 0x0d && raw[dataStart + 1] === 0x0a) dataStart += 2;
    else if (raw[dataStart] === 0x0a) dataStart += 1;
    const end = raw.indexOf(endMarker, dataStart);
    if (end === -1) break;
    // Keep the line break before `endstream`: inflate ignores trailing bytes, but trimming a
    // CR/LF that is really the last compressed byte truncates the stream (about 1 run in 256).
    const compressed = raw.subarray(dataStart, end);
    try {
      const content = zlib.inflateSync(compressed).toString('latin1');
      const hexRegex = /<([0-9a-fA-F]{2,})>\s*Tj/g;
      let m;
      while ((m = hexRegex.exec(content)) !== null) {
        if (m[1].length % 2 === 0) {
          decodedStrings.push(Buffer.from(m[1], 'hex').toString('latin1'));
        }
      }
    } catch {
      // Non-Flate stream; ignore.
    }
    offset = end + endMarker.length;
  }
  return decodedStrings.join(' ');
}

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));
  let autoCounter = 0;

  function makeSnap(id, docPath, data) {
    return {
      id,
      ref: makeDocRef(docPath),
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
        return makeSnap(id, docPath, store.get(docPath));
      },
      async set(data) {
        store.set(docPath, { ...data });
      },
      async update(patch) {
        const cur = store.get(docPath) || {};
        store.set(docPath, { ...cur, ...patch });
      },
      async delete() {
        store.delete(docPath);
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
          rows.push({ id: rest, path: key, data: { ...val } });
        }
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data[f.field] === f.value);
          if (f.op === 'in' && Array.isArray(f.value)) {
            rows = rows.filter((r) => f.value.includes(r.data[f.field]));
          }
        }
        if (order) {
          rows.sort((a, b) => {
            const av = String(a.data[order.field] || '');
            const bv = String(b.data[order.field] || '');
            return order.dir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        const docs = rows.map((r) => makeSnap(r.id, r.path, r.data));
        return {
          docs,
          forEach(cb) {
            for (const d of docs) cb(d);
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
      return {
        ...makeQuery(colPath),
        doc(id) {
          const docId = id || `auto_${++autoCounter}`;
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
        create(ref, data) {
          writes.push(() => store.set(ref.path, { ...data }));
        },
        update(ref, patch) {
          writes.push(() => {
            const cur = store.get(ref.path) || {};
            store.set(ref.path, { ...cur, ...patch });
          });
        },
        delete(ref) {
          writes.push(() => store.delete(ref.path));
        }
      };
      const result = await fn(tx);
      for (const w of writes) w();
      return result;
    }
  };
}

function createMockAuth(tokens = {}) {
  return () => ({
    async verifyIdToken(token) {
      if (!tokens[token]) throw new Error('invalid token');
      return tokens[token];
    }
  });
}

function createReq({
  method = 'GET',
  path = '/api/expenses/transfer-statements/preview',
  query = {},
  headers = {},
  body = null
} = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    path,
    query,
    body,
    get(name) {
      return lower[name.toLowerCase()] || '';
    },
    is(type) {
      return (lower['content-type'] || '').includes(type);
    }
  };
}

function createRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    set(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    }
  };
}

function seedRoles() {
  return {
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'departments/dept-events': { name: 'Events & Programs' },
    'departments/dept-welfare': { name: 'Community Welfare' },
    'users/uid-owner': { role: 'admin', email: OWNER_EMAIL },
    'users/uid-tr': { role: 'admin', email: 'treasurer@muhammadiwelfare.org.au' },
    'users/uid-pr': { role: 'admin', email: 'president@muhammadiwelfare.org.au' },
    'users/uid-sec': { role: 'admin', email: 'secretary@muhammadiwelfare.org.au' },
    'users/uid-pm': { role: 'admin', email: 'pm@muhammadiwelfare.org.au' },
    'users/uid-aud': { role: 'admin', email: 'auditor@muhammadiwelfare.org.au' },
    '_expensesUat_access/vol1@muhammadiwelfare.org.au': {
      uid: 'uid-vol1',
      email: 'vol1@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/vol2@muhammadiwelfare.org.au': {
      uid: 'uid-vol2',
      email: 'vol2@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/pm@muhammadiwelfare.org.au': {
      uid: 'uid-pm',
      email: 'pm@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-events'],
      revision: 1
    },
    '_expensesUat_access/treasurer@muhammadiwelfare.org.au': {
      uid: 'uid-tr',
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/president@muhammadiwelfare.org.au': {
      uid: 'uid-pr',
      email: 'president@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['president'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/secretary@muhammadiwelfare.org.au': {
      uid: 'uid-sec',
      email: 'secretary@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: false,
      roles: ['secretary'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/auditor@muhammadiwelfare.org.au': {
      uid: 'uid-aud',
      email: 'auditor@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: false,
      roles: ['auditor'],
      portfolioIds: [],
      revision: 1
    }
  };
}

const TOKENS = {
  'tok-owner': {
    uid: 'uid-owner',
    email: OWNER_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  'tok-tr': {
    uid: 'uid-tr',
    email: 'treasurer@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  'tok-pr': {
    uid: 'uid-pr',
    email: 'president@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  'tok-sec': {
    uid: 'uid-sec',
    email: 'secretary@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  'tok-pm': {
    uid: 'uid-pm',
    email: 'pm@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  'tok-aud': {
    uid: 'uid-aud',
    email: 'auditor@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  'tok-vol1': {
    uid: 'uid-vol1',
    email: 'vol1@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
};

function seedActiveReceipt(db, expenseId) {
  db.store.set(`_expensesUat_attachments/att_${expenseId}`, {
    id: `att_${expenseId}`,
    expenseId,
    kind: 'receipt',
    status: 'active',
    r2BucketEnv: 'uat',
    r2Key: `uat/FY2026-27/${expenseId}/att_${expenseId}.pdf`,
    originalFileName: 'receipt.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1024,
    sha256: 'a'.repeat(64),
    uploadedByUid: 'uid-vol1',
    uploadedByEmail: 'vol1@muhammadiwelfare.org.au',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  });
}

async function createSubmittedClaim(
  db,
  actor,
  {
    portfolioId = 'dept-events',
    settlementMode = 'personal_reimbursement',
    amountCents = 8500,
    description = 'Community event catering supplies'
  } = {}
) {
  const draft = await saveClaim(db, {
    actor,
    mode: 'draft',
    settlementMode,
    portfolioId,
    description,
    incurredDate: '2026-12-12',
    supplierName: settlementMode === 'direct_supplier_invoice' ? 'Western Sydney Catering' : '',
    paymentMethodNote: settlementMode === 'already_paid_acquittal' ? 'MWA Debit Card' : '',
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description,
        amountCents,
        includesGst: true
      }
    ]
  });
  seedActiveReceipt(db, draft.claim.id);
  const submitted = await saveClaim(db, {
    actor,
    claimId: draft.claim.id,
    mode: 'submit',
    settlementMode,
    portfolioId,
    description,
    incurredDate: '2026-12-12',
    supplierName: settlementMode === 'direct_supplier_invoice' ? 'Western Sydney Catering' : '',
    paymentMethodNote: settlementMode === 'already_paid_acquittal' ? 'MWA Debit Card' : '',
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description,
        amountCents,
        includesGst: true
      }
    ],
    expectedVersion: 1
  });
  return submitted.claim;
}

function makePrincipals() {
  const vol1 = buildPrincipal({
    uid: 'uid-vol1',
    email: 'vol1@muhammadiwelfare.org.au',
    accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
  });
  const vol2 = buildPrincipal({
    uid: 'uid-vol2',
    email: 'vol2@muhammadiwelfare.org.au',
    accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
  });
  const treasurer = buildPrincipal({
    uid: 'uid-tr',
    email: 'treasurer@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
  });
  const president = buildPrincipal({
    uid: 'uid-pr',
    email: 'president@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
  });
  const secretary = buildPrincipal({
    uid: 'uid-sec',
    email: 'secretary@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: false, roles: ['secretary'] }
  });
  const auditor = buildPrincipal({
    uid: 'uid-aud',
    email: 'auditor@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
  });
  const pm = buildPrincipal({
    uid: 'uid-pm',
    email: 'pm@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: {
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-events']
    }
  });
  const superAdmin = buildPrincipal({
    uid: 'uid-owner',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: { status: 'active', roles: [] }
  });
  return { vol1, vol2, treasurer, president, secretary, auditor, pm, superAdmin };
}

test('RBAC & SoD: Super Admin (403), Auditor (403), Portfolio Manager (403), and Volunteer (403) cannot generate unmasked Bank Transfer Statements', async () => {
  const db = createMockDb(seedRoles());
  const getAuth = createMockAuth(TOKENS);
  const { vol1, treasurer, president, auditor } = makePrincipals();

  const payee = await upsertOwnVolunteerPayee(db, {
    actor: vol1,
    accountHolder: 'Zainab Ali',
    bsb: '062-123',
    accountNumber: '98765432',
    displayName: 'Zainab Ali',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, {
    actor: treasurer,
    payeeId: payee.id,
    decision: 'verify',
    expectedVersion: 1
  });

  const claim = await createSubmittedClaim(db, vol1, { amountCents: 7500 });
  await reviewClaim(db, {
    actor: treasurer,
    claimId: claim.id,
    decision: 'approved',
    expectedVersion: claim.version
  });
  await recordConstitutionalEvidence(db, {
    actor: president,
    claimId: claim.id,
    coAuthoriseExpenditure: true,
    expectedVersion: claim.version + 1
  });

  // 1. Super Admin without Office Bearer role -> 403 super-admin-sod-blocked
  for (const [token, expectedCode] of [
    ['tok-owner', 'super-admin-sod-blocked'],
    ['tok-aud', 'missing-capability'],
    ['tok-pm', 'missing-capability'],
    ['tok-vol1', 'missing-capability']
  ]) {
    const req = createReq({
      method: 'POST',
      path: '/api/expenses/transfer-statements',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {}
    });
    const res = createRes();
    await handle(req, res, { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY });
    assert.equal(res.statusCode, 403, `Expected 403 for ${token}`);
    assert.equal(res.body.code, expectedCode);
  }

  // 2. Auditor CAN call masked preview (200) and never sees unmasked BSB/account details
  const audPreview = await previewTransferStatementQueue(db, auditor);
  assert.equal(audPreview.canGenerateUnmasked, false);
  assert.equal(audPreview.totals.payableClaimCount, 1);
  const serializedPreview = JSON.stringify(audPreview);
  assert.ok(!serializedPreview.includes('062-123'), 'Preview must never expose unmasked BSB');
  assert.ok(
    !serializedPreview.includes('98765432'),
    'Preview must never expose unmasked account number'
  );
  assert.ok(
    !serializedPreview.includes('Zainab Ali') || serializedPreview.includes('***-123'),
    'Preview uses masked bank summary'
  );
  assert.equal(audPreview.payeeGroups[0].maskedBsb, '***-123');

  // 3. Portfolio Manager and Volunteer also get 403 on preview endpoint
  for (const token of ['tok-owner', 'tok-pm', 'tok-vol1']) {
    const req = createReq({
      method: 'GET',
      path: '/api/expenses/transfer-statements/preview',
      headers: { Authorization: `Bearer ${token}` }
    });
    const res = createRes();
    await handle(req, res, { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY });
    assert.equal(res.statusCode, 403);
  }
});

test('Treasurer, President, and Secretary generate vector Bank Transfer Statement PDF with consolidated payees, Excluded Claims & Reasons, and bank-scrubbed financeAudit', async () => {
  const db = createMockDb(seedRoles());
  const getAuth = createMockAuth(TOKENS);
  const { vol1, vol2, treasurer, president, secretary } = makePrincipals();

  // Verified payee for vol1 (will have 2 payable claims consolidated into 1 EFT payee row!)
  const payee1 = await upsertOwnVolunteerPayee(db, {
    actor: vol1,
    accountHolder: 'Zainab Ali',
    bsb: '062-456',
    accountNumber: '12345678',
    displayName: 'Zainab Ali',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, {
    actor: treasurer,
    payeeId: payee1.id,
    decision: 'verify',
    expectedVersion: 1
  });

  // Unverified payee for vol2 (pending_verification -> claim stays `approved` & excluded!)
  await upsertOwnVolunteerPayee(db, {
    actor: vol2,
    accountHolder: 'Bilal Khan',
    bsb: '032-999',
    accountNumber: '88776655',
    displayName: 'Bilal Khan',
    rawSecret: TEST_PAYEE_KEY
  });

  // Claim A ($85.00, vol1) -> approved + co-authorised -> PAYABLE
  const claimA = await createSubmittedClaim(db, vol1, {
    amountCents: 8500,
    description: 'Hall catering trays'
  });
  await reviewClaim(db, {
    actor: treasurer,
    claimId: claimA.id,
    decision: 'approved',
    expectedVersion: claimA.version
  });
  await recordConstitutionalEvidence(db, {
    actor: president,
    claimId: claimA.id,
    coAuthoriseExpenditure: true,
    expectedVersion: claimA.version + 1
  });

  // Claim B ($240.00, vol1, > $200 dual payment auth) -> approved + co-authorised -> PAYABLE
  const claimB = await createSubmittedClaim(db, vol1, {
    amountCents: 24000,
    description: 'Audio equipment hire'
  });
  await reviewClaim(db, {
    actor: treasurer,
    claimId: claimB.id,
    decision: 'approved',
    expectedVersion: claimB.version
  });
  await recordConstitutionalEvidence(db, {
    actor: secretary,
    claimId: claimB.id,
    coAuthoriseExpenditure: true,
    coAuthorisePayment: true,
    expectedVersion: claimB.version + 1
  });

  // Claim C ($650.00, vol2, > $500 EC band + unverified bank) -> initial-approved ONLY -> EXCLUDED
  const claimC = await createSubmittedClaim(db, vol2, {
    amountCents: 65000,
    description: 'Marquee hire deposit'
  });
  await reviewClaim(db, {
    actor: treasurer,
    claimId: claimC.id,
    decision: 'approved',
    expectedVersion: claimC.version
  });

  // Claim D ($40.00, vol1, already_paid_acquittal) -> approved + co-authorised -> EXCLUDED (acquittal)
  const claimD = await createSubmittedClaim(db, vol1, {
    settlementMode: 'already_paid_acquittal',
    amountCents: 4000,
    description: 'Petty cash parking replenishment'
  });
  await reviewClaim(db, {
    actor: treasurer,
    claimId: claimD.id,
    decision: 'approved',
    expectedVersion: claimD.version
  });
  await recordConstitutionalEvidence(db, {
    actor: president,
    claimId: claimD.id,
    coAuthoriseExpenditure: true,
    expectedVersion: claimD.version + 1
  });

  // Exercise all 3 Office Bearers via HTTP POST /api/expenses/transfer-statements
  for (const token of ['tok-tr', 'tok-pr', 'tok-sec']) {
    const req = createReq({
      method: 'POST',
      path: '/api/expenses/transfer-statements',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        note: `Batch statement test (${token})`
      }
    });
    const res = createRes();
    await handle(req, res, { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY });

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Content-Type'], 'application/pdf');
    assert.match(res.headers['Cache-Control'], /no-store/);
    assert.match(res.headers['Content-Disposition'], /MWA-Bank-Transfer-Statement-BTS-/);
    assert.equal(res.headers['X-Payable-Count'], '2');
    assert.equal(res.headers['X-Excluded-Count'], '2');

    const pdfBuf = res.body;
    assert.ok(Buffer.isBuffer(pdfBuf) && pdfBuf.length > 1500);
    assert.equal(pdfBuf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.equal(
      createHash('sha256').update(pdfBuf).digest('hex'),
      res.headers['X-Expense-Sha256']
    );

    // Verify A4 vector PDF structure via pdf-lib
    const loadedPdf = await PDFDocument.load(pdfBuf);
    assert.ok(loadedPdf.getPageCount() >= 1);
    const firstPage = loadedPdf.getPage(0);
    const { width, height } = firstPage.getSize();
    assert.ok(Math.abs(width - 595.28) < 1);
    assert.ok(Math.abs(height - 841.89) < 1);

    // Inspect decompressed vector PDF text stream
    const vectorText = extractVectorPdfText(pdfBuf);
    assert.match(vectorText, /Restricted Bank Transfer Statement/);
    assert.match(vectorText, /UAT TEST ENVIRONMENT/);
    // Unmasked verified payee bank details for vol1 ARE present in the server vector PDF:
    assert.match(vectorText, /Zainab Ali/);
    assert.match(vectorText, /062-456/);
    assert.match(vectorText, /12345678/);
    assert.match(vectorText, /\$325\.00/); // Consolidated $85 + $240 = $325.00
    // Unverified payee bank details for vol2 MUST NEVER be decrypted or rendered on the PDF!
    assert.ok(!vectorText.includes('032-999'));
    assert.ok(!vectorText.includes('88776655'));
    // Excluded Claims & Reasons section includes both gated Claim C and acquittal Claim D:
    assert.match(vectorText, /EXCLUDED CLAIMS & REASONS/);
    assert.match(vectorText, new RegExp(claimC.claimNumber));
    assert.match(vectorText, /Independent payee bank verification pending/);
    assert.match(vectorText, /Executive Committee \(EC\) resolution/);
    assert.match(vectorText, new RegExp(claimD.claimNumber));
    assert.match(vectorText, /Already Paid by MWA \/ Petty Cash Acquittal/);
  }

  // Verify mandatory financeAudit records (3 downloads logged, zero plaintext bank secrets stored!)
  const auditReq = createReq({
    method: 'GET',
    path: '/api/expenses/audit',
    query: { entityType: 'transferStatements', limit: '10' },
    headers: { Authorization: 'Bearer tok-aud' }
  });
  const auditRes = createRes();
  await handle(auditReq, auditRes, { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY });
  assert.equal(auditRes.statusCode, 200);
  assert.equal(auditRes.body.items.length, 3);

  const auditJson = JSON.stringify(auditRes.body.items);
  assert.ok(!auditJson.includes('062-456'), 'financeAudit must never store unmasked BSB');
  assert.ok(
    !auditJson.includes('12345678'),
    'financeAudit must never store unmasked account number'
  );
  assert.equal(auditRes.body.items[0].action, 'transferStatement.generated');
  assert.equal(auditRes.body.items[0].after.payableClaimCount, 2);
  assert.equal(auditRes.body.items[0].after.payablePayeeCount, 1);
  assert.equal(auditRes.body.items[0].after.totalPayableCents, 32500);
  assert.equal(auditRes.body.items[0].after.excludedClaimCount, 2);
});

test('Immediate post-approval scoped statement works even when 0 claims are payable (all approved claims gated) and catches live payee verification resets', async () => {
  const db = createMockDb(seedRoles());
  const { vol1, treasurer, president } = makePrincipals();

  // 1. Immediate post-1st-approval (`status: 'approved'`, awaiting 2nd OB & bank verification)
  const claim = await createSubmittedClaim(db, vol1, { amountCents: 9000 });
  const approved = await reviewClaim(db, {
    actor: treasurer,
    claimId: claim.id,
    decision: 'approved',
    expectedVersion: claim.version
  });
  assert.equal(approved.claim.status, 'approved');

  const zeroPayableStmt = await generateTransferStatementPdf(db, {
    actor: treasurer,
    claimIds: [claim.id],
    rawSecret: TEST_PAYEE_KEY
  });
  assert.equal(zeroPayableStmt.totals.payableClaimCount, 0);
  assert.equal(zeroPayableStmt.totals.excludedClaimCount, 1);
  const zeroText = extractVectorPdfText(zeroPayableStmt.pdfBuffer);
  assert.match(zeroText, /\$0\.00/);
  assert.match(zeroText, /Two Office Bearers constitutional expenditure authorisation required/);

  // 2. Satisfy gates -> promotes to `payable`
  const payee = await upsertOwnVolunteerPayee(db, {
    actor: vol1,
    accountHolder: 'Zainab Ali',
    bsb: '062-321',
    accountNumber: '55443322',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, {
    actor: treasurer,
    payeeId: payee.id,
    decision: 'verify',
    expectedVersion: 1
  });
  const freshSnap = await db.doc(`_expensesUat_expenses/${claim.id}`).get();
  await recordConstitutionalEvidence(db, {
    actor: president,
    claimId: claim.id,
    coAuthoriseExpenditure: true,
    expectedVersion: freshSnap.data().version
  });

  const payableStmt = await generateTransferStatementPdf(db, {
    actor: president,
    claimIds: [claim.id],
    rawSecret: TEST_PAYEE_KEY
  });
  assert.equal(payableStmt.totals.payableClaimCount, 1);
  assert.equal(payableStmt.totals.totalPayableCents, 9000);

  // 3. Defense-in-depth: even if claim doc still said `payable`, resetting payee doc directly to
  //    `pending_verification` blocks unmasked decryption and moves claim to Excluded!
  const vaultPath = `_expensesUat_payeeVault/${payee.id}`;
  db.store.set(vaultPath, {
    ...db.store.get(vaultPath),
    verificationStatus: 'pending_verification'
  });

  const recheckedStmt = await generateTransferStatementPdf(db, {
    actor: treasurer,
    claimIds: [claim.id],
    rawSecret: TEST_PAYEE_KEY
  });
  assert.equal(recheckedStmt.totals.payableClaimCount, 0);
  assert.equal(recheckedStmt.totals.excludedClaimCount, 1);
  const recheckedText = extractVectorPdfText(recheckedStmt.pdfBuffer);
  assert.ok(!recheckedText.includes('062-321'));
  assert.ok(!recheckedText.includes('55443322'));
});
