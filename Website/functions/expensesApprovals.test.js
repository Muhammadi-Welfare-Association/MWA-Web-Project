'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { OWNER_EMAIL } = require('./adminAccess');
const { handle } = require('./expenses-api');
const { saveClaim, getClaimDetail } = require('./expensesClaims');
const { upsertOwnVolunteerPayee, verifyOrRejectPayee } = require('./expensesPayeeVault');
const { createExpensesDocumentStore, uploadClaimAttachment } = require('./expensesDocuments');
const { buildPrincipal } = require('./expensesRbac');

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);
const TEST_PAYEE_KEY = 'v1:' + 'a'.repeat(64);
const SAMPLE_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1'
);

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
  path = '/api/expenses/approvals',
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
    '_expensesUat_access/vol@muhammadiwelfare.org.au': {
      uid: 'uid-vol',
      email: 'vol@muhammadiwelfare.org.au',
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
  owner: {
    uid: 'uid-owner',
    email: OWNER_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  vol: {
    uid: 'uid-vol',
    email: 'vol@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  pm: {
    uid: 'uid-pm',
    email: 'pm@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  treasurer: {
    uid: 'uid-tr',
    email: 'treasurer@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  president: {
    uid: 'uid-pr',
    email: 'president@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  secretary: {
    uid: 'uid-sec',
    email: 'secretary@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  },
  auditor: {
    uid: 'uid-aud',
    email: 'auditor@muhammadiwelfare.org.au',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
};

async function createSubmittedClaim(
  db,
  {
    uid = 'uid-vol',
    email = 'vol@muhammadiwelfare.org.au',
    roles = ['volunteer'],
    portfolioId = 'dept-events',
    settlementMode = 'personal_reimbursement',
    amountCents = 8000,
    description = 'Event catering refreshments'
  } = {}
) {
  const actor = buildPrincipal({
    uid,
    email,
    accessDoc: {
      status: 'active',
      claimantEligible: true,
      roles
    }
  });
  const draft = await saveClaim(db, {
    actor,
    mode: 'draft',
    settlementMode,
    portfolioId,
    description,
    incurredDate: '2026-12-10',
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description,
        amountCents,
        includesGst: true
      }
    ]
  });

  // Seed active receipt metadata so submission passes VS-5 evidence gate.
  const attId = `att_${draft.claim.id}`;
  db.store.set(`_expensesUat_attachments/${attId}`, {
    id: attId,
    expenseId: draft.claim.id,
    kind: 'receipt',
    status: 'active',
    r2BucketEnv: 'uat',
    r2Key: `claims/${draft.claim.id}/${attId}.pdf`,
    originalFileName: 'receipt.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1024,
    sha256: 'a'.repeat(64),
    uploadedByUid: uid,
    uploadedByEmail: email,
    version: 1
  });

  const submitted = await saveClaim(db, {
    actor,
    claimId: draft.claim.id,
    mode: 'submit',
    settlementMode,
    portfolioId,
    description,
    incurredDate: '2026-12-10',
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description,
        amountCents,
        includesGst: true
      }
    ],
    expectedVersion: draft.claim.version
  });
  return submitted.claim;
}

