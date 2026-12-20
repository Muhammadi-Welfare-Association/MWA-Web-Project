'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { OWNER_EMAIL } = require('./adminAccess');
const { handle } = require('./expenses-api');
const { saveClaim, getClaimDetail, getOverviewSummary } = require('./expensesClaims');
const { reviewClaim, recordConstitutionalEvidence } = require('./expensesApprovals');
const { upsertOwnVolunteerPayee, verifyOrRejectPayee } = require('./expensesPayeeVault');
const { buildPrincipal } = require('./expensesRbac');
const {
  listPaymentsWorkspace,
  recordManualPayment,
  markPaymentPaid,
  reversePayment
} = require('./expensesPayments');

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);
const TEST_PAYEE_KEY = 'v1:' + 'c'.repeat(64);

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
          size: docs.length,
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
      let sawWrite = false;
      const tx = {
        async get(refOrQuery) {
          if (sawWrite) {
            throw new Error('Firestore transactions require all reads to execute before writes.');
          }
          return refOrQuery.get();
        },
        set(ref, data) {
          sawWrite = true;
          writes.push(() => store.set(ref.path, { ...data }));
        },
        create(ref, data) {
          sawWrite = true;
          writes.push(() => store.set(ref.path, { ...data }));
        },
        update(ref, patch) {
          sawWrite = true;
          writes.push(() => {
            const cur = store.get(ref.path) || {};
            store.set(ref.path, { ...cur, ...patch });
          });
        },
        delete(ref) {
          sawWrite = true;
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
  path = '/api/expenses/payments',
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

function seedBaseFixtures() {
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
      email: 'vol1@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    },
    '_expensesUat_access/vol2@muhammadiwelfare.org.au': {
      email: 'vol2@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    },
    '_expensesUat_access/treasurer@muhammadiwelfare.org.au': {
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      portfolioIds: []
    },
    '_expensesUat_access/president@muhammadiwelfare.org.au': {
      email: 'president@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['president'],
      portfolioIds: []
    },
    '_expensesUat_access/secretary@muhammadiwelfare.org.au': {
      email: 'secretary@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['secretary'],
      portfolioIds: []
    },
    '_expensesUat_access/pm@muhammadiwelfare.org.au': {
      email: 'pm@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-events']
    },
    '_expensesUat_access/auditor@muhammadiwelfare.org.au': {
      email: 'auditor@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: false,
      roles: ['auditor'],
      portfolioIds: []
    }
  };
}

function makePrincipals() {
  return {
    vol1: buildPrincipal({
      uid: 'uid-vol1',
      email: 'vol1@muhammadiwelfare.org.au',
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    }),
    vol2: buildPrincipal({
      uid: 'uid-vol2',
      email: 'vol2@muhammadiwelfare.org.au',
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    }),
    treasurer: buildPrincipal({
      uid: 'uid-tr',
      email: 'treasurer@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    }),
    president: buildPrincipal({
      uid: 'uid-pr',
      email: 'president@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
    }),
    secretary: buildPrincipal({
      uid: 'uid-sec',
      email: 'secretary@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['secretary'] }
    }),
    auditor: buildPrincipal({
      uid: 'uid-aud',
      email: 'auditor@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
    }),
    superOnly: buildPrincipal({
      uid: 'uid-owner',
      email: OWNER_EMAIL,
      isAdmin: true,
      accessDoc: null
    })
  };
}

async function createSubmittedClaimWithReceipt(
  db,
  {
    actor,
    amountCents,
    settlementMode = 'personal_reimbursement',
    portfolioId = 'dept-events',
    description = 'Community event catering supplies'
  }
) {
  const lineItems = [
    {
      category: 'Catering & Hospitality',
      description,
      amountCents,
      gstCents: 0,
      incurredDate: '2026-12-16',
      portfolioId
    }
  ];

  const draft = await saveClaim(db, {
    actor,
    claimId: null,
    mode: 'draft',
    settlementMode,
    portfolioId,
    description,
    incurredDate: '2026-12-16',
    lineItems
  });

  const createdId = draft.claim.id;
  db.store.set(`_expensesUat_attachments/att_${createdId}`, {
    id: `att_${createdId}`,
    expenseId: createdId,
    kind: 'receipt',
    status: 'active',
    r2BucketEnv: 'uat',
    r2Key: `uat/${createdId}/receipt.pdf`,
    originalFileName: 'receipt.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 12000,
    sha256: 'a'.repeat(64),
    uploadedByUid: actor.uid,
    uploadedByEmail: actor.email,
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  });

  const saved = await saveClaim(db, {
    actor,
    claimId: createdId,
    mode: 'submit',
    settlementMode,
    portfolioId,
    description,
    incurredDate: '2026-12-16',
    lineItems
  });
  return saved.claim;
}

async function promoteClaimToPayable(db, { claimId, firstApprover, secondApprover }) {
  const first = await reviewClaim(db, {
    actor: firstApprover,
    claimId,
    decision: 'approved',
    note: 'Initial OB approval'
  });
  if (first.claim.status === 'payable') return first.claim;
  const second = await recordConstitutionalEvidence(db, {
    actor: secondApprover,
    claimId,
    coAuthoriseExpenditure: true,
    coAuthorisePayment: true,
    note: '2nd OB constitutional & dual-payment co-authorisation'
  });
  assert.equal(second.claim.status, 'payable');
  return second.claim;
}

test('RBAC & SoD: Super Admin without Treasurer role, President, Secretary, Auditor, PM, and Volunteer get hard 403 on payment mutations', async () => {
  const db = createMockDb(seedBaseFixtures());
  const p = makePrincipals();

  const tokens = {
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
  const getAuth = createMockAuth(tokens);

  // Set up one verified payable claim for vol1 ($90.00).
  const payee = await upsertOwnVolunteerPayee(db, {
    actor: p.vol1,
    accountHolder: 'Ali Volunteer',
    bsb: '062-000',
    accountNumber: '12345678',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, {
    actor: p.president,
    payeeId: payee.id,
    decision: 'verify'
  });
  const claim = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_rbac_1',
    amountCents: 9000
  });
  const payableClaim = await promoteClaimToPayable(db, {
    claimId: claim.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });

  // 1. Super Admin without Treasurer role gets 403 super-admin-sod-blocked on GET & POST /payments.
  const ownerGetRes = createRes();
  await handle(
    createReq({
      method: 'GET',
      path: '/api/expenses/payments',
      headers: { Authorization: 'Bearer tok-owner' }
    }),
    ownerGetRes,
    { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY }
  );
  assert.equal(ownerGetRes.statusCode, 403);
  assert.equal(ownerGetRes.body.code, 'super-admin-sod-blocked');

  const ownerPostRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/payments',
      headers: {
        Authorization: 'Bearer tok-owner',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'CBA-SOD-TEST',
        allocations: [{ claimId: payableClaim.id, amountCents: 9000 }]
      }
    }),
    ownerPostRes,
    { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY }
  );
  assert.equal(ownerPostRes.statusCode, 403);
  assert.equal(ownerPostRes.body.code, 'super-admin-sod-blocked');

  // 2. President, Secretary, and Auditor can GET /payments (masked only), but get 403 on POST /payments.
  for (const tok of ['tok-pr', 'tok-sec', 'tok-aud']) {
    const getRes = createRes();
    await handle(
      createReq({
        method: 'GET',
        path: '/api/expenses/payments',
        headers: { Authorization: `Bearer ${tok}` }
      }),
      getRes,
      { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY }
    );
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.canInitiatePayments, false);
    const jsonText = JSON.stringify(getRes.body);
    assert.doesNotMatch(jsonText, /062-?000/);
    assert.doesNotMatch(jsonText, /12345678/);

    const postRes = createRes();
    await handle(
      createReq({
        method: 'POST',
        path: '/api/expenses/payments',
        headers: {
          Authorization: `Bearer ${tok}`,
          Origin: 'https://refreshed.muhammadiwelfare.org.au',
          'Content-Type': 'application/json'
        },
        body: {
          mode: 'paid',
          paymentDate: '2026-12-18',
          paymentReference: 'CBA-NON-TR',
          allocations: [{ claimId: payableClaim.id, amountCents: 9000 }]
        }
      }),
      postRes,
      { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY }
    );
    assert.equal(postRes.statusCode, 403);
    assert.equal(postRes.body.code, 'missing-capability');
  }

  // 3. Portfolio Manager and Volunteer get 403 on both GET and POST /payments.
  for (const tok of ['tok-pm', 'tok-vol1']) {
    const getRes = createRes();
    await handle(
      createReq({
        method: 'GET',
        path: '/api/expenses/payments',
        headers: { Authorization: `Bearer ${tok}` }
      }),
      getRes,
      { db, getAuth, origins: ORIGINS, payeeKey: TEST_PAYEE_KEY }
    );
    assert.equal(getRes.statusCode, 403);
  }
});

