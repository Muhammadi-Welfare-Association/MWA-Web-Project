'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const { handle } = require('./expenses-api');
const {
  isSydneyBusinessDay,
  getFirstBusinessDayOfMonth,
  getPriorMonthKey,
  evaluateSydneyScheduleContext,
  saveReminderSettings,
  evaluateReconciliationHealth,
  runExpensesMonthlyReminder
} = require('./expensesReminders');

function createMockFirestore(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));

  function makeDocSnap(path) {
    const exists = store.has(path);
    const data = exists ? structuredClone(store.get(path)) : undefined;
    const id = path.split('/').pop();
    return {
      id,
      exists,
      ref: makeDocRef(path),
      data: () => (exists ? structuredClone(data) : undefined)
    };
  }

  function makeDocRef(path) {
    const id = path.split('/').pop();
    return {
      id,
      path,
      async get() {
        return makeDocSnap(path);
      },
      async set(data, options = {}) {
        if (options.merge && store.has(path)) {
          store.set(path, { ...store.get(path), ...structuredClone(data) });
        } else {
          store.set(path, structuredClone(data));
        }
      },
      async update(data) {
        const cur = store.get(path) || {};
        store.set(path, { ...cur, ...structuredClone(data) });
      }
    };
  }

  function collection(colPath) {
    const prefix = `${colPath}/`;
    const listDocs = () => {
      const docs = [];
      for (const [k] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest.includes('/')) continue;
        docs.push(makeDocSnap(k));
      }
      return docs;
    };
    const api = {
      doc(id) {
        const docId = id || `auto_${store.size + 1}`;
        return makeDocRef(`${colPath}/${docId}`);
      },
      where() {
        return api;
      },
      orderBy() {
        return api;
      },
      limit() {
        return api;
      },
      async get() {
        const docs = listDocs();
        return {
          size: docs.length,
          empty: docs.length === 0,
          docs,
          forEach(fn) {
            docs.forEach(fn);
          }
        };
      }
    };
    return api;
  }

  return {
    _store: store,
    doc: (p) => makeDocRef(p),
    collection,
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          return makeDocSnap(ref.path);
        },
        set(ref, data, options = {}) {
          if (options.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path), ...structuredClone(data) });
          } else {
            store.set(ref.path, structuredClone(data));
          }
        },
        update(ref, data) {
          const cur = store.get(ref.path) || {};
          store.set(ref.path, { ...cur, ...structuredClone(data) });
        }
      };
      return fn(tx);
    }
  };
}

function createMockReqRes({
  method = 'GET',
  path = '/api/expenses/reconciliation/health',
  body = null,
  token = 'tok'
} = {}) {
  const headers = {
    origin: 'https://refreshed.muhammadiwelfare.org.au',
    authorization: token ? `Bearer ${token}` : '',
    'content-type': body ? 'application/json' : ''
  };
  const req = {
    method,
    path,
    query: {},
    body,
    get(name) {
      return headers[String(name).toLowerCase()] || '';
    },
    is(type) {
      return Boolean(body) && String(type).includes('json');
    }
  };
  const res = {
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
    json(data) {
      this.body = data;
      return this;
    },
    end() {
      return this;
    }
  };
  return { req, res };
}

