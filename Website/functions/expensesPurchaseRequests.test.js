'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPrincipal } = require('./expensesRbac');
const {
  savePurchaseRequest,
  reviewPurchaseRequest,
  convertPurchaseRequestToClaim,
  voidOrDiscardPurchaseRequest
} = require('./expensesPurchaseRequests');
const {
  normalizeFinancialYear,
  computeBudgetRollup,
  listBudgets,
  saveBudget,
  updateBudgetStatus
} = require('./expensesBudgets');
const { handle } = require('./expenses-api');

function createMockFirestore() {
  const store = new Map();

  function clone(val) {
    if (val === null || val === undefined) return val;
    if (typeof val !== 'object') return val;
    if (val instanceof Date) return new Date(val.getTime());
    if (typeof val.toDate === 'function') return val;
    if (Array.isArray(val)) return val.map(clone);
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v && typeof v === 'object' && v.constructor?.name === 'ServerTimestampTransform') {
        out[k] = new Date().toISOString();
      } else {
        out[k] = clone(v);
      }
    }
    return out;
  }

  function makeDocRef(path) {
    const parts = path.split('/');
    const id = parts[parts.length - 1];
    return {
      path,
      id,
      async get() {
        const exists = store.has(path);
        return {
          exists,
          id,
          data: () => (exists ? clone(store.get(path)) : undefined)
        };
      },
      async set(data, opts) {
        if (opts?.merge && store.has(path)) {
          store.set(path, { ...store.get(path), ...clone(data) });
        } else {
          store.set(path, clone(data));
        }
      },
      async delete() {
        store.delete(path);
      }
    };
  }

  function makeQuery(colPath, filters = [], maxDocs = null) {
    return {
      where(field, op, value) {
        return makeQuery(colPath, [...filters, { field, op, value }], maxDocs);
      },
      limit(n) {
        return makeQuery(colPath, filters, n);
      },
      orderBy() {
        return makeQuery(colPath, filters, maxDocs);
      },
      async get() {
        const docs = [];
        const prefix = `${colPath}/`;
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          let match = true;
          for (const f of filters) {
            if (f.op === '==' && val[f.field] !== f.value) match = false;
          }
          if (match) {
            docs.push({
              id: rest,
              exists: true,
              data: () => clone(val)
            });
          }
        }
        const sliced = maxDocs ? docs.slice(0, maxDocs) : docs;
        return {
          docs: sliced,
          empty: sliced.length === 0,
          size: sliced.length,
          forEach(fn) {
            sliced.forEach(fn);
          }
        };
      }
    };
  }

  const db = {
    store,
    doc(path) {
      return makeDocRef(path);
    },
    collection(colPath) {
      const q = makeQuery(colPath);
      return {
        ...q,
        doc(id) {
          const docId = id || `auto_${Math.random().toString(36).slice(2, 10)}`;
          return makeDocRef(`${colPath}/${docId}`);
        }
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(refOrQuery) {
          return refOrQuery.get();
        },
        set(ref, data, opts) {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path), ...clone(data) });
          } else {
            store.set(ref.path, clone(data));
          }
        },
        delete(ref) {
          store.delete(ref.path);
        }
      };
      return fn(tx);
    }
  };

  return db;
}

const env = { MWA_EXPENSES_ENV: 'uat' };

const volunteer = buildPrincipal({
  uid: 'vol-1',
  email: 'vol1@muhammadiwelfare.org.au',
  isAdmin: false,
  accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
});

const pm = buildPrincipal({
  uid: 'pm-1',
  email: 'pm1@muhammadiwelfare.org.au',
  isAdmin: true,
  accessDoc: {
    status: 'active',
    claimantEligible: true,
    roles: ['portfolio_manager'],
    portfolioIds: ['mwayg']
  }
});

const treasurer = buildPrincipal({
  uid: 'tr-1',
  email: 'treasurer@muhammadiwelfare.org.au',
  isAdmin: true,
  accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
});

const president = buildPrincipal({
  uid: 'pr-1',
  email: 'president@muhammadiwelfare.org.au',
  isAdmin: true,
  accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
});

const auditor = buildPrincipal({
  uid: 'aud-1',
  email: 'auditor@muhammadiwelfare.org.au',
  isAdmin: true,
  accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
});

