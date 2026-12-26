// Three-Level Operational Budgets Service (Annual, Portfolio, Calendar Event) (#189 / VS-16).
// Strictly operational monitoring in integer AUD cents (OBA remains authoritative GL).
// Computes live advisory rollups across Committed (approved unconverted PRs + pending claims),
// Approved/Payable, and Paid/Reconciled buckets without double-counting converted PRs.
// Enforces 1 active budget per (scope, financialYear, portfolioId, eventId) tuple,
// `settings.manage` write RBAC, optimistic concurrency (`version`), idempotency keys,
// and immutable `financeAudit` entries.

const { randomBytes } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  BUDGET_SCOPES,
  BUDGET_STATUSES,
  computeAustralianFinancialYear,
  validateBudgetRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');

const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FY_PATTERN = /^FY(\d{4})-(\d{2})$/;

const COMMITTED_CLAIM_STATUSES = new Set([
  'submitted',
  'returned_for_correction',
  'under_portfolio_review',
  'pending_approval'
]);
const APPROVED_CLAIM_STATUSES = new Set([
  'approved',
  'payable',
  'payment_initiated',
  'partially_paid'
]);
const PAID_CLAIM_STATUSES = new Set(['paid', 'reconciled']);

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function normalizeFinancialYear(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return computeAustralianFinancialYear().label;
  }
  const clean = raw.trim().toUpperCase();
  const match = FY_PATTERN.exec(clean);
  if (!match) {
    throw httpError(
      400,
      'financialYear must follow Australian FY format (e.g. FY2026-27).',
      'invalid-financial-year'
    );
  }
  const startYear = Number(match[1]);
  const expectedEnd = String((startYear + 1) % 100).padStart(2, '0');
  if (match[2] !== expectedEnd) {
    throw httpError(
      400,
      `financialYear ${clean} is inconsistent; expected FY${startYear}-${expectedEnd}.`,
      'invalid-financial-year'
    );
  }
  return clean;
}

function budgetTupleKey({ scope, financialYear, portfolioId = null, eventId = null }) {
  return [
    scope || '',
    financialYear || '',
    scope === 'portfolio' ? portfolioId || '' : '',
    scope === 'event' ? eventId || '' : ''
  ].join('|');
}

function assertCanReadBudgets(principal) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const allowed =
    canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO).allowed;
  if (!allowed) {
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }
}

function canPrincipalViewBudget(principal, budget) {
  if (!principal || !principal.email || !budget) return false;
  if (
    canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed
  ) {
    return true;
  }
  if (canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO).allowed) {
    const allowedPortfolios = Array.isArray(principal.portfolioIds) ? principal.portfolioIds : [];
    if (budget.scope === 'portfolio') {
      return Boolean(budget.portfolioId && allowedPortfolios.includes(budget.portfolioId));
    }
    if (budget.scope === 'event') {
      return Boolean(budget.portfolioId && allowedPortfolios.includes(budget.portfolioId));
    }
    return false;
  }
  return false;
}

function itemMatchesBudget(item, budget) {
  if (!item || !budget) return false;
  if (item.financialYear !== budget.financialYear) return false;
  if (budget.scope === 'annual') return true;
  if (budget.scope === 'portfolio') {
    return Boolean(budget.portfolioId && item.portfolioId === budget.portfolioId);
  }
  if (budget.scope === 'event') {
    return Boolean(budget.eventId && item.eventId === budget.eventId);
  }
  return false;
}