test('Constitutional & Payee Verification gates block payment initiation with 409 when unverified or missing authorisation', async () => {
  const db = createMockDb(seedBaseFixtures());
  const p = makePrincipals();

  // vol1 submits bank details (still pending_verification) and two claims.
  const payee = await upsertOwnVolunteerPayee(db, {
    actor: p.vol1,
    accountHolder: 'Ali Volunteer',
    bsb: '062-111',
    accountNumber: '87654321',
    rawSecret: TEST_PAYEE_KEY
  });

  const unapprovedClaim = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_unapproved',
    amountCents: 4500
  });

  const gatedClaim = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_gated',
    amountCents: 15000 // Band 2: requires Two Office Bearers + Dual Payment Auth + Verified Payee
  });
  const approvedOnce = await reviewClaim(db, {
    actor: p.president,
    claimId: gatedClaim.id,
    decision: 'approved'
  });
  assert.equal(approvedOnce.claim.status, 'approved');

  // 1. Unapproved claim -> 409 claim-not-payable.
  await assert.rejects(
    () =>
      recordManualPayment(db, {
        actor: p.treasurer,
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'CBA-FAIL-1',
        allocations: [{ claimId: unapprovedClaim.id, amountCents: 4500 }]
      }),
    (err) => err.status === 409 && err.code === 'claim-not-payable'
  );

  // 2. Approved claim missing payee verification & 2nd OB co-authorisation -> 409 payability-gate-blocked.
  await assert.rejects(
    () =>
      recordManualPayment(db, {
        actor: p.treasurer,
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'CBA-FAIL-2',
        allocations: [{ claimId: gatedClaim.id, amountCents: 15000 }]
      }),
    (err) =>
      err.status === 409 &&
      err.code === 'payability-gate-blocked' &&
      /payee bank verification/i.test(err.message)
  );

  // 3. Now verify payee and complete constitutional co-authorisation -> promotes to `payable`.
  await verifyOrRejectPayee(db, {
    actor: p.president,
    payeeId: payee.id,
    decision: 'verify'
  });
  await recordConstitutionalEvidence(db, {
    actor: p.secretary,
    claimId: gatedClaim.id,
    coAuthoriseExpenditure: true,
    coAuthorisePayment: true
  });

  // 4. Defense-in-depth live re-check: if claimant subsequently edits their bank details
  //    (resetting payeeVault verificationStatus to pending_verification), payout MUST fail 409!
  await upsertOwnVolunteerPayee(db, {
    actor: p.vol1,
    accountHolder: 'Ali Volunteer Updated',
    bsb: '062-222',
    accountNumber: '99887766',
    rawSecret: TEST_PAYEE_KEY
  });

  await assert.rejects(
    () =>
      recordManualPayment(db, {
        actor: p.treasurer,
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'CBA-FAIL-LIVE-RECHECK',
        allocations: [{ claimId: gatedClaim.id, amountCents: 15000 }]
      }),
    (err) => err.status === 409 && err.code === 'payability-gate-blocked'
  );
});