const superOnly = buildPrincipal({
  uid: 'sa-1',
  email: 'admin@muhammadiwelfare.org.au',
  isAdmin: true,
  accessDoc: { status: 'active', claimantEligible: false, roles: [] }
});

test('VS-16 Purchase Requests: submit -> optional PM endorse -> Office Bearer approve -> 1:1 convert to Draft Claim + anti-self-approval & SoD', async () => {
  const db = createMockFirestore();

  // 1. Volunteer creates and submits a PR
  const saved = await savePurchaseRequest(db, {
    actor: volunteer,
    mode: 'submit',
    portfolioId: 'mwayg',
    eventId: 'evt_youth_night',
    estimatedAmountCents: 45000,
    description: 'Youth dinner catering & hall consumables',
    requestedDate: '2026-12-26',
    idempotencyKey: 'pr-submit-1',
    env
  });
  assert.equal(saved.purchaseRequest.status, 'submitted');
  assert.equal(saved.purchaseRequest.financialYear, 'FY2026-27');
  assert.equal(saved.purchaseRequest.estimatedAmountCents, 45000);

  const prId = saved.purchaseRequest.id;

  // 2. Super Admin (without office-bearer role) is SoD-blocked from approving
  await assert.rejects(
    () =>
      reviewPurchaseRequest(db, {
        actor: superOnly,
        purchaseRequestId: prId,
        decision: 'approve',
        expectedVersion: 1,
        idempotencyKey: 'sa-approve-1',
        env
      }),
    (err) => err.status === 403 && err.code === 'super-admin-sod-blocked'
  );

  // 3. Portfolio Manager endorses within assigned portfolio
  const endorsed = await reviewPurchaseRequest(db, {
    actor: pm,
    purchaseRequestId: prId,
    decision: 'endorse',
    note: 'Aligned with youth camp plan',
    expectedVersion: 1,
    idempotencyKey: 'pm-endorse-1',
    env
  });
  assert.equal(endorsed.purchaseRequest.status, 'endorsed');
  assert.equal(endorsed.purchaseRequest.version, 2);

  // 4. Treasurer approves PR
  const approved = await reviewPurchaseRequest(db, {
    actor: treasurer,
    purchaseRequestId: prId,
    decision: 'approve',
    note: 'Approved within MWAYG budget',
    expectedVersion: 2,
    idempotencyKey: 'tr-approve-1',
    env
  });
  assert.equal(approved.purchaseRequest.status, 'approved');
  assert.equal(approved.purchaseRequest.version, 3);

  // 5. Volunteer converts approved PR 1:1 into a pre-filled Draft Expense Claim
  const converted = await convertPurchaseRequestToClaim(db, {
    actor: volunteer,
    purchaseRequestId: prId,
    expectedVersion: 3,
    idempotencyKey: 'vol-convert-1',
    env
  });
  assert.equal(converted.purchaseRequest.status, 'converted');
  assert.equal(converted.purchaseRequest.convertedExpenseId, converted.claim.id);
  assert.equal(converted.claim.status, 'draft');
  assert.equal(converted.claim.purchaseRequestId, prId);
  assert.equal(converted.claim.purchaseRequestEstimatedCents, 45000);
  assert.equal(converted.claim.totalAmountCents, 45000);
  assert.equal(converted.lineItems.length, 1);

  // 6. Double-conversion rejected with 409 already-converted
  await assert.rejects(
    () =>
      convertPurchaseRequestToClaim(db, {
        actor: volunteer,
        purchaseRequestId: prId,
        expectedVersion: 4,
        idempotencyKey: 'vol-convert-2',
        env
      }),
    (err) => err.status === 409 && err.code === 'already-converted'
  );
});

