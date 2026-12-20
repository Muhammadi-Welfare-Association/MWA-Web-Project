'use strict';

// Manual Payment Initiation, Multi-Claim Allocations & Non-Destructive Reversals (#183 / VS-10).
// - Enforces `payments.initiate` (Treasurer only; hard 403 for Super Admin without Treasurer role,
//   President, Secretary, Auditor, Portfolio Manager, and Volunteer).
// - Re-verifies live Two-Step Constitutional Gates + `_expensePayeeVault` verification inside
//   Firestore transactions before allowing any payout (`409 payability-gate-blocked`).
// - Supports both `initiated` and `allocated` (Paid / Disbursed) recording modes, 1-click Payee-Group
//   EFT, multi-payee CommBiz batches, separate gate-cleared `already_paid_acquittal` recording,
//   integer-cents conservation (`allocatedAmountCents <= totalAmountCents`,
//   `claim.paidAmountCents <= claim.totalAmountCents`), per-claim optimistic concurrency,
//   1-click `mark-paid`, and non-destructive audited reversals (`409` if already bank-reconciled).

const { randomBytes } = require('node:crypto');
const { FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { httpError } = require('./expensesAccess');
const {
  CURRENCY,
  assertAudCents,
  formatAudCents,
  parseAudToCents,
  sumAudCents
} = require('./expensesMoney');
const {
  SCHEMA_VERSION,
  assertIsoDateOnly,
  assertNoPlaintextBankSecrets,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  validateExpenseRecord,
  validatePaymentAllocationRecord,
  validatePaymentRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { volunteerPayeeId } = require('./expensesPayeeVault');
const { evaluateClaimPolicyGate, loadActiveApprovalPolicy } = require('./expensesApprovalPolicies');
const { hasDistinctInitialApproverForActor } = require('./expensesApprovals');
const { NOTIFICATION_TEMPLATES, enqueueClaimNotificationInTx } = require('./expensesNotifications');
const { previewTransferStatementQueue } = require('./expensesTransferStatements');
const { serializeClaim } = require('./expensesClaims');

const MAX_ALLOCATIONS_PER_PAYMENT = 50;
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PAYABLE_CLAIM_STATUSES = new Set(['payable', 'partially_paid']);

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function isSamePerson(actor, { uid = null, email = '' } = {}) {
  if (!actor) return false;
  if (actor.uid && uid && actor.uid === uid) return true;
  const aEmail = normalizeEmail(actor.email || '');
  const bEmail = normalizeEmail(email || '');
  return Boolean(aEmail && bEmail && aEmail === bEmail);
}

function assertCanViewPaymentsWorkspace(principal) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const allowed =
    canPerform(principal, CAPABILITIES.PAYMENTS_INITIATE).allowed ||
    canPerform(principal, CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  if (!allowed) {
    const roles = Array.isArray(principal.roles) ? principal.roles : [];
    if (roles.includes('super_admin') && !principal.hasOfficeBearerRole) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(
      403,
      'Your account does not have permission to view the Payments workspace.',
      'missing-capability'
    );
  }
  return true;
}

function assertCanInitiatePayments(principal) {
  if (!principal || !principal.email || !principal.uid) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const decision = canPerform(principal, CAPABILITIES.PAYMENTS_INITIATE);
  if (!decision.allowed) {
    throw httpError(403, `Forbidden: ${decision.reason}`, decision.reason);
  }
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  if (!roles.includes('treasurer')) {
    if (roles.includes('super_admin') && !principal.hasOfficeBearerRole) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }
  return true;
}

function formatPaymentNumber(fyLabel, seq) {
  return `PAY-${fyLabel}-${String(seq).padStart(4, '0')}`;
}

function normalizePaymentMode(rawMode) {
  const clean = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : 'paid';
  if (clean === 'initiated' || clean === 'initiate' || clean === 'payment_initiated') {
    return 'initiated';
  }
  if (clean === 'paid' || clean === 'allocated' || clean === 'disbursed') {
    return 'allocated';
  }
  throw httpError(400, 'Payment mode must be "initiated" or "paid".', 'invalid-payment-mode');
}

function parseMoneyInputCents(rawCents, rawDollars, { field, allowZero = false }) {
  if (rawCents !== undefined && rawCents !== null && rawCents !== '') {
    return assertAudCents(Number(rawCents), { field, allowZero, allowNegative: false });
  }
  if (typeof rawDollars === 'string' && rawDollars.trim()) {
    return parseAudToCents(rawDollars, { field, allowZero, allowNegative: false });
  }
  return null;
}

function normalizeAllocationInputs(rawAllocations) {
  if (!Array.isArray(rawAllocations) || rawAllocations.length === 0) {
    throw httpError(
      400,
      'Select at least one payable expense claim to allocate.',
      'empty-allocations'
    );
  }
  if (rawAllocations.length > MAX_ALLOCATIONS_PER_PAYMENT) {
    throw httpError(
      400,
      `A single payment can allocate across at most ${MAX_ALLOCATIONS_PER_PAYMENT} claims.`,
      'too-many-allocations'
    );
  }

  const normalized = [];
  const seen = new Set();
  for (let i = 0; i < rawAllocations.length; i += 1) {
    const item = rawAllocations[i] || {};
    const claimId =
      typeof item.claimId === 'string'
        ? item.claimId.trim()
        : typeof item.expenseId === 'string'
          ? item.expenseId.trim()
          : '';
    if (!claimId || claimId.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(claimId)) {
      throw httpError(400, `allocations[${i}].claimId is invalid.`, 'invalid-claim-id');
    }
    if (seen.has(claimId)) {
      throw httpError(
        400,
        `Duplicate claim "${claimId}" in payment allocations; combine into a single row.`,
        'duplicate-claim-allocation'
      );
    }
    seen.add(claimId);

    const amountCents = parseMoneyInputCents(item.amountCents, item.amount, {
      field: `allocations[${i}].amountCents`,
      allowZero: false
    });
    if (amountCents === null) {
      throw httpError(
        400,
        `allocations[${i}].amountCents must be a positive integer in AUD cents.`,
        'invalid-allocation-amount'
      );
    }

    let expectedVersion = null;
    if (
      item.expectedVersion !== undefined &&
      item.expectedVersion !== null &&
      item.expectedVersion !== ''
    ) {
      const v = Number(item.expectedVersion);
      if (!Number.isSafeInteger(v) || v < 1) {
        throw httpError(
          400,
          `allocations[${i}].expectedVersion must be a positive integer or null.`,
          'invalid-expected-version'
        );
      }
      expectedVersion = v;
    }

    normalized.push({
      claimId,
      amountCents,
      expectedVersion
    });
  }

  return normalized;
}

function serializePaymentAllocation(docData = {}) {
  return {
    id: docData.id || '',
    paymentId: docData.paymentId || '',
    paymentNumber: docData.paymentNumber || '',
    paymentReference: docData.paymentReference || '',
    paymentDate: docData.paymentDate || '',
    expenseId: docData.expenseId || '',
    claimNumber: docData.claimNumber || '',
    settlementMode: docData.settlementMode || 'personal_reimbursement',
    portfolioId: docData.portfolioId || '',
    portfolioName: docData.portfolioName || docData.portfolioId || '',
    payeeVaultId: docData.payeeVaultId || null,
    payeeDisplayLabel: docData.payeeDisplayLabel || '',
    status: docData.status || 'active',
    currency: docData.currency || CURRENCY,
    amountCents: Number(docData.amountCents ?? 0),
    reversalReason: docData.reversalReason || null,
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt),
    reversedAt: serializeTimestamp(docData.reversedAt)
  };
}

function serializePayment(docData = {}, allocations = []) {
  const totalAmountCents = Number(docData.totalAmountCents ?? 0);
  const allocatedAmountCents = Number(docData.allocatedAmountCents ?? 0);
  const status = docData.status || 'initiated';
  const unallocatedAmountCents =
    status === 'reversed' || status === 'voided'
      ? 0
      : Math.max(0, totalAmountCents - allocatedAmountCents);

  return {
    id: docData.id || '',
    paymentNumber: docData.paymentNumber || docData.id || '',
    payeeVaultId: docData.payeeVaultId || null,
    payeeDisplayLabel: docData.payeeDisplayLabel || '',
    maskedBsb: docData.maskedBsb || '',
    maskedAccountNumber: docData.maskedAccountNumber || '',
    settlementKind: docData.settlementKind || 'eft_payout',
    status,
    currency: docData.currency || CURRENCY,
    totalAmountCents,
    allocatedAmountCents,
    unallocatedAmountCents,
    paymentDate: docData.paymentDate || '',
    paymentReference: docData.paymentReference || '',
    note: docData.note || '',
    claimCount: Number(docData.claimCount ?? allocations.length),
    claimIds: Array.isArray(docData.claimIds) ? [...docData.claimIds] : [],
    claimNumbers: Array.isArray(docData.claimNumbers) ? [...docData.claimNumbers] : [],
    containsSelfClaim: Boolean(docData.containsSelfClaim),
    initiatedByUid: docData.initiatedByUid || '',
    initiatedByEmail: docData.initiatedByEmail || '',
    disbursedByEmail: docData.disbursedByEmail || null,
    disbursedAt: serializeTimestamp(docData.disbursedAt),
    reversedByEmail: docData.reversedByEmail || null,
    reversedAt: serializeTimestamp(docData.reversedAt),
    reversalReason: docData.reversalReason || null,
    financialYear: docData.financialYear || '',
    retentionUntil: docData.retentionUntil || '',
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt),
    allocations: allocations.map((a) => serializePaymentAllocation(a))
  };
}