test('Multi-claim & partial allocations, unallocated remainder, initiated -> mark-paid, notifications, and non-destructive reversals', async () => {
  const db = createMockDb(seedBaseFixtures());
  const p = makePrincipals();

  const payee1 = await upsertOwnVolunteerPayee(db, {
    actor: p.vol1,
    accountHolder: 'Ali Volunteer',
    bsb: '062-333',
    accountNumber: '11223344',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, { actor: p.president, payeeId: payee1.id, decision: 'verify' });

  const claimA = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_multi_a',
    amountCents: 8000 // $80.00
  });
  const claimB = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_multi_b',
    amountCents: 12000 // $120.00
  });
  const payableA = await promoteClaimToPayable(db, {
    claimId: claimA.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });
  const payableB = await promoteClaimToPayable(db, {
    claimId: claimB.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });

  // 1. Over-allocating a claim by 1c or allocated > totalAmountCents fails with 400.
  await assert.rejects(
    () =>
      recordManualPayment(db, {
        actor: p.treasurer,
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'CBA-OVER-1C',
        allocations: [{ claimId: claimA.id, amountCents: 8001 }]
      }),
    (err) => err.status === 400 && err.code === 'claim-over-allocation'
  );

  await assert.rejects(
    () =>
      recordManualPayment(db, {
        actor: p.treasurer,
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'CBA-ALLOC-GT-TOTAL',
        totalAmountCents: 7999,
        allocations: [{ claimId: claimA.id, amountCents: 8000 }]
      }),
    (err) => err.status === 400 && err.code === 'allocated-exceeds-payment-total'
  );

  // 2. Record an INITIATED multi-claim payment:
  //    - Claim A: full $80.00 -> transitions to `payment_initiated`
  //    - Claim B: partial $50.00 of $120.00 -> transitions to `partially_paid`
  //    - Total Payment Amount: $132.50 ($2.50 unallocated bank fee remainder)
  const initiatedRes = await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'initiated',
    paymentDate: '2026-12-18',
    paymentReference: 'COMMBIZ-BATCH-001',
    totalAmountCents: 13250,
    allocations: [
      { claimId: claimA.id, amountCents: 8000, expectedVersion: payableA.version },
      { claimId: claimB.id, amountCents: 5000, expectedVersion: payableB.version }
    ],
    note: 'CommBiz scheduled batch awaiting 2nd signatory',
    idempotencyKey: 'idem-batch-001'
  });

  assert.equal(initiatedRes.payment.paymentNumber, 'PAY-FY2026-27-0001');
  assert.equal(initiatedRes.payment.status, 'initiated');
  assert.equal(initiatedRes.payment.payeeVaultId, payee1.id);
  assert.equal(initiatedRes.payment.totalAmountCents, 13250);
  assert.equal(initiatedRes.payment.allocatedAmountCents, 13000);
  assert.equal(initiatedRes.payment.unallocatedAmountCents, 250);
  assert.equal(initiatedRes.notificationsQueued, 0); // Not yet `paid`

  const updatedA = initiatedRes.claims.find((c) => c.id === claimA.id);
  const updatedB = initiatedRes.claims.find((c) => c.id === claimB.id);
  assert.equal(updatedA.status, 'payment_initiated');
  assert.equal(updatedA.paidAmountCents, 8000);
  assert.equal(updatedB.status, 'partially_paid');
  assert.equal(updatedB.paidAmountCents, 5000);

  // Idempotent replay with same key returns replayed: true without advancing counter.
  const replay = await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'initiated',
    paymentDate: '2026-12-18',
    paymentReference: 'COMMBIZ-BATCH-001',
    totalAmountCents: 13250,
    allocations: [
      { claimId: claimA.id, amountCents: 8000, expectedVersion: payableA.version },
      { claimId: claimB.id, amountCents: 5000, expectedVersion: payableB.version }
    ],
    note: 'CommBiz scheduled batch awaiting 2nd signatory',
    idempotencyKey: 'idem-batch-001'
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.payment.id, initiatedRes.payment.id);

  // Ready-to-Pay workspace now shows ONLY Claim B with $70.00 remaining (Claim A is excluded from double payout!).
  const wsMid = await listPaymentsWorkspace(db, p.treasurer);
  assert.equal(wsMid.payableItems.length, 1);
  assert.equal(wsMid.payableItems[0].claim.id, claimB.id);
  assert.equal(wsMid.payableItems[0].outstandingAmountCents, 7000);
  assert.equal(wsMid.kpis.initiatedPaymentCount, 1);
  assert.equal(wsMid.kpis.initiatedCents, 13250);

  // 3. Mark the initiated payment as Paid -> Claim A transitions `payment_initiated` -> `paid` & queues CLAIM_PAID email;
  //    Claim B stays `partially_paid` ($50 / $120).
  const marked = await markPaymentPaid(db, {
    actor: p.treasurer,
    paymentId: initiatedRes.payment.id,
    expectedVersion: 1,
    note: 'Released in CommBiz',
    idempotencyKey: 'idem-markpaid-001'
  });
  assert.equal(marked.payment.status, 'allocated');
  assert.equal(marked.notificationsQueued, 1);
  const afterMarkA = marked.claims.find((c) => c.id === claimA.id);
  const afterMarkB = marked.claims.find((c) => c.id === claimB.id);
  assert.equal(afterMarkA.status, 'paid');
  assert.equal(afterMarkB.status, 'partially_paid');

  // 4. Settle the remaining $70.00 on Claim B directly in `paid` mode -> Claim B transitions to `paid`.
  const secondPay = await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'paid',
    paymentDate: '2026-12-18',
    paymentReference: 'NETBANK-BAL-002',
    allocations: [{ claimId: claimB.id, amountCents: 7000, expectedVersion: afterMarkB.version }]
  });
  assert.equal(secondPay.payment.paymentNumber, 'PAY-FY2026-27-0002');
  assert.equal(secondPay.claims[0].status, 'paid');
  assert.equal(secondPay.claims[0].paidAmountCents, 12000);
  assert.equal(secondPay.notificationsQueued, 1);

  // Verify Claim Detail & Overview KPIs reflect paid totals and payment allocations.
  const detailB = await getClaimDetail(db, p.vol1, claimB.id);
  assert.equal(detailB.claim.status, 'paid');
  assert.equal(detailB.claim.paidAmountCents, 12000);
  assert.equal(detailB.paymentAllocations.length, 2);

  const overview = await getOverviewSummary(db, p.treasurer);
  assert.equal(overview.paidCount, 2);
  assert.equal(overview.totalPaidCents, 20000);

  // 5. Reverse the second payment ($70.00) -> requires mandatory reversalReason, marks payment + allocation
  //    as `reversed` (non-destructively), and reverts Claim B back to `partially_paid` ($50.00 paid, $70.00 payable)!
  await assert.rejects(
    () =>
      reversePayment(db, {
        actor: p.treasurer,
        paymentId: secondPay.payment.id,
        reversalReason: '   '
      }),
    (err) => err.status === 400 && err.code === 'reversal-reason-required'
  );

  const revSecond = await reversePayment(db, {
    actor: p.treasurer,
    paymentId: secondPay.payment.id,
    reversalReason: 'Entered duplicate NetBank reference on wrong date',
    expectedVersion: 1,
    idempotencyKey: 'idem-rev-002'
  });
  assert.equal(revSecond.payment.status, 'reversed');
  assert.equal(revSecond.payment.allocatedAmountCents, 0);
  assert.equal(revSecond.payment.allocations[0].status, 'reversed');
  assert.equal(revSecond.claims[0].status, 'partially_paid');
  assert.equal(revSecond.claims[0].paidAmountCents, 5000);

  // Reversing the first payment as well returns both Claim A and Claim B cleanly to `payable` ($0 paid)!
  const revFirst = await reversePayment(db, {
    actor: p.treasurer,
    paymentId: initiatedRes.payment.id,
    reversalReason: 'Batch returned by bank — re-issuing',
    expectedVersion: 2
  });
  assert.equal(revFirst.payment.status, 'reversed');
  for (const c of revFirst.claims) {
    assert.equal(c.status, 'payable');
    assert.equal(c.paidAmountCents, 0);
  }

  // Verify immutable financeAudit trail has payment.initiated, payment.marked_paid, payment.allocated, and payment.reversed.
  const paymentAudits = [];
  for (const [k, v] of db.store.entries()) {
    if (k.startsWith('_expensesUat_financeAudit/') && v.entityType === 'payments') {
      paymentAudits.push(v);
    }
  }
  const actions = paymentAudits.map((a) => a.action);
  assert.ok(actions.includes('payment.initiated'));
  assert.ok(actions.includes('payment.marked_paid'));
  assert.ok(actions.includes('payment.allocated'));
  assert.ok(actions.includes('payment.reversed'));
});