test('VS-16 Purchase Requests: anti-self-approval, draft discard, and non-destructive void', async () => {
  const db = createMockFirestore();

  const trPr = await savePurchaseRequest(db, {
    actor: treasurer,
    mode: 'submit',
    portfolioId: 'general',
    estimatedAmountCents: 15000,
    description: 'Office stationery restock',
    requestedDate: '2026-12-26',
    idempotencyKey: 'tr-self-pr',
    env
  });

  // Treasurer cannot approve own PR
  await assert.rejects(
    () =>
      reviewPurchaseRequest(db, {
        actor: treasurer,
        purchaseRequestId: trPr.purchaseRequest.id,
        decision: 'approve',
        expectedVersion: 1,
        idempotencyKey: 'tr-self-approve',
        env
      }),
    (err) => err.status === 403 && err.code === 'self-approval-blocked'
  );

  // Draft discard works for unsubmitted draft
  const draftPr = await savePurchaseRequest(db, {
    actor: volunteer,
    mode: 'draft',
    portfolioId: 'mwayg',
    estimatedAmountCents: 5000,
    description: 'Draft banner printing',
    requestedDate: '2026-12-26',
    idempotencyKey: 'vol-draft-1',
    env
  });
  const discarded = await voidOrDiscardPurchaseRequest(db, {
    actor: volunteer,
    purchaseRequestId: draftPr.purchaseRequest.id,
    action: 'discard',
    expectedVersion: 1,
    idempotencyKey: 'vol-discard-1',
    env
  });
  assert.equal(discarded.discarded, true);

  // Submitted PR cannot be discarded; must be voided with reason
  await assert.rejects(
    () =>
      voidOrDiscardPurchaseRequest(db, {
        actor: treasurer,
        purchaseRequestId: trPr.purchaseRequest.id,
        action: 'discard',
        expectedVersion: 1,
        idempotencyKey: 'tr-discard-fail',
        env
      }),
    (err) => err.status === 409
  );

  const voided = await voidOrDiscardPurchaseRequest(db, {
    actor: treasurer,
    purchaseRequestId: trPr.purchaseRequest.id,
    action: 'void',
    voidReason: 'No longer needed',
    expectedVersion: 1,
    idempotencyKey: 'tr-void-1',
    env
  });
  assert.equal(voided.purchaseRequest.status, 'voided');
  assert.equal(voided.purchaseRequest.voidReason, 'No longer needed');
});

test('VS-16 Budgets: 3-level rollup math (no double-counting converted PRs), warning/over alerts, uniqueness 409, and RBAC', async () => {
  assert.equal(normalizeFinancialYear('fy2026-27'), 'FY2026-27');
  assert.throws(() => normalizeFinancialYear('FY2026-28'), /inconsistent/);

  const rollup = computeBudgetRollup(
    {
      scope: 'portfolio',
      financialYear: 'FY2026-27',
      portfolioId: 'mwayg',
      allocatedAmountCents: 100000
    },
    {
      purchaseRequests: [
        // Approved unconverted PR -> counted in Committed
        {
          status: 'approved',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          estimatedAmountCents: 20000
        },
        // Converted PR -> must NOT be double counted
        {
          status: 'converted',
          convertedExpenseId: 'exp_1',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          estimatedAmountCents: 30000
        },
        // Different portfolio -> ignored
        {
          status: 'approved',
          financialYear: 'FY2026-27',
          portfolioId: 'other',
          estimatedAmountCents: 50000
        }
      ],
      claims: [
        {
          status: 'submitted',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          totalAmountCents: 15000
        },
        {
          status: 'payable',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          totalAmountCents: 30000
        },
        {
          status: 'reconciled',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          totalAmountCents: 25000
        },
        {
          status: 'draft',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          totalAmountCents: 99000
        },
        {
          status: 'rejected',
          financialYear: 'FY2026-27',
          portfolioId: 'mwayg',
          totalAmountCents: 99000
        }
      ]
    }
  );
  assert.equal(rollup.committedPrCents, 20000);
  assert.equal(rollup.committedClaimCents, 15000);
  assert.equal(rollup.committedCents, 35000);
  assert.equal(rollup.approvedCents, 30000);
  assert.equal(rollup.paidCents, 25000);
  assert.equal(rollup.totalUtilisedCents, 90000);
  assert.equal(rollup.remainingCents, 10000);
  assert.equal(rollup.utilisationPct, 90);
  assert.equal(rollup.alertLevel, 'warning');

  const db = createMockFirestore();

  // Treasurer creates active Annual and Portfolio budgets
  const annual = await saveBudget(db, {
    actor: treasurer,
    scope: 'annual',
    financialYear: 'FY2026-27',
    allocatedAmountCents: 5000000,
    idempotencyKey: 'bdg-annual-1',
    env
  });
  assert.equal(annual.budget.scope, 'annual');

  // Duplicate active Annual budget for same FY rejected with 409
  await assert.rejects(
    () =>
      saveBudget(db, {
        actor: treasurer,
        scope: 'annual',
        financialYear: 'FY2026-27',
        allocatedAmountCents: 6000000,
        idempotencyKey: 'bdg-annual-dup',
        env
      }),
    (err) => err.status === 409 && err.code === 'duplicate-active-budget'
  );

  await saveBudget(db, {
    actor: superOnly,
    scope: 'portfolio',
    financialYear: 'FY2026-27',
    portfolioId: 'mwayg',
    allocatedAmountCents: 800000,
    idempotencyKey: 'bdg-pm-1',
    env
  });

  // President cannot create/edit budgets (lacks settings.manage)
  await assert.rejects(
    () =>
      saveBudget(db, {
        actor: president,
        scope: 'portfolio',
        financialYear: 'FY2026-27',
        portfolioId: 'general',
        allocatedAmountCents: 100000,
        idempotencyKey: 'pres-bdg-fail',
        env
      }),
    (err) => err.status === 403
  );

  // Auditor sees all budgets read-only (canManage: false)
  const audList = await listBudgets(db, auditor, { financialYear: 'FY2026-27', env });
  assert.equal(audList.items.length, 2);
  assert.equal(audList.canManage, false);

  // Portfolio Manager sees only assigned portfolio budget
  const pmList = await listBudgets(db, pm, { financialYear: 'FY2026-27', env });
  assert.equal(pmList.items.length, 1);
  assert.equal(pmList.items[0].portfolioId, 'mwayg');

  // Volunteer cannot list budgets
  await assert.rejects(
    () => listBudgets(db, volunteer, { env }),
    (err) => err.status === 403
  );

  // Closing annual budget succeeds
  const closed = await updateBudgetStatus(db, {
    actor: treasurer,
    budgetId: annual.budget.id,
    status: 'closed',
    expectedVersion: 1,
    idempotencyKey: 'bdg-close-1',
    env
  });
  assert.equal(closed.budget.status, 'closed');
});