async function loadDepartmentMap(db) {
  const map = new Map();
  try {
    const snap = await db.collection('departments').get();
    snap.forEach((docSnap) => {
      const name =
        typeof docSnap.data()?.name === 'string' && docSnap.data().name.trim()
          ? docSnap.data().name.trim()
          : docSnap.id;
      map.set(docSnap.id, name);
    });
  } catch {
    // Non-fatal fallback to portfolioId.
  }
  return map;
}

function resolvePayeeIdFromClaim(claim, supplierPayeeBySupplierId) {
  if (claim.payeeVaultId) return claim.payeeVaultId;
  if (claim.settlementMode === 'personal_reimbursement' && claim.claimantEmail) {
    return volunteerPayeeId(claim.claimantEmail);
  }
  if (
    claim.settlementMode === 'direct_supplier_invoice' &&
    claim.supplierId &&
    supplierPayeeBySupplierId.has(claim.supplierId)
  ) {
    return supplierPayeeBySupplierId.get(claim.supplierId) || null;
  }
  return null;
}

function computeNextClaimPaymentStatus({
  totalAmountCents,
  nextPaidAmountCents,
  hasAnyInitiatedAllocation,
  payableReady
}) {
  if (nextPaidAmountCents <= 0) {
    return payableReady ? 'payable' : 'approved';
  }
  if (nextPaidAmountCents < totalAmountCents) {
    return 'partially_paid';
  }
  return hasAnyInitiatedAllocation ? 'payment_initiated' : 'paid';
}

const DEFAULT_PAYMENTS_PAGE_SIZE = 100;
const MAX_PAYMENTS_PAGE_SIZE = 200;
const FIRESTORE_IN_CHUNK_SIZE = 30;

function extractTimestampSortTuple(value) {
  if (!value) return { kind: 0, millis: 0, nanos: 0, iso: '' };
  if (typeof value.toMillis === 'function') {
    const millis = Number(value.toMillis()) || 0;
    const nanos = Number(value.nanoseconds ?? value._nanoseconds ?? 0) || 0;
    return { kind: 1, millis, nanos, iso: '' };
  }
  if (typeof value.seconds === 'number' || typeof value._seconds === 'number') {
    const secs = Number(value.seconds ?? value._seconds ?? 0);
    const nanos = Number(value.nanoseconds ?? value._nanoseconds ?? 0);
    return {
      kind: 1,
      millis: secs * 1000 + Math.floor(nanos / 1e6),
      nanos: nanos % 1e6,
      iso: ''
    };
  }
  if (value instanceof Date) {
    return { kind: 1, millis: value.getTime(), nanos: 0, iso: '' };
  }
  const str = String(value);
  const parsed = Date.parse(str);
  if (!Number.isNaN(parsed)) {
    return { kind: 1, millis: parsed, nanos: 0, iso: str };
  }
  return { kind: 2, millis: 0, nanos: 0, iso: str };
}