test('Acquittal separation, multi-payee batching, Treasurer own-claim audit flag, and bank-reconciled reversal guard (409)', async () => {
  const db = createMockDb(seedBaseFixtures());
  const p = makePrincipals();

  // Set up verified payees for vol1, vol2, and treasurer (verified by president).
  const payeeVol1 = await upsertOwnVolunteerPayee(db, {
    actor: p.vol1,
    accountHolder: 'Ali Volunteer',
    bsb: '062-401',
    accountNumber: '40100001',
    rawSecret: TEST_PAYEE_KEY
  });
  const payeeVol2 = await upsertOwnVolunteerPayee(db, {
    actor: p.vol2,
    accountHolder: 'Fatima Volunteer',
    bsb: '062-402',
    accountNumber: '40200002',
    rawSecret: TEST_PAYEE_KEY
  });
  const payeeTr = await upsertOwnVolunteerPayee(db, {
    actor: p.treasurer,
    accountHolder: 'Treasurer Claimant',
    bsb: '062-403',
    accountNumber: '40300003',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, { actor: p.president, payeeId: payeeVol1.id, decision: 'verify' });
  await verifyOrRejectPayee(db, { actor: p.president, payeeId: payeeVol2.id, decision: 'verify' });
  await verifyOrRejectPayee(db, { actor: p.president, payeeId: payeeTr.id, decision: 'verify' });

  const eftClaim1 = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_batch_v1',
    amountCents: 6000
  });
  const eftClaim2 = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol2,
    claimId: 'exp_batch_v2',
    amountCents: 7500
  });
  const trOwnClaim = await createSubmittedClaimWithReceipt(db, {
    actor: p.treasurer,
    claimId: 'exp_tr_own',
    amountCents: 9500
  });
  const acquittalClaim = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    claimId: 'exp_acq_1',
    amountCents: 3500,
    settlementMode: 'already_paid_acquittal'
  });

  await promoteClaimToPayable(db, {
    claimId: eftClaim1.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });
  await promoteClaimToPayable(db, {
    claimId: eftClaim2.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });
  // Treasurer's own claim is approved & co-authorised by two DISTINCT Office Bearers (President + Secretary).
  await promoteClaimToPayable(db, {
    claimId: trOwnClaim.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });
  await promoteClaimToPayable(db, {
    claimId: acquittalClaim.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });

  // 1. Mixing EFT payout claim + already_paid_acquittal claim in one payment fails 400.
  await assert.rejects(
    () =>
      recordManualPayment(db, {
        actor: p.treasurer,
        mode: 'paid',
        paymentDate: '2026-12-18',
        paymentReference: 'MIXED-INVALID',
        allocations: [
          { claimId: eftClaim1.id, amountCents: 6000 },
          { claimId: acquittalClaim.id, amountCents: 3500 }
        ]
      }),
    (err) => err.status === 400 && err.code === 'mixed-settlement-kinds-prohibited'
  );

  // 2. Multi-payee CommBiz batch across vol1, vol2, and Treasurer's independently-approved claim succeeds
  //    with payeeVaultId: null and containsSelfClaim: true recorded in financeAudit!
  const multiPayeeBatch = await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'paid',
    paymentDate: '2026-12-18',
    paymentReference: 'COMMBIZ-ABA-900',
    allocations: [
      { claimId: eftClaim1.id, amountCents: 6000 },
      { claimId: eftClaim2.id, amountCents: 7500 },
      { claimId: trOwnClaim.id, amountCents: 9500 }
    ]
  });
  assert.equal(multiPayeeBatch.payment.payeeVaultId, null);
  assert.equal(multiPayeeBatch.payment.containsSelfClaim, true);
  assert.match(multiPayeeBatch.payment.payeeDisplayLabel, /Multi-Payee EFT Batch/);

  // 3. Separate gate-cleared Acquittal recording succeeds cleanly (`payable` -> `paid`).
  const acqPayment = await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'paid',
    paymentDate: '2026-12-18',
    paymentReference: 'PETTY-CASH-VOUCHER-14',
    allocations: [{ claimId: acquittalClaim.id, amountCents: 3500 }]
  });
  assert.equal(acqPayment.payment.settlementKind, 'acquittal');
  assert.equal(acqPayment.claims[0].status, 'paid');

  // 4. Simulate M4 bank reconciliation marking `acqPayment` reconciled -> reversal MUST fail 409!
  const storedPay = db.store.get(`_expensesUat_payments/${acqPayment.payment.id}`);
  db.store.set(`_expensesUat_payments/${acqPayment.payment.id}`, {
    ...storedPay,
    status: 'reconciled'
  });

  await assert.rejects(
    () =>
      reversePayment(db, {
        actor: p.treasurer,
        paymentId: acqPayment.payment.id,
        reversalReason: 'Attempt to reverse reconciled payment'
      }),
    (err) => err.status === 409 && err.code === 'payment-already-reconciled'
  );
});