function computeBudgetRollup(budget, { claims = [], purchaseRequests = [] } = {}) {
  let committedPrCents = 0;
  let committedPrCount = 0;
  let committedClaimCents = 0;
  let committedClaimCount = 0;
  let approvedCents = 0;
  let approvedClaimCount = 0;
  let paidCents = 0;
  let paidClaimCount = 0;

  for (const pr of purchaseRequests) {
    if (!pr || pr.status !== 'approved' || pr.convertedExpenseId) continue;
    if (!itemMatchesBudget(pr, budget)) continue;
    committedPrCents += Number(pr.estimatedAmountCents || 0);
    committedPrCount += 1;
  }

  for (const claim of claims) {
    if (!claim) continue;
    if (!itemMatchesBudget(claim, budget)) continue;
    const amt = Number(claim.totalAmountCents || 0);
    if (COMMITTED_CLAIM_STATUSES.has(claim.status)) {
      committedClaimCents += amt;
      committedClaimCount += 1;
    } else if (APPROVED_CLAIM_STATUSES.has(claim.status)) {
      approvedCents += amt;
      approvedClaimCount += 1;
    } else if (PAID_CLAIM_STATUSES.has(claim.status)) {
      paidCents += amt;
      paidClaimCount += 1;
    }
  }

  const committedCents = committedPrCents + committedClaimCents;
  const totalUtilisedCents = committedCents + approvedCents + paidCents;
  const allocatedAmountCents = Number(budget.allocatedAmountCents || 0);
  const remainingCents = allocatedAmountCents - totalUtilisedCents;

  let utilisationPct = 0;
  if (allocatedAmountCents > 0) {
    utilisationPct = Math.round((totalUtilisedCents / allocatedAmountCents) * 1000) / 10;
  } else if (totalUtilisedCents > 0) {
    utilisationPct = 100;
  }

  let alertLevel = 'healthy';
  if (totalUtilisedCents > allocatedAmountCents && totalUtilisedCents > 0) {
    alertLevel = 'over';
  } else if (utilisationPct >= 80) {
    alertLevel = 'warning';
  }

  return {
    allocatedAmountCents,
    committedPrCents,
    committedPrCount,
    committedClaimCents,
    committedClaimCount,
    committedCents,
    approvedCents,
    approvedClaimCount,
    paidCents,
    paidClaimCount,
    totalUtilisedCents,
    remainingCents,
    utilisationPct,
    alertLevel
  };
}

function serializeBudget(docData = {}, { rollup = null } = {}) {
  return {
    id: docData.id || '',
    scope: docData.scope || 'portfolio',
    financialYear: docData.financialYear || '',
    portfolioId: docData.portfolioId || null,
    eventId: docData.eventId || null,
    eventTitle: docData.eventTitle || null,
    label: docData.label || null,
    status: docData.status || 'active',
    currency: docData.currency || 'AUD',
    allocatedAmountCents: Number(docData.allocatedAmountCents ?? 0),
    notes: docData.notes || null,
    voidReason: docData.voidReason || null,
    version: Number(docData.version ?? 1),
    createdByEmail: docData.createdByEmail || null,
    updatedByEmail: docData.updatedByEmail || null,
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt),
    rollup: rollup || null
  };
}

async function loadRollupSourceData(db, { env = process.env } = {}) {
  const expensesCol = expensesCollection('expenses', env);
  const prCol = expensesCollection('purchaseRequests', env);

  const [claimsSnap, prSnap] = await Promise.all([
    db.collection(expensesCol).get(),
    db.collection(prCol).get()
  ]);

  const claims = [];
  if (claimsSnap && typeof claimsSnap.forEach === 'function') {
    claimsSnap.forEach((docSnap) => {
      claims.push({ id: docSnap.id, ...(docSnap.data() || {}) });
    });
  }

  const purchaseRequests = [];
  if (prSnap && typeof prSnap.forEach === 'function') {
    prSnap.forEach((docSnap) => {
      purchaseRequests.push({ id: docSnap.id, ...(docSnap.data() || {}) });
    });
  }

  return { claims, purchaseRequests };
}