test('Portfolio Manager scoping, endorsement, Super Admin SoD 403, and read-only Auditor visibility', async () => {
  const db = createMockDb(seedRoles());
  const getAuth = createMockAuth(TOKENS);

  const eventsClaim = await createSubmittedClaim(db, {
    portfolioId: 'dept-events',
    amountCents: 6500,
    description: 'Events banner printing'
  });
  const welfareClaim = await createSubmittedClaim(db, {
    portfolioId: 'dept-welfare',
    amountCents: 9000,
    description: 'Welfare grocery pack'
  });

  // 1. Super Admin without office-bearer/auditor/PM role is SoD-blocked (403).
  const sodRes = createRes();
  await handle(
    createReq({
      method: 'GET',
      path: '/api/expenses/approvals',
      headers: { Authorization: 'Bearer owner' }
    }),
    sodRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(sodRes.statusCode, 403);
  assert.equal(sodRes.body.code, 'super-admin-sod-blocked');

  // 2. Portfolio Manager sees ONLY dept-events claims.
  const pmListRes = createRes();
  await handle(
    createReq({
      method: 'GET',
      path: '/api/expenses/approvals',
      headers: { Authorization: 'Bearer pm' }
    }),
    pmListRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(pmListRes.statusCode, 200);
  assert.equal(pmListRes.body.items.length, 1);
  assert.equal(pmListRes.body.items[0].claim.id, eventsClaim.id);
  assert.equal(pmListRes.body.items[0].actorPermissions.canEndorse, true);
  assert.equal(pmListRes.body.items[0].actorPermissions.canApprove, false);

  // 3. Portfolio Manager cannot endorse out-of-scope dept-welfare claim (403).
  const pmOutRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${welfareClaim.id}/review`,
      headers: {
        Authorization: 'Bearer pm',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { decision: 'portfolio_endorsed', note: 'Out of scope attempt' }
    }),
    pmOutRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(pmOutRes.statusCode, 403);
  assert.equal(pmOutRes.body.code, 'portfolio-out-of-scope');

  // 4. Portfolio Manager endorses dept-events claim -> moves to pending_approval and notifies Office Bearers.
  const pmEndorseRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${eventsClaim.id}/review`,
      headers: {
        Authorization: 'Bearer pm',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        decision: 'portfolio_endorsed',
        note: 'Verified event receipts',
        expectedVersion: eventsClaim.version
      }
    }),
    pmEndorseRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(pmEndorseRes.statusCode, 200);
  assert.equal(pmEndorseRes.body.claim.status, 'pending_approval');
  assert.equal(
    pmEndorseRes.body.claim.approvalSummary.endorsedByEmail,
    'pm@muhammadiwelfare.org.au'
  );
  assert.ok(pmEndorseRes.body.notificationsQueued >= 2);

  // 5. Auditor sees BOTH portfolios read-only, and cannot approve (403).
  const audListRes = createRes();
  await handle(
    createReq({
      method: 'GET',
      path: '/api/expenses/approvals',
      headers: { Authorization: 'Bearer auditor' }
    }),
    audListRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(audListRes.statusCode, 200);
  assert.equal(audListRes.body.items.length, 2);
  assert.equal(audListRes.body.items[0].actorPermissions.canApprove, false);

  const audMutRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${eventsClaim.id}/review`,
      headers: {
        Authorization: 'Bearer auditor',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { decision: 'approved' }
    }),
    audMutRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(audMutRes.statusCode, 403);
});

test('Two-Step Constitutional Gate: approved stays gated until 2nd distinct Office Bearer + Payee Verification unlock Payable', async () => {
  const db = createMockDb(seedRoles());
  const getAuth = createMockAuth(TOKENS);

  // Volunteer records bank details (starts in pending_verification) and submits an $85 claim.
  const volPrincipal = buildPrincipal({
    uid: 'uid-vol',
    email: 'vol@muhammadiwelfare.org.au',
    accessDoc: db.store.get('_expensesUat_access/vol@muhammadiwelfare.org.au')
  });
  const payee = await upsertOwnVolunteerPayee(db, {
    actor: volPrincipal,
    accountHolder: 'Ali Volunteer',
    bsb: '062-000',
    accountNumber: '12345678',
    rawSecret: TEST_PAYEE_KEY
  });
  assert.equal(payee.verificationStatus, 'pending_verification');

  const claim = await createSubmittedClaim(db, {
    amountCents: 8500,
    settlementMode: 'personal_reimbursement'
  });

  // 1. Treasurer approves -> status MUST be `approved` (Awaiting Gate), NOT `payable`!
  const approveRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${claim.id}/review`,
      headers: {
        Authorization: 'Bearer treasurer',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        decision: 'approved',
        note: 'Initial approval granted',
        expectedVersion: claim.version
      }
    }),
    approveRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(approveRes.statusCode, 200);
  assert.equal(approveRes.body.claim.status, 'approved');
  assert.equal(approveRes.body.policyGate.payabilityGate.payableReady, false);

  // 2. Same 1st Office Bearer (Treasurer) tries to co-authorise as 2nd Office Bearer -> 403!
  const selfSecondOfficerRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${claim.id}/constitutional`,
      headers: {
        Authorization: 'Bearer treasurer',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        coAuthoriseExpenditure: true,
        expectedVersion: approveRes.body.claim.version
      }
    }),
    selfSecondOfficerRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(selfSecondOfficerRes.statusCode, 403);
  assert.equal(selfSecondOfficerRes.body.code, 'distinct-office-bearer-required');

  // 3. 2nd distinct Office Bearer (President) co-authorises -> expenditure satisfied, still gated on Payee Bank Verification!
  const coAuthRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${claim.id}/constitutional`,
      headers: {
        Authorization: 'Bearer president',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        coAuthoriseExpenditure: true,
        note: 'Co-authorised under <= $500 rule',
        expectedVersion: approveRes.body.claim.version
      }
    }),
    coAuthRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(coAuthRes.statusCode, 200);
  assert.equal(coAuthRes.body.claim.status, 'approved');
  assert.equal(coAuthRes.body.promotedToPayable, false);
  assert.equal(coAuthRes.body.policyGate.payabilityGate.expenditureAuthorisation.satisfied, true);
  assert.equal(coAuthRes.body.policyGate.payabilityGate.payeeVerified.satisfied, false);

  // 4. Secretary verifies payee bank details -> automatically promotes claim from `approved` -> `payable`!
  const secPrincipal = buildPrincipal({
    uid: 'uid-sec',
    email: 'secretary@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: db.store.get('_expensesUat_access/secretary@muhammadiwelfare.org.au')
  });
  await verifyOrRejectPayee(db, {
    actor: secPrincipal,
    payeeId: payee.id,
    decision: 'verify',
    note: 'Verified BSB/account with volunteer'
  });

  const detailAfterVerify = await getClaimDetail(db, secPrincipal, claim.id);
  assert.equal(detailAfterVerify.claim.status, 'payable');
  assert.equal(detailAfterVerify.policyGate.payabilityGate.payableReady, true);
  assert.equal(detailAfterVerify.approvalActions.length, 2);

  // 5. If volunteer edits bank details before payout (resetting to pending_verification), claim demotes safely back to `approved`!
  await upsertOwnVolunteerPayee(db, {
    actor: volPrincipal,
    accountHolder: 'Ali Volunteer',
    bsb: '062-000',
    accountNumber: '87654321',
    rawSecret: TEST_PAYEE_KEY
  });
  const detailAfterBankEdit = await getClaimDetail(db, secPrincipal, claim.id);
  assert.equal(detailAfterBankEdit.claim.status, 'approved');
  assert.equal(detailAfterBankEdit.policyGate.payabilityGate.payableReady, false);
});