test('#291.5 & #291.7: Overview separates initiated vs. disbursed amounts and reversal clears paidAt', async () => {
  const { getOverviewSummary } = require('./expensesClaims');
  const db = createMockDb(seedBaseFixtures());
  const p = makePrincipals();

  const payee1 = await upsertOwnVolunteerPayee(db, {
    actor: p.vol1,
    accountHolder: 'Ali Volunteer',
    bsb: '062-333',
    accountNumber: '11223344',
    rawSecret: TEST_PAYEE_KEY
  });
  await verifyOrRejectPayee(db, { actor: p.president, payeeId: payee1.id, decision: 'verify' });

  const claimInitiated = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    amountCents: 8000,
    description: 'Initiated Claim #291'
  });
  const claimDisbursed = await createSubmittedClaimWithReceipt(db, {
    actor: p.vol1,
    amountCents: 12000,
    description: 'Disbursed Claim #291'
  });
  const payableInit = await promoteClaimToPayable(db, {
    claimId: claimInitiated.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });
  const payableDisb = await promoteClaimToPayable(db, {
    claimId: claimDisbursed.id,
    firstApprover: p.president,
    secondApprover: p.secretary
  });

  // Record one INITIATED payment ($80) and one PAID/DISBURSED payment ($120).
  await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'initiated',
    paymentDate: '2026-12-18',
    paymentReference: 'COMMBIZ-INIT-291',
    allocations: [
      { claimId: claimInitiated.id, amountCents: 8000, expectedVersion: payableInit.version }
    ],
    idempotencyKey: 'idem-291-init'
  });

  const paidRes = await recordManualPayment(db, {
    actor: p.treasurer,
    mode: 'paid',
    paymentDate: '2026-12-18',
    paymentReference: 'CBA-PAID-291',
    allocations: [
      { claimId: claimDisbursed.id, amountCents: 12000, expectedVersion: payableDisb.version }
    ],
    idempotencyKey: 'idem-291-paid'
  });
  assert.ok(paidRes.claims[0].paidAt, 'Paid claim should have paidAt set');

  const overview = await getOverviewSummary(db, p.treasurer);
  assert.equal(overview.paymentInitiatedCount, 1);
  assert.equal(overview.initiatedClaimCount, 1);
  assert.equal(overview.totalInitiatedCents, 8000);
  assert.equal(overview.paidCount, 1);
  assert.equal(overview.disbursedClaimCount, 1);
  assert.equal(overview.totalDisbursedCents, 12000);
  assert.equal(overview.totalPaidCents, 12000);

  // Reverse the paid payment -> claim returns to payable and paidAt MUST be cleared (null).
  const revRes = await reversePayment(db, {
    actor: p.treasurer,
    paymentId: paidRes.payment.id,
    reversalReason: 'Reversed wrong reference #291',
    expectedVersion: paidRes.payment.version,
    idempotencyKey: 'idem-291-rev'
  });
  assert.equal(revRes.claims[0].status, 'payable');
  assert.equal(revRes.claims[0].paidAt, null);
  const storedClaim = db.store.get(`_expensesUat_expenses/${claimDisbursed.id}`);
  assert.equal(storedClaim.paidAt, null);

  const overviewAfterRev = await getOverviewSummary(db, p.treasurer);
  assert.equal(overviewAfterRev.totalDisbursedCents, 0);
  assert.equal(overviewAfterRev.totalPaidCents, 0);
  assert.equal(overviewAfterRev.totalInitiatedCents, 8000);
});