test('Sydney business-day & DST schedule engine handles weekends, Jan 1 rollover, and AEST/AEDT transitions', () => {
  // Saturday Aug 1, 2026 -> 1st business day is Monday Aug 3, 2026
  assert.equal(isSydneyBusinessDay(2026, 8, 1), false);
  assert.equal(isSydneyBusinessDay(2026, 8, 2), false);
  assert.equal(isSydneyBusinessDay(2026, 8, 3), true);
  assert.deepEqual(getFirstBusinessDayOfMonth(2026, 8), {
    year: 2026,
    month: 8,
    day: 3,
    isoDate: '2026-08-03'
  });

  // Sunday Nov 1, 2026 -> 1st business day is Monday Nov 2, 2026
  assert.equal(getFirstBusinessDayOfMonth(2026, 11).isoDate, '2026-11-02');

  // Jan 1, 2026 (Thursday) is New Year's Day -> rolls to Friday Jan 2, 2026
  assert.equal(isSydneyBusinessDay(2026, 1, 1), false);
  assert.equal(getFirstBusinessDayOfMonth(2026, 1).isoDate, '2026-01-02');

  // Jan 1, 2027 (Friday) is New Year's Day + Sat Jan 2 + Sun Jan 3 -> rolls to Monday Jan 4, 2027
  assert.equal(getFirstBusinessDayOfMonth(2027, 1).isoDate, '2027-01-04');
  assert.equal(getPriorMonthKey(2027, 1), '2026-12');

  // AEDT (+11) boundary: 2026-11-01T22:00:00Z is 2026-11-02 09:00 AEDT (Monday, 1st business day of Nov 2026)
  const novFirstBiz = evaluateSydneyScheduleContext(new Date('2026-11-01T22:00:00Z'));
  assert.equal(novFirstBiz.todaySydneyIso, '2026-11-02');
  assert.equal(novFirstBiz.isFirstBusinessDay, true);
  assert.equal(novFirstBiz.priorMonthKey, '2026-10');
  assert.equal(novFirstBiz.priorMonthLabel, 'October 2026');

  // AEST (+10) boundary: 2026-04-30T23:00:00Z is 2026-05-01 09:00 AEST (Friday, 1st business day of May 2026)
  const mayFirstBiz = evaluateSydneyScheduleContext(new Date('2026-04-30T23:00:00Z'));
  assert.equal(mayFirstBiz.todaySydneyIso, '2026-05-01');
  assert.equal(mayFirstBiz.isFirstBusinessDay, true);
  assert.equal(mayFirstBiz.priorMonthKey, '2026-04');

  // Mid-month date rolls nextScheduledRunDate to next month's 1st business day
  const midDec = evaluateSydneyScheduleContext(new Date('2026-12-23T00:00:00Z'));
  assert.equal(midDec.isFirstBusinessDay, false);
  assert.equal(midDec.nextScheduledRunDate, '2027-01-04');
});

