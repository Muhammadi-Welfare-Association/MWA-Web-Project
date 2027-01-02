const { test } = require('node:test');
const assert = require('node:assert/strict');
const { handle } = require('./expenses-api');
const {
  computeGst10Cents,
  formatClaimNumber,
  getEventExpensesSummary
} = require('./expensesClaims');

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
          rows.push({ id: rest, data: { ...val } });
        }
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data[f.field] === f.value);
          if (f.op === '>=')
            rows = rows.filter((r) => String(r.data[f.field] ?? '') >= String(f.value));
          if (f.op === '<=')
            rows = rows.filter((r) => String(r.data[f.field] ?? '') <= String(f.value));
          if (f.op === 'in' && Array.isArray(f.value)) {
            rows = rows.filter((r) => f.value.includes(r.data[f.field]));
          }
        }
        if (order) {
          rows.sort((a, b) => {
            const av = a.data[order.field];
            const bv = b.data[order.field];
            if (typeof av === 'number' && typeof bv === 'number') {
              return order.dir === 'desc' ? bv - av : av - bv;
            }
            const as = String(av || '');
            const bs = String(bv || '');
            return order.dir === 'desc' ? bs.localeCompare(as) : as.localeCompare(bs);
          });
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        const docs = rows.map((r) => makeSnap(r.id, r.data));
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

function createReq({
  method = 'GET',
  path: reqPath = '/api/expenses/claims',
  headers = {},
  body = undefined,
  query = {}
} = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    method,
    path: reqPath,
    body,
    query,
    get(name) {
      return lower[String(name).toLowerCase()];
    },
    is(type) {
      return (lower['content-type'] || '').toLowerCase().includes(String(type).toLowerCase());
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
      return this;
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

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);

function createMockAuth(tokens) {
  return () => ({
    async verifyIdToken(tok) {
      if (!tokens[tok]) throw new Error('Invalid token');
      return tokens[tok];
    }
  });
}

test('computeGst10Cents uses exact integer ATO 1/11th math and formatClaimNumber pads sequences', () => {
  assert.equal(computeGst10Cents(0), 0);
  assert.equal(computeGst10Cents(1100), 100);
  assert.equal(computeGst10Cents(10000), 909);
  assert.equal(computeGst10Cents(5500), 500);
  assert.equal(formatClaimNumber('FY2627', 7), 'EXP-FY2627-0007');
});

test('3-mode claim lifecycle: draft, submit, idempotency, scoping (403), withdraw, Overview KPIs & Calendar events', async () => {
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'users/uid-treas': { role: 'admin', email: 'treasurer@mwa.test' },
    'users/uid-pm': { role: 'admin', email: 'pm@mwa.test' },
    'adminAllowlist/treasurer@mwa.test': {
      email: 'treasurer@mwa.test',
      uid: 'uid-treas',
      modules: ['expenses']
    },
    'adminAllowlist/pm@mwa.test': {
      email: 'pm@mwa.test',
      uid: 'uid-pm',
      modules: ['expenses']
    },
    '_expensesUat_access/treasurer@mwa.test': {
      email: 'treasurer@mwa.test',
      uid: 'uid-treas',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/pm@mwa.test': {
      email: 'pm@mwa.test',
      uid: 'uid-pm',
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-youth'],
      revision: 1
    },
    '_expensesUat_access/vol1@mwa.test': {
      email: 'vol1@mwa.test',
      uid: 'uid-vol1',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/vol2@mwa.test': {
      email: 'vol2@mwa.test',
      uid: 'uid-vol2',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1
    },
    '_expensesUat_access/suspended@mwa.test': {
      email: 'suspended@mwa.test',
      uid: 'uid-susp',
      status: 'suspended',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1
    },
    'events/evt-public': {
      title: 'Community Dinner',
      startAt: '2026-12-20T01:00:00.000Z',
      departmentId: 'dept-events',
      visibility: 'public',
      status: 'confirmed'
    },
    'events/evt-private': {
      title: 'Private EC Meeting',
      startDate: '2026-12-21',
      visibility: 'private',
      status: 'confirmed'
    }
  });

  const getAuth = createMockAuth({
    treasTok: {
      uid: 'uid-treas',
      email: 'treasurer@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    pmTok: {
      uid: 'uid-pm',
      email: 'pm@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    vol1Tok: {
      uid: 'uid-vol1',
      email: 'vol1@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    vol2Tok: {
      uid: 'uid-vol2',
      email: 'vol2@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    suspTok: {
      uid: 'uid-susp',
      email: 'suspended@mwa.test',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  });

  // 1. Suspended volunteer is immediately blocked
  const suspRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer suspTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        mode: 'submit',
        settlementMode: 'personal_reimbursement',
        portfolioId: 'dept-events',
        description: 'Blocked',
        incurredDate: '2026-12-15',
        lineItems: [
          { category: 'Other', description: 'Test', amountCents: 1100, includesGst: true }
        ]
      }
    }),
    suspRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(suspRes.statusCode, 401);

  // 2. Active volunteer saves a multi-line-item personal_reimbursement draft
  const draftBody = {
    mode: 'draft',
    settlementMode: 'personal_reimbursement',
    portfolioId: 'dept-events',
    eventId: 'evt-public',
    description: 'Community Dinner catering & supplies',
    incurredDate: '2026-12-15',
    idempotencyKey: 'draft-vol1-001',
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description: 'Food trays',
        amountCents: 11000,
        includesGst: true
      },
      {
        category: 'Supplies & Consumables',
        description: 'Cups and napkins',
        amount: '22.00',
        includesGst: true
      }
    ]
  };
  const draftRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: draftBody
    }),
    draftRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(draftRes.statusCode, 200);
  assert.equal(draftRes.body.claim.claimNumber, 'EXP-FY2026-27-0001');
  assert.equal(draftRes.body.claim.status, 'draft');
  assert.equal(draftRes.body.claim.totalAmountCents, 13200);
  assert.equal(draftRes.body.claim.totalGstCents, 1200);
  assert.equal(draftRes.body.lineItems.length, 2);

  // Idempotency replay returns same claim without incrementing counter
  const replayRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: draftBody
    }),
    replayRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(replayRes.statusCode, 200);
  assert.equal(replayRes.body.claim.id, draftRes.body.claim.id);

  // Idempotency mismatch returns 409
  const mismatchRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { ...draftBody, description: 'Tampered description' }
    }),
    mismatchRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(mismatchRes.statusCode, 409);
  assert.equal(mismatchRes.body.code, 'idempotency-payload-mismatch');

  const claimId = draftRes.body.claim.id;

  // 2b. VS-5 Evidence Gate: submitting with 0 attachments fails closed (400 missing-evidence)
  const missingEvidenceRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        ...draftBody,
        claimId,
        mode: 'submit',
        expectedVersion: 1,
        idempotencyKey: 'submit-vol1-no-evidence'
      }
    }),
    missingEvidenceRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(missingEvidenceRes.statusCode, 400);
  assert.equal(missingEvidenceRes.body.code, 'missing-evidence');

  // 2c. VS-5 Stale Certificate Gate: a no_receipt_certificate with a mismatched total is rejected
  await db.doc(`_expensesUat_attachments/att_stale_cert`).set({
    id: 'att_stale_cert',
    expenseId: claimId,
    kind: 'no_receipt_certificate',
    status: 'active',
    declaration: {
      templateVersion: 'v1',
      claimSettlementMode: 'personal_reimbursement',
      claimTotalAmountCents: 9999 // mismatches 11000
    }
  });
  const staleCertRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        ...draftBody,
        claimId,
        mode: 'submit',
        expectedVersion: 1,
        idempotencyKey: 'submit-vol1-stale-cert'
      }
    }),
    staleCertRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(staleCertRes.statusCode, 400);
  assert.equal(staleCertRes.body.code, 'stale-no-receipt-certificate');

  // Replace with matching active certificate so submit succeeds
  await db.doc(`_expensesUat_attachments/att_stale_cert`).set({
    id: 'att_stale_cert',
    expenseId: claimId,
    kind: 'no_receipt_certificate',
    status: 'active',
    declaration: {
      templateVersion: 'v1',
      claimSettlementMode: 'personal_reimbursement',
      claimTotalAmountCents: 13200
    }
  });

  // 3. Volunteer submits the draft
  const submitRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        ...draftBody,
        claimId,
        mode: 'submit',
        expectedVersion: 1,
        idempotencyKey: 'submit-vol1-001'
      }
    }),
    submitRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(submitRes.statusCode, 200);
  assert.equal(submitRes.body.claim.status, 'submitted');
  assert.equal(submitRes.body.claim.version, 2);
  assert.equal(submitRes.body.claim.attachmentCount, 1);

  // 4. Cross-claimant & cross-portfolio reads fail closed (403)
  const crossVol = createRes();
  await handle(
    createReq({
      path: `/api/expenses/claims/${claimId}`,
      headers: { Authorization: 'Bearer vol2Tok' }
    }),
    crossVol,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(crossVol.statusCode, 403);
  assert.equal(crossVol.body.code, 'other-claimant-record');

  const crossPm = createRes();
  await handle(
    createReq({
      path: `/api/expenses/claims/${claimId}`,
      headers: { Authorization: 'Bearer pmTok' }
    }),
    crossPm,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(crossPm.statusCode, 403);
  assert.equal(crossPm.body.code, 'portfolio-out-of-scope');

  // 5. Volunteer withdraws own submitted claim
  const withdrawRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: `/api/expenses/claims/${claimId}/withdraw`,
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { reason: 'Duplicate entry', expectedVersion: 2 }
    }),
    withdrawRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(withdrawRes.statusCode, 200);
  assert.equal(withdrawRes.body.claim.status, 'withdrawn');

  // 6. Treasurer submits direct_supplier_invoice and checks Overview KPIs + Calendar events
  const supplierDraft = createRes();
  const supplierPayload = {
    settlementMode: 'direct_supplier_invoice',
    portfolioId: 'dept-events',
    description: 'AV Equipment Rental',
    supplierName: 'Sydney AV Pty Ltd',
    invoiceNumber: 'INV-9001',
    incurredDate: '2026-12-15',
    lineItems: [
      {
        category: 'Venue & Equipment Hire',
        description: 'PA system',
        amountCents: 55000,
        includesGst: true
      }
    ]
  };
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { ...supplierPayload, mode: 'draft' }
    }),
    supplierDraft,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(supplierDraft.statusCode, 200);
  const supplierClaimId = supplierDraft.body.claim.id;
  await db.doc(`_expensesUat_attachments/att_inv_9001`).set({
    id: 'att_inv_9001',
    expenseId: supplierClaimId,
    kind: 'tax_invoice',
    status: 'active'
  });

  const supplierClaim = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/claims',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: { ...supplierPayload, claimId: supplierClaimId, mode: 'submit' }
    }),
    supplierClaim,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(supplierClaim.statusCode, 200);
  assert.equal(supplierClaim.body.claim.claimNumber, 'EXP-FY2026-27-0002');
  assert.equal(supplierClaim.body.claim.totalAmountCents, 55000);
  assert.equal(supplierClaim.body.claim.totalGstCents, 5000);

  const overviewRes = createRes();
  await handle(
    createReq({
      path: '/api/expenses/overview',
      headers: { Authorization: 'Bearer treasTok' }
    }),
    overviewRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(overviewRes.statusCode, 200);
  assert.equal(overviewRes.body.summary.totalClaims, 2);
  assert.equal(overviewRes.body.summary.submittedCount, 1);
  assert.equal(overviewRes.body.summary.withdrawnCount, 1);
  assert.equal(overviewRes.body.summary.totalClaimedCents, 55000);
  assert.ok(Array.isArray(overviewRes.body.summary.recentActivity));
  assert.ok(overviewRes.body.summary.recentActivity.length >= 2);
  assert.ok(overviewRes.body.summary.notificationSummary.queued >= 1);

  // Verify Claim Detail returns queued outbox notifications for submitted claims.
  const detailRes = createRes();
  await handle(
    createReq({
      path: `/api/expenses/claims/${supplierClaimId}`,
      headers: { Authorization: 'Bearer treasTok' }
    }),
    detailRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(detailRes.statusCode, 200);
  assert.ok(Array.isArray(detailRes.body.notifications));
  assert.equal(detailRes.body.notifications.length, 1);
  assert.equal(detailRes.body.notifications[0].deliveryStatus, 'queued');
  assert.equal(detailRes.body.notifications[0].deliveryLabel, 'Queued');
  assert.equal(detailRes.body.notifications[0].template, 'claim_submitted');
  assert.ok(detailRes.body.policyGate);
  assert.equal(detailRes.body.policyGate.policyVersion, 1);
  assert.equal(detailRes.body.policyGate.matchedBand.id, 'band_3');
  assert.equal(
    detailRes.body.policyGate.payabilityGate.expenditureAuthorisation.type,
    'ec_resolution'
  );
  assert.equal(detailRes.body.policyGate.payabilityGate.payableReady, false);

  const eventsRes = createRes();
  await handle(
    createReq({
      path: '/api/expenses/events',
      headers: { Authorization: 'Bearer vol1Tok' }
    }),
    eventsRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(eventsRes.statusCode, 200);
  assert.deepEqual(
    eventsRes.body.items.map((e) => e.id),
    ['evt-public']
  );
});

test('#291.8: loadCalendarEvents enforces Calendar public visibility rules, Sydney startAt dates, and recent+upcoming ordering', async () => {
  const { loadCalendarEvents } = require('./expensesClaims');
  const db = createMockDb({
    'events/evt-public-confirmed': {
      title: 'Community Dinner',
      status: 'confirmed',
      visibility: 'public',
      // 2026-12-19T14:30:00Z is 2026-12-20 01:30 AEDT in Australia/Sydney
      startAt: '2026-12-19T14:30:00.000Z',
      departmentId: 'dept-community',
      departmentName: 'Community'
    },
    'events/evt-mwa-programs-no-vis': {
      title: 'Friday Program',
      status: 'confirmed',
      // MWA Programs is always public once confirmed even if visibility is omitted
      startAt: '2026-11-10T01:00:00.000Z',
      departmentId: 'dept-programs',
      departmentName: 'MWA Programs'
    },
    'events/evt-pending-public': {
      title: 'Pending Booking Marked Public',
      status: 'pending',
      visibility: 'public',
      startAt: '2026-12-22T01:00:00.000Z',
      departmentId: 'dept-youth',
      departmentName: 'Youth'
    },
    'events/evt-confirmed-no-vis': {
      title: 'Confirmed Without Visibility',
      status: 'confirmed',
      startAt: '2026-12-21T01:00:00.000Z',
      departmentId: 'dept-youth',
      departmentName: 'Youth'
    },
    'events/evt-private-confirmed': {
      title: 'Private Family Event',
      status: 'confirmed',
      visibility: 'private',
      startAt: '2026-12-21T05:00:00.000Z',
      departmentId: 'dept-youth',
      departmentName: 'Youth'
    },
    'events/evt-old-public': {
      title: 'Old 2024 Event',
      status: 'confirmed',
      visibility: 'public',
      startAt: '2024-01-15T01:00:00.000Z',
      departmentId: 'dept-community',
      departmentName: 'Community'
    },
    'events/evt-blank-date': {
      title: 'Confirmed Public Blank Date',
      status: 'confirmed',
      visibility: 'public',
      departmentId: 'dept-community',
      departmentName: 'Community'
    }
  });

  // Seed 250 far-future confirmed public recurring occurrences (1..2 years ahead) to prove they
  // cannot crowd out recent/past events that expense claims are actually filed against.
  for (let i = 0; i < 250; i += 1) {
    const dt = new Date(Date.UTC(2027, 4, 1 + i, 1, 0, 0)).toISOString();
    await db.doc(`events/evt-future-${i}`).set({
      title: `Future Recurring ${i}`,
      status: 'confirmed',
      visibility: 'public',
      startAt: dt,
      departmentId: 'dept-programs',
      departmentName: 'MWA Programs'
    });
  }

  const items = await loadCalendarEvents(db, { now: new Date('2026-12-20T00:00:00.000Z') });
  assert.deepEqual(
    items.map((e) => ({ id: e.id, startDate: e.startDate })),
    [
      { id: 'evt-public-confirmed', startDate: '2026-12-20' },
      { id: 'evt-mwa-programs-no-vis', startDate: '2026-11-10' }
    ]
  );
});

test('PR #319 review fix: loadCalendarEvents uses single-field startAt DESC index (no composite index needed)', async () => {
  const { loadCalendarEvents } = require('./expensesClaims');
  const recordedCalls = [];
  const sampleDocs = [
    {
      id: 'evt-recent-confirmed',
      data: () => ({
        title: 'Recent Confirmed Public',
        status: 'confirmed',
        visibility: 'public',
        startAt: '2026-12-19T02:00:00.000Z',
        departmentId: 'dept-1',
        departmentName: 'Community'
      })
    },
    {
      id: 'evt-recent-pending',
      data: () => ({
        title: 'Recent Pending',
        status: 'pending',
        visibility: 'public',
        startAt: '2026-12-18T02:00:00.000Z',
        departmentId: 'dept-1',
        departmentName: 'Community'
      })
    }
  ];
  const makeQuerySpy = () => ({
    where(field, op, val) {
      recordedCalls.push({ method: 'where', field, op, val });
      return makeQuerySpy();
    },
    orderBy(field, dir) {
      recordedCalls.push({ method: 'orderBy', field, dir });
      return makeQuerySpy();
    },
    limit(n) {
      recordedCalls.push({ method: 'limit', n });
      return makeQuerySpy();
    },
    async get() {
      return {
        forEach(cb) {
          for (const d of sampleDocs) cb(d);
        }
      };
    }
  });
  const spyDb = {
    collection(name) {
      assert.equal(name, 'events');
      return makeQuerySpy();
    }
  };

  const items = await loadCalendarEvents(spyDb, { now: new Date('2026-12-20T00:00:00.000Z') });
  assert.deepEqual(
    items.map((e) => e.id),
    ['evt-recent-confirmed']
  );
  // Must NOT add `.where('status', ...)` alongside `startAt` range (no 2-field composite index in prod).
  assert.equal(
    recordedCalls.some((c) => c.method === 'where' && c.field === 'status'),
    false
  );
  assert.ok(
    recordedCalls.some((c) => c.method === 'orderBy' && c.field === 'startAt' && c.dir === 'desc'),
    'must order by startAt descending so newest events are never truncated first'
  );
});

test('VS-19 (#192): getEventExpensesSummary returns scoped integer-cents rollups, active Event budget utilisation, and zero PII', async () => {
  const { buildPrincipal } = require('./expensesRbac');
  const db = createMockDb({
    '_expensesUat_expenses/exp1': {
      id: 'exp1',
      eventId: 'evt_1',
      portfolioId: 'mwayg',
      claimantUid: 'u1',
      claimantEmail: 'vol1@mwa.test',
      claimantDisplayName: 'Secret Name',
      status: 'submitted',
      totalAmountCents: 15000
    },
    '_expensesUat_expenses/exp2': {
      id: 'exp2',
      eventId: 'evt_1',
      portfolioId: 'mwayg',
      claimantUid: 'u2',
      claimantEmail: 'vol2@mwa.test',
      status: 'payable',
      totalAmountCents: 25000
    },
    '_expensesUat_expenses/exp3': {
      id: 'exp3',
      eventId: 'evt_1',
      portfolioId: 'education',
      claimantUid: 'u2',
      claimantEmail: 'vol2@mwa.test',
      status: 'reconciled',
      totalAmountCents: 40000,
      reconciledAmountCents: 40000
    },
    '_expensesUat_expenses/expDraft': {
      id: 'expDraft',
      eventId: 'evt_1',
      portfolioId: 'mwayg',
      status: 'draft',
      totalAmountCents: 99900
    },
    '_expensesUat_purchaseRequests/pr1': {
      id: 'pr1',
      eventId: 'evt_1',
      portfolioId: 'mwayg',
      status: 'approved',
      convertedExpenseId: null,
      estimatedAmountCents: 10000
    },
    '_expensesUat_purchaseRequests/prConv': {
      id: 'prConv',
      eventId: 'evt_1',
      portfolioId: 'mwayg',
      status: 'approved',
      convertedExpenseId: 'exp2',
      estimatedAmountCents: 25000
    },
    '_expensesUat_budgets/bdg1': {
      id: 'bdg1',
      scope: 'event',
      financialYear: 'FY2026-27',
      portfolioId: 'mwayg',
      eventId: 'evt_1',
      status: 'active',
      allocatedAmountCents: 100000
    }
  });

  const env = { MWA_EXPENSES_ENV: 'uat' };
  const treasurer = buildPrincipal({
    uid: 'tr1',
    email: 'tr@mwa.test',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['treasurer'] }
  });
  const pm = buildPrincipal({
    uid: 'pm1',
    email: 'pm@mwa.test',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['portfolio_manager'], portfolioIds: ['mwayg'] }
  });
  const superOnly = buildPrincipal({
    uid: 'sup1',
    email: 'admin@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: null
  });

  // Treasurer sees full event rollup across all portfolios (90% utilisation -> warning), zero PII
  const trSummary = await getEventExpensesSummary(db, treasurer, 'evt_1', { env });
  assert.equal(trSummary.scope, 'all');
  assert.equal(trSummary.totals.pendingClaimCents, 15000);
  assert.equal(trSummary.totals.committedPrCents, 10000);
  assert.equal(trSummary.totals.committedCents, 25000);
  assert.equal(trSummary.totals.approvedCents, 25000);
  assert.equal(trSummary.totals.paidCents, 40000);
  assert.equal(trSummary.totals.totalUtilisedCents, 90000);
  assert.equal(trSummary.activeBudget.utilisationPct, 90);
  assert.equal(trSummary.activeBudget.alertLevel, 'warning');
  assert.equal(JSON.stringify(trSummary).includes('Secret Name'), false);

  // PM sees only assigned portfolio (`mwayg` -> excludes `education` $400 claim)
  const pmSummary = await getEventExpensesSummary(db, pm, 'evt_1', { env });
  assert.equal(pmSummary.scope, 'portfolio');
  assert.equal(pmSummary.totals.paidCents, 0);
  assert.equal(pmSummary.totals.totalUtilisedCents, 50000);
  assert.equal(pmSummary.activeBudget.utilisationPct, 50);

  // SoD-only Super Admin (no claims.read_* capability) gets 403
  await assert.rejects(
    () => getEventExpensesSummary(db, superOnly, 'evt_1', { env }),
    (err) => err?.status === 403
  );
});