async function listBudgets(
  db,
  principal,
  { financialYear = null, scope = null, status = null, env = process.env } = {}
) {
  assertCanReadBudgets(principal);
  const budgetsCol = expensesCollection('budgets', env);
  const [budgetsSnap, sourceData] = await Promise.all([
    db.collection(budgetsCol).get(),
    loadRollupSourceData(db, { env })
  ]);

  const cleanFy =
    typeof financialYear === 'string' && financialYear.trim()
      ? normalizeFinancialYear(financialYear)
      : null;
  const cleanScope =
    typeof scope === 'string' && BUDGET_SCOPES.includes(scope.trim()) ? scope.trim() : null;
  const cleanStatus =
    typeof status === 'string' && BUDGET_STATUSES.includes(status.trim()) ? status.trim() : null;

  const items = [];
  const availableFinancialYears = new Set([computeAustralianFinancialYear().label]);

  if (budgetsSnap && typeof budgetsSnap.forEach === 'function') {
    budgetsSnap.forEach((docSnap) => {
      const data = { id: docSnap.id, ...(docSnap.data() || {}) };
      if (data.financialYear) availableFinancialYears.add(data.financialYear);
      if (!canPrincipalViewBudget(principal, data)) return;
      if (cleanFy && data.financialYear !== cleanFy) return;
      if (cleanScope && data.scope !== cleanScope) return;
      if (cleanStatus && data.status !== cleanStatus) return;
      const rollup = computeBudgetRollup(data, sourceData);
      items.push(serializeBudget(data, { rollup }));
    });
  }

  const scopeRank = { annual: 0, portfolio: 1, event: 2 };
  items.sort((a, b) => {
    if (a.financialYear !== b.financialYear) return b.financialYear.localeCompare(a.financialYear);
    if (scopeRank[a.scope] !== scopeRank[b.scope]) return scopeRank[a.scope] - scopeRank[b.scope];
    return String(a.label || a.portfolioId || a.eventId || a.id).localeCompare(
      String(b.label || b.portfolioId || b.eventId || b.id),
      'en-AU'
    );
  });

  const activeItems = items.filter((b) => b.status === 'active');
  const summary = {
    totalBudgets: items.length,
    activeCount: activeItems.length,
    annualCount: activeItems.filter((b) => b.scope === 'annual').length,
    portfolioCount: activeItems.filter((b) => b.scope === 'portfolio').length,
    eventCount: activeItems.filter((b) => b.scope === 'event').length,
    overBudgetCount: activeItems.filter((b) => b.rollup?.alertLevel === 'over').length,
    warningCount: activeItems.filter((b) => b.rollup?.alertLevel === 'warning').length,
    currentFinancialYear: computeAustralianFinancialYear().label,
    availableFinancialYears: [...availableFinancialYears].sort().reverse()
  };

  return {
    items,
    summary,
    canManage: canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed
  };
}

async function computeBudgetIndicatorsForClaims(db, claims = [], { env = process.env } = {}) {
  const byClaimId = new Map();
  if (!Array.isArray(claims) || claims.length === 0) return byClaimId;

  const budgetsCol = expensesCollection('budgets', env);
  const [budgetsSnap, sourceData] = await Promise.all([
    db.collection(budgetsCol).get(),
    loadRollupSourceData(db, { env })
  ]);

  const activeBudgets = [];
  if (budgetsSnap && typeof budgetsSnap.forEach === 'function') {
    budgetsSnap.forEach((docSnap) => {
      const data = { id: docSnap.id, ...(docSnap.data() || {}) };
      if (data.status !== 'active') return;
      const rollup = computeBudgetRollup(data, sourceData);
      activeBudgets.push(serializeBudget(data, { rollup }));
    });
  }

  if (activeBudgets.length === 0) return byClaimId;

  const scopeRank = { annual: 0, portfolio: 1, event: 2 };
  for (const claim of claims) {
    if (!claim?.id) continue;
    const matches = activeBudgets
      .filter((b) => itemMatchesBudget(claim, b))
      .sort((a, b) => scopeRank[a.scope] - scopeRank[b.scope])
      .map((b) => ({
        budgetId: b.id,
        scope: b.scope,
        financialYear: b.financialYear,
        portfolioId: b.portfolioId,
        eventId: b.eventId,
        eventTitle: b.eventTitle,
        label: b.label,
        allocatedAmountCents: b.allocatedAmountCents,
        totalUtilisedCents: b.rollup.totalUtilisedCents,
        remainingCents: b.rollup.remainingCents,
        utilisationPct: b.rollup.utilisationPct,
        alertLevel: b.rollup.alertLevel
      }));
    if (matches.length > 0) {
      byClaimId.set(claim.id, matches);
    }
  }
  return byClaimId;
}