test('evaluateReconciliationHealth computes 3 signals accurately and enforces role scoping', async () => {
  const now = new Date('2026-12-01T00:00:00Z'); // 2026-12-01 11:00 AEDT -> prior month 2026-11
  const txCol = expensesCollection('bankTransactions');
  const expCol = expensesCollection('expenses');

  const db = createMockFirestore({
    // Prior-month unmatched debit ($120.00) -> COUNTED
    [`${txCol}/tx_nov_unmatched`]: {
      id: 'tx_nov_unmatched',
      direction: 'debit',
      reconciliationStatus: 'unmatched',
      amountCents: -12000,
      allocatedAmountCents: 0,
      transactionDate: '2026-11-18',
      narrative: 'EFT BUNNINGS'
    },
    // Prior-month partially matched debit ($80 total, $30 allocated -> $50 remaining) -> COUNTED
    [`${txCol}/tx_nov_partial`]: {
      id: 'tx_nov_partial',
      direction: 'debit',
      reconciliationStatus: 'partially_matched',
      amountCents: -8000,
      allocatedAmountCents: 3000,
      transactionDate: '2026-11-22',
      narrative: 'EFT OFFICEWORKS'
    },
    // Prior-month reconciled debit -> IGNORED
    [`${txCol}/tx_nov_reconciled`]: {
      id: 'tx_nov_reconciled',
      direction: 'debit',
      reconciliationStatus: 'reconciled',
      amountCents: -5000,
      allocatedAmountCents: 5000,
      transactionDate: '2026-11-10',
      narrative: 'EFT PAID'
    },
    // Current-month (Dec) unmatched debit -> NOT in prior-month count, but included in allUnmatchedCount
    [`${txCol}/tx_dec_unmatched`]: {
      id: 'tx_dec_unmatched',
      direction: 'debit',
      reconciliationStatus: 'unmatched',
      amountCents: -4000,
      allocatedAmountCents: 0,
      transactionDate: '2026-12-01',
      narrative: 'EFT DEC'
    },
    // Paid-but-unreconciled claim 20 days old (> 14d default grace) -> COUNTED
    [`${expCol}/exp_paid_old`]: {
      id: 'exp_paid_old',
      claimNumber: 'EXP-2026-0010',
      status: 'paid',
      portfolioId: 'facilities',
      totalAmountCents: 25000,
      reconciledAmountCents: 0,
      paidAt: '2026-11-10T00:00:00Z'
    },
    // Paid-but-unreconciled claim 3 days old (< 14d grace) -> IGNORED
    [`${expCol}/exp_paid_fresh`]: {
      id: 'exp_paid_fresh',
      claimNumber: 'EXP-2026-0011',
      status: 'paid',
      portfolioId: 'facilities',
      totalAmountCents: 9000,
      reconciledAmountCents: 0,
      paidAt: '2026-11-28T00:00:00Z'
    },
    // Overdue submitted claim in facilities (10 days old >= 7d default) -> COUNTED
    [`${expCol}/exp_overdue_pm`]: {
      id: 'exp_overdue_pm',
      claimNumber: 'EXP-2026-0012',
      status: 'submitted',
      portfolioId: 'facilities',
      totalAmountCents: 15000,
      submittedAt: '2026-11-20T00:00:00Z'
    },
    // Overdue pending_approval claim in events (12 days old >= 7d default) -> COUNTED for OB, NOT for facilities PM
    [`${expCol}/exp_overdue_ob`]: {
      id: 'exp_overdue_ob',
      claimNumber: 'EXP-2026-0013',
      status: 'pending_approval',
      portfolioId: 'events',
      totalAmountCents: 30000,
      submittedAt: '2026-11-18T00:00:00Z'
    }
  });

  const treasurer = buildPrincipal({
    uid: 'tr-1',
    email: 'treasurer@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['treasurer'] }
  });
  const pmFacilities = buildPrincipal({
    uid: 'pm-1',
    email: 'pm@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['portfolio_manager'], portfolioIds: ['facilities'] }
  });
  const volunteer = buildPrincipal({
    uid: 'vol-1',
    email: 'vol@example.org',
    isAdmin: false,
    accessDoc: { status: 'active', roles: ['volunteer'] }
  });

  const trHealth = await evaluateReconciliationHealth(db, { principal: treasurer, now });
  assert.equal(trHealth.visible, true);
  assert.equal(trHealth.scope, 'organization');
  assert.equal(trHealth.status, 'attention_required');
  assert.equal(trHealth.priorMonthUnmatchedDebits.count, 2);
  assert.equal(trHealth.priorMonthUnmatchedDebits.totalCents, 17000); // $120 + $50 remaining
  assert.equal(trHealth.priorMonthUnmatchedDebits.allUnmatchedCount, 3);
  assert.equal(trHealth.paidUnreconciledClaims.count, 1);
  assert.equal(trHealth.paidUnreconciledClaims.totalCents, 25000);
  assert.equal(trHealth.overdueApprovals.count, 2);
  assert.equal(trHealth.overdueApprovals.totalCents, 45000);
  assert.equal(trHealth.totalActionItems, 5);

  const pmHealth = await evaluateReconciliationHealth(db, { principal: pmFacilities, now });
  assert.equal(pmHealth.visible, true);
  assert.equal(pmHealth.scope, 'portfolio');
  assert.equal(pmHealth.priorMonthUnmatchedDebits, null);
  assert.equal(pmHealth.paidUnreconciledClaims, null);
  assert.equal(pmHealth.overdueApprovals.count, 1);
  assert.equal(pmHealth.overdueApprovals.items[0].claimNumber, 'EXP-2026-0012');

  const volHealth = await evaluateReconciliationHealth(db, { principal: volunteer, now });
  assert.equal(volHealth.visible, false);
});