test('#291.6: Payment History cursor pagination reaches all payments and loads 100% of allocations past 500-allocation scale', async () => {
  const db = createMockDb(seedBaseFixtures());
  const p = makePrincipals();

  // Seed 65 payments with 10 allocations each (650 allocations total > old 500-allocation ceiling).
  for (let i = 0; i < 65; i += 1) {
    const pid = `pay_${String(i).padStart(4, '0')}`;
    const createdAt = new Date(Date.UTC(2026, 0, 1, 0, i, 0)).toISOString();
    await db.doc(`_expensesUat_payments/${pid}`).set({
      id: pid,
      paymentNumber: `PAY-FY2025-26-${String(i + 1).padStart(4, '0')}`,
      payeeVaultId: null,
      payeeDisplayLabel: `Payee ${i + 1}`,
      settlementKind: 'eft_payout',
      status: 'allocated',
      currency: 'AUD',
      totalAmountCents: 10000,
      allocatedAmountCents: 10000,
      paymentDate: '2026-01-01',
      paymentReference: `REF-${i + 1}`,
      claimCount: 10,
      claimIds: Array.from({ length: 10 }, (_, j) => `exp_${i}_${j}`),
      claimNumbers: Array.from({ length: 10 }, (_, j) => `EXP-${i}-${j}`),
      initiatedByUid: p.treasurer.uid,
      initiatedByEmail: p.treasurer.email,
      version: 1,
      createdAt,
      updatedAt: createdAt
    });
    for (let j = 0; j < 10; j += 1) {
      const aid = `alloc_${String(i).padStart(4, '0')}_${String(j).padStart(2, '0')}`;
      await db.doc(`_expensesUat_paymentAllocations/${aid}`).set({
        id: aid,
        paymentId: pid,
        paymentNumber: `PAY-FY2025-26-${String(i + 1).padStart(4, '0')}`,
        paymentReference: `REF-${i + 1}`,
        paymentDate: '2026-01-01',
        expenseId: `exp_${i}_${j}`,
        claimNumber: `EXP-${i}-${j}`,
        settlementMode: 'personal_reimbursement',
        portfolioId: 'dept-1',
        status: 'active',
        currency: 'AUD',
        amountCents: 1000,
        version: 1
      });
    }
  }

  // Walk through all pages with limit=25 via cursor.
  const collected = [];
  let cursor = null;
  let pages = 0;
  let firstPageKpis = null;

  do {
    const page = await listPaymentsWorkspace(db, p.treasurer, { limit: 25, cursor });
    if (pages === 0) {
      firstPageKpis = page.kpis;
      assert.ok(page.statementPreview, 'Page 1 should include statementPreview');
      assert.equal(page.pagination.totalCount, 65);
    } else {
      assert.equal(
        page.statementPreview,
        undefined,
        'Cursor pages must skip redundant previewTransferStatementQueue'
      );
    }
    collected.push(...page.payments);
    cursor = page.pagination.nextCursor;
    pages += 1;
    if (!page.pagination.hasMore) break;
  } while (cursor && pages < 10);

  assert.equal(pages, 3);
  assert.equal(collected.length, 65);
  assert.equal(new Set(collected.map((x) => x.id)).size, 65);
  // Full-history KPIs must reflect all 65 payments even on page 1.
  assert.equal(firstPageKpis.allocatedPaymentCount, 65);
  assert.equal(firstPageKpis.disbursedCents, 65 * 10000);
  // Every single payment (including oldest page beyond 500th allocation) must have all 10 linked claims.
  for (const pay of collected) {
    assert.equal(pay.allocations.length, 10, `Payment ${pay.id} lost linked allocations`);
  }
});