async function computeOverviewBudgetSummary(
  db,
  principal,
  { financialYear = null, env = process.env } = {}
) {
  const canRead =
    canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO).allowed;
  if (!canRead) return null;

  const targetFy = financialYear
    ? normalizeFinancialYear(financialYear)
    : computeAustralianFinancialYear().label;
  const result = await listBudgets(db, principal, {
    financialYear: targetFy,
    status: 'active',
    env
  });

  const annualBudget = result.items.find((b) => b.scope === 'annual') || null;
  const highlighted = result.items
    .filter((b) => b.scope !== 'annual')
    .sort((a, b) => (b.rollup?.utilisationPct || 0) - (a.rollup?.utilisationPct || 0))
    .slice(0, 4);

  return {
    financialYear: targetFy,
    activeCount: result.summary.activeCount,
    overBudgetCount: result.summary.overBudgetCount,
    warningCount: result.summary.warningCount,
    annualBudget,
    highlighted
  };
}

async function saveBudget(
  db,
  {
    actor,
    budgetId = null,
    scope,
    financialYear,
    portfolioId = null,
    eventId = null,
    eventTitle = null,
    label = null,
    status = 'active',
    allocatedAmountCents,
    notes = null,
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.SETTINGS_MANAGE);
  const cleanId = budgetId ? String(budgetId).trim() : null;
  const targetId = cleanId || `bdg_${randomBytes(6).toString('hex')}`;
  const cleanFy = normalizeFinancialYear(financialYear);
  const cleanScope = String(scope || '').trim();
  const cleanStatus = String(status || 'active').trim();
  if (!BUDGET_STATUSES.includes(cleanStatus) || cleanStatus === 'voided') {
    throw httpError(
      400,
      'status must be draft, active, or closed (use status endpoint to void with a reason).',
      'invalid-status'
    );
  }

  const cleanPortfolioId =
    cleanScope === 'annual'
      ? null
      : typeof portfolioId === 'string' && portfolioId.trim()
        ? portfolioId.trim()
        : null;
  const cleanEventId =
    cleanScope === 'event' && typeof eventId === 'string' && eventId.trim() ? eventId.trim() : null;
  const cleanEventTitle =
    cleanScope === 'event' && typeof eventTitle === 'string' && eventTitle.trim()
      ? eventTitle.trim().slice(0, 200)
      : null;
  const cleanLabel = typeof label === 'string' && label.trim() ? label.trim().slice(0, 160) : null;

  const budgetsCol = expensesCollection('budgets', env);
  const idemCol = expensesCollection('idempotency', env);
  const cleanKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = cleanKey
    ? hashIdempotencyPayload({
        op: 'save_budget',
        budgetId: cleanId,
        scope: cleanScope,
        financialYear: cleanFy,
        portfolioId: cleanPortfolioId,
        eventId: cleanEventId,
        label: cleanLabel,
        status: cleanStatus,
        allocatedAmountCents,
        notes: notes || null,
        expectedVersion
      })
    : null;

  const idemDocRef = cleanKey
    ? db.doc(
        `${idemCol}/${buildIdempotencyDocId({
          scope: 'save_budget',
          actorUid: actor.uid || actor.email,
          idempotencyKey: cleanKey
        })}`
      )
    : null;

  return db.runTransaction(async (tx) => {
    if (idemDocRef) {
      const idemSnap = await tx.get(idemDocRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.requestHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key already used with different budget parameters.',
            'idempotency-conflict'
          );
        }
        return { ...(prev.response || {}), replayed: true };
      }
    }

    const budgetRef = db.doc(`${budgetsCol}/${targetId}`);
    const existingSnap = cleanId ? await tx.get(budgetRef) : null;
    const before = existingSnap?.exists
      ? { id: existingSnap.id, ...(existingSnap.data() || {}) }
      : null;

    if (cleanId && !before) {
      throw httpError(404, 'Budget not found.', 'not-found');
    }
    if (before) {
      if (before.status === 'voided') {
        throw httpError(409, 'Voided budgets cannot be modified.', 'budget-voided');
      }
      const currentVersion = Number(before.version ?? 1);
      if (expectedVersion !== null && expectedVersion !== currentVersion) {
        throw httpError(
          409,
          'Budget was modified concurrently. Refresh and try again.',
          'version-conflict'
        );
      }
    }

    const nextVersion = before ? Number(before.version ?? 1) + 1 : 1;
    const validated = validateBudgetRecord({
      id: targetId,
      scope: cleanScope,
      financialYear: cleanFy,
      portfolioId: cleanPortfolioId,
      eventId: cleanEventId,
      status: cleanStatus,
      currency: 'AUD',
      allocatedAmountCents: Number(allocatedAmountCents),
      notes,
      version: nextVersion
    });

    if (validated.status === 'active') {
      const activeSnap = await tx.get(
        db
          .collection(budgetsCol)
          .where('scope', '==', validated.scope)
          .where('financialYear', '==', validated.financialYear)
          .where('status', '==', 'active')
      );
      const targetTuple = budgetTupleKey(validated);
      let conflict = null;
      if (activeSnap && typeof activeSnap.forEach === 'function') {
        activeSnap.forEach((docSnap) => {
          if (docSnap.id === targetId) return;
          const d = docSnap.data() || {};
          if (budgetTupleKey(d) === targetTuple) {
            conflict = docSnap.id;
          }
        });
      }
      if (conflict) {
        throw httpError(
          409,
          `An active ${validated.scope} budget already exists for ${validated.financialYear}. Edit or close the existing budget first.`,
          'duplicate-active-budget'
        );
      }
    }

    const record = {
      ...validated,
      eventTitle: cleanEventTitle || before?.eventTitle || null,
      label: cleanLabel || before?.label || null,
      createdByUid: before?.createdByUid || actor.uid || normalizeEmail(actor.email),
      createdByEmail: before?.createdByEmail || normalizeEmail(actor.email),
      updatedByUid: actor.uid || normalizeEmail(actor.email),
      updatedByEmail: normalizeEmail(actor.email),
      createdAt: before?.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(budgetRef, record, { merge: false });
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'budgets',
        entityId: targetId,
        entityVersion: nextVersion,
        action: before ? 'budget_updated' : 'budget_created',
        actor,
        before,
        after: validated,
        note: `${validated.scope} ${validated.financialYear} (${validated.allocatedAmountCents}c, ${validated.status})`
      },
      env
    );

    const nowIso = new Date().toISOString();
    const response = {
      budget: serializeBudget({
        ...record,
        createdAt: before?.createdAt ? serializeTimestamp(before.createdAt) : nowIso,
        updatedAt: nowIso
      }),
      replayed: false
    };

    if (idemDocRef) {
      tx.set(idemDocRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'save_budget',
        actorUid: actor.uid || actor.email,
        requestHash: payloadHash,
        response,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function updateBudgetStatus(
  db,
  { actor, budgetId, status, voidReason = '', expectedVersion, idempotencyKey, env = process.env }
) {
  assertCapability(actor, CAPABILITIES.SETTINGS_MANAGE);
  const cleanId = String(budgetId || '').trim();
  if (!cleanId) throw httpError(400, 'budgetId is required.', 'invalid-id');
  const cleanStatus = String(status || '').trim();
  if (!BUDGET_STATUSES.includes(cleanStatus)) {
    throw httpError(400, `status must be one of: ${BUDGET_STATUSES.join(', ')}.`, 'invalid-status');
  }
  const cleanReason = typeof voidReason === 'string' ? voidReason.trim().slice(0, 500) : '';
  if (cleanStatus === 'voided' && !cleanReason) {
    throw httpError(400, 'A voidReason is required to void a budget.', 'void-reason-required');
  }

  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const payloadHash = hashIdempotencyPayload({
    op: 'update_budget_status',
    budgetId: cleanId,
    status: cleanStatus,
    voidReason: cleanReason,
    expectedVersion
  });

  const budgetsCol = expensesCollection('budgets', env);
  const idemCol = expensesCollection('idempotency', env);
  const idemDocRef = db.doc(
    `${idemCol}/${buildIdempotencyDocId({
      scope: 'update_budget_status',
      actorUid: actor.uid || actor.email,
      idempotencyKey: cleanKey
    })}`
  );

  return db.runTransaction(async (tx) => {
    const idemSnap = await tx.get(idemDocRef);
    if (idemSnap.exists) {
      const prev = idemSnap.data() || {};
      if (prev.requestHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key already used with different budget status parameters.',
          'idempotency-conflict'
        );
      }
      return { ...(prev.response || {}), replayed: true };
    }

    const budgetRef = db.doc(`${budgetsCol}/${cleanId}`);
    const snap = await tx.get(budgetRef);
    if (!snap.exists) {
      throw httpError(404, 'Budget not found.', 'not-found');
    }
    const before = { id: snap.id, ...(snap.data() || {}) };
    const currentVersion = Number(before.version ?? 1);
    if (
      expectedVersion !== null &&
      expectedVersion !== undefined &&
      Number(expectedVersion) !== currentVersion
    ) {
      throw httpError(
        409,
        'Budget was modified concurrently. Refresh and try again.',
        'version-conflict'
      );
    }
    if (before.status === 'voided') {
      throw httpError(409, 'Voided budgets cannot change status.', 'budget-voided');
    }

    if (cleanStatus === 'active' && before.status !== 'active') {
      const activeSnap = await tx.get(
        db
          .collection(budgetsCol)
          .where('scope', '==', before.scope)
          .where('financialYear', '==', before.financialYear)
          .where('status', '==', 'active')
      );
      const targetTuple = budgetTupleKey(before);
      let conflict = null;
      if (activeSnap && typeof activeSnap.forEach === 'function') {
        activeSnap.forEach((docSnap) => {
          if (docSnap.id === cleanId) return;
          if (budgetTupleKey(docSnap.data() || {}) === targetTuple) conflict = docSnap.id;
        });
      }
      if (conflict) {
        throw httpError(
          409,
          `Another active ${before.scope} budget already exists for ${before.financialYear}.`,
          'duplicate-active-budget'
        );
      }
    }

    const nextVersion = currentVersion + 1;
    const validated = validateBudgetRecord({
      ...before,
      status: cleanStatus,
      version: nextVersion
    });
    const record = {
      ...before,
      ...validated,
      voidReason: cleanStatus === 'voided' ? cleanReason : before.voidReason || null,
      updatedByUid: actor.uid || normalizeEmail(actor.email),
      updatedByEmail: normalizeEmail(actor.email),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(budgetRef, record, { merge: false });
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'budgets',
        entityId: cleanId,
        entityVersion: nextVersion,
        action: `budget_status_${cleanStatus}`,
        actor,
        before,
        after: validated,
        note: cleanReason || `Status changed from ${before.status} to ${cleanStatus}`
      },
      env
    );

    const nowIso = new Date().toISOString();
    const response = {
      budget: serializeBudget({
        ...record,
        createdAt: serializeTimestamp(before.createdAt),
        updatedAt: nowIso
      }),
      replayed: false
    };

    tx.set(idemDocRef, {
      schemaVersion: SCHEMA_VERSION,
      scope: 'update_budget_status',
      actorUid: actor.uid || actor.email,
      requestHash: payloadHash,
      response,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
    });

    return response;
  });
}

module.exports = {
  COMMITTED_CLAIM_STATUSES,
  APPROVED_CLAIM_STATUSES,
  PAID_CLAIM_STATUSES,
  normalizeFinancialYear,
  budgetTupleKey,
  itemMatchesBudget,
  computeBudgetRollup,
  serializeBudget,
  listBudgets,
  computeBudgetIndicatorsForClaims,
  computeOverviewBudgetSummary,
  saveBudget,
  updateBudgetStatus
};