test('runExpensesMonthlyReminder enforces 1st business day, idempotency, role-targeted outbox digests, and dry-run safety', async () => {
  const accessCol = expensesCollection('access');
  const expCol = expensesCollection('expenses');
  const txCol = expensesCollection('bankTransactions');
  const outboxCol = expensesCollection('outbox');

  const db = createMockFirestore({
    [`${accessCol}/treasurer@muhammadiwelfare.org.au`]: {
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['treasurer', 'portfolio_manager'],
      portfolioIds: ['facilities']
    },
    [`${accessCol}/president@muhammadiwelfare.org.au`]: {
      email: 'president@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['president']
    },
    [`${accessCol}/pm-fac@muhammadiwelfare.org.au`]: {
      email: 'pm-fac@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['portfolio_manager'],
      portfolioIds: ['facilities']
    },
    [`${accessCol}/pm-empty@muhammadiwelfare.org.au`]: {
      email: 'pm-empty@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['portfolio_manager'],
      portfolioIds: ['education']
    },
    ['departments/facilities']: { name: 'Facilities & Maintenance' },
    [`${txCol}/tx1`]: {
      id: 'tx1',
      direction: 'debit',
      reconciliationStatus: 'unmatched',
      amountCents: -15000,
      allocatedAmountCents: 0,
      transactionDate: '2026-11-15',
      narrative: 'EFT HARDWARE'
    },
    [`${expCol}/exp1`]: {
      id: 'exp1',
      claimNumber: 'EXP-2026-0099',
      status: 'submitted',
      portfolioId: 'facilities',
      totalAmountCents: 18500,
      submittedAt: '2026-11-10T00:00:00Z'
    }
  });

  // 1. Non-1st-business-day (Dec 2, 2026) -> skips without writes
  const skippedDay = await runExpensesMonthlyReminder(db, {
    now: new Date('2026-12-02T00:00:00Z')
  });
  assert.equal(skippedDay.skipped, true);
  assert.equal(skippedDay.reason, 'not_first_business_day');
  assert.equal(skippedDay.enqueuedCount, 0);

  // 2. Dry-run preview on any day -> returns 3 planned digests (Treasurer, President, PM Facilities; NOT PM Empty; Treasurer not double-emailed) and writes ZERO docs
  const dryRun = await runExpensesMonthlyReminder(db, {
    now: new Date('2026-12-01T00:00:00Z'),
    dryRun: true
  });
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.plannedDigests.length, 3);
  assert.ok(dryRun.plannedDigests.every((d) => d.subject.startsWith('[UAT TEST]')));
  const outboxSnapBefore = await db.collection(outboxCol).get();
  assert.equal(outboxSnapBefore.size, 0);

  // 3. Real 1st-business-day run (Tue Dec 1, 2026 09:00 AEDT = 2026-11-30T22:00:00Z) -> enqueues 3 deterministic outbox docs
  const firstRun = await runExpensesMonthlyReminder(db, {
    now: new Date('2026-11-30T22:00:00Z')
  });
  assert.equal(firstRun.skipped, false);
  assert.equal(firstRun.reason, 'enqueued');
  assert.equal(firstRun.enqueuedCount, 3);
  const outboxSnapAfter = await db.collection(outboxCol).get();
  assert.equal(outboxSnapAfter.size, 3);

  // 4. Duplicate run on same day / same month -> idempotently skipped (0 new docs)
  const secondRun = await runExpensesMonthlyReminder(db, {
    now: new Date('2026-11-30T22:05:00Z')
  });
  assert.equal(secondRun.skipped, true);
  assert.equal(secondRun.reason, 'already_evaluated');
  assert.equal(secondRun.enqueuedCount, 0);
});