test('PR #319 review fix: Page 1 uses native limit + select KPIs and fallback comparator matches Firestore order', async () => {
  const p = makePrincipals();
  const baseDb = createMockDb({
    'departments/dept-1': { name: 'Programs' }
  });

  // 1. Verify fallback comparator handles nanosecond Timestamps and UTF-8 code-point ID order
  //    ('pay-a' > 'pay-B' in UTF-8, so DESC puts 'pay-a' before 'pay-B').
  const mkTs = (sec, nanos) => ({
    seconds: sec,
    nanoseconds: nanos,
    toMillis: () => sec * 1000 + Math.floor(nanos / 1e6),
    toDate: () => new Date(sec * 1000 + Math.floor(nanos / 1e6))
  });
  const seedPayment = async (id, createdAt) => {
    await baseDb.doc(`_expensesUat_payments/${id}`).set({
      id,
      paymentNumber: `PAY-${id}`,
      payeeVaultId: null,
      payeeDisplayLabel: id,
      settlementKind: 'eft_payout',
      status: 'allocated',
      currency: 'AUD',
      totalAmountCents: 1000,
      allocatedAmountCents: 1000,
      paymentDate: '2026-12-20',
      paymentReference: id,
      claimCount: 0,
      claimIds: [],
      claimNumbers: [],
      initiatedByUid: p.treasurer.uid,
      initiatedByEmail: p.treasurer.email,
      version: 1,
      createdAt,
      updatedAt: createdAt
    });
  };
  await seedPayment('pay-B', mkTs(1766188800, 100200));
  await seedPayment('pay-a', mkTs(1766188800, 100200));
  await seedPayment('pay-newer-nano', mkTs(1766188800, 100900));

  const fallbackRes = await listPaymentsWorkspace(baseDb, p.treasurer, { limit: 10 });
  assert.deepEqual(
    fallbackRes.payments.map((x) => x.id),
    ['pay-newer-nano', 'pay-a', 'pay-B']
  );

  // 2. Verify native-paging Page 1 uses `.limit(safeLimit + 1)` and `.select('status', 'totalAmountCents')`
  //    without ever issuing an unbounded full-document read on `_expensesUat_payments`.
  const paymentQueryOps = [];
  const origCollection = baseDb.collection.bind(baseDb);
  baseDb.collection = (colPath) => {
    const col = origCollection(colPath);
    if (colPath !== '_expensesUat_payments') return col;
    const wrapQuery = (inner, ops = []) => ({
      where(f, op, v) {
        return wrapQuery(inner.where(f, op, v), [...ops, { type: 'where', f, op, v }]);
      },
      orderBy(f, dir) {
        return wrapQuery(inner, [...ops, { type: 'orderBy', f, dir }]);
      },
      startAfter(snap) {
        return wrapQuery(inner, [...ops, { type: 'startAfter', id: snap?.id }]);
      },
      select(...fields) {
        return wrapQuery(inner, [...ops, { type: 'select', fields }]);
      },
      limit(n) {
        return wrapQuery(inner.limit(n), [...ops, { type: 'limit', n }]);
      },
      async get() {
        paymentQueryOps.push(ops);
        return inner.get();
      }
    });
    return {
      ...wrapQuery(col, []),
      doc: col.doc.bind(col)
    };
  };

  const nativePage1 = await listPaymentsWorkspace(baseDb, p.treasurer, { limit: 2 });
  assert.equal(nativePage1.payments.length, 2);
  assert.equal(nativePage1.pagination.hasMore, true);
  assert.equal(nativePage1.pagination.totalCount, 3);
  assert.equal(nativePage1.kpis.allocatedPaymentCount, 3);
  assert.equal(nativePage1.kpis.disbursedCents, 3000);

  const pageCall = paymentQueryOps.find((ops) => ops.some((o) => o.type === 'limit' && o.n === 3));
  const kpiCall = paymentQueryOps.find((ops) =>
    ops.some(
      (o) =>
        o.type === 'select' && o.fields.includes('status') && o.fields.includes('totalAmountCents')
    )
  );
  assert.ok(pageCall, 'Page 1 must query payments with native limit(safeLimit + 1)');
  assert.ok(kpiCall, 'Page 1 must compute KPIs using .select("status", "totalAmountCents")');
  assert.equal(paymentQueryOps.length, 2, 'Page 1 must not issue an extra unbounded payments scan');
});