function compareUtf8Desc(aStr, bStr) {
  const a = String(aStr ?? '');
  const b = String(bStr ?? '');
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

function comparePaymentOrderDesc(a, b) {
  const ta = extractTimestampSortTuple(a?.createdAt);
  const tb = extractTimestampSortTuple(b?.createdAt);
  if (ta.kind === 1 && tb.kind === 1) {
    if (tb.millis !== ta.millis) return tb.millis - ta.millis;
    if (tb.nanos !== ta.nanos) return tb.nanos - ta.nanos;
  } else {
    const isoA = ta.iso || String(serializeTimestamp(a?.createdAt) || '');
    const isoB = tb.iso || String(serializeTimestamp(b?.createdAt) || '');
    if (isoA !== isoB) return isoA < isoB ? 1 : -1;
  }
  return compareUtf8Desc(a?.id, b?.id);
}

function encodePaymentCursor(payment) {
  if (!payment || !payment.id) return null;
  const payload = JSON.stringify({
    id: String(payment.id),
    createdAt: serializeTimestamp(payment.createdAt) || ''
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

function decodePaymentCursor(rawCursor) {
  if (typeof rawCursor !== 'string' || !rawCursor.trim()) return null;
  try {
    const parsed = JSON.parse(Buffer.from(rawCursor.trim(), 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.id !== 'string' || !parsed.id.trim()) {
      throw new Error('missing id');
    }
    return {
      id: parsed.id.trim(),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : ''
    };
  } catch {
    throw httpError(400, 'Invalid payments pagination cursor.', 'invalid-pagination-cursor');
  }
}

async function loadAllocationsForPaymentIds(db, allocationsCol, paymentIds, departmentMap) {
  const allocationsByPaymentId = new Map();
  const uniqueIds = [...new Set((paymentIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) return allocationsByPaymentId;

  const chunks = [];
  for (let i = 0; i < uniqueIds.length; i += FIRESTORE_IN_CHUNK_SIZE) {
    chunks.push(uniqueIds.slice(i, i + FIRESTORE_IN_CHUNK_SIZE));
  }

  const snaps = await Promise.all(
    chunks.map((chunk) => db.collection(allocationsCol).where('paymentId', 'in', chunk).get())
  );

  for (const snap of snaps) {
    snap.forEach((docSnap) => {
      const data = { id: docSnap.id, ...docSnap.data() };
      const pid = data.paymentId;
      if (!pid) return;
      if (!allocationsByPaymentId.has(pid)) allocationsByPaymentId.set(pid, []);
      allocationsByPaymentId.get(pid).push({
        ...data,
        portfolioName:
          departmentMap.get(data.portfolioId) || data.portfolioName || data.portfolioId || ''
      });
    });
  }

  for (const list of allocationsByPaymentId.values()) {
    list.sort((a, b) => String(a.id).localeCompare(String(b.id), 'en-AU'));
  }

  return allocationsByPaymentId;
}

async function listPaymentsWorkspace(
  db,
  principal,
  {
    portfolioId = null,
    settlementMode = null,
    paymentStatus = null,
    limit = DEFAULT_PAYMENTS_PAGE_SIZE,
    cursor = null,
    historyOnly = false,
    env = process.env
  } = {}
) {
  assertCanViewPaymentsWorkspace(principal);

  const cleanPortfolioId =
    typeof portfolioId === 'string' && portfolioId.trim() ? portfolioId.trim() : null;
  const cleanSettlementMode =
    typeof settlementMode === 'string' && settlementMode.trim() ? settlementMode.trim() : null;
  const cleanPaymentStatus =
    typeof paymentStatus === 'string' && paymentStatus.trim() ? paymentStatus.trim() : null;
  const safeLimit = Math.min(
    Math.max(Number(limit) || DEFAULT_PAYMENTS_PAGE_SIZE, 1),
    MAX_PAYMENTS_PAGE_SIZE
  );
  const decodedCursor = decodePaymentCursor(cursor);
  const isCursorPage = Boolean(decodedCursor || historyOnly);
  const hasAllocationJoinFilter = Boolean(cleanPortfolioId || cleanSettlementMode);

  const paymentsCol = expensesCollection('payments', env);
  const allocationsCol = expensesCollection('paymentAllocations', env);

  const departmentMap = await loadDepartmentMap(db);
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const canInitiatePayments =
    roles.includes('treasurer') && canPerform(principal, CAPABILITIES.PAYMENTS_INITIATE).allowed;

  // Fast O(safeLimit) Firestore-native cursor pagination path when no portfolio/mode allocation join
  // is active and the Firestore SDK supports `startAfter`.
  const paymentsColRef = db.collection(paymentsCol);
  const supportsNativePaging =
    typeof paymentsColRef.orderBy === 'function' &&
    typeof paymentsColRef.orderBy('createdAt', 'desc').startAfter === 'function';

  if (isCursorPage && !hasAllocationJoinFilter && supportsNativePaging) {
    let q = paymentsColRef;
    if (cleanPaymentStatus) {
      q = q.where('status', '==', cleanPaymentStatus);
    }
    q = q.orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
    if (decodedCursor) {
      const cursorSnap = await db.doc(`${paymentsCol}/${decodedCursor.id}`).get();
      if (cursorSnap.exists) {
        q = q.startAfter(cursorSnap);
      } else {
        return {
          canInitiatePayments,
          payments: [],
          pagination: {
            limit: safeLimit,
            totalCount: null,
            hasMore: false,
            nextCursor: null
          }
        };
      }
    }
    const pageSnap = await q.limit(safeLimit + 1).get();
    const docs = [];
    pageSnap.forEach((docSnap) => docs.push({ id: docSnap.id, ...docSnap.data() }));
    const hasMore = docs.length > safeLimit;
    const pageSlice = hasMore ? docs.slice(0, safeLimit) : docs;
    const nextCursor =
      hasMore && pageSlice.length > 0 ? encodePaymentCursor(pageSlice[pageSlice.length - 1]) : null;
    const allocationsByPaymentId = await loadAllocationsForPaymentIds(
      db,
      allocationsCol,
      pageSlice.map((p) => p.id),
      departmentMap
    );
    return {
      canInitiatePayments,
      payments: pageSlice.map((pData) =>
        serializePayment(pData, allocationsByPaymentId.get(pData.id) || [])
      ),
      pagination: {
        limit: safeLimit,
        totalCount: null,
        hasMore,
        nextCursor
      }
    };
  }

  const allocationFilterPromise = hasAllocationJoinFilter
    ? (async () => {
        let q = db.collection(allocationsCol);
        if (cleanPortfolioId) q = q.where('portfolioId', '==', cleanPortfolioId);
        else if (cleanSettlementMode) q = q.where('settlementMode', '==', cleanSettlementMode);
        return q.get();
      })()
    : Promise.resolve(null);

  const statementPreviewPromise = isCursorPage
    ? Promise.resolve(null)
    : previewTransferStatementQueue(db, principal, {
        portfolioId: cleanPortfolioId,
        settlementMode: cleanSettlementMode,
        env
      });

  // On page 1 without allocation join filters, use the exact same Firestore-native query
  // (`createdAt DESC, __name__ DESC, limit(safeLimit + 1)`) as subsequent cursor pages so
  // page-boundary ordering never diverges from `startAfter(cursorSnap)`, while computing
  // full-history KPIs via a lightweight `.select('status', 'totalAmountCents')` projection.
  let pageSlice = [];
  let hasMore = false;
  let nextCursor = null;
  let totalPaymentCount = 0;
  let initiatedPaymentCount = 0;
  let initiatedCents = 0;
  let allocatedPaymentCount = 0;
  let disbursedCents = 0;
  let reversedPaymentCount = 0;

  let statementPreview = null;

  if (!isCursorPage && !hasAllocationJoinFilter && supportsNativePaging) {
    let pageQuery = paymentsColRef;
    if (cleanPaymentStatus) {
      pageQuery = pageQuery.where('status', '==', cleanPaymentStatus);
    }
    pageQuery = pageQuery
      .orderBy('createdAt', 'desc')
      .orderBy(FieldPath.documentId(), 'desc')
      .limit(safeLimit + 1);

    const kpiQuery =
      typeof paymentsColRef.select === 'function'
        ? paymentsColRef.select('status', 'totalAmountCents')
        : paymentsColRef;

    const [previewRes, pageSnap, kpiSnap] = await Promise.all([
      statementPreviewPromise,
      pageQuery.get(),
      kpiQuery.get()
    ]);
    statementPreview = previewRes;

    const pageDocs = [];
    pageSnap.forEach((docSnap) => pageDocs.push({ id: docSnap.id, ...docSnap.data() }));
    hasMore = pageDocs.length > safeLimit;
    pageSlice = hasMore ? pageDocs.slice(0, safeLimit) : pageDocs;
    nextCursor =
      hasMore && pageSlice.length > 0 ? encodePaymentCursor(pageSlice[pageSlice.length - 1]) : null;

    kpiSnap.forEach((docSnap) => {
      const p = docSnap.data() || {};
      const amountCents = Number(p.totalAmountCents ?? 0);
      if (p.status === 'initiated') {
        initiatedPaymentCount += 1;
        initiatedCents += amountCents;
      } else if (p.status === 'allocated' || p.status === 'reconciled') {
        allocatedPaymentCount += 1;
        disbursedCents += amountCents;
      } else if (p.status === 'reversed' || p.status === 'voided') {
        reversedPaymentCount += 1;
      }
      if (!cleanPaymentStatus || p.status === cleanPaymentStatus) {
        totalPaymentCount += 1;
      }
    });
  } else {
    const [previewRes, filteredAllocSnap, paymentsSnap] = await Promise.all([
      statementPreviewPromise,
      allocationFilterPromise,
      db.collection(paymentsCol).orderBy('createdAt', 'desc').get()
    ]);
    statementPreview = previewRes;

    let matchingPaymentIds = null;
    if (filteredAllocSnap) {
      matchingPaymentIds = new Set();
      filteredAllocSnap.forEach((docSnap) => {
        const ad = docSnap.data() || {};
        if (!ad.paymentId) return;
        if (cleanPortfolioId && ad.portfolioId !== cleanPortfolioId) return;
        if (cleanSettlementMode && ad.settlementMode !== cleanSettlementMode) return;
        matchingPaymentIds.add(ad.paymentId);
      });
    }

    let rawPayments = [];
    paymentsSnap.forEach((docSnap) => {
      rawPayments.push({ id: docSnap.id, ...docSnap.data() });
    });

    // Deterministic newest-first order matching Firestore (`createdAt DESC`, UTF-8 `__name__ DESC`).
    rawPayments.sort(comparePaymentOrderDesc);

    if (matchingPaymentIds) {
      rawPayments = rawPayments.filter((p) => matchingPaymentIds.has(p.id));
    }

    for (const p of rawPayments) {
      const amountCents = Number(p.totalAmountCents ?? 0);
      if (p.status === 'initiated') {
        initiatedPaymentCount += 1;
        initiatedCents += amountCents;
      } else if (p.status === 'allocated' || p.status === 'reconciled') {
        allocatedPaymentCount += 1;
        disbursedCents += amountCents;
      } else if (p.status === 'reversed' || p.status === 'voided') {
        reversedPaymentCount += 1;
      }
    }

    if (cleanPaymentStatus) {
      rawPayments = rawPayments.filter((p) => p.status === cleanPaymentStatus);
    }

    totalPaymentCount = rawPayments.length;
    let startIndex = 0;
    if (decodedCursor) {
      const exactIdx = rawPayments.findIndex((p) => p.id === decodedCursor.id);
      if (exactIdx !== -1) {
        startIndex = exactIdx + 1;
      } else if (decodedCursor.createdAt) {
        const afterIdx = rawPayments.findIndex(
          (p) => comparePaymentOrderDesc(p, decodedCursor) > 0
        );
        startIndex = afterIdx === -1 ? rawPayments.length : afterIdx;
      }
    }

    pageSlice = rawPayments.slice(startIndex, startIndex + safeLimit);
    hasMore = startIndex + pageSlice.length < totalPaymentCount;
    nextCursor =
      hasMore && pageSlice.length > 0 ? encodePaymentCursor(pageSlice[pageSlice.length - 1]) : null;
  }

  // Load 100% of linked paymentAllocations specifically for the returned page's paymentIds.
  const allocationsByPaymentId = await loadAllocationsForPaymentIds(
    db,
    allocationsCol,
    pageSlice.map((p) => p.id),
    departmentMap
  );

  const payments = pageSlice.map((pData) =>
    serializePayment(pData, allocationsByPaymentId.get(pData.id) || [])
  );

  if (isCursorPage) {
    return {
      canInitiatePayments,
      payments,
      pagination: {
        limit: safeLimit,
        totalCount: totalPaymentCount,
        hasMore,
        nextCursor
      }
    };
  }

  // Separate gate-cleared `already_paid_acquittal` claims that are in `payable` / `partially_paid`
  // so the Treasurer can record card/petty-cash acquittal references cleanly in `Ready to Pay`.
  const acquittalItems = [];
  const gatedExcludedItems = [];

  for (const ex of statementPreview.excludedItems || []) {
    const claim = ex.claim || {};
    const isAcquittal = claim.settlementMode === 'already_paid_acquittal';
    const remainingCents = Math.max(
      0,
      Number(claim.totalAmountCents || 0) - Number(claim.paidAmountCents || 0)
    );
    const gateEvaluated = evaluateClaimPolicyGate(
      {
        totalAmountCents: claim.totalAmountCents,
        settlementMode: claim.settlementMode,
        constitutionalGate: claim.constitutionalGate,
        payeeStatus: null
      },
      statementPreview.activePolicy
    );

    if (
      isAcquittal &&
      PAYABLE_CLAIM_STATUSES.has(claim.status) &&
      gateEvaluated.payabilityGate.payableReady &&
      remainingCents > 0
    ) {
      acquittalItems.push({
        claim,
        portfolioName:
          ex.portfolioName || departmentMap.get(claim.portfolioId) || claim.portfolioId,
        payeeId: null,
        payeeDisplayLabel:
          claim.supplierName ||
          claim.claimantDisplayName ||
          claim.claimantEmail ||
          'Acquittal / Petty Cash',
        outstandingAmountCents: remainingCents,
        paymentMethodNote: claim.paymentMethodNote || ''
      });
    } else {
      gatedExcludedItems.push(ex);
    }
  }

  const readyAcquittalCents = acquittalItems.reduce((sum, x) => sum + x.outstandingAmountCents, 0);
  const gatedCents = gatedExcludedItems.reduce(
    (sum, x) => sum + Number(x.claim?.totalAmountCents || 0),
    0
  );

  return {
    canInitiatePayments,
    canGenerateUnmasked: Boolean(statementPreview.canGenerateUnmasked),
    activePolicy: statementPreview.activePolicy,
    kpis: {
      readyEftCents: statementPreview.totals.totalPayableCents,
      readyEftClaimCount: statementPreview.totals.payableClaimCount,
      readyEftPayeeCount: statementPreview.totals.payablePayeeCount,
      readyAcquittalCents,
      readyAcquittalClaimCount: acquittalItems.length,
      gatedClaimCount: gatedExcludedItems.length,
      gatedCents,
      initiatedPaymentCount,
      initiatedCents,
      allocatedPaymentCount,
      disbursedCents,
      reversedPaymentCount
    },
    statementPreview,
    payeeGroups: statementPreview.payeeGroups,
    payableItems: statementPreview.payableItems,
    acquittalItems,
    gatedExcludedItems,
    payments,
    pagination: {
      limit: safeLimit,
      totalCount: totalPaymentCount,
      hasMore,
      nextCursor
    }
  };
}

async function recordManualPayment(
  db,
  {
    actor,
    mode = 'paid',
    paymentDate,
    paymentReference,
    totalAmountCents = null,
    totalAmount = null,
    allocations = [],
    note = '',
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanInitiatePayments(actor);

  const paymentStatus = normalizePaymentMode(mode);
  const cleanDate = assertIsoDateOnly(paymentDate, 'paymentDate');
  const cleanRef = typeof paymentReference === 'string' ? paymentReference.trim() : '';
  if (!cleanRef || cleanRef.length > 80) {
    throw httpError(
      400,
      'paymentReference is required (1..80 characters, e.g. CBA NetBank / CommBiz receipt or petty-cash voucher).',
      'invalid-payment-reference'
    );
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  const normalizedAllocations = normalizeAllocationInputs(allocations);
  const allocatedAmountCents = sumAudCents(
    normalizedAllocations,
    (x) => x.amountCents,
    'allocations.amountCents'
  );

  const explicitTotalCents = parseMoneyInputCents(totalAmountCents, totalAmount, {
    field: 'totalAmountCents',
    allowZero: false
  });
  const resolvedTotalAmountCents =
    explicitTotalCents !== null ? explicitTotalCents : allocatedAmountCents;

  if (allocatedAmountCents > resolvedTotalAmountCents) {
    throw httpError(
      400,
      `Allocated claim total (${formatAudCents(allocatedAmountCents)}) cannot exceed Total Payment Amount (${formatAudCents(resolvedTotalAmountCents)}).`,
      'allocated-exceeds-payment-total'
    );
  }

  assertNoPlaintextBankSecrets(
    { paymentReference: cleanRef, note: cleanNote, allocations: normalizedAllocations },
    'paymentRequest'
  );

  const [activePolicy, departmentMap] = await Promise.all([
    loadActiveApprovalPolicy(db, { env, autoSeed: true }),
    loadDepartmentMap(db)
  ]);

  const expensesCol = expensesCollection('expenses', env);
  const paymentsCol = expensesCollection('payments', env);
  const allocationsCol = expensesCollection('paymentAllocations', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const suppliersCol = expensesCollection('suppliers', env);
  const settingsCol = expensesCollection('settings', env);
  const idemCol = expensesCollection('idempotency', env);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = 'payments:payment.record';
    payloadHash = hashIdempotencyPayload({
      mode: paymentStatus,
      paymentDate: cleanDate,
      paymentReference: cleanRef,
      totalAmountCents: resolvedTotalAmountCents,
      allocations: normalizedAllocations,
      note: cleanNote
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  const fy = computeAustralianFinancialYear(cleanDate);
  const counterRef = db.doc(`${settingsCol}/paymentCounter_${fy.label}`);
  const actorEmail = normalizeEmail(actor.email);

  return db.runTransaction(async (tx) => {
    // Phase 1: Primary transactional reads (ALL reads must complete before ANY writes).
    const claimRefs = normalizedAllocations.map((a) => db.doc(`${expensesCol}/${a.claimId}`));
    const activeAllocQueries = normalizedAllocations.map((a) =>
      db
        .collection(allocationsCol)
        .where('expenseId', '==', a.claimId)
        .where('status', '==', 'active')
    );

    const [idemSnap, counterSnap, claimSnaps, existingAllocSnaps] = await Promise.all([
      idemRef ? tx.get(idemRef) : Promise.resolve(null),
      tx.get(counterRef),
      Promise.all(claimRefs.map((r) => tx.get(r))),
      Promise.all(activeAllocQueries.map((q) => tx.get(q)))
    ]);

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different payment payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { ...prev.response, replayed: true };
    }

    const rawClaims = [];
    const supplierIds = new Set();
    const otherPaymentIds = new Set();

    for (let i = 0; i < normalizedAllocations.length; i += 1) {
      const allocInput = normalizedAllocations[i];
      const snap = claimSnaps[i];
      if (!snap.exists) {
        throw httpError(404, `Expense claim "${allocInput.claimId}" was not found.`, 'not-found');
      }
      const claimData = { id: snap.id, ...snap.data() };
      rawClaims.push(claimData);

      if (
        !claimData.payeeVaultId &&
        claimData.settlementMode === 'direct_supplier_invoice' &&
        claimData.supplierId
      ) {
        supplierIds.add(claimData.supplierId);
      }

      const activeSnap = existingAllocSnaps[i];
      if (activeSnap && typeof activeSnap.forEach === 'function') {
        activeSnap.forEach((docSnap) => {
          const pid = docSnap.data()?.paymentId;
          if (pid) otherPaymentIds.add(pid);
        });
      }
    }

    // Phase 2: Dependent reads (suppliers -> payeeVault + prior active payment statuses).
    const supplierIdList = [...supplierIds];
    const supplierSnaps =
      supplierIdList.length > 0
        ? await Promise.all(supplierIdList.map((sid) => tx.get(db.doc(`${suppliersCol}/${sid}`))))
        : [];
    const supplierPayeeBySupplierId = new Map();
    for (let i = 0; i < supplierIdList.length; i += 1) {
      const sSnap = supplierSnaps[i];
      if (sSnap.exists && sSnap.data()?.payeeVaultId) {
        supplierPayeeBySupplierId.set(supplierIdList[i], sSnap.data().payeeVaultId);
      }
    }

    const payeeIds = new Set();
    const claimPayeeIdByClaimId = new Map();
    for (const c of rawClaims) {
      const pid = resolvePayeeIdFromClaim(c, supplierPayeeBySupplierId);
      if (pid) {
        payeeIds.add(pid);
        claimPayeeIdByClaimId.set(c.id, pid);
      }
    }

    const payeeIdList = [...payeeIds];
    const otherPaymentIdList = [...otherPaymentIds];
    const [payeeSnaps, otherPaymentSnaps] = await Promise.all([
      payeeIdList.length > 0
        ? Promise.all(payeeIdList.map((pid) => tx.get(db.doc(`${payeeCol}/${pid}`))))
        : Promise.resolve([]),
      otherPaymentIdList.length > 0
        ? Promise.all(otherPaymentIdList.map((pid) => tx.get(db.doc(`${paymentsCol}/${pid}`))))
        : Promise.resolve([])
    ]);

    const payeeDocById = new Map();
    for (let i = 0; i < payeeIdList.length; i += 1) {
      if (payeeSnaps[i].exists) {
        payeeDocById.set(payeeIdList[i], { id: payeeSnaps[i].id, ...payeeSnaps[i].data() });
      }
    }

    const otherPaymentStatusById = new Map();
    for (let i = 0; i < otherPaymentIdList.length; i += 1) {
      if (otherPaymentSnaps[i].exists) {
        otherPaymentStatusById.set(
          otherPaymentIdList[i],
          otherPaymentSnaps[i].data()?.status || ''
        );
      }
    }

    // Phase 3: Gate, concurrency, settlement-kind, self-claim, and integer-cents validation.
    let sawEftPayout = false;
    let sawAcquittal = false;
    let containsSelfClaim = false;
    const distinctPayeeIds = new Set();
    const distinctPayeeLabels = new Set();
    const preparedClaimUpdates = [];

    for (let i = 0; i < normalizedAllocations.length; i += 1) {
      const allocInput = normalizedAllocations[i];
      const beforeClaim = rawClaims[i];
      const currentVersion = Number(beforeClaim.version ?? 1);

      if (allocInput.expectedVersion !== null && allocInput.expectedVersion !== currentVersion) {
        throw httpError(
          409,
          `Claim ${beforeClaim.claimNumber || beforeClaim.id} changed since you loaded it (current v${currentVersion}). Refresh and retry.`,
          'version-conflict'
        );
      }

      const isAcquittal = beforeClaim.settlementMode === 'already_paid_acquittal';
      if (isAcquittal) sawAcquittal = true;
      else sawEftPayout = true;

      if (sawEftPayout && sawAcquittal) {
        throw httpError(
          400,
          'Cannot mix EFT payout claims and Already-Paid Acquittal claims in the same payment record. Record EFT payouts and acquittals separately.',
          'mixed-settlement-kinds-prohibited'
        );
      }

      const payeeId = claimPayeeIdByClaimId.get(beforeClaim.id) || null;
      const payeeDoc = payeeId ? payeeDocById.get(payeeId) || null : null;
      const payeeStatus = payeeDoc?.verificationStatus || null;

      const policyGate = evaluateClaimPolicyGate(
        {
          totalAmountCents: beforeClaim.totalAmountCents,
          settlementMode: beforeClaim.settlementMode,
          constitutionalGate: beforeClaim.constitutionalGate,
          payeeStatus
        },
        activePolicy
      );

      // Enforce live Two-Step Constitutional Gate & Payee Verification BEFORE status check so
      // `approved` (awaiting gate) or newly-unverified claims return deterministic 409 gate errors.
      const missingReasons = [...policyGate.payabilityGate.missingRequirements];
      if (!isAcquittal) {
        if (!payeeDoc) {
          if (!missingReasons.some((r) => r.toLowerCase().includes('payee'))) {
            missingReasons.push('Verified payee bank vault record is missing');
          }
        } else if (payeeStatus !== 'verified') {
          if (!missingReasons.some((r) => r.toLowerCase().includes('payee'))) {
            missingReasons.push(`Payee bank status is "${payeeStatus}" (must be verified)`);
          }
        }
      }

      if (
        beforeClaim.status === 'approved' ||
        (PAYABLE_CLAIM_STATUSES.has(beforeClaim.status) && missingReasons.length > 0)
      ) {
        const reasonSummary =
          missingReasons.length > 0
            ? missingReasons.join('; ')
            : 'Constitutional Payability Gate or Payee Bank Verification is incomplete.';
        throw httpError(
          409,
          `Claim ${beforeClaim.claimNumber || beforeClaim.id} cannot be paid — ${reasonSummary}`,
          'payability-gate-blocked'
        );
      }

      if (!PAYABLE_CLAIM_STATUSES.has(beforeClaim.status)) {
        throw httpError(
          409,
          `Claim ${beforeClaim.claimNumber || beforeClaim.id} is in status "${beforeClaim.status}" and is not eligible for payment initiation.`,
          'claim-not-payable'
        );
      }

      // Treasurer own-claim safeguard: allowed ONLY after independent Office Bearer approval,
      // dual-control payee verification (for EFT payouts), and satisfied constitutional gates.
      const isSelf = isSamePerson(actor, {
        uid: beforeClaim.claimantUid,
        email: beforeClaim.claimantEmail
      });
      if (isSelf) {
        if (!hasDistinctInitialApproverForActor(actor, beforeClaim)) {
          throw httpError(
            403,
            `Forbidden: Treasurer cannot pay own claim ${beforeClaim.claimNumber || beforeClaim.id} without independent Office Bearer approval.`,
            'self-payment-gate-violation'
          );
        }
        if (
          !isAcquittal &&
          payeeDoc &&
          isSamePerson(actor, {
            uid: payeeDoc.verifiedByUid,
            email: payeeDoc.verifiedByEmail
          })
        ) {
          throw httpError(
            403,
            `Forbidden: Treasurer cannot pay own claim ${beforeClaim.claimNumber || beforeClaim.id} without independent dual-control payee bank verification.`,
            'self-payment-gate-violation'
          );
        }
        containsSelfClaim = true;
      }

      let activeSumBefore = 0;
      let hasOtherInitiated = false;
      const activeSnap = existingAllocSnaps[i];
      if (activeSnap && typeof activeSnap.forEach === 'function') {
        activeSnap.forEach((docSnap) => {
          const ad = docSnap.data() || {};
          activeSumBefore += Number(ad.amountCents || 0);
          if (otherPaymentStatusById.get(ad.paymentId) === 'initiated') {
            hasOtherInitiated = true;
          }
        });
      }

      const currentPaidCents = Math.max(Number(beforeClaim.paidAmountCents || 0), activeSumBefore);
      const claimTotalCents = Number(beforeClaim.totalAmountCents || 0);
      const remainingBefore = Math.max(0, claimTotalCents - currentPaidCents);

      if (allocInput.amountCents > remainingBefore) {
        throw httpError(
          400,
          `Allocation of ${formatAudCents(allocInput.amountCents)} exceeds remaining payable balance (${formatAudCents(remainingBefore)}) on ${beforeClaim.claimNumber || beforeClaim.id}.`,
          'claim-over-allocation'
        );
      }

      const nextPaidAmountCents = currentPaidCents + allocInput.amountCents;
      const hasAnyInitiatedAllocation = paymentStatus === 'initiated' || hasOtherInitiated;
      const nextClaimStatus = computeNextClaimPaymentStatus({
        totalAmountCents: claimTotalCents,
        nextPaidAmountCents,
        hasAnyInitiatedAllocation,
        payableReady: true
      });

      const payeeDisplayLabel = isAcquittal
        ? beforeClaim.supplierName ||
          beforeClaim.claimantDisplayName ||
          beforeClaim.claimantEmail ||
          'Acquittal / Petty Cash'
        : beforeClaim.settlementMode === 'direct_supplier_invoice'
          ? beforeClaim.supplierName ||
            payeeDoc?.ownerDisplayName ||
            payeeDoc?.ownerId ||
            'Supplier'
          : beforeClaim.claimantDisplayName ||
            payeeDoc?.ownerDisplayName ||
            beforeClaim.claimantEmail ||
            payeeDoc?.ownerEmail ||
            'Claimant';

      if (payeeId) distinctPayeeIds.add(payeeId);
      if (payeeDisplayLabel) distinctPayeeLabels.add(payeeDisplayLabel);

      preparedClaimUpdates.push({
        allocInput,
        beforeClaim,
        currentVersion,
        currentPaidCents,
        nextPaidAmountCents,
        nextClaimStatus,
        payeeId,
        payeeDoc,
        payeeDisplayLabel,
        portfolioName: departmentMap.get(beforeClaim.portfolioId) || beforeClaim.portfolioId || '',
        isSelf
      });
    }

    // Phase 4: Transactional writes (payment counter, payment, allocations, claims, audit, outbox).
    const nextSeq = Number(counterSnap.exists ? (counterSnap.data()?.nextSeq ?? 0) : 0) + 1;
    const paymentNumber = formatPaymentNumber(fy.label, nextSeq);
    const paymentId = `pay_${randomBytes(8).toString('hex')}`;
    const retentionUntil = computeStatutoryRetentionUntil(cleanDate);
    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();

    const singlePayeeId =
      !sawAcquittal && distinctPayeeIds.size === 1 ? [...distinctPayeeIds][0] : null;
    const singlePayeeDoc = singlePayeeId ? payeeDocById.get(singlePayeeId) || null : null;
    const settlementKind = sawAcquittal ? 'acquittal' : 'eft_payout';

    const paymentPayeeLabel = sawAcquittal
      ? distinctPayeeLabels.size === 1
        ? [...distinctPayeeLabels][0]
        : `Acquittal Batch (${preparedClaimUpdates.length} claims)`
      : singlePayeeId
        ? [...distinctPayeeLabels][0] || singlePayeeId
        : `Multi-Payee EFT Batch (${distinctPayeeIds.size} payees)`;

    const validatedPayment = validatePaymentRecord({
      schemaVersion: SCHEMA_VERSION,
      id: paymentId,
      payeeVaultId: singlePayeeId,
      status: paymentStatus,
      currency: CURRENCY,
      totalAmountCents: resolvedTotalAmountCents,
      allocatedAmountCents,
      paymentDate: cleanDate,
      paymentReference: cleanRef,
      initiatedByUid: actor.uid,
      initiatedByEmail: actorEmail,
      financialYear: fy.label,
      retentionUntil,
      reversalReason: null,
      version: 1
    });

    const claimIds = preparedClaimUpdates.map((u) => u.beforeClaim.id);
    const claimNumbers = preparedClaimUpdates.map(
      (u) => u.beforeClaim.claimNumber || u.beforeClaim.id
    );

    const paymentRecord = {
      ...validatedPayment,
      paymentNumber,
      settlementKind,
      payeeDisplayLabel: paymentPayeeLabel,
      maskedBsb: singlePayeeDoc?.maskedBsb || '',
      maskedAccountNumber: singlePayeeDoc?.maskedAccountNumber || '',
      note: cleanNote,
      claimCount: preparedClaimUpdates.length,
      claimIds,
      claimNumbers,
      containsSelfClaim,
      disbursedByUid: paymentStatus === 'allocated' ? actor.uid : null,
      disbursedByEmail: paymentStatus === 'allocated' ? actorEmail : null,
      disbursedAt: paymentStatus === 'allocated' ? serverNow : null,
      reversedByUid: null,
      reversedByEmail: null,
      reversedAt: null,
      createdAt: serverNow,
      updatedAt: serverNow
    };

    tx.set(counterRef, {
      financialYear: fy.label,
      nextSeq,
      updatedAt: serverNow
    });
    tx.set(db.doc(`${paymentsCol}/${paymentId}`), paymentRecord);

    const writtenAllocations = [];
    const updatedClaims = [];
    let notificationsQueued = 0;

    for (let i = 0; i < preparedClaimUpdates.length; i += 1) {
      const item = preparedClaimUpdates[i];
      const allocId = `${paymentId}_al_${String(i + 1).padStart(2, '0')}`;
      const validatedAlloc = validatePaymentAllocationRecord({
        schemaVersion: SCHEMA_VERSION,
        id: allocId,
        paymentId,
        expenseId: item.beforeClaim.id,
        status: 'active',
        currency: CURRENCY,
        amountCents: item.allocInput.amountCents,
        reversalReason: null,
        version: 1
      });

      const allocRecord = {
        ...validatedAlloc,
        paymentNumber,
        paymentReference: cleanRef,
        paymentDate: cleanDate,
        claimNumber: item.beforeClaim.claimNumber || item.beforeClaim.id,
        settlementMode: item.beforeClaim.settlementMode,
        portfolioId: item.beforeClaim.portfolioId || '',
        portfolioName: item.portfolioName,
        payeeVaultId: item.payeeId,
        payeeDisplayLabel: item.payeeDisplayLabel,
        createdAt: serverNow,
        updatedAt: serverNow,
        reversedAt: null
      };
      tx.set(db.doc(`${allocationsCol}/${allocId}`), allocRecord);
      writtenAllocations.push({ ...allocRecord, createdAt: nowIso, updatedAt: nowIso });

      const nextClaimVersion = item.currentVersion + 1;
      const validatedClaim = validateExpenseRecord({
        ...item.beforeClaim,
        payeeVaultId: item.beforeClaim.payeeVaultId || item.payeeId || null,
        status: item.nextClaimStatus,
        paidAmountCents: item.nextPaidAmountCents,
        version: nextClaimVersion
      });

      const nextClaimRecord = {
        ...item.beforeClaim,
        ...validatedClaim,
        ...(item.nextClaimStatus === 'paid' ? { paidAt: serverNow } : {}),
        updatedAt: serverNow
      };
      tx.set(db.doc(`${expensesCol}/${item.beforeClaim.id}`), nextClaimRecord);
      updatedClaims.push(
        serializeClaim({
          ...nextClaimRecord,
          ...(item.nextClaimStatus === 'paid' ? { paidAt: nowIso } : {}),
          updatedAt: nowIso
        })
      );

      const claimAuditAction =
        item.nextClaimStatus === 'paid'
          ? 'claim.paid'
          : item.nextClaimStatus === 'partially_paid'
            ? 'claim.partially_paid'
            : 'claim.payment_initiated';

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: item.beforeClaim.id,
          entityVersion: nextClaimVersion,
          action: claimAuditAction,
          actor,
          idempotencyKey: cleanIdemKey,
          note: `${paymentNumber} (${cleanRef}) — ${formatAudCents(item.allocInput.amountCents)} allocated${item.isSelf ? ' [Treasurer own independently-approved claim]' : ''}`,
          before: {
            status: item.beforeClaim.status,
            paidAmountCents: item.currentPaidCents,
            version: item.currentVersion
          },
          after: {
            status: item.nextClaimStatus,
            paidAmountCents: item.nextPaidAmountCents,
            paymentId,
            paymentNumber,
            paymentReference: cleanRef,
            allocatedAmountCents: item.allocInput.amountCents,
            containsSelfClaim: item.isSelf,
            version: nextClaimVersion
          },
          timestamp: serverNow
        },
        env
      );

      if (item.nextClaimStatus === 'paid' && item.beforeClaim.status !== 'paid') {
        enqueueClaimNotificationInTx(tx, db, {
          template: NOTIFICATION_TEMPLATES.CLAIM_PAID,
          claim: nextClaimRecord,
          recipientEmail: nextClaimRecord.claimantEmail,
          audience: 'claimant',
          portfolioName: item.portfolioName,
          note: `${paymentNumber} · Ref: ${cleanRef}${cleanNote ? ` · ${cleanNote}` : ''}`,
          env
        });
        notificationsQueued += 1;
      }
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'payments',
        entityId: paymentId,
        entityVersion: 1,
        action: paymentStatus === 'initiated' ? 'payment.initiated' : 'payment.allocated',
        actor,
        idempotencyKey: cleanIdemKey,
        note:
          cleanNote ||
          `${paymentNumber} (${cleanRef}) — ${formatAudCents(allocatedAmountCents)} allocated across ${preparedClaimUpdates.length} ${preparedClaimUpdates.length === 1 ? 'claim' : 'claims'}`,
        before: null,
        after: {
          paymentNumber,
          status: paymentStatus,
          settlementKind,
          paymentDate: cleanDate,
          paymentReference: cleanRef,
          totalAmountCents: resolvedTotalAmountCents,
          allocatedAmountCents,
          unallocatedAmountCents: resolvedTotalAmountCents - allocatedAmountCents,
          payeeVaultId: singlePayeeId,
          claimIds,
          claimNumbers,
          containsSelfClaim
        },
        timestamp: serverNow
      },
      env
    );

    const response = {
      payment: serializePayment(
        {
          ...paymentRecord,
          disbursedAt: paymentStatus === 'allocated' ? nowIso : null,
          createdAt: nowIso,
          updatedAt: nowIso
        },
        writtenAllocations
      ),
      claims: updatedClaims,
      notificationsQueued
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: 'payments:payment.record',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function markPaymentPaid(
  db,
  { actor, paymentId, expectedVersion = null, note = '', idempotencyKey = null, env = process.env }
) {
  assertCanInitiatePayments(actor);

  const cleanPaymentId = typeof paymentId === 'string' ? paymentId.trim() : '';
  if (!cleanPaymentId || cleanPaymentId.includes('/')) {
    throw httpError(400, 'Valid paymentId is required.', 'invalid-payment-id');
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  const paymentsCol = expensesCollection('payments', env);
  const allocationsCol = expensesCollection('paymentAllocations', env);
  const expensesCol = expensesCollection('expenses', env);
  const idemCol = expensesCollection('idempotency', env);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = 'payments:payment.mark_paid';
    payloadHash = hashIdempotencyPayload({
      paymentId: cleanPaymentId,
      expectedVersion,
      note: cleanNote
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  const departmentMap = await loadDepartmentMap(db);
  const paymentRef = db.doc(`${paymentsCol}/${cleanPaymentId}`);
  const actorEmail = normalizeEmail(actor.email);

  return db.runTransaction(async (tx) => {
    const [idemSnap, paymentSnap, allocsSnap] = await Promise.all([
      idemRef ? tx.get(idemRef) : Promise.resolve(null),
      tx.get(paymentRef),
      tx.get(
        db
          .collection(allocationsCol)
          .where('paymentId', '==', cleanPaymentId)
          .where('status', '==', 'active')
      )
    ]);

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different mark-paid payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { ...prev.response, replayed: true };
    }

    if (!paymentSnap.exists) {
      throw httpError(404, 'Payment record not found.', 'not-found');
    }
    const beforePayment = { id: paymentSnap.id, ...paymentSnap.data() };
    const currentPaymentVersion = Number(beforePayment.version ?? 1);
    if (expectedVersion !== null && Number(expectedVersion) !== currentPaymentVersion) {
      throw httpError(
        409,
        `Payment changed since you loaded it (current v${currentPaymentVersion}). Refresh and retry.`,
        'version-conflict'
      );
    }

    if (beforePayment.status === 'reversed' || beforePayment.status === 'voided') {
      throw httpError(
        409,
        `Cannot mark a ${beforePayment.status} payment as paid.`,
        'payment-not-active'
      );
    }
    if (beforePayment.status !== 'initiated') {
      throw httpError(409, `Payment is already "${beforePayment.status}".`, 'payment-already-paid');
    }

    const activeAllocs = [];
    allocsSnap.forEach((docSnap) => activeAllocs.push({ id: docSnap.id, ...docSnap.data() }));

    const claimIds = [...new Set(activeAllocs.map((a) => a.expenseId).filter(Boolean))];
    const [claimSnaps, allClaimAllocSnaps] = await Promise.all([
      Promise.all(claimIds.map((cid) => tx.get(db.doc(`${expensesCol}/${cid}`)))),
      Promise.all(
        claimIds.map((cid) =>
          tx.get(
            db
              .collection(allocationsCol)
              .where('expenseId', '==', cid)
              .where('status', '==', 'active')
          )
        )
      )
    ]);

    const otherPaymentIds = new Set();
    for (const snap of allClaimAllocSnaps) {
      snap.forEach((docSnap) => {
        const pid = docSnap.data()?.paymentId;
        if (pid && pid !== cleanPaymentId) otherPaymentIds.add(pid);
      });
    }
    const otherPaymentIdList = [...otherPaymentIds];
    const otherPaymentSnaps =
      otherPaymentIdList.length > 0
        ? await Promise.all(
            otherPaymentIdList.map((pid) => tx.get(db.doc(`${paymentsCol}/${pid}`)))
          )
        : [];
    const otherPaymentStatusById = new Map();
    for (let i = 0; i < otherPaymentIdList.length; i += 1) {
      if (otherPaymentSnaps[i].exists) {
        otherPaymentStatusById.set(
          otherPaymentIdList[i],
          otherPaymentSnaps[i].data()?.status || ''
        );
      }
    }

    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();
    const nextPaymentVersion = currentPaymentVersion + 1;

    const validatedPayment = validatePaymentRecord({
      ...beforePayment,
      status: 'allocated',
      version: nextPaymentVersion
    });

    const nextPaymentRecord = {
      ...beforePayment,
      ...validatedPayment,
      note: cleanNote
        ? `${beforePayment.note ? `${beforePayment.note} · ` : ''}${cleanNote}`.slice(0, 500)
        : beforePayment.note || '',
      disbursedByUid: actor.uid,
      disbursedByEmail: actorEmail,
      disbursedAt: serverNow,
      updatedAt: serverNow
    };
    tx.set(paymentRef, nextPaymentRecord);

    const updatedClaims = [];
    let notificationsQueued = 0;

    for (let i = 0; i < claimIds.length; i += 1) {
      const cSnap = claimSnaps[i];
      if (!cSnap.exists) continue;
      const beforeClaim = { id: cSnap.id, ...cSnap.data() };
      if (beforeClaim.status === 'reconciled') {
        updatedClaims.push(serializeClaim(beforeClaim));
        continue;
      }

      let hasRemainingInitiated = false;
      allClaimAllocSnaps[i].forEach((docSnap) => {
        const pid = docSnap.data()?.paymentId;
        if (pid && pid !== cleanPaymentId && otherPaymentStatusById.get(pid) === 'initiated') {
          hasRemainingInitiated = true;
        }
      });

      const paidAmountCents = Number(beforeClaim.paidAmountCents ?? 0);
      const totalAmountCents = Number(beforeClaim.totalAmountCents ?? 0);
      const nextClaimStatus = computeNextClaimPaymentStatus({
        totalAmountCents,
        nextPaidAmountCents: paidAmountCents,
        hasAnyInitiatedAllocation: hasRemainingInitiated,
        payableReady: true
      });

      if (nextClaimStatus !== beforeClaim.status) {
        const currentClaimVersion = Number(beforeClaim.version ?? 1);
        const nextClaimVersion = currentClaimVersion + 1;
        const validatedClaim = validateExpenseRecord({
          ...beforeClaim,
          status: nextClaimStatus,
          version: nextClaimVersion
        });
        const nextClaimRecord = {
          ...beforeClaim,
          ...validatedClaim,
          ...(nextClaimStatus === 'paid' ? { paidAt: serverNow } : {}),
          updatedAt: serverNow
        };
        tx.set(db.doc(`${expensesCol}/${beforeClaim.id}`), nextClaimRecord);
        updatedClaims.push(
          serializeClaim({
            ...nextClaimRecord,
            ...(nextClaimStatus === 'paid' ? { paidAt: nowIso } : {}),
            updatedAt: nowIso
          })
        );

        writeFinanceAuditInTx(
          tx,
          db,
          {
            entityType: 'expenses',
            entityId: beforeClaim.id,
            entityVersion: nextClaimVersion,
            action: nextClaimStatus === 'paid' ? 'claim.paid' : 'claim.partially_paid',
            actor,
            idempotencyKey: cleanIdemKey,
            note: `${beforePayment.paymentNumber || cleanPaymentId} (${beforePayment.paymentReference}) confirmed disbursed`,
            before: {
              status: beforeClaim.status,
              paidAmountCents,
              version: currentClaimVersion
            },
            after: {
              status: nextClaimStatus,
              paidAmountCents,
              paymentId: cleanPaymentId,
              paymentReference: beforePayment.paymentReference,
              version: nextClaimVersion
            },
            timestamp: serverNow
          },
          env
        );

        if (nextClaimStatus === 'paid' && beforeClaim.status !== 'paid') {
          const portfolioName =
            departmentMap.get(beforeClaim.portfolioId) || beforeClaim.portfolioId || '';
          enqueueClaimNotificationInTx(tx, db, {
            template: NOTIFICATION_TEMPLATES.CLAIM_PAID,
            claim: nextClaimRecord,
            recipientEmail: nextClaimRecord.claimantEmail,
            audience: 'claimant',
            portfolioName,
            note: `${beforePayment.paymentNumber || cleanPaymentId} · Ref: ${beforePayment.paymentReference}`,
            env
          });
          notificationsQueued += 1;
        }
      } else {
        updatedClaims.push(serializeClaim(beforeClaim));
      }
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'payments',
        entityId: cleanPaymentId,
        entityVersion: nextPaymentVersion,
        action: 'payment.marked_paid',
        actor,
        idempotencyKey: cleanIdemKey,
        note:
          cleanNote ||
          `${beforePayment.paymentNumber || cleanPaymentId} (${beforePayment.paymentReference}) marked as disbursed/paid`,
        before: {
          status: beforePayment.status,
          version: currentPaymentVersion
        },
        after: {
          status: 'allocated',
          disbursedByEmail: actorEmail,
          version: nextPaymentVersion
        },
        timestamp: serverNow
      },
      env
    );

    const response = {
      payment: serializePayment(
        { ...nextPaymentRecord, disbursedAt: nowIso, updatedAt: nowIso },
        activeAllocs
      ),
      claims: updatedClaims,
      notificationsQueued
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: 'payments:payment.mark_paid',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function reversePayment(
  db,
  {
    actor,
    paymentId,
    reversalReason,
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanInitiatePayments(actor);

  const cleanPaymentId = typeof paymentId === 'string' ? paymentId.trim() : '';
  if (!cleanPaymentId || cleanPaymentId.includes('/')) {
    throw httpError(400, 'Valid paymentId is required.', 'invalid-payment-id');
  }

  const cleanReason = typeof reversalReason === 'string' ? reversalReason.trim() : '';
  if (!cleanReason || cleanReason.length > 500) {
    throw httpError(
      400,
      'A non-empty reversalReason (1..500 characters) is required to reverse a payment.',
      'reversal-reason-required'
    );
  }
  assertNoPlaintextBankSecrets({ reversalReason: cleanReason }, 'paymentReversal');

  const activePolicy = await loadActiveApprovalPolicy(db, { env, autoSeed: true });
  const paymentsCol = expensesCollection('payments', env);
  const allocationsCol = expensesCollection('paymentAllocations', env);
  const expensesCol = expensesCollection('expenses', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const suppliersCol = expensesCollection('suppliers', env);
  const idemCol = expensesCollection('idempotency', env);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = 'payments:payment.reverse';
    payloadHash = hashIdempotencyPayload({
      paymentId: cleanPaymentId,
      reversalReason: cleanReason,
      expectedVersion
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  const paymentRef = db.doc(`${paymentsCol}/${cleanPaymentId}`);
  const actorEmail = normalizeEmail(actor.email);

  return db.runTransaction(async (tx) => {
    // Phase 1: Read payment, idempotency, and active allocations for this payment.
    const [idemSnap, paymentSnap, paymentAllocsSnap] = await Promise.all([
      idemRef ? tx.get(idemRef) : Promise.resolve(null),
      tx.get(paymentRef),
      tx.get(
        db
          .collection(allocationsCol)
          .where('paymentId', '==', cleanPaymentId)
          .where('status', '==', 'active')
      )
    ]);

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different reversal payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { ...prev.response, replayed: true };
    }

    if (!paymentSnap.exists) {
      throw httpError(404, 'Payment record not found.', 'not-found');
    }
    const beforePayment = { id: paymentSnap.id, ...paymentSnap.data() };
    const currentPaymentVersion = Number(beforePayment.version ?? 1);
    if (expectedVersion !== null && Number(expectedVersion) !== currentPaymentVersion) {
      throw httpError(
        409,
        `Payment changed since you loaded it (current v${currentPaymentVersion}). Refresh and retry.`,
        'version-conflict'
      );
    }

    if (beforePayment.status === 'reversed' || beforePayment.status === 'voided') {
      throw httpError(
        409,
        `Payment ${beforePayment.paymentNumber || cleanPaymentId} has already been ${beforePayment.status}.`,
        'payment-already-reversed'
      );
    }
    if (beforePayment.status === 'reconciled') {
      throw httpError(
        409,
        `Payment ${beforePayment.paymentNumber || cleanPaymentId} is already reconciled against a bank statement debit. Reverse the bank reconciliation link first.`,
        'payment-already-reconciled'
      );
    }

    const activeAllocs = [];
    paymentAllocsSnap.forEach((docSnap) =>
      activeAllocs.push({ id: docSnap.id, ...docSnap.data() })
    );

    const claimIds = [...new Set(activeAllocs.map((a) => a.expenseId).filter(Boolean))];
    const [claimSnaps, allClaimAllocSnaps] = await Promise.all([
      Promise.all(claimIds.map((cid) => tx.get(db.doc(`${expensesCol}/${cid}`)))),
      Promise.all(
        claimIds.map((cid) =>
          tx.get(
            db
              .collection(allocationsCol)
              .where('expenseId', '==', cid)
              .where('status', '==', 'active')
          )
        )
      )
    ]);

    // Phase 2: Read remaining active payments & payee/supplier docs for live gate re-evaluation.
    const otherPaymentIds = new Set();
    const supplierIds = new Set();
    const loadedClaims = [];

    for (let i = 0; i < claimIds.length; i += 1) {
      if (!claimSnaps[i].exists) continue;
      const c = { id: claimSnaps[i].id, ...claimSnaps[i].data() };
      loadedClaims.push({ index: i, claim: c });
      if (!c.payeeVaultId && c.settlementMode === 'direct_supplier_invoice' && c.supplierId) {
        supplierIds.add(c.supplierId);
      }
      allClaimAllocSnaps[i].forEach((docSnap) => {
        const pid = docSnap.data()?.paymentId;
        if (pid && pid !== cleanPaymentId) otherPaymentIds.add(pid);
      });
    }

    const supplierIdList = [...supplierIds];
    const supplierSnaps =
      supplierIdList.length > 0
        ? await Promise.all(supplierIdList.map((sid) => tx.get(db.doc(`${suppliersCol}/${sid}`))))
        : [];
    const supplierPayeeBySupplierId = new Map();
    for (let i = 0; i < supplierIdList.length; i += 1) {
      if (supplierSnaps[i].exists && supplierSnaps[i].data()?.payeeVaultId) {
        supplierPayeeBySupplierId.set(supplierIdList[i], supplierSnaps[i].data().payeeVaultId);
      }
    }

    const payeeIds = new Set();
    const claimPayeeMap = new Map();
    for (const { claim } of loadedClaims) {
      const pid = resolvePayeeIdFromClaim(claim, supplierPayeeBySupplierId);
      if (pid) {
        payeeIds.add(pid);
        claimPayeeMap.set(claim.id, pid);
      }
    }

    const payeeIdList = [...payeeIds];
    const otherPaymentIdList = [...otherPaymentIds];
    const [payeeSnaps, otherPaymentSnaps] = await Promise.all([
      payeeIdList.length > 0
        ? Promise.all(payeeIdList.map((pid) => tx.get(db.doc(`${payeeCol}/${pid}`))))
        : Promise.resolve([]),
      otherPaymentIdList.length > 0
        ? Promise.all(otherPaymentIdList.map((pid) => tx.get(db.doc(`${paymentsCol}/${pid}`))))
        : Promise.resolve([])
    ]);

    const payeeDocById = new Map();
    for (let i = 0; i < payeeIdList.length; i += 1) {
      if (payeeSnaps[i].exists) {
        payeeDocById.set(payeeIdList[i], { id: payeeSnaps[i].id, ...payeeSnaps[i].data() });
      }
    }
    const otherPaymentStatusById = new Map();
    for (let i = 0; i < otherPaymentIdList.length; i += 1) {
      if (otherPaymentSnaps[i].exists) {
        otherPaymentStatusById.set(
          otherPaymentIdList[i],
          otherPaymentSnaps[i].data()?.status || ''
        );
      }
    }

    // Phase 3: Verify reconciliation guard and compute deterministic reverted claim states.
    const preparedReversals = [];
    for (const { index, claim } of loadedClaims) {
      if (claim.status === 'reconciled') {
        throw httpError(
          409,
          `Claim ${claim.claimNumber || claim.id} is already bank-reconciled. Reverse the bank reconciliation link before reversing this payment.`,
          'payment-already-reconciled'
        );
      }

      let remainingPaidCents = 0;
      let hasRemainingInitiated = false;
      allClaimAllocSnaps[index].forEach((docSnap) => {
        const ad = docSnap.data() || {};
        if (ad.paymentId === cleanPaymentId) return;
        remainingPaidCents += Number(ad.amountCents || 0);
        if (otherPaymentStatusById.get(ad.paymentId) === 'initiated') {
          hasRemainingInitiated = true;
        }
      });

      const reconciledCents = Number(claim.reconciledAmountCents ?? 0);
      if (reconciledCents > remainingPaidCents) {
        throw httpError(
          409,
          `Claim ${claim.claimNumber || claim.id} has ${formatAudCents(reconciledCents)} reconciled against bank statements, exceeding remaining paid balance (${formatAudCents(remainingPaidCents)}).`,
          'payment-already-reconciled'
        );
      }

      const payeeId = claimPayeeMap.get(claim.id) || null;
      const payeeDoc = payeeId ? payeeDocById.get(payeeId) || null : null;
      const payeeStatus = payeeDoc?.verificationStatus || null;
      const isAcquittal = claim.settlementMode === 'already_paid_acquittal';
      const policyGate = evaluateClaimPolicyGate(
        {
          totalAmountCents: claim.totalAmountCents,
          settlementMode: claim.settlementMode,
          constitutionalGate: claim.constitutionalGate,
          payeeStatus
        },
        activePolicy
      );
      const payableReady =
        policyGate.payabilityGate.payableReady &&
        (isAcquittal || (Boolean(payeeDoc) && payeeStatus === 'verified'));

      const nextClaimStatus = computeNextClaimPaymentStatus({
        totalAmountCents: Number(claim.totalAmountCents ?? 0),
        nextPaidAmountCents: remainingPaidCents,
        hasAnyInitiatedAllocation: hasRemainingInitiated,
        payableReady
      });

      preparedReversals.push({
        beforeClaim: claim,
        nextPaidAmountCents: remainingPaidCents,
        nextClaimStatus
      });
    }

    // Phase 4: Non-destructive reversal writes (payment + allocations + claims + financeAudit).
    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();
    const nextPaymentVersion = currentPaymentVersion + 1;

    const validatedPayment = validatePaymentRecord({
      ...beforePayment,
      status: 'reversed',
      allocatedAmountCents: 0,
      reversalReason: cleanReason,
      version: nextPaymentVersion
    });

    const reversedPaymentRecord = {
      ...beforePayment,
      ...validatedPayment,
      reversedByUid: actor.uid,
      reversedByEmail: actorEmail,
      reversedAt: serverNow,
      updatedAt: serverNow
    };
    tx.set(paymentRef, reversedPaymentRecord);

    const reversedAllocations = [];
    for (const alloc of activeAllocs) {
      const nextAllocVersion = Number(alloc.version ?? 1) + 1;
      const validatedAlloc = validatePaymentAllocationRecord({
        ...alloc,
        status: 'reversed',
        reversalReason: cleanReason,
        version: nextAllocVersion
      });
      const nextAllocRecord = {
        ...alloc,
        ...validatedAlloc,
        reversedAt: serverNow,
        updatedAt: serverNow
      };
      tx.set(db.doc(`${allocationsCol}/${alloc.id}`), nextAllocRecord);
      reversedAllocations.push({
        ...nextAllocRecord,
        reversedAt: nowIso,
        updatedAt: nowIso
      });
    }

    const updatedClaims = [];
    for (const rev of preparedReversals) {
      const currentClaimVersion = Number(rev.beforeClaim.version ?? 1);
      const nextClaimVersion = currentClaimVersion + 1;
      const validatedClaim = validateExpenseRecord({
        ...rev.beforeClaim,
        status: rev.nextClaimStatus,
        paidAmountCents: rev.nextPaidAmountCents,
        version: nextClaimVersion
      });
      const nextClaimRecord = {
        ...rev.beforeClaim,
        ...validatedClaim,
        ...(rev.nextClaimStatus !== 'paid' && rev.nextClaimStatus !== 'reconciled'
          ? { paidAt: null }
          : {}),
        updatedAt: serverNow
      };
      tx.set(db.doc(`${expensesCol}/${rev.beforeClaim.id}`), nextClaimRecord);
      updatedClaims.push(serializeClaim({ ...nextClaimRecord, updatedAt: nowIso }));

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: rev.beforeClaim.id,
          entityVersion: nextClaimVersion,
          action: 'claim.payment_reversed',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `${beforePayment.paymentNumber || cleanPaymentId} reversed: ${cleanReason}`,
          before: {
            status: rev.beforeClaim.status,
            paidAmountCents: Number(rev.beforeClaim.paidAmountCents ?? 0),
            version: currentClaimVersion
          },
          after: {
            status: rev.nextClaimStatus,
            paidAmountCents: rev.nextPaidAmountCents,
            reversedPaymentId: cleanPaymentId,
            reversalReason: cleanReason,
            version: nextClaimVersion
          },
          timestamp: serverNow
        },
        env
      );
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'payments',
        entityId: cleanPaymentId,
        entityVersion: nextPaymentVersion,
        action: 'payment.reversed',
        actor,
        idempotencyKey: cleanIdemKey,
        note: cleanReason,
        before: {
          status: beforePayment.status,
          allocatedAmountCents: Number(beforePayment.allocatedAmountCents ?? 0),
          version: currentPaymentVersion
        },
        after: {
          status: 'reversed',
          allocatedAmountCents: 0,
          reversalReason: cleanReason,
          reversedByEmail: actorEmail,
          version: nextPaymentVersion
        },
        timestamp: serverNow
      },
      env
    );

    const response = {
      payment: serializePayment(
        { ...reversedPaymentRecord, reversedAt: nowIso, updatedAt: nowIso },
        reversedAllocations
      ),
      claims: updatedClaims
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: 'payments:payment.reverse',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

module.exports = {
  MAX_ALLOCATIONS_PER_PAYMENT,
  assertCanViewPaymentsWorkspace,
  assertCanInitiatePayments,
  formatPaymentNumber,
  serializePaymentAllocation,
  serializePayment,
  listPaymentsWorkspace,
  recordManualPayment,
  markPaymentPaid,
  reversePayment
};