test('EC Resolution (> $500) + Dual Payment Authority + R2 constitutional_evidence upload promotes claim to Payable', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mwa-vs8-r2-'));
  try {
    const db = createMockDb(seedRoles());
    const getAuth = createMockAuth(TOKENS);
    const store = createExpensesDocumentStore({
      env: { FUNCTIONS_EMULATOR: 'true' },
      localRoot: tmpDir
    });

    // Verified volunteer bank details first.
    const volPrincipal = buildPrincipal({
      uid: 'uid-vol',
      email: 'vol@muhammadiwelfare.org.au',
      accessDoc: db.store.get('_expensesUat_access/vol@muhammadiwelfare.org.au')
    });
    const payee = await upsertOwnVolunteerPayee(db, {
      actor: volPrincipal,
      accountHolder: 'Ali Volunteer',
      bsb: '062-000',
      accountNumber: '12345678',
      rawSecret: TEST_PAYEE_KEY
    });
    const trPrincipal = buildPrincipal({
      uid: 'uid-tr',
      email: 'treasurer@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: db.store.get('_expensesUat_access/treasurer@muhammadiwelfare.org.au')
    });
    await verifyOrRejectPayee(db, {
      actor: trPrincipal,
      payeeId: payee.id,
      decision: 'verify',
      note: 'Verified'
    });

    // Submit a $750.00 claim (Band 3 -> EC Resolution + Dual Payment Authority).
    const bigClaim = await createSubmittedClaim(db, {
      amountCents: 75000,
      description: 'Community hall PA system hire'
    });

    // Claimant cannot upload `constitutional_evidence` on their own claim (403 self-approval-blocked).
    await assert.rejects(
      () =>
        uploadClaimAttachment(db, {
          actor: volPrincipal,
          claimId: bigClaim.id,
          kind: 'constitutional_evidence',
          originalFileName: 'fake-ec.pdf',
          declaredMime: 'application/pdf',
          bytes: SAMPLE_PDF_BYTES,
          store
        }),
      (err) => err.status === 403
    );

    // Treasurer records 1st Office Bearer initial approval -> `approved` (awaiting EC minutes & Dual Payment Auth).
    const approveRes = createRes();
    await handle(
      createReq({
        method: 'POST',
        path: `/api/expenses/approvals/${bigClaim.id}/review`,
        headers: {
          Authorization: 'Bearer treasurer',
          Origin: 'https://refreshed.muhammadiwelfare.org.au',
          'Content-Type': 'application/json'
        },
        body: { decision: 'approved', expectedVersion: bigClaim.version }
      }),
      approveRes,
      { db, getAuth, origins: ORIGINS }
    );
    assert.equal(approveRes.statusCode, 200);
    assert.equal(approveRes.body.claim.status, 'approved');

    // Secretary (2nd distinct Office Bearer) uploads signed EC Minutes PDF to private R2 & records EC ref + Dual Payment Auth!
    const secPrincipal = buildPrincipal({
      uid: 'uid-sec',
      email: 'secretary@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: db.store.get('_expensesUat_access/secretary@muhammadiwelfare.org.au')
    });
    const uploaded = await uploadClaimAttachment(db, {
      actor: secPrincipal,
      claimId: bigClaim.id,
      kind: 'constitutional_evidence',
      originalFileName: 'EC-Minutes-2026-12-04.pdf',
      declaredMime: 'application/pdf',
      bytes: SAMPLE_PDF_BYTES,
      store
    });
    assert.equal(uploaded.attachment.kind, 'constitutional_evidence');

    const constRes = createRes();
    await handle(
      createReq({
        method: 'POST',
        path: `/api/expenses/approvals/${bigClaim.id}/constitutional`,
        headers: {
          Authorization: 'Bearer secretary',
          Origin: 'https://refreshed.muhammadiwelfare.org.au',
          'Content-Type': 'application/json'
        },
        body: {
          ecMinutesRef: 'EC Resolution #2026-14B',
          ecMeetingDate: '2026-12-04',
          coAuthorisePayment: true,
          attachmentId: uploaded.attachment.id,
          note: 'Approved at December EC meeting',
          expectedVersion: uploaded.claimVersion
        }
      }),
      constRes,
      { db, getAuth, origins: ORIGINS }
    );
    assert.equal(constRes.statusCode, 200);
    assert.equal(constRes.body.promotedToPayable, true);
    assert.equal(constRes.body.claim.status, 'payable');
    assert.equal(
      constRes.body.claim.constitutionalGate.ecMinutesRef,
      'EC Resolution #2026-14B (2026-12-04)'
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Return/Reject require mandatory reasons, and Bulk Review isolates per-item anti-self-approval & stale versions', async () => {
  const db = createMockDb(seedRoles());
  const getAuth = createMockAuth(TOKENS);

  const valid1 = await createSubmittedClaim(db, {
    amountCents: 4500,
    settlementMode: 'already_paid_acquittal',
    description: 'Petty cash tea supplies'
  });
  const valid2 = await createSubmittedClaim(db, {
    amountCents: 6000,
    description: 'Stationery pack'
  });
  const treasurerOwnClaim = await createSubmittedClaim(db, {
    uid: 'uid-tr',
    email: 'treasurer@muhammadiwelfare.org.au',
    roles: ['treasurer'],
    amountCents: 5000,
    description: 'Treasurer own reimbursement'
  });

  // 1. Return without reason fails 400 reason-required.
  const missingReasonRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${valid1.id}/review`,
      headers: {
        Authorization: 'Bearer treasurer',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { decision: 'returned', note: '   ' }
    }),
    missingReasonRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(missingReasonRes.statusCode, 400);
  assert.equal(missingReasonRes.body.code, 'reason-required');

  // 2. Bulk approve across valid1, valid2 (with wrong expectedVersion), and treasurerOwnClaim (self-approval blocked):
  //    valid1 succeeds while valid2 (409) and treasurerOwnClaim (403) fail cleanly without rolling back valid1!
  const bulkRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/approvals/bulk',
      headers: {
        Authorization: 'Bearer treasurer',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        decision: 'approved',
        items: [
          { claimId: valid1.id, expectedVersion: valid1.version },
          { claimId: valid2.id, expectedVersion: 999 },
          { claimId: treasurerOwnClaim.id, expectedVersion: treasurerOwnClaim.version }
        ],
        idempotencyKey: 'bulk-approve-batch-1'
      }
    }),
    bulkRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(bulkRes.statusCode, 200);
  assert.equal(bulkRes.body.succeededCount, 1);
  assert.equal(bulkRes.body.failedCount, 2);
  assert.equal(bulkRes.body.succeeded[0].claimId, valid1.id);
  assert.equal(bulkRes.body.succeeded[0].status, 'approved');

  const codes = bulkRes.body.failed.map((f) => f.code).sort();
  assert.deepEqual(codes, ['self-approval-blocked', 'version-conflict']);

  // 3. Return valid2 with a clear reason -> moves to returned_for_correction and enqueues claimant email.
  const returnRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/approvals/${valid2.id}/review`,
      headers: {
        Authorization: 'Bearer treasurer',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        decision: 'returned',
        note: 'Please itemise the GST line separately.',
        expectedVersion: valid2.version
      }
    }),
    returnRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(returnRes.statusCode, 200);
  assert.equal(returnRes.body.claim.status, 'returned_for_correction');
  assert.equal(returnRes.body.claim.returnReason, 'Please itemise the GST line separately.');
  assert.equal(returnRes.body.notificationsQueued, 1);
});