test('VS-16 HTTP API RBAC: /purchase-requests & /budgets enforce auth, origin, and capabilities', async () => {
  const db = createMockFirestore();
  await db.doc('_expensesUat_access/auditor@muhammadiwelfare.org.au').set({
    uid: 'aud-1',
    email: 'auditor@muhammadiwelfare.org.au',
    status: 'active',
    claimantEligible: false,
    roles: ['auditor']
  });
  await db.doc('admins/aud-1').set({
    uid: 'aud-1',
    email: 'auditor@muhammadiwelfare.org.au',
    modules: ['expenses']
  });

  function makeReq({
    method = 'GET',
    path = '/budgets',
    body = null,
    origin = 'https://muhammadiwelfare.org.au'
  }) {
    return {
      method,
      path: `/api/expenses${path}`,
      query: {},
      body,
      get(header) {
        if (header === 'Authorization') return 'Bearer tok-auditor';
        if (header === 'Origin') return origin;
        return '';
      },
      is(type) {
        return type === 'application/json';
      }
    };
  }
  function makeRes() {
    const out = { statusCode: 200, body: null, headers: {} };
    return {
      set(k, v) {
        out.headers[k] = v;
      },
      status(code) {
        out.statusCode = code;
        return this;
      },
      json(payload) {
        out.body = payload;
        return out;
      },
      end() {
        return out;
      }
    };
  }

  const getAuth = () => ({
    async verifyIdToken() {
      return {
        uid: 'aud-1',
        email: 'auditor@muhammadiwelfare.org.au',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      };
    }
  });
  const origins = new Set(['https://muhammadiwelfare.org.au']);

  // Auditor can GET /budgets
  const resGet = makeRes();
  const r1 = await handle(makeReq({ method: 'GET', path: '/budgets' }), resGet, {
    db,
    getAuth,
    origins,
    env
  });
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.body.canManage, false);

  // Auditor cannot POST /budgets (403)
  const resPost = makeRes();
  const r2 = await handle(
    makeReq({
      method: 'POST',
      path: '/budgets',
      body: { scope: 'annual', financialYear: 'FY2026-27', allocatedAmountCents: 10000 }
    }),
    resPost,
    { db, getAuth, origins, env }
  );
  assert.equal(r2.statusCode, 403);

  // Auditor can GET /purchase-requests (read-only)
  const resPrGet = makeRes();
  const r3 = await handle(makeReq({ method: 'GET', path: '/purchase-requests' }), resPrGet, {
    db,
    getAuth,
    origins,
    env
  });
  assert.equal(r3.statusCode, 200);
  assert.ok(Array.isArray(r3.body.items));
});