test('HTTP API enforces RBAC, optimistic versioning, and audit logging for reminder settings & health', async () => {
  const accessCol = expensesCollection('access');
  const db = createMockFirestore({
    [`${accessCol}/treasurer@muhammadiwelfare.org.au`]: {
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['treasurer']
    },
    [`${accessCol}/auditor@muhammadiwelfare.org.au`]: {
      email: 'auditor@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['auditor']
    },
    [`${accessCol}/volunteer@example.org`]: {
      email: 'volunteer@example.org',
      status: 'active',
      roles: ['volunteer']
    }
  });

  const origins = new Set(['https://refreshed.muhammadiwelfare.org.au']);
  const nowSec = Math.floor(Date.now() / 1000);
  const tokens = {
    tr: {
      uid: 'u-tr',
      email: 'treasurer@muhammadiwelfare.org.au',
      email_verified: true,
      auth_time: nowSec,
      firebase: { sign_in_provider: 'google.com' }
    },
    aud: {
      uid: 'u-aud',
      email: 'auditor@muhammadiwelfare.org.au',
      email_verified: true,
      auth_time: nowSec,
      firebase: { sign_in_provider: 'google.com' }
    },
    vol: {
      uid: 'u-vol',
      email: 'volunteer@example.org',
      email_verified: true,
      auth_time: nowSec,
      firebase: { sign_in_provider: 'google.com' }
    }
  };
  const getAuth = () => ({
    async verifyIdToken(tok) {
      if (!tokens[tok]) throw new Error('bad token');
      return tokens[tok];
    }
  });

  // Volunteer cannot access settings/reminders
  const volGet = createMockReqRes({
    method: 'GET',
    path: '/api/expenses/settings/reminders',
    token: 'vol'
  });
  await handle(volGet.req, volGet.res, { db, getAuth, origins });
  assert.equal(volGet.res.statusCode, 403);

  // Auditor can GET settings/reminders (canManage: false) but gets 403 on POST
  const audGet = createMockReqRes({
    method: 'GET',
    path: '/api/expenses/settings/reminders',
    token: 'aud'
  });
  await handle(audGet.req, audGet.res, { db, getAuth, origins });
  assert.equal(audGet.res.statusCode, 200);
  assert.equal(audGet.res.body.canManage, false);

  const audPost = createMockReqRes({
    method: 'POST',
    path: '/api/expenses/settings/reminders',
    token: 'aud',
    body: {
      enabled: false,
      overdueApprovalDays: 5,
      paidUnreconciledGraceDays: 10,
      sendHealthyDigest: false,
      expectedVersion: 0
    }
  });
  await handle(audPost.req, audPost.res, { db, getAuth, origins });
  assert.equal(audPost.res.statusCode, 403);

  // Treasurer can POST settings/reminders and stale expectedVersion returns 409
  const trPost = createMockReqRes({
    method: 'POST',
    path: '/api/expenses/settings/reminders',
    token: 'tr',
    body: {
      enabled: true,
      overdueApprovalDays: 5,
      paidUnreconciledGraceDays: 10,
      sendHealthyDigest: true,
      expectedVersion: 0,
      note: 'Tighten SLA'
    }
  });
  await handle(trPost.req, trPost.res, { db, getAuth, origins });
  assert.equal(trPost.res.statusCode, 200);
  assert.equal(trPost.res.body.settings.overdueApprovalDays, 5);
  assert.equal(trPost.res.body.settings.version, 1);

  const trStale = createMockReqRes({
    method: 'POST',
    path: '/api/expenses/settings/reminders',
    token: 'tr',
    body: {
      enabled: true,
      overdueApprovalDays: 7,
      paidUnreconciledGraceDays: 14,
      sendHealthyDigest: false,
      expectedVersion: 0
    }
  });
  await handle(trStale.req, trStale.res, { db, getAuth, origins });
  assert.equal(trStale.res.statusCode, 409);

  // Direct saveReminderSettings rejects out-of-range thresholds
  await assert.rejects(
    () =>
      saveReminderSettings(db, {
        actor: buildPrincipal({
          uid: 'u-tr',
          email: 'treasurer@muhammadiwelfare.org.au',
          isAdmin: true,
          accessDoc: { status: 'active', roles: ['treasurer'] }
        }),
        enabled: true,
        overdueApprovalDays: 99,
        paidUnreconciledGraceDays: 14,
        sendHealthyDigest: false
      }),
    (err) => err.status === 400
  );
});
