'use strict';

// Bank Reconciliation Part 2 — Deterministic Multi-Factor Auto-Matching, Suggested/Unmatched
// Queues, Atomic Confirm/Unlink, and Non-Expense Debit Exclusion (#185 / VS-12).
// - Enforces `bank.import_reconcile` (Treasurer only; hard 403 `super-admin-sod-blocked` for
//   Super Admin without Treasurer role, and 403 `missing-capability` for other roles) on all
//   confirm, unlink, exclude, and unexclude mutations.
// - Grants read-only oversight of the Reconciliation Queue, ranked suggestions, and active links
//   to Office Bearers (President, Secretary) and Auditor (`claims.read_all`).
// - Computes match suggestions live on read using deterministic integer scoring:
//     * Exact integer-cents amount: +55
//     * EFT reference / payment number / claim number / invoice ref token hit: +30
//     * Payee / supplier / claimant name token overlap: up to +15
//     * Sydney date proximity (<=3d: +15, <=7d: +10, <=14d: +5)
//   Capped at 100 (High >= 80, Medium 50..79, minimum suggestion threshold 50).

const { randomBytes } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { httpError } = require('./expensesAccess');
const { CURRENCY, assertAudCents, formatAudCents } = require('./expensesMoney');
const {
  SCHEMA_VERSION,
  extractSydneyCalendarDate,
  validateBankTransactionRecord,
  validateExpenseRecord,
  validatePaymentRecord,
  validateReconciliationAllocationRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { NOTIFICATION_TEMPLATES, enqueueClaimNotificationInTx } = require('./expensesNotifications');
const {
  assertCanViewBankRegister,
  assertCanManageBankImports,
  loadBankAccountsConfig
} = require('./expensesBankImports');

const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MATCH_SUGGESTION_MIN_SCORE = 50;
const MATCH_CONFIDENCE_HIGH_MIN = 80;
const MAX_SUGGESTIONS_PER_TX = 5;

const ELIGIBLE_DIRECT_CLAIM_STATUSES = new Set([
  'payable',
  'payment_initiated',
  'partially_paid',
  'paid'
]);

const EXCLUSION_CATEGORIES = Object.freeze([
  Object.freeze({
    id: 'bank_fee',
    label: 'Bank Fee / Account Charge',
    description: 'Monthly account fee, merchant fee, dishonour fee, or bank interest charge.'
  }),
  Object.freeze({
    id: 'internal_transfer',
    label: 'Internal Account Transfer',
    description: 'Transfer between MWA bank accounts (not an operational expense).'
  }),
  Object.freeze({
    id: 'tax_statutory',
    label: 'Tax / Statutory Remittance',
    description: 'ATO BAS/GST, insurance, or statutory debit tracked outside expense claims.'
  }),
  Object.freeze({
    id: 'non_expense_other',
    label: 'Non-Expense / Other Debit',
    description: 'Other non-expense bank debit excluded with Treasurer explanation.'
  })
]);

const EXCLUSION_CATEGORY_IDS = new Set(EXCLUSION_CATEGORIES.map((c) => c.id));

const PAYEE_STOP_WORDS = new Set([
  'pty',
  'ltd',
  'limited',
  'inc',
  'assoc',
  'association',
  'the',
  'and',
  'for',
  'from',
  'with',
  'mwa',
  'eft',
  'payment',
  'payments',
  'transfer',
  'netbank',
  'commbiz',
  'direct',
  'credit',
  'debit',
  'value',
  'date',
  'card',
  'australia',
  'aust',
  'aus',
  'nsw',
  'sydney',
  'austral',
  'bank',
  'account',
  'batch',
  'payee',
  'payees',
  'claim',
  'claims',
  'multi',
  'acquittal'
]);

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function toSydneyIsoDate(value) {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  try {
    const { year, month, day } = extractSydneyCalendarDate(value);
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  } catch {
    return null;
  }
}

function daysBetweenIsoDates(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / (24 * 60 * 60 * 1000));
}

function normalizeMatchText(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactMatchText(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function extractPayeeTokens(rawParts = []) {
  const tokens = new Set();
  for (const part of rawParts) {
    if (!part) continue;
    const raw = String(part).trim();
    if (!raw) continue;
    // If email, use local part only (domain isn't helpful for bank narratives)
    const cleaned = raw.includes('@') ? raw.split('@')[0] : raw;
    const words = normalizeMatchText(cleaned).split(' ');
    for (const w of words) {
      if (w.length < 3) continue;
      if (/^\d+$/.test(w)) continue;
      if (PAYEE_STOP_WORDS.has(w)) continue;
      tokens.add(w);
    }
  }
  return [...tokens];
}

function collectReferenceTokens(candidate) {
  const refs = [];
  const push = (val) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    const compact = compactMatchText(clean);
    if (compact.length >= 4) {
      refs.push({ raw: clean, compact, norm: normalizeMatchText(clean) });
    }
  };

  if (candidate.paymentReference) push(candidate.paymentReference);
  if (candidate.paymentNumber) push(candidate.paymentNumber);
  if (Array.isArray(candidate.claimNumbers)) {
    for (const cn of candidate.claimNumbers) push(cn);
  }
  if (candidate.claimNumber) push(candidate.claimNumber);
  if (candidate.invoiceNumber) push(candidate.invoiceNumber);

  // Deduplicate by compact form
  const seen = new Set();
  return refs.filter((r) => {
    if (seen.has(r.compact)) return false;
    seen.add(r.compact);
    return true;
  });
}

function scoreCandidateForBankTx(bankTx, candidate) {
  const txAbsCents = Math.abs(Number(bankTx.amountCents || 0));
  const txRemainingCents = Math.max(0, txAbsCents - Number(bankTx.allocatedAmountCents || 0));
  const candidateCents = Number(candidate.amountCents || 0);
  if (txRemainingCents <= 0 || candidateCents <= 0) {
    return { score: 0, confidence: 'low', exactAmount: false, dayDiff: null, factors: [] };
  }

  let points = 0;
  const factors = [];

  // Factor 1: Exact integer-cents amount (+55)
  const exactAmount = txRemainingCents === candidateCents;
  if (exactAmount) {
    points += 55;
    factors.push({
      key: 'exact_amount',
      label: 'Exact amount',
      points: 55
    });
  }

  // Factor 2: EFT reference / payment number / claim number / invoice ref hit (+30)
  const narrativeNorm = normalizeMatchText(bankTx.narrative);
  const narrativeCompact = compactMatchText(bankTx.narrative);
  const refTokens = collectReferenceTokens(candidate);
  let matchedRef = null;
  for (const ref of refTokens) {
    if (
      (ref.compact.length >= 5 && narrativeCompact.includes(ref.compact)) ||
      (ref.norm.length >= 4 && ` ${narrativeNorm} `.includes(` ${ref.norm} `))
    ) {
      matchedRef = ref.raw;
      break;
    }
  }
  if (matchedRef) {
    points += 30;
    factors.push({
      key: 'reference_match',
      label: `Ref match (${matchedRef.slice(0, 24)})`,
      points: 30,
      matchedToken: matchedRef
    });
  }

  // Factor 3: Payee / supplier / claimant name token overlap (up to +15)
  const payeeTokens = extractPayeeTokens(candidate.payeeNameParts || []);
  if (payeeTokens.length > 0 && narrativeNorm) {
    const narrativeWordSet = new Set(narrativeNorm.split(' '));
    const matchedTokens = payeeTokens.filter(
      (tok) => narrativeWordSet.has(tok) || (tok.length >= 5 && narrativeCompact.includes(tok))
    );
    if (matchedTokens.length >= 2 || (matchedTokens.length === 1 && payeeTokens.length === 1)) {
      points += 15;
      factors.push({
        key: 'payee_match',
        label: `Payee match (${matchedTokens.slice(0, 2).join(' ')})`,
        points: 15,
        matchedTokens: matchedTokens.slice(0, 3)
      });
    } else if (matchedTokens.length === 1) {
      points += 8;
      factors.push({
        key: 'payee_partial',
        label: `Payee token (${matchedTokens[0]})`,
        points: 8,
        matchedTokens: matchedTokens.slice(0, 1)
      });
    }
  }

  // Factor 4: Sydney date proximity (<=3d: +15, <=7d: +10, <=14d: +5)
  const dayDiff = daysBetweenIsoDates(bankTx.transactionDate, candidate.referenceDate);
  if (dayDiff !== null) {
    const absDays = Math.abs(dayDiff);
    if (absDays <= 3) {
      points += 15;
      factors.push({
        key: 'date_proximity',
        label: absDays === 0 ? 'Same day' : `Date ${dayDiff > 0 ? '+' : ''}${dayDiff}d`,
        points: 15,
        dayDiff
      });
    } else if (absDays <= 7) {
      points += 10;
      factors.push({
        key: 'date_proximity',
        label: `Date ${dayDiff > 0 ? '+' : ''}${dayDiff}d`,
        points: 10,
        dayDiff
      });
    } else if (absDays <= 14) {
      points += 5;
      factors.push({
        key: 'date_proximity',
        label: `Date ${dayDiff > 0 ? '+' : ''}${dayDiff}d`,
        points: 5,
        dayDiff
      });
    }
  }

  const score = Math.min(100, points);
  const confidence =
    score >= MATCH_CONFIDENCE_HIGH_MIN
      ? 'high'
      : score >= MATCH_SUGGESTION_MIN_SCORE
        ? 'medium'
        : 'low';

  return { score, confidence, exactAmount, dayDiff, factors };
}

function serializeReconciliationAllocation(docData = {}) {
  return {
    id: docData.id || '',
    bankTransactionId: docData.bankTransactionId || '',
    expenseId: docData.expenseId || '',
    claimNumber: docData.claimNumber || '',
    paymentId: docData.paymentId || null,
    paymentNumber: docData.paymentNumber || null,
    paymentReference: docData.paymentReference || null,
    payeeDisplayLabel: docData.payeeDisplayLabel || '',
    status: docData.status || 'active',
    currency: docData.currency || CURRENCY,
    amountCents: Number(docData.amountCents ?? 0),
    matchedByUid: docData.matchedByUid || '',
    matchedByEmail: docData.matchedByEmail || '',
    reversalReason: docData.reversalReason || null,
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt),
    reversedAt: serializeTimestamp(docData.reversedAt)
  };
}

function serializeQueueBankTransaction(docData = {}, accountLabelMap = new Map()) {
  const signedAmount = Number(docData.amountCents ?? 0);
  const absAmount = Math.abs(signedAmount);
  const allocatedAmountCents = Number(docData.allocatedAmountCents ?? 0);
  const rawAdjustments = Array.isArray(docData.splitAdjustments) ? docData.splitAdjustments : [];
  const splitAdjustments = rawAdjustments.map((adj) => ({
    id: adj.id || '',
    category: adj.category || 'non_expense_other',
    amountCents: Number(adj.amountCents ?? 0),
    reason: adj.reason || '',
    status: adj.status || 'active',
    createdByUid: adj.createdByUid || '',
    createdByEmail: adj.createdByEmail || '',
    createdAt: serializeTimestamp(adj.createdAt),
    reversalReason: adj.reversalReason || null,
    reversedByEmail: adj.reversedByEmail || null,
    reversedAt: serializeTimestamp(adj.reversedAt)
  }));
  const activeSplitAdjustments = splitAdjustments.filter((a) => a.status === 'active');
  return {
    id: docData.id || '',
    bankImportId: docData.bankImportId || '',
    bankAccountId: docData.bankAccountId || '',
    bankAccountLabel:
      docData.bankAccountLabel ||
      accountLabelMap.get(docData.bankAccountId) ||
      docData.bankAccountId ||
      '',
    transactionDate: docData.transactionDate || '',
    statementSequence: Number(docData.statementSequence ?? 0),
    direction: docData.direction || 'debit',
    currency: docData.currency || CURRENCY,
    amountCents: signedAmount,
    absAmountCents: absAmount,
    allocatedAmountCents,
    remainingAmountCents: Math.max(0, absAmount - allocatedAmountCents),
    runningBalanceCents:
      docData.runningBalanceCents == null ? null : Number(docData.runningBalanceCents),
    narrative: docData.narrative || '',
    reconciliationStatus: docData.reconciliationStatus || 'unmatched',
    matchedTargetType: docData.matchedTargetType || null,
    matchedPaymentId: docData.matchedPaymentId || null,
    matchedExpenseId: docData.matchedExpenseId || null,
    splitAdjustments,
    activeSplitAdjustments,
    reconciledByEmail: docData.reconciledByEmail || null,
    reconciledAt: serializeTimestamp(docData.reconciledAt),
    exclusionCategory: docData.exclusionCategory || null,
    exclusionReason: docData.exclusionReason || null,
    excludedByEmail: docData.excludedByEmail || null,
    excludedAt: serializeTimestamp(docData.excludedAt),
    financialYear: docData.financialYear || '',
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

function buildPaymentCandidate(paymentDoc, activePayAllocs = [], claimById = new Map()) {
  const claimSummaries = activePayAllocs.map((a) => {
    const c = claimById.get(a.expenseId);
    return {
      expenseId: a.expenseId,
      claimNumber: a.claimNumber || c?.claimNumber || a.expenseId,
      amountCents: Number(a.amountCents ?? 0),
      settlementMode: a.settlementMode || c?.settlementMode || 'personal_reimbursement',
      payeeDisplayLabel:
        a.payeeDisplayLabel || c?.supplierName || c?.claimantDisplayName || c?.claimantEmail || '',
      description: c?.description || ''
    };
  });

  const payeeNameParts = [paymentDoc.payeeDisplayLabel];
  for (const s of claimSummaries) {
    if (s.payeeDisplayLabel) payeeNameParts.push(s.payeeDisplayLabel);
  }

  return {
    targetType: 'payment',
    targetId: paymentDoc.id,
    version: Number(paymentDoc.version ?? 1),
    status: paymentDoc.status || 'initiated',
    paymentNumber: paymentDoc.paymentNumber || paymentDoc.id,
    paymentReference: paymentDoc.paymentReference || '',
    paymentDate: paymentDoc.paymentDate || '',
    referenceDate: toSydneyIsoDate(paymentDoc.paymentDate),
    amountCents: Number(paymentDoc.totalAmountCents ?? 0),
    payeeDisplayLabel: paymentDoc.payeeDisplayLabel || 'Payee',
    settlementKind: paymentDoc.settlementKind || 'eft_payout',
    claimCount: claimSummaries.length || Number(paymentDoc.claimCount ?? 0),
    claimIds: Array.isArray(paymentDoc.claimIds)
      ? paymentDoc.claimIds
      : claimSummaries.map((s) => s.expenseId),
    claimNumbers: Array.isArray(paymentDoc.claimNumbers)
      ? paymentDoc.claimNumbers
      : claimSummaries.map((s) => s.claimNumber),
    claimSummaries,
    payeeNameParts
  };
}

function buildClaimCandidate(claimDoc) {
  const totalAmountCents = Number(claimDoc.totalAmountCents ?? 0);
  const reconciledAmountCents = Number(claimDoc.reconciledAmountCents ?? 0);
  const remainingCents = Math.max(0, totalAmountCents - reconciledAmountCents);
  const payeeLabel =
    claimDoc.settlementMode === 'direct_supplier_invoice'
      ? claimDoc.supplierName ||
        claimDoc.claimantDisplayName ||
        claimDoc.claimantEmail ||
        'Supplier'
      : claimDoc.claimantDisplayName || claimDoc.claimantEmail || 'Claimant';

  const referenceDate =
    toSydneyIsoDate(claimDoc.paidAt) || toSydneyIsoDate(claimDoc.incurredDate) || null;

  return {
    targetType: 'claim',
    targetId: claimDoc.id,
    version: Number(claimDoc.version ?? 1),
    status: claimDoc.status || 'payable',
    claimNumber: claimDoc.claimNumber || claimDoc.id,
    claimNumbers: [claimDoc.claimNumber || claimDoc.id],
    claimIds: [claimDoc.id],
    invoiceNumber: claimDoc.invoiceNumber || null,
    settlementMode: claimDoc.settlementMode || 'personal_reimbursement',
    incurredDate: claimDoc.incurredDate || '',
    referenceDate,
    amountCents: remainingCents,
    totalAmountCents,
    paidAmountCents: Number(claimDoc.paidAmountCents ?? 0),
    reconciledAmountCents,
    payeeDisplayLabel: payeeLabel,
    description: claimDoc.description || '',
    portfolioId: claimDoc.portfolioId || '',
    payeeNameParts: [claimDoc.supplierName, claimDoc.claimantDisplayName, claimDoc.claimantEmail]
  };
}

function stripInternalCandidateFields(candidate) {
  const { payeeNameParts: _omit, ...publicCandidate } = candidate;
  return publicCandidate;
}

async function listReconciliationQueue(
  db,
  principal,
  { bankAccountId = null, financialYear = null, search = null, limit = 200, env = process.env } = {}
) {
  assertCanViewBankRegister(principal);

  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const canManage =
    roles.includes('treasurer') &&
    canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE).allowed;

  const cleanAccount = typeof bankAccountId === 'string' ? bankAccountId.trim() : '';
  const cleanFy = typeof financialYear === 'string' ? financialYear.trim() : '';
  const cleanSearch = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);

  const [config, impSnap, txSnap, paySnap, payAllocSnap, expSnap, reconAllocSnap] =
    await Promise.all([
      loadBankAccountsConfig(db, { env }),
      db.collection(expensesCollection('bankImports', env)).get(),
      db.collection(expensesCollection('bankTransactions', env)).get(),
      db.collection(expensesCollection('payments', env)).get(),
      db.collection(expensesCollection('paymentAllocations', env)).get(),
      db.collection(expensesCollection('expenses', env)).get(),
      db.collection(expensesCollection('reconciliationAllocations', env)).get()
    ]);

  const accountLabelMap = new Map(config.accounts.map((a) => [a.id, a.label]));
  const importStatusById = new Map();
  impSnap.forEach((docSnap) => {
    const status = docSnap.data()?.status;
    if (status) importStatusById.set(docSnap.id, status);
  });

  const claimById = new Map();
  expSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    claimById.set(docSnap.id, { id: docSnap.id, ...d });
  });

  const activePayAllocsByPaymentId = new Map();
  const claimIdsCoveredByOpenPayment = new Set();
  const paymentById = new Map();
  paySnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    paymentById.set(docSnap.id, { id: docSnap.id, ...d });
  });

  payAllocSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if ((d.status || 'active') !== 'active') return;
    const pid = d.paymentId;
    if (!pid) return;
    if (!activePayAllocsByPaymentId.has(pid)) activePayAllocsByPaymentId.set(pid, []);
    activePayAllocsByPaymentId.get(pid).push({ id: docSnap.id, ...d });
    const parentPay = paymentById.get(pid);
    if (parentPay && (parentPay.status === 'initiated' || parentPay.status === 'allocated')) {
      if (d.expenseId) claimIdsCoveredByOpenPayment.add(d.expenseId);
    }
  });

  const activeReconAllocsByTxId = new Map();
  reconAllocSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if ((d.status || 'active') !== 'active') return;
    const txId = d.bankTransactionId;
    if (!txId) return;
    if (!activeReconAllocsByTxId.has(txId)) activeReconAllocsByTxId.set(txId, []);
    activeReconAllocsByTxId
      .get(txId)
      .push(serializeReconciliationAllocation({ id: docSnap.id, ...d }));
  });

  // Build candidate pools for auto-matching + manual picker
  const paymentCandidates = [];
  for (const payDoc of paymentById.values()) {
    if (payDoc.status !== 'initiated' && payDoc.status !== 'allocated') continue;
    const activeAllocs = activePayAllocsByPaymentId.get(payDoc.id) || [];
    if (activeAllocs.length === 0) continue;
    paymentCandidates.push(buildPaymentCandidate(payDoc, activeAllocs, claimById));
  }
  paymentCandidates.sort(
    (a, b) =>
      String(b.paymentDate).localeCompare(String(a.paymentDate)) ||
      String(b.paymentNumber).localeCompare(String(a.paymentNumber))
  );

  const claimCandidates = [];
  const allocatableClaims = [];
  for (const claimDoc of claimById.values()) {
    if (!ELIGIBLE_DIRECT_CLAIM_STATUSES.has(claimDoc.status)) continue;
    const total = Number(claimDoc.totalAmountCents ?? 0);
    const reconciled = Number(claimDoc.reconciledAmountCents ?? 0);
    if (total <= 0 || reconciled >= total) continue;
    const built = buildClaimCandidate(claimDoc);
    allocatableClaims.push(built);
    if (!claimIdsCoveredByOpenPayment.has(claimDoc.id)) {
      claimCandidates.push(built);
    }
  }
  const sortClaimsNewest = (a, b) =>
    String(b.referenceDate || b.incurredDate || '').localeCompare(
      String(a.referenceDate || a.incurredDate || '')
    ) || String(b.claimNumber).localeCompare(String(a.claimNumber));
  claimCandidates.sort(sortClaimsNewest);
  allocatableClaims.sort(sortClaimsNewest);

  const allCandidates = [...paymentCandidates, ...claimCandidates];

  // Filter active debit bank transactions
  const activeDebits = [];
  txSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (d.direction !== 'debit') return;
    if (d.reconciliationStatus === 'reversed') return;
    if (d.bankImportId && (importStatusById.get(d.bankImportId) ?? 'missing') !== 'completed') {
      return;
    }
    const serialized = serializeQueueBankTransaction({ id: docSnap.id, ...d }, accountLabelMap);
    if (cleanAccount && serialized.bankAccountId !== cleanAccount) return;
    if (cleanFy && serialized.financialYear !== cleanFy) return;
    activeDebits.push(serialized);
  });

  activeDebits.sort(
    (a, b) =>
      String(b.transactionDate).localeCompare(String(a.transactionDate)) ||
      Number(b.statementSequence) - Number(a.statementSequence)
  );

  const suggested = [];
  const unmatched = [];
  const partiallyMatched = [];
  const reconciled = [];
  const excluded = [];

  const counts = {
    totalDebits: activeDebits.length,
    suggested: 0,
    suggestedCents: 0,
    unmatched: 0,
    unmatchedCents: 0,
    partially_matched: 0,
    partially_matchedCents: 0,
    partially_matchedRemainingCents: 0,
    reconciled: 0,
    reconciledCents: 0,
    excluded: 0,
    excludedCents: 0
  };

  for (const tx of activeDebits) {
    const allocs = activeReconAllocsByTxId.get(tx.id) || [];
    let queueBucket = 'unmatched';
    let suggestions = [];

    if (tx.reconciliationStatus === 'partially_matched') {
      queueBucket = 'partially_matched';
    } else if (tx.reconciliationStatus === 'reconciled') {
      queueBucket = 'reconciled';
    } else if (tx.reconciliationStatus === 'excluded') {
      queueBucket = 'excluded';
    } else {
      const scored = [];
      for (const cand of allCandidates) {
        const res = scoreCandidateForBankTx(tx, cand);
        if (res.score >= MATCH_SUGGESTION_MIN_SCORE) {
          scored.push({
            ...stripInternalCandidateFields(cand),
            score: res.score,
            confidence: res.confidence,
            exactAmount: res.exactAmount,
            dayDiff: res.dayDiff,
            factors: res.factors
          });
        }
      }
      scored.sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.exactAmount) - Number(a.exactAmount) ||
          Math.abs(a.dayDiff ?? 999) - Math.abs(b.dayDiff ?? 999) ||
          (a.targetType === 'payment' ? 0 : 1) - (b.targetType === 'payment' ? 0 : 1) ||
          String(a.targetId).localeCompare(String(b.targetId))
      );
      suggestions = scored.slice(0, MAX_SUGGESTIONS_PER_TX);
      queueBucket = suggestions.length > 0 ? 'suggested' : 'unmatched';
    }

    // Track unfiltered bucket counts (for selected account/FY) before search filtering
    counts[queueBucket] += 1;
    counts[`${queueBucket}Cents`] += tx.absAmountCents;
    if (queueBucket === 'partially_matched') {
      counts.partially_matchedRemainingCents += tx.remainingAmountCents;
    }

    if (cleanSearch) {
      const refHay = [
        tx.narrative,
        tx.transactionDate,
        tx.bankAccountLabel,
        tx.exclusionReason || '',
        ...(tx.activeSplitAdjustments || []).map((a) => `${a.category} ${a.reason}`),
        ...suggestions.flatMap((s) => [
          s.paymentNumber || '',
          s.paymentReference || '',
          s.payeeDisplayLabel || '',
          ...(s.claimNumbers || [])
        ]),
        ...allocs.flatMap((a) => [
          a.paymentNumber || '',
          a.paymentReference || '',
          a.claimNumber || '',
          a.payeeDisplayLabel || ''
        ])
      ]
        .join(' ')
        .toLowerCase();
      if (!refHay.includes(cleanSearch)) continue;
    }

    const enriched = {
      ...tx,
      queueBucket,
      suggestions,
      allocations: allocs
    };

    if (queueBucket === 'suggested') suggested.push(enriched);
    else if (queueBucket === 'unmatched') unmatched.push(enriched);
    else if (queueBucket === 'partially_matched') partiallyMatched.push(enriched);
    else if (queueBucket === 'reconciled') reconciled.push(enriched);
    else if (queueBucket === 'excluded') excluded.push(enriched);
  }

  return {
    canManage,
    accounts: config.accounts,
    exclusionCategories: EXCLUSION_CATEGORIES,
    counts,
    queues: {
      suggested: suggested.slice(0, safeLimit),
      unmatched: unmatched.slice(0, safeLimit),
      partially_matched: partiallyMatched.slice(0, safeLimit),
      reconciled: reconciled.slice(0, safeLimit),
      excluded: excluded.slice(0, safeLimit)
    },
    manualCandidates: {
      payments: paymentCandidates.map(stripInternalCandidateFields),
      claims: claimCandidates.map(stripInternalCandidateFields),
      allocatableClaims: allocatableClaims.map(stripInternalCandidateFields)
    }
  };
}

function validateReasonInput(rawReason, fieldLabel = 'Reason') {
  const clean = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (clean.length < 3 || clean.length > 500) {
    throw httpError(
      400,
      `${fieldLabel} must be between 3 and 500 characters.`,
      'invalid-reconciliation-reason'
    );
  }
  return clean;
}

async function confirmBankReconciliation(
  db,
  {
    actor,
    bankTransactionId,
    targetType,
    targetId,
    expectedBankTxVersion = null,
    expectedTargetVersion = null,
    note = '',
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const cleanTxId = typeof bankTransactionId === 'string' ? bankTransactionId.trim() : '';
  const cleanTargetType = typeof targetType === 'string' ? targetType.trim().toLowerCase() : '';
  const cleanTargetId = typeof targetId === 'string' ? targetId.trim() : '';
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  if (!cleanTxId || !/^[a-zA-Z0-9._:-]+$/.test(cleanTxId)) {
    throw httpError(400, 'bankTransactionId is required.', 'invalid-bank-transaction-id');
  }
  if (cleanTargetType !== 'payment' && cleanTargetType !== 'claim') {
    throw httpError(400, 'targetType must be "payment" or "claim".', 'invalid-target-type');
  }
  if (!cleanTargetId || !/^[a-zA-Z0-9._:-]+$/.test(cleanTargetId)) {
    throw httpError(400, 'targetId is required.', 'invalid-target-id');
  }

  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = hashIdempotencyPayload({
    op: 'confirm_reconciliation',
    bankTransactionId: cleanTxId,
    targetType: cleanTargetType,
    targetId: cleanTargetId,
    note: cleanNote
  });

  const actorEmail = normalizeEmail(actor.email);
  const bankTxCol = expensesCollection('bankTransactions', env);
  const bankImportsCol = expensesCollection('bankImports', env);
  const paymentsCol = expensesCollection('payments', env);
  const payAllocsCol = expensesCollection('paymentAllocations', env);
  const expensesCol = expensesCollection('expenses', env);
  const reconAllocsCol = expensesCollection('reconciliationAllocations', env);
  const idemCol = expensesCollection('idempotency', env);

  return db.runTransaction(async (tx) => {
    let idemRef = null;
    if (cleanIdemKey) {
      idemRef = db.doc(
        `${idemCol}/${buildIdempotencyDocId({ scope: `recon_confirm_${cleanTxId}`, actorUid: actor.uid, idempotencyKey: cleanIdemKey })}`
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key already used with different reconciliation match parameters.',
            'idempotency-conflict'
          );
        }
        return {
          ...(prev.responseSnapshot || {}),
          idempotentReplay: true
        };
      }
    }

    const bankTxRef = db.doc(`${bankTxCol}/${cleanTxId}`);
    const bankTxSnap = await tx.get(bankTxRef);
    if (!bankTxSnap.exists) {
      throw httpError(404, 'Bank transaction not found.', 'not-found');
    }
    const beforeTx = { id: bankTxSnap.id, ...bankTxSnap.data() };
    if (beforeTx.direction !== 'debit') {
      throw httpError(
        400,
        'Only outgoing debit bank transactions can be reconciled to expense claims.',
        'non-debit-transaction'
      );
    }
    if (
      beforeTx.reconciliationStatus !== 'unmatched' ||
      Number(beforeTx.allocatedAmountCents ?? 0) > 0
    ) {
      throw httpError(
        409,
        `Bank transaction is currently "${beforeTx.reconciliationStatus}" and cannot be confirmed as a fresh match.`,
        'bank-transaction-not-unmatched'
      );
    }
    const currentTxVersion = Number(beforeTx.version ?? 1);
    if (expectedBankTxVersion !== null && expectedBankTxVersion !== currentTxVersion) {
      throw httpError(
        409,
        'Bank transaction changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    if (beforeTx.bankImportId) {
      const parentImportSnap = await tx.get(db.doc(`${bankImportsCol}/${beforeTx.bankImportId}`));
      if (!parentImportSnap.exists || parentImportSnap.data()?.status !== 'completed') {
        throw httpError(
          409,
          'Bank transaction belongs to an incomplete or voided statement import.',
          'invalid-parent-import'
        );
      }
    }

    const txAbsCents = Math.abs(Number(beforeTx.amountCents));
    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();

    if (cleanTargetType === 'payment') {
      const paymentRef = db.doc(`${paymentsCol}/${cleanTargetId}`);
      const paymentSnap = await tx.get(paymentRef);
      if (!paymentSnap.exists) {
        throw httpError(404, 'Payment record not found.', 'not-found');
      }
      const beforePay = { id: paymentSnap.id, ...paymentSnap.data() };
      if (beforePay.status !== 'initiated' && beforePay.status !== 'allocated') {
        throw httpError(
          409,
          `Payment ${beforePay.paymentNumber || beforePay.id} is "${beforePay.status}" and cannot be reconciled.`,
          'payment-not-reconcilable'
        );
      }
      const currentPayVersion = Number(beforePay.version ?? 1);
      if (expectedTargetVersion !== null && expectedTargetVersion !== currentPayVersion) {
        throw httpError(
          409,
          'Payment record changed since you loaded it. Refresh and retry.',
          'version-conflict'
        );
      }
      if (Number(beforePay.totalAmountCents) !== txAbsCents) {
        throw httpError(
          400,
          `Exact amount mismatch: bank debit is ${formatAudCents(txAbsCents)} while payment ${beforePay.paymentNumber || beforePay.id} is ${formatAudCents(beforePay.totalAmountCents)}. Split/partial reconciliation is handled in VS-13.`,
          'amount-mismatch'
        );
      }

      const payAllocSnap = await tx.get(
        db.collection(payAllocsCol).where('paymentId', '==', beforePay.id)
      );
      const activePayAllocs = [];
      payAllocSnap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        if ((d.status || 'active') === 'active') {
          activePayAllocs.push({ id: docSnap.id, ...d });
        }
      });
      if (activePayAllocs.length === 0) {
        throw httpError(
          409,
          'Payment has no active claim allocations to reconcile.',
          'empty-payment-allocations'
        );
      }

      let allocSum = 0;
      for (const a of activePayAllocs) allocSum += Number(a.amountCents ?? 0);
      if (allocSum !== txAbsCents) {
        throw httpError(
          400,
          'Payment allocation total does not equal the bank debit amount.',
          'amount-mismatch'
        );
      }

      // Read all linked claims before any writes
      const claimUpdates = [];
      for (const a of activePayAllocs) {
        const claimRef = db.doc(`${expensesCol}/${a.expenseId}`);
        const claimSnap = await tx.get(claimRef);
        if (!claimSnap.exists) {
          throw httpError(404, `Linked expense claim ${a.expenseId} was not found.`, 'not-found');
        }
        const beforeClaim = { id: claimSnap.id, ...claimSnap.data() };
        const currentReconciled = Number(beforeClaim.reconciledAmountCents ?? 0);
        const nextReconciled = currentReconciled + Number(a.amountCents);
        if (nextReconciled > Number(beforeClaim.totalAmountCents)) {
          throw httpError(
            400,
            `Reconciling ${formatAudCents(a.amountCents)} would exceed total amount on claim ${beforeClaim.claimNumber || beforeClaim.id}.`,
            'reconciliation-over-allocation'
          );
        }
        const nextStatus =
          nextReconciled === Number(beforeClaim.totalAmountCents)
            ? 'reconciled'
            : beforeClaim.status;
        claimUpdates.push({
          alloc: a,
          claimRef,
          beforeClaim,
          currentReconciled,
          nextReconciled,
          nextStatus
        });
      }

      // All reads done — perform atomic writes
      const nextTxVersion = currentTxVersion + 1;
      const validatedTx = validateBankTransactionRecord({
        ...beforeTx,
        allocatedAmountCents: txAbsCents,
        reconciliationStatus: 'reconciled',
        version: nextTxVersion
      });
      const nextTxRecord = {
        ...beforeTx,
        ...validatedTx,
        matchedTargetType: 'payment',
        matchedPaymentId: beforePay.id,
        matchedExpenseId: null,
        reconciledByUid: actor.uid,
        reconciledByEmail: actorEmail,
        reconciledAt: serverNow,
        updatedAt: serverNow
      };
      tx.set(bankTxRef, nextTxRecord);

      const nextPayVersion = currentPayVersion + 1;
      const validatedPay = validatePaymentRecord({
        ...beforePay,
        status: 'reconciled',
        version: nextPayVersion
      });
      const nextPayRecord = {
        ...beforePay,
        ...validatedPay,
        priorStatusBeforeReconciled: beforePay.status,
        reconciledBankTransactionId: beforeTx.id,
        reconciledByUid: actor.uid,
        reconciledByEmail: actorEmail,
        reconciledAt: serverNow,
        ...(beforePay.status === 'initiated'
          ? {
              disbursedByUid: beforePay.disbursedByUid || actor.uid,
              disbursedByEmail: beforePay.disbursedByEmail || actorEmail,
              disbursedAt: beforePay.disbursedAt || serverNow
            }
          : {}),
        updatedAt: serverNow
      };
      tx.set(paymentRef, nextPayRecord);

      const writtenAllocs = [];
      let notificationsQueued = 0;

      for (let i = 0; i < claimUpdates.length; i += 1) {
        const item = claimUpdates[i];
        const reconAllocId = `rec_${randomBytes(8).toString('hex')}`;
        const validatedRecon = validateReconciliationAllocationRecord({
          schemaVersion: SCHEMA_VERSION,
          id: reconAllocId,
          bankTransactionId: beforeTx.id,
          expenseId: item.beforeClaim.id,
          paymentId: beforePay.id,
          status: 'active',
          currency: CURRENCY,
          amountCents: Number(item.alloc.amountCents),
          matchedByUid: actor.uid,
          matchedByEmail: actorEmail,
          reversalReason: null,
          version: 1
        });
        const reconRecord = {
          ...validatedRecon,
          paymentNumber: beforePay.paymentNumber || beforePay.id,
          paymentReference: beforePay.paymentReference || '',
          claimNumber: item.beforeClaim.claimNumber || item.beforeClaim.id,
          payeeDisplayLabel: item.alloc.payeeDisplayLabel || beforePay.payeeDisplayLabel || '',
          priorPaymentStatus: beforePay.status,
          priorClaimStatus: item.beforeClaim.status,
          priorClaimPaidAmountCents: Number(item.beforeClaim.paidAmountCents ?? 0),
          priorClaimReconciledAmountCents: item.currentReconciled,
          note: cleanNote,
          createdAt: serverNow,
          updatedAt: serverNow,
          reversedAt: null
        };
        tx.set(db.doc(`${reconAllocsCol}/${reconAllocId}`), reconRecord);
        writtenAllocs.push(
          serializeReconciliationAllocation({
            ...reconRecord,
            createdAt: nowIso,
            updatedAt: nowIso
          })
        );

        const nextClaimVersion = Number(item.beforeClaim.version ?? 1) + 1;
        const wasPrePaid =
          item.beforeClaim.status !== 'paid' && item.beforeClaim.status !== 'reconciled';
        const validatedClaim = validateExpenseRecord({
          ...item.beforeClaim,
          status: item.nextStatus,
          reconciledAmountCents: item.nextReconciled,
          version: nextClaimVersion
        });
        const nextClaimRecord = {
          ...item.beforeClaim,
          ...validatedClaim,
          ...(wasPrePaid && item.nextStatus === 'reconciled' && !item.beforeClaim.paidAt
            ? { paidAt: serverNow }
            : {}),
          ...(item.nextStatus === 'reconciled' ? { reconciledAt: serverNow } : {}),
          updatedAt: serverNow
        };
        tx.set(item.claimRef, nextClaimRecord);

        writeFinanceAuditInTx(
          tx,
          db,
          {
            entityType: 'expenses',
            entityId: item.beforeClaim.id,
            entityVersion: nextClaimVersion,
            action: 'claim.reconciled',
            actor,
            idempotencyKey: cleanIdemKey,
            note: `Reconciled against bank debit ${beforeTx.transactionDate} (${formatAudCents(item.alloc.amountCents)}) via ${beforePay.paymentNumber || beforePay.id}${cleanNote ? ` — ${cleanNote}` : ''}`,
            before: {
              status: item.beforeClaim.status,
              reconciledAmountCents: item.currentReconciled,
              version: Number(item.beforeClaim.version ?? 1)
            },
            after: {
              status: item.nextStatus,
              reconciledAmountCents: item.nextReconciled,
              bankTransactionId: beforeTx.id,
              paymentId: beforePay.id,
              reconciliationAllocationId: reconAllocId,
              version: nextClaimVersion
            },
            timestamp: serverNow
          },
          { env }
        );

        if (wasPrePaid && item.nextStatus === 'reconciled') {
          enqueueClaimNotificationInTx(
            tx,
            db,
            {
              template: NOTIFICATION_TEMPLATES.CLAIM_PAID,
              claim: nextClaimRecord,
              actor,
              recipientEmail: item.beforeClaim.claimantEmail,
              extra: {
                paymentNumber: beforePay.paymentNumber || beforePay.id,
                paymentReference: beforePay.paymentReference || '',
                paymentDate: beforePay.paymentDate || beforeTx.transactionDate,
                amountCents: Number(item.alloc.amountCents)
              },
              timestamp: serverNow
            },
            { env }
          );
          notificationsQueued += 1;
        }
      }

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'payments',
          entityId: beforePay.id,
          entityVersion: nextPayVersion,
          action: 'payment.reconciled',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Reconciled ${beforePay.paymentNumber || beforePay.id} against bank debit ${beforeTx.id} (${beforeTx.transactionDate})`,
          before: { status: beforePay.status, version: currentPayVersion },
          after: {
            status: 'reconciled',
            reconciledBankTransactionId: beforeTx.id,
            version: nextPayVersion
          },
          timestamp: serverNow
        },
        { env }
      );

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'bankTransactions',
          entityId: beforeTx.id,
          entityVersion: nextTxVersion,
          action: 'bankTransaction.reconciled',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Matched to ${beforePay.paymentNumber || beforePay.id} (${claimUpdates.length} claim${claimUpdates.length === 1 ? '' : 's'})${cleanNote ? ` — ${cleanNote}` : ''}`,
          before: {
            reconciliationStatus: beforeTx.reconciliationStatus,
            allocatedAmountCents: Number(beforeTx.allocatedAmountCents ?? 0),
            version: currentTxVersion
          },
          after: {
            reconciliationStatus: 'reconciled',
            allocatedAmountCents: txAbsCents,
            matchedTargetType: 'payment',
            matchedPaymentId: beforePay.id,
            claimIds: claimUpdates.map((c) => c.beforeClaim.id),
            version: nextTxVersion
          },
          timestamp: serverNow
        },
        { env }
      );

      const response = {
        bankTransaction: serializeQueueBankTransaction({
          ...nextTxRecord,
          reconciledAt: nowIso,
          updatedAt: nowIso
        }),
        allocations: writtenAllocs,
        reconciledPaymentId: beforePay.id,
        reconciledClaimIds: claimUpdates.map((c) => c.beforeClaim.id),
        notificationsQueued,
        idempotentReplay: false
      };

      if (idemRef) {
        tx.set(idemRef, {
          key: cleanIdemKey,
          scope: `recon_confirm_${cleanTxId}`,
          payloadHash,
          responseSnapshot: response,
          actorUid: actor.uid,
          actorEmail,
          createdAt: serverNow,
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS)
        });
      }

      return response;
    }

    // Direct Claim Match (targetType === 'claim')
    const claimRef = db.doc(`${expensesCol}/${cleanTargetId}`);
    const claimSnap = await tx.get(claimRef);
    if (!claimSnap.exists) {
      throw httpError(404, 'Expense claim not found.', 'not-found');
    }
    const beforeClaim = { id: claimSnap.id, ...claimSnap.data() };
    if (!ELIGIBLE_DIRECT_CLAIM_STATUSES.has(beforeClaim.status)) {
      throw httpError(
        409,
        `Claim ${beforeClaim.claimNumber || beforeClaim.id} is "${beforeClaim.status}" and is not eligible for bank reconciliation.`,
        'claim-not-reconcilable'
      );
    }
    const currentClaimVersion = Number(beforeClaim.version ?? 1);
    if (expectedTargetVersion !== null && expectedTargetVersion !== currentClaimVersion) {
      throw httpError(
        409,
        'Expense claim changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    const currentReconciled = Number(beforeClaim.reconciledAmountCents ?? 0);
    const remainingUnreconciled = Number(beforeClaim.totalAmountCents) - currentReconciled;
    if (remainingUnreconciled !== txAbsCents) {
      throw httpError(
        400,
        `Exact amount mismatch: bank debit is ${formatAudCents(txAbsCents)} while claim ${beforeClaim.claimNumber || beforeClaim.id} has ${formatAudCents(remainingUnreconciled)} unreconciled. Split/partial reconciliation is handled in VS-13.`,
        'amount-mismatch'
      );
    }

    // Prevent reconciling a direct claim if an active unreconciled payment already covers it
    const existingPayAllocsSnap = await tx.get(
      db.collection(payAllocsCol).where('expenseId', '==', beforeClaim.id)
    );
    const openPayIds = new Set();
    existingPayAllocsSnap.forEach((docSnap) => {
      const d = docSnap.data() || {};
      if ((d.status || 'active') === 'active' && d.paymentId) {
        openPayIds.add(d.paymentId);
      }
    });
    for (const pid of openPayIds) {
      const pSnap = await tx.get(db.doc(`${paymentsCol}/${pid}`));
      if (pSnap.exists) {
        const pStatus = pSnap.data()?.status;
        if (pStatus === 'initiated' || pStatus === 'allocated') {
          throw httpError(
            409,
            `Claim ${beforeClaim.claimNumber || beforeClaim.id} is linked to open payment ${pSnap.data()?.paymentNumber || pid}. Match the bank debit to that payment instead.`,
            'claim-has-open-payment'
          );
        }
      }
    }

    // All reads complete — atomic writes
    const nextTxVersion = currentTxVersion + 1;
    const validatedTx = validateBankTransactionRecord({
      ...beforeTx,
      allocatedAmountCents: txAbsCents,
      reconciliationStatus: 'reconciled',
      version: nextTxVersion
    });
    const nextTxRecord = {
      ...beforeTx,
      ...validatedTx,
      matchedTargetType: 'claim',
      matchedPaymentId: null,
      matchedExpenseId: beforeClaim.id,
      reconciledByUid: actor.uid,
      reconciledByEmail: actorEmail,
      reconciledAt: serverNow,
      updatedAt: serverNow
    };
    tx.set(bankTxRef, nextTxRecord);

    const reconAllocId = `rec_${randomBytes(8).toString('hex')}`;
    const payeeLabel =
      beforeClaim.settlementMode === 'direct_supplier_invoice'
        ? beforeClaim.supplierName ||
          beforeClaim.claimantDisplayName ||
          beforeClaim.claimantEmail ||
          ''
        : beforeClaim.claimantDisplayName || beforeClaim.claimantEmail || '';

    const validatedRecon = validateReconciliationAllocationRecord({
      schemaVersion: SCHEMA_VERSION,
      id: reconAllocId,
      bankTransactionId: beforeTx.id,
      expenseId: beforeClaim.id,
      paymentId: null,
      status: 'active',
      currency: CURRENCY,
      amountCents: txAbsCents,
      matchedByUid: actor.uid,
      matchedByEmail: actorEmail,
      reversalReason: null,
      version: 1
    });
    const reconRecord = {
      ...validatedRecon,
      paymentNumber: null,
      paymentReference: null,
      claimNumber: beforeClaim.claimNumber || beforeClaim.id,
      payeeDisplayLabel: payeeLabel,
      priorPaymentStatus: null,
      priorClaimStatus: beforeClaim.status,
      priorClaimPaidAmountCents: Number(beforeClaim.paidAmountCents ?? 0),
      priorClaimReconciledAmountCents: currentReconciled,
      note: cleanNote,
      createdAt: serverNow,
      updatedAt: serverNow,
      reversedAt: null
    };
    tx.set(db.doc(`${reconAllocsCol}/${reconAllocId}`), reconRecord);

    const nextClaimVersion = currentClaimVersion + 1;
    const nextPaidCents = Math.max(
      Number(beforeClaim.paidAmountCents ?? 0),
      Number(beforeClaim.totalAmountCents)
    );
    const wasPrePaid = beforeClaim.status !== 'paid' && beforeClaim.status !== 'reconciled';
    const validatedClaim = validateExpenseRecord({
      ...beforeClaim,
      status: 'reconciled',
      paidAmountCents: nextPaidCents,
      reconciledAmountCents: Number(beforeClaim.totalAmountCents),
      version: nextClaimVersion
    });
    const nextClaimRecord = {
      ...beforeClaim,
      ...validatedClaim,
      paidAt: beforeClaim.paidAt || serverNow,
      reconciledAt: serverNow,
      updatedAt: serverNow
    };
    tx.set(claimRef, nextClaimRecord);

    let notificationsQueued = 0;
    if (wasPrePaid) {
      enqueueClaimNotificationInTx(
        tx,
        db,
        {
          template: NOTIFICATION_TEMPLATES.CLAIM_PAID,
          claim: nextClaimRecord,
          actor,
          recipientEmail: beforeClaim.claimantEmail,
          extra: {
            paymentReference: beforeTx.narrative.slice(0, 60),
            paymentDate: beforeTx.transactionDate,
            amountCents: txAbsCents
          },
          timestamp: serverNow
        },
        { env }
      );
      notificationsQueued = 1;
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: beforeClaim.id,
        entityVersion: nextClaimVersion,
        action: 'claim.reconciled',
        actor,
        idempotencyKey: cleanIdemKey,
        note: `Direct bank reconciliation against ${beforeTx.transactionDate} (${formatAudCents(txAbsCents)})${cleanNote ? ` — ${cleanNote}` : ''}`,
        before: {
          status: beforeClaim.status,
          paidAmountCents: Number(beforeClaim.paidAmountCents ?? 0),
          reconciledAmountCents: currentReconciled,
          version: currentClaimVersion
        },
        after: {
          status: 'reconciled',
          paidAmountCents: nextPaidCents,
          reconciledAmountCents: Number(beforeClaim.totalAmountCents),
          bankTransactionId: beforeTx.id,
          reconciliationAllocationId: reconAllocId,
          version: nextClaimVersion
        },
        timestamp: serverNow
      },
      { env }
    );

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'bankTransactions',
        entityId: beforeTx.id,
        entityVersion: nextTxVersion,
        action: 'bankTransaction.reconciled',
        actor,
        idempotencyKey: cleanIdemKey,
        note: `Matched directly to claim ${beforeClaim.claimNumber || beforeClaim.id}${cleanNote ? ` — ${cleanNote}` : ''}`,
        before: {
          reconciliationStatus: beforeTx.reconciliationStatus,
          allocatedAmountCents: Number(beforeTx.allocatedAmountCents ?? 0),
          version: currentTxVersion
        },
        after: {
          reconciliationStatus: 'reconciled',
          allocatedAmountCents: txAbsCents,
          matchedTargetType: 'claim',
          matchedExpenseId: beforeClaim.id,
          version: nextTxVersion
        },
        timestamp: serverNow
      },
      { env }
    );

    const response = {
      bankTransaction: serializeQueueBankTransaction({
        ...nextTxRecord,
        reconciledAt: nowIso,
        updatedAt: nowIso
      }),
      allocations: [
        serializeReconciliationAllocation({ ...reconRecord, createdAt: nowIso, updatedAt: nowIso })
      ],
      reconciledPaymentId: null,
      reconciledClaimIds: [beforeClaim.id],
      notificationsQueued,
      idempotentReplay: false
    };

    if (idemRef) {
      tx.set(idemRef, {
        key: cleanIdemKey,
        scope: `recon_confirm_${cleanTxId}`,
        payloadHash,
        responseSnapshot: response,
        actorUid: actor.uid,
        actorEmail,
        createdAt: serverNow,
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function allocateBankTransactionSplit(
  db,
  {
    actor,
    bankTransactionId,
    allocations = [],
    adjustments = [],
    expectedBankTxVersion = null,
    note = '',
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const cleanTxId = typeof bankTransactionId === 'string' ? bankTransactionId.trim() : '';
  if (!cleanTxId || !/^[a-zA-Z0-9._:-]+$/.test(cleanTxId)) {
    throw httpError(400, 'bankTransactionId is required.', 'invalid-bank-transaction-id');
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  if (!Array.isArray(allocations) || !Array.isArray(adjustments)) {
    throw httpError(400, 'allocations and adjustments must be arrays.', 'invalid-split-payload');
  }
  if (allocations.length === 0 && adjustments.length === 0) {
    throw httpError(
      400,
      'Provide at least one claim allocation or non-expense split adjustment.',
      'empty-split-allocation'
    );
  }
  if (allocations.length > 50) {
    throw httpError(
      400,
      'A single split batch can allocate at most 50 claims.',
      'too-many-allocations'
    );
  }
  if (adjustments.length > 10) {
    throw httpError(
      400,
      'A single split batch can include at most 10 adjustments.',
      'too-many-adjustments'
    );
  }

  const cleanAllocs = [];
  const seenExpenseIds = new Set();
  for (let i = 0; i < allocations.length; i += 1) {
    const row = allocations[i] || {};
    const expenseId =
      typeof row.expenseId === 'string'
        ? row.expenseId.trim()
        : typeof row.claimId === 'string'
          ? row.claimId.trim()
          : '';
    if (!expenseId || !/^[a-zA-Z0-9._:-]+$/.test(expenseId)) {
      throw httpError(400, `allocations[${i}].expenseId is invalid.`, 'invalid-claim-id');
    }
    if (seenExpenseIds.has(expenseId)) {
      throw httpError(
        400,
        `Duplicate claim "${expenseId}" in split allocation; combine into one row.`,
        'duplicate-claim-allocation'
      );
    }
    seenExpenseIds.add(expenseId);
    const amountCents = assertAudCents(Number(row.amountCents), {
      field: `allocations[${i}].amountCents`,
      allowZero: false,
      allowNegative: false
    });
    const expectedVersion =
      row.expectedVersion === null ||
      row.expectedVersion === undefined ||
      row.expectedVersion === ''
        ? null
        : Number(row.expectedVersion);
    if (
      expectedVersion !== null &&
      (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
    ) {
      throw httpError(
        400,
        `allocations[${i}].expectedVersion must be a positive integer or null.`,
        'invalid-expected-version'
      );
    }
    cleanAllocs.push({ expenseId, amountCents, expectedVersion });
  }

  const cleanAdjustments = [];
  for (let i = 0; i < adjustments.length; i += 1) {
    const adj = adjustments[i] || {};
    const category = typeof adj.category === 'string' ? adj.category.trim().toLowerCase() : '';
    if (!EXCLUSION_CATEGORY_IDS.has(category)) {
      throw httpError(
        400,
        `adjustments[${i}].category must be one of: ${[...EXCLUSION_CATEGORY_IDS].join(', ')}.`,
        'invalid-exclusion-category'
      );
    }
    const amountCents = assertAudCents(Number(adj.amountCents), {
      field: `adjustments[${i}].amountCents`,
      allowZero: false,
      allowNegative: false
    });
    const reason = validateReasonInput(adj.reason, `Adjustment #${i + 1} reason`);
    cleanAdjustments.push({ category, amountCents, reason });
  }

  const batchClaimCents = cleanAllocs.reduce((sum, a) => sum + a.amountCents, 0);
  const batchAdjCents = cleanAdjustments.reduce((sum, a) => sum + a.amountCents, 0);
  const batchTotalCents = batchClaimCents + batchAdjCents;

  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = hashIdempotencyPayload({
    op: 'allocate_split',
    bankTransactionId: cleanTxId,
    allocations: cleanAllocs.map((a) => ({ expenseId: a.expenseId, amountCents: a.amountCents })),
    adjustments: cleanAdjustments,
    note: cleanNote
  });

  const actorEmail = normalizeEmail(actor.email);
  const bankTxCol = expensesCollection('bankTransactions', env);
  const bankImportsCol = expensesCollection('bankImports', env);
  const expensesCol = expensesCollection('expenses', env);
  const reconAllocsCol = expensesCollection('reconciliationAllocations', env);
  const idemCol = expensesCollection('idempotency', env);

  return db.runTransaction(async (tx) => {
    let idemRef = null;
    if (cleanIdemKey) {
      idemRef = db.doc(
        `${idemCol}/${buildIdempotencyDocId({ scope: `recon_alloc_${cleanTxId}`, actorUid: actor.uid, idempotencyKey: cleanIdemKey })}`
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key already used with different split allocation parameters.',
            'idempotency-conflict'
          );
        }
        return {
          ...(prev.responseSnapshot || {}),
          idempotentReplay: true
        };
      }
    }

    const bankTxRef = db.doc(`${bankTxCol}/${cleanTxId}`);
    const bankTxSnap = await tx.get(bankTxRef);
    if (!bankTxSnap.exists) {
      throw httpError(404, 'Bank transaction not found.', 'not-found');
    }
    const beforeTx = { id: bankTxSnap.id, ...bankTxSnap.data() };
    if (beforeTx.direction !== 'debit') {
      throw httpError(
        400,
        'Only outgoing debit bank transactions can be allocated to expense claims.',
        'non-debit-transaction'
      );
    }
    if (
      beforeTx.reconciliationStatus !== 'unmatched' &&
      beforeTx.reconciliationStatus !== 'partially_matched'
    ) {
      throw httpError(
        409,
        `Bank transaction is "${beforeTx.reconciliationStatus}" and cannot accept split allocations.`,
        'bank-transaction-not-allocatable'
      );
    }
    const currentTxVersion = Number(beforeTx.version ?? 1);
    if (expectedBankTxVersion !== null && expectedBankTxVersion !== currentTxVersion) {
      throw httpError(
        409,
        'Bank transaction changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    if (beforeTx.bankImportId) {
      const parentImportSnap = await tx.get(db.doc(`${bankImportsCol}/${beforeTx.bankImportId}`));
      if (!parentImportSnap.exists || parentImportSnap.data()?.status !== 'completed') {
        throw httpError(
          409,
          'Bank transaction belongs to an incomplete or voided statement import.',
          'invalid-parent-import'
        );
      }
    }

    const txAbsCents = Math.abs(Number(beforeTx.amountCents));
    const currentAllocatedCents = Number(beforeTx.allocatedAmountCents ?? 0);
    const remainingTxCents = txAbsCents - currentAllocatedCents;
    if (batchTotalCents > remainingTxCents) {
      throw httpError(
        400,
        `Over-allocation rejected: batch total (${formatAudCents(batchTotalCents)}) exceeds remaining unallocated bank debit balance (${formatAudCents(remainingTxCents)}).`,
        'over-allocation-bank-debit'
      );
    }

    // Read all claims before any writes
    const claimUpdates = [];
    for (const alloc of cleanAllocs) {
      const claimRef = db.doc(`${expensesCol}/${alloc.expenseId}`);
      const claimSnap = await tx.get(claimRef);
      if (!claimSnap.exists) {
        throw httpError(404, `Expense claim ${alloc.expenseId} not found.`, 'not-found');
      }
      const beforeClaim = { id: claimSnap.id, ...claimSnap.data() };
      if (!ELIGIBLE_DIRECT_CLAIM_STATUSES.has(beforeClaim.status)) {
        throw httpError(
          409,
          `Claim ${beforeClaim.claimNumber || beforeClaim.id} is "${beforeClaim.status}" and cannot be reconciled.`,
          'claim-not-reconcilable'
        );
      }
      const currentClaimVersion = Number(beforeClaim.version ?? 1);
      if (alloc.expectedVersion !== null && alloc.expectedVersion !== currentClaimVersion) {
        throw httpError(
          409,
          `Claim ${beforeClaim.claimNumber || beforeClaim.id} changed since you loaded it. Refresh and retry.`,
          'version-conflict'
        );
      }
      const currentReconciled = Number(beforeClaim.reconciledAmountCents ?? 0);
      const claimRemaining = Number(beforeClaim.totalAmountCents) - currentReconciled;
      if (alloc.amountCents > claimRemaining) {
        throw httpError(
          400,
          `Over-allocation rejected: ${formatAudCents(alloc.amountCents)} exceeds remaining unreconciled balance (${formatAudCents(claimRemaining)}) on claim ${beforeClaim.claimNumber || beforeClaim.id}.`,
          'over-allocation-claim'
        );
      }
      const nextReconciled = currentReconciled + alloc.amountCents;
      const currentPaid = Number(beforeClaim.paidAmountCents ?? 0);
      const nextPaid = Math.min(
        Number(beforeClaim.totalAmountCents),
        Math.max(currentPaid, nextReconciled)
      );
      let nextStatus = beforeClaim.status;
      if (nextReconciled === Number(beforeClaim.totalAmountCents)) {
        nextStatus = 'reconciled';
      } else if (beforeClaim.status === 'payable' && nextPaid > 0) {
        nextStatus = 'partially_paid';
      }
      claimUpdates.push({
        alloc,
        claimRef,
        beforeClaim,
        currentClaimVersion,
        currentReconciled,
        nextReconciled,
        currentPaid,
        nextPaid,
        nextStatus
      });
    }

    // All reads complete — atomic writes
    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();

    const existingAdjs = Array.isArray(beforeTx.splitAdjustments) ? beforeTx.splitAdjustments : [];
    const writtenAdjs = cleanAdjustments.map((adj) => ({
      id: `adj_${randomBytes(6).toString('hex')}`,
      category: adj.category,
      amountCents: adj.amountCents,
      reason: adj.reason,
      status: 'active',
      createdByUid: actor.uid,
      createdByEmail: actorEmail,
      createdAt: nowIso,
      reversalReason: null,
      reversedByUid: null,
      reversedByEmail: null,
      reversedAt: null
    }));

    const nextAllocatedCents = currentAllocatedCents + batchTotalCents;
    const nextTxStatus = nextAllocatedCents === txAbsCents ? 'reconciled' : 'partially_matched';
    const nextTxVersion = currentTxVersion + 1;
    const validatedTx = validateBankTransactionRecord({
      ...beforeTx,
      allocatedAmountCents: nextAllocatedCents,
      reconciliationStatus: nextTxStatus,
      version: nextTxVersion
    });
    const nextTxRecord = {
      ...beforeTx,
      ...validatedTx,
      matchedTargetType: 'split',
      splitAdjustments: [...existingAdjs, ...writtenAdjs],
      ...(nextTxStatus === 'reconciled'
        ? {
            reconciledByUid: actor.uid,
            reconciledByEmail: actorEmail,
            reconciledAt: serverNow
          }
        : {}),
      updatedAt: serverNow
    };
    tx.set(bankTxRef, nextTxRecord);

    const writtenAllocs = [];
    let notificationsQueued = 0;

    for (const item of claimUpdates) {
      const reconAllocId = `rec_${randomBytes(8).toString('hex')}`;
      const payeeLabel =
        item.beforeClaim.settlementMode === 'direct_supplier_invoice'
          ? item.beforeClaim.supplierName ||
            item.beforeClaim.claimantDisplayName ||
            item.beforeClaim.claimantEmail ||
            ''
          : item.beforeClaim.claimantDisplayName || item.beforeClaim.claimantEmail || '';

      const validatedRecon = validateReconciliationAllocationRecord({
        schemaVersion: SCHEMA_VERSION,
        id: reconAllocId,
        bankTransactionId: beforeTx.id,
        expenseId: item.beforeClaim.id,
        paymentId: null,
        status: 'active',
        currency: CURRENCY,
        amountCents: item.alloc.amountCents,
        matchedByUid: actor.uid,
        matchedByEmail: actorEmail,
        reversalReason: null,
        version: 1
      });
      const reconRecord = {
        ...validatedRecon,
        paymentNumber: null,
        paymentReference: null,
        claimNumber: item.beforeClaim.claimNumber || item.beforeClaim.id,
        payeeDisplayLabel: payeeLabel,
        priorPaymentStatus: null,
        priorClaimStatus: item.beforeClaim.status,
        priorClaimPaidAmountCents: item.currentPaid,
        priorClaimReconciledAmountCents: item.currentReconciled,
        note: cleanNote,
        createdAt: serverNow,
        updatedAt: serverNow,
        reversedAt: null
      };
      tx.set(db.doc(`${reconAllocsCol}/${reconAllocId}`), reconRecord);
      writtenAllocs.push(
        serializeReconciliationAllocation({ ...reconRecord, createdAt: nowIso, updatedAt: nowIso })
      );

      const nextClaimVersion = item.currentClaimVersion + 1;
      const wasPrePaid =
        item.beforeClaim.status !== 'paid' && item.beforeClaim.status !== 'reconciled';
      const validatedClaim = validateExpenseRecord({
        ...item.beforeClaim,
        status: item.nextStatus,
        paidAmountCents: item.nextPaid,
        reconciledAmountCents: item.nextReconciled,
        version: nextClaimVersion
      });
      const nextClaimRecord = {
        ...item.beforeClaim,
        ...validatedClaim,
        ...(item.nextStatus === 'reconciled'
          ? {
              paidAt: item.beforeClaim.paidAt || serverNow,
              reconciledAt: serverNow
            }
          : {}),
        updatedAt: serverNow
      };
      tx.set(item.claimRef, nextClaimRecord);

      if (wasPrePaid && item.nextStatus === 'reconciled') {
        enqueueClaimNotificationInTx(
          tx,
          db,
          {
            template: NOTIFICATION_TEMPLATES.CLAIM_PAID,
            claim: nextClaimRecord,
            actor,
            recipientEmail: item.beforeClaim.claimantEmail,
            extra: {
              paymentReference: beforeTx.narrative.slice(0, 60),
              paymentDate: beforeTx.transactionDate,
              amountCents: item.alloc.amountCents
            },
            timestamp: serverNow
          },
          { env }
        );
        notificationsQueued += 1;
      }

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: item.beforeClaim.id,
          entityVersion: nextClaimVersion,
          action:
            item.nextStatus === 'reconciled' ? 'claim.reconciled' : 'claim.partially_reconciled',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Split/instalment bank allocation (${formatAudCents(item.alloc.amountCents)} from ${beforeTx.transactionDate})${cleanNote ? ` — ${cleanNote}` : ''}`,
          before: {
            status: item.beforeClaim.status,
            paidAmountCents: item.currentPaid,
            reconciledAmountCents: item.currentReconciled,
            version: item.currentClaimVersion
          },
          after: {
            status: item.nextStatus,
            paidAmountCents: item.nextPaid,
            reconciledAmountCents: item.nextReconciled,
            bankTransactionId: beforeTx.id,
            reconciliationAllocationId: reconAllocId,
            version: nextClaimVersion
          },
          timestamp: serverNow
        },
        { env }
      );
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'bankTransactions',
        entityId: beforeTx.id,
        entityVersion: nextTxVersion,
        action:
          nextTxStatus === 'reconciled'
            ? 'bankTransaction.reconciled'
            : 'bankTransaction.partially_allocated',
        actor,
        idempotencyKey: cleanIdemKey,
        note: `Split allocation: ${claimUpdates.length} claim(s) (${formatAudCents(batchClaimCents)}), ${writtenAdjs.length} adjustment(s) (${formatAudCents(batchAdjCents)})${cleanNote ? ` — ${cleanNote}` : ''}`,
        before: {
          reconciliationStatus: beforeTx.reconciliationStatus,
          allocatedAmountCents: currentAllocatedCents,
          version: currentTxVersion
        },
        after: {
          reconciliationStatus: nextTxStatus,
          allocatedAmountCents: nextAllocatedCents,
          claimIds: claimUpdates.map((c) => c.beforeClaim.id),
          adjustmentCount: writtenAdjs.length,
          version: nextTxVersion
        },
        timestamp: serverNow
      },
      { env }
    );

    const response = {
      bankTransaction: serializeQueueBankTransaction({
        ...nextTxRecord,
        ...(nextTxStatus === 'reconciled' ? { reconciledAt: nowIso } : {}),
        updatedAt: nowIso
      }),
      allocations: writtenAllocs,
      adjustments: writtenAdjs,
      reconciledClaimIds: claimUpdates.map((c) => c.beforeClaim.id),
      notificationsQueued,
      idempotentReplay: false
    };

    if (idemRef) {
      tx.set(idemRef, {
        key: cleanIdemKey,
        scope: `recon_alloc_${cleanTxId}`,
        payloadHash,
        responseSnapshot: response,
        actorUid: actor.uid,
        actorEmail,
        createdAt: serverNow,
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function unlinkBankReconciliation(
  db,
  {
    actor,
    bankTransactionId,
    reason,
    allocationId = null,
    adjustmentId = null,
    expectedBankTxVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const cleanTxId = typeof bankTransactionId === 'string' ? bankTransactionId.trim() : '';
  if (!cleanTxId || !/^[a-zA-Z0-9._:-]+$/.test(cleanTxId)) {
    throw httpError(400, 'bankTransactionId is required.', 'invalid-bank-transaction-id');
  }
  const cleanAllocId =
    typeof allocationId === 'string' && allocationId.trim() ? allocationId.trim() : null;
  const cleanAdjId =
    typeof adjustmentId === 'string' && adjustmentId.trim() ? adjustmentId.trim() : null;
  if (cleanAllocId && cleanAdjId) {
    throw httpError(
      400,
      'Specify either allocationId or adjustmentId (or neither to unlink all), not both.',
      'invalid-unlink-target'
    );
  }
  const cleanReason = validateReasonInput(reason, 'Unlink reason');
  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = hashIdempotencyPayload({
    op: 'unlink_reconciliation',
    bankTransactionId: cleanTxId,
    allocationId: cleanAllocId,
    adjustmentId: cleanAdjId,
    reason: cleanReason
  });

  const actorEmail = normalizeEmail(actor.email);
  const bankTxCol = expensesCollection('bankTransactions', env);
  const paymentsCol = expensesCollection('payments', env);
  const expensesCol = expensesCollection('expenses', env);
  const reconAllocsCol = expensesCollection('reconciliationAllocations', env);
  const idemCol = expensesCollection('idempotency', env);

  return db.runTransaction(async (tx) => {
    let idemRef = null;
    if (cleanIdemKey) {
      idemRef = db.doc(
        `${idemCol}/${buildIdempotencyDocId({ scope: `recon_unlink_${cleanTxId}`, actorUid: actor.uid, idempotencyKey: cleanIdemKey })}`
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key already used with a different unlink request.',
            'idempotency-conflict'
          );
        }
        return {
          ...(prev.responseSnapshot || {}),
          idempotentReplay: true
        };
      }
    }

    const bankTxRef = db.doc(`${bankTxCol}/${cleanTxId}`);
    const bankTxSnap = await tx.get(bankTxRef);
    if (!bankTxSnap.exists) {
      throw httpError(404, 'Bank transaction not found.', 'not-found');
    }
    const beforeTx = { id: bankTxSnap.id, ...bankTxSnap.data() };
    if (
      beforeTx.reconciliationStatus !== 'reconciled' &&
      beforeTx.reconciliationStatus !== 'partially_matched'
    ) {
      throw httpError(
        409,
        `Bank transaction is "${beforeTx.reconciliationStatus}" and has no active reconciliation to unlink.`,
        'not-reconciled'
      );
    }
    const currentTxVersion = Number(beforeTx.version ?? 1);
    if (expectedBankTxVersion !== null && expectedBankTxVersion !== currentTxVersion) {
      throw httpError(
        409,
        'Bank transaction changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    const reconSnap = await tx.get(
      db
        .collection(reconAllocsCol)
        .where('bankTransactionId', '==', beforeTx.id)
        .where('status', '==', 'active')
    );
    const allActiveAllocs = [];
    reconSnap.forEach((docSnap) => {
      allActiveAllocs.push({ ref: docSnap.ref, data: { id: docSnap.id, ...docSnap.data() } });
    });

    const existingAdjs = Array.isArray(beforeTx.splitAdjustments) ? beforeTx.splitAdjustments : [];
    const activeAdjs = existingAdjs.filter((a) => (a.status || 'active') === 'active');

    let targetAllocs = [];
    let targetAdjIds = new Set();

    if (cleanAllocId) {
      const found = allActiveAllocs.find((a) => a.data.id === cleanAllocId);
      if (!found) {
        throw httpError(
          404,
          'Active reconciliation allocation not found on this debit.',
          'not-found'
        );
      }
      targetAllocs = [found];
    } else if (cleanAdjId) {
      const foundAdj = activeAdjs.find((a) => a.id === cleanAdjId);
      if (!foundAdj) {
        throw httpError(404, 'Active split adjustment not found on this debit.', 'not-found');
      }
      targetAdjIds.add(cleanAdjId);
    } else {
      targetAllocs = allActiveAllocs;
      for (const a of activeAdjs) targetAdjIds.add(a.id);
    }

    if (targetAllocs.length === 0 && targetAdjIds.size === 0) {
      throw httpError(
        409,
        'No active reconciliation allocations or adjustments were found for this bank transaction.',
        'no-active-allocations'
      );
    }

    // Collect linked payment(s) and claim(s) — read all before writing
    const targetAllocIdSet = new Set(targetAllocs.map((a) => a.data.id));
    const remainingAllocs = allActiveAllocs.filter((a) => !targetAllocIdSet.has(a.data.id));
    const paymentIds = new Set();
    const claimIds = new Set();
    for (const a of targetAllocs) {
      if (a.data.paymentId) {
        // Restore payment only if no other active allocation on this tx still references it
        const stillReferenced = remainingAllocs.some((r) => r.data.paymentId === a.data.paymentId);
        if (!stillReferenced) paymentIds.add(a.data.paymentId);
      }
      if (a.data.expenseId) claimIds.add(a.data.expenseId);
    }

    const paymentDocs = new Map();
    for (const pid of paymentIds) {
      const pRef = db.doc(`${paymentsCol}/${pid}`);
      const pSnap = await tx.get(pRef);
      if (pSnap.exists) {
        paymentDocs.set(pid, { ref: pRef, data: { id: pSnap.id, ...pSnap.data() } });
      }
    }

    const claimDocs = new Map();
    for (const cid of claimIds) {
      const cRef = db.doc(`${expensesCol}/${cid}`);
      const cSnap = await tx.get(cRef);
      if (cSnap.exists) {
        claimDocs.set(cid, { ref: cRef, data: { id: cSnap.id, ...cSnap.data() } });
      }
    }

    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();

    // 1. Reverse targeted reconciliationAllocations
    for (const a of targetAllocs) {
      const nextAllocVersion = Number(a.data.version ?? 1) + 1;
      const validatedAlloc = validateReconciliationAllocationRecord({
        ...a.data,
        status: 'reversed',
        reversalReason: cleanReason,
        version: nextAllocVersion
      });
      tx.set(a.ref, {
        ...a.data,
        ...validatedAlloc,
        reversedByUid: actor.uid,
        reversedByEmail: actorEmail,
        reversedAt: serverNow,
        updatedAt: serverNow
      });
    }

    // 2. Update splitAdjustments & recalculate bank transaction allocatedAmountCents/status
    const nextAdjs = existingAdjs.map((adj) => {
      if (!targetAdjIds.has(adj.id)) return adj;
      return {
        ...adj,
        status: 'reversed',
        reversalReason: cleanReason,
        reversedByUid: actor.uid,
        reversedByEmail: actorEmail,
        reversedAt: nowIso
      };
    });
    const remainingAllocCents = remainingAllocs.reduce(
      (sum, a) => sum + Number(a.data.amountCents ?? 0),
      0
    );
    const remainingAdjCents = nextAdjs
      .filter((a) => (a.status || 'active') === 'active')
      .reduce((sum, a) => sum + Number(a.amountCents ?? 0), 0);
    const nextAllocatedCents = remainingAllocCents + remainingAdjCents;
    const txAbsCents = Math.abs(Number(beforeTx.amountCents));
    const nextTxStatus =
      nextAllocatedCents === 0
        ? 'unmatched'
        : nextAllocatedCents >= txAbsCents
          ? 'reconciled'
          : 'partially_matched';

    const nextTxVersion = currentTxVersion + 1;
    const validatedTx = validateBankTransactionRecord({
      ...beforeTx,
      allocatedAmountCents: nextAllocatedCents,
      reconciliationStatus: nextTxStatus,
      version: nextTxVersion
    });
    const nextTxRecord = {
      ...beforeTx,
      ...validatedTx,
      splitAdjustments: nextAdjs,
      ...(nextTxStatus === 'unmatched'
        ? {
            matchedTargetType: null,
            matchedPaymentId: null,
            matchedExpenseId: null,
            reconciledByUid: null,
            reconciledByEmail: null,
            reconciledAt: null
          }
        : nextTxStatus === 'partially_matched'
          ? {
              reconciledByUid: null,
              reconciledByEmail: null,
              reconciledAt: null
            }
          : {}),
      updatedAt: serverNow
    };
    tx.set(bankTxRef, nextTxRecord);

    // 3. Restore linked payment(s)
    const restoredPaymentStatusById = new Map();
    for (const [pid, pEntry] of paymentDocs.entries()) {
      const beforePay = pEntry.data;
      const restoredStatus =
        beforePay.priorStatusBeforeReconciled === 'initiated' ? 'initiated' : 'allocated';
      restoredPaymentStatusById.set(pid, restoredStatus);
      const nextPayVersion = Number(beforePay.version ?? 1) + 1;
      const validatedPay = validatePaymentRecord({
        ...beforePay,
        status: restoredStatus,
        version: nextPayVersion
      });
      tx.set(pEntry.ref, {
        ...beforePay,
        ...validatedPay,
        reconciledBankTransactionId: null,
        reconciledByUid: null,
        reconciledByEmail: null,
        reconciledAt: null,
        ...(restoredStatus === 'initiated'
          ? { disbursedByUid: null, disbursedByEmail: null, disbursedAt: null }
          : {}),
        updatedAt: serverNow
      });

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'payments',
          entityId: pid,
          entityVersion: nextPayVersion,
          action: 'payment.reconciliation_reversed',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Unlinked from bank debit ${beforeTx.id}: ${cleanReason}`,
          before: { status: beforePay.status, version: Number(beforePay.version ?? 1) },
          after: { status: restoredStatus, version: nextPayVersion },
          timestamp: serverNow
        },
        { env }
      );
    }

    // 4. Restore linked claim(s)
    const allocsByClaimId = new Map();
    for (const a of targetAllocs) {
      if (!allocsByClaimId.has(a.data.expenseId)) allocsByClaimId.set(a.data.expenseId, []);
      allocsByClaimId.get(a.data.expenseId).push(a.data);
    }

    for (const [cid, cEntry] of claimDocs.entries()) {
      const beforeClaim = cEntry.data;
      const cAllocs = allocsByClaimId.get(cid) || [];
      const reversedCents = cAllocs.reduce((sum, x) => sum + Number(x.amountCents ?? 0), 0);
      const currentReconciled = Number(beforeClaim.reconciledAmountCents ?? 0);
      const nextReconciled = Math.max(0, currentReconciled - reversedCents);

      const firstAlloc = cAllocs[0] || {};
      const isDirectClaim = !firstAlloc.paymentId;

      let nextPaidCents = Number(beforeClaim.paidAmountCents ?? 0);
      if (isDirectClaim && typeof firstAlloc.priorClaimPaidAmountCents === 'number') {
        if (nextReconciled === 0) {
          nextPaidCents = Math.max(
            0,
            Math.min(Number(beforeClaim.totalAmountCents), firstAlloc.priorClaimPaidAmountCents)
          );
        } else {
          nextPaidCents = Math.max(
            nextReconciled,
            Math.min(
              Number(beforeClaim.totalAmountCents),
              Number(beforeClaim.paidAmountCents ?? 0) - reversedCents
            )
          );
        }
      }

      let nextStatus = beforeClaim.status;
      if (
        (beforeClaim.status === 'reconciled' || beforeClaim.status === 'partially_paid') &&
        nextReconciled < Number(beforeClaim.totalAmountCents)
      ) {
        if (isDirectClaim) {
          if (nextReconciled === 0) {
            nextStatus =
              firstAlloc.priorClaimStatus ||
              (nextPaidCents >= Number(beforeClaim.totalAmountCents)
                ? 'paid'
                : nextPaidCents > 0
                  ? 'partially_paid'
                  : 'payable');
          } else {
            nextStatus =
              nextPaidCents >= Number(beforeClaim.totalAmountCents) ? 'paid' : 'partially_paid';
          }
        } else {
          const restoredPayStatus = restoredPaymentStatusById.get(firstAlloc.paymentId);
          if (firstAlloc.priorClaimStatus && firstAlloc.priorClaimStatus !== 'reconciled') {
            nextStatus = firstAlloc.priorClaimStatus;
          } else if (nextPaidCents >= Number(beforeClaim.totalAmountCents)) {
            nextStatus = restoredPayStatus === 'initiated' ? 'payment_initiated' : 'paid';
          } else if (nextPaidCents > 0) {
            nextStatus = 'partially_paid';
          } else {
            nextStatus = 'payable';
          }
        }
      }

      const nextClaimVersion = Number(beforeClaim.version ?? 1) + 1;
      const validatedClaim = validateExpenseRecord({
        ...beforeClaim,
        status: nextStatus,
        paidAmountCents: nextPaidCents,
        reconciledAmountCents: nextReconciled,
        version: nextClaimVersion
      });
      const leavingPaid = nextStatus !== 'paid' && nextStatus !== 'reconciled';
      tx.set(cEntry.ref, {
        ...beforeClaim,
        ...validatedClaim,
        reconciledAt: nextStatus === 'reconciled' ? beforeClaim.reconciledAt || null : null,
        ...(leavingPaid ? { paidAt: null } : {}),
        updatedAt: serverNow
      });

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: cid,
          entityVersion: nextClaimVersion,
          action: 'claim.reconciliation_reversed',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Unlinked from bank debit ${beforeTx.id}: ${cleanReason}`,
          before: {
            status: beforeClaim.status,
            paidAmountCents: Number(beforeClaim.paidAmountCents ?? 0),
            reconciledAmountCents: currentReconciled,
            version: Number(beforeClaim.version ?? 1)
          },
          after: {
            status: nextStatus,
            paidAmountCents: nextPaidCents,
            reconciledAmountCents: nextReconciled,
            version: nextClaimVersion
          },
          timestamp: serverNow
        },
        { env }
      );
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'bankTransactions',
        entityId: beforeTx.id,
        entityVersion: nextTxVersion,
        action: 'bankTransaction.reconciliation_reversed',
        actor,
        idempotencyKey: cleanIdemKey,
        note: cleanReason,
        before: {
          reconciliationStatus: beforeTx.reconciliationStatus,
          allocatedAmountCents: Number(beforeTx.allocatedAmountCents ?? 0),
          version: currentTxVersion
        },
        after: {
          reconciliationStatus: nextTxStatus,
          allocatedAmountCents: nextAllocatedCents,
          reversedAllocationCount: targetAllocs.length,
          reversedAdjustmentCount: targetAdjIds.size,
          version: nextTxVersion
        },
        timestamp: serverNow
      },
      { env }
    );

    const response = {
      bankTransaction: serializeQueueBankTransaction({ ...nextTxRecord, updatedAt: nowIso }),
      reversedAllocationCount: targetAllocs.length,
      reversedAdjustmentCount: targetAdjIds.size,
      restoredClaimIds: [...claimDocs.keys()],
      restoredPaymentIds: [...paymentDocs.keys()],
      idempotentReplay: false
    };

    if (idemRef) {
      tx.set(idemRef, {
        key: cleanIdemKey,
        scope: `recon_unlink_${cleanTxId}`,
        payloadHash,
        responseSnapshot: response,
        actorUid: actor.uid,
        actorEmail,
        createdAt: serverNow,
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function excludeBankTransaction(
  db,
  {
    actor,
    bankTransactionId,
    category,
    reason,
    expectedBankTxVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const cleanTxId = typeof bankTransactionId === 'string' ? bankTransactionId.trim() : '';
  const cleanCategory = typeof category === 'string' ? category.trim().toLowerCase() : '';
  if (!cleanTxId || !/^[a-zA-Z0-9._:-]+$/.test(cleanTxId)) {
    throw httpError(400, 'bankTransactionId is required.', 'invalid-bank-transaction-id');
  }
  if (!EXCLUSION_CATEGORY_IDS.has(cleanCategory)) {
    throw httpError(
      400,
      `category must be one of: ${[...EXCLUSION_CATEGORY_IDS].join(', ')}.`,
      'invalid-exclusion-category'
    );
  }
  const cleanReason = validateReasonInput(reason, 'Exclusion reason');
  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = hashIdempotencyPayload({
    op: 'exclude_bank_tx',
    bankTransactionId: cleanTxId,
    category: cleanCategory,
    reason: cleanReason
  });

  const actorEmail = normalizeEmail(actor.email);
  const bankTxCol = expensesCollection('bankTransactions', env);
  const idemCol = expensesCollection('idempotency', env);

  return db.runTransaction(async (tx) => {
    let idemRef = null;
    if (cleanIdemKey) {
      idemRef = db.doc(
        `${idemCol}/${buildIdempotencyDocId({ scope: `recon_exclude_${cleanTxId}`, actorUid: actor.uid, idempotencyKey: cleanIdemKey })}`
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key already used with a different exclusion payload.',
            'idempotency-conflict'
          );
        }
        return {
          ...(prev.responseSnapshot || {}),
          idempotentReplay: true
        };
      }
    }

    const bankTxRef = db.doc(`${bankTxCol}/${cleanTxId}`);
    const bankTxSnap = await tx.get(bankTxRef);
    if (!bankTxSnap.exists) {
      throw httpError(404, 'Bank transaction not found.', 'not-found');
    }
    const beforeTx = { id: bankTxSnap.id, ...bankTxSnap.data() };
    if (beforeTx.direction !== 'debit') {
      throw httpError(
        400,
        'Only outgoing debit bank transactions can be excluded as non-expense debits.',
        'non-debit-transaction'
      );
    }
    if (
      beforeTx.reconciliationStatus !== 'unmatched' ||
      Number(beforeTx.allocatedAmountCents ?? 0) > 0
    ) {
      throw httpError(
        409,
        `Bank transaction is "${beforeTx.reconciliationStatus}" and cannot be excluded.`,
        'bank-transaction-not-unmatched'
      );
    }
    const currentTxVersion = Number(beforeTx.version ?? 1);
    if (expectedBankTxVersion !== null && expectedBankTxVersion !== currentTxVersion) {
      throw httpError(
        409,
        'Bank transaction changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();
    const nextTxVersion = currentTxVersion + 1;
    const validatedTx = validateBankTransactionRecord({
      ...beforeTx,
      reconciliationStatus: 'excluded',
      version: nextTxVersion
    });
    const nextTxRecord = {
      ...beforeTx,
      ...validatedTx,
      exclusionCategory: cleanCategory,
      exclusionReason: cleanReason,
      excludedByUid: actor.uid,
      excludedByEmail: actorEmail,
      excludedAt: serverNow,
      updatedAt: serverNow
    };
    tx.set(bankTxRef, nextTxRecord);

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'bankTransactions',
        entityId: beforeTx.id,
        entityVersion: nextTxVersion,
        action: 'bankTransaction.excluded',
        actor,
        idempotencyKey: cleanIdemKey,
        note: `[${cleanCategory}] ${cleanReason}`,
        before: {
          reconciliationStatus: beforeTx.reconciliationStatus,
          version: currentTxVersion
        },
        after: {
          reconciliationStatus: 'excluded',
          exclusionCategory: cleanCategory,
          exclusionReason: cleanReason,
          version: nextTxVersion
        },
        timestamp: serverNow
      },
      { env }
    );

    const response = {
      bankTransaction: serializeQueueBankTransaction({
        ...nextTxRecord,
        excludedAt: nowIso,
        updatedAt: nowIso
      }),
      idempotentReplay: false
    };

    if (idemRef) {
      tx.set(idemRef, {
        key: cleanIdemKey,
        scope: `recon_exclude_${cleanTxId}`,
        payloadHash,
        responseSnapshot: response,
        actorUid: actor.uid,
        actorEmail,
        createdAt: serverNow,
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function unexcludeBankTransaction(
  db,
  {
    actor,
    bankTransactionId,
    reason,
    expectedBankTxVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const cleanTxId = typeof bankTransactionId === 'string' ? bankTransactionId.trim() : '';
  if (!cleanTxId || !/^[a-zA-Z0-9._:-]+$/.test(cleanTxId)) {
    throw httpError(400, 'bankTransactionId is required.', 'invalid-bank-transaction-id');
  }
  const cleanReason = validateReasonInput(reason, 'Restore reason');
  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = hashIdempotencyPayload({
    op: 'unexclude_bank_tx',
    bankTransactionId: cleanTxId,
    reason: cleanReason
  });

  const actorEmail = normalizeEmail(actor.email);
  const bankTxCol = expensesCollection('bankTransactions', env);
  const idemCol = expensesCollection('idempotency', env);

  return db.runTransaction(async (tx) => {
    let idemRef = null;
    if (cleanIdemKey) {
      idemRef = db.doc(
        `${idemCol}/${buildIdempotencyDocId({ scope: `recon_unexclude_${cleanTxId}`, actorUid: actor.uid, idempotencyKey: cleanIdemKey })}`
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key already used with a different restore request.',
            'idempotency-conflict'
          );
        }
        return {
          ...(prev.responseSnapshot || {}),
          idempotentReplay: true
        };
      }
    }

    const bankTxRef = db.doc(`${bankTxCol}/${cleanTxId}`);
    const bankTxSnap = await tx.get(bankTxRef);
    if (!bankTxSnap.exists) {
      throw httpError(404, 'Bank transaction not found.', 'not-found');
    }
    const beforeTx = { id: bankTxSnap.id, ...bankTxSnap.data() };
    if (beforeTx.reconciliationStatus !== 'excluded') {
      throw httpError(
        409,
        `Bank transaction is "${beforeTx.reconciliationStatus}" and is not excluded.`,
        'not-excluded'
      );
    }
    const currentTxVersion = Number(beforeTx.version ?? 1);
    if (expectedBankTxVersion !== null && expectedBankTxVersion !== currentTxVersion) {
      throw httpError(
        409,
        'Bank transaction changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();
    const nextTxVersion = currentTxVersion + 1;
    const validatedTx = validateBankTransactionRecord({
      ...beforeTx,
      reconciliationStatus: 'unmatched',
      version: nextTxVersion
    });
    const nextTxRecord = {
      ...beforeTx,
      ...validatedTx,
      exclusionCategory: null,
      exclusionReason: null,
      excludedByUid: null,
      excludedByEmail: null,
      excludedAt: null,
      updatedAt: serverNow
    };
    tx.set(bankTxRef, nextTxRecord);

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'bankTransactions',
        entityId: beforeTx.id,
        entityVersion: nextTxVersion,
        action: 'bankTransaction.unexcluded',
        actor,
        idempotencyKey: cleanIdemKey,
        note: cleanReason,
        before: {
          reconciliationStatus: 'excluded',
          exclusionCategory: beforeTx.exclusionCategory || null,
          exclusionReason: beforeTx.exclusionReason || null,
          version: currentTxVersion
        },
        after: {
          reconciliationStatus: 'unmatched',
          version: nextTxVersion
        },
        timestamp: serverNow
      },
      { env }
    );

    const response = {
      bankTransaction: serializeQueueBankTransaction({ ...nextTxRecord, updatedAt: nowIso }),
      idempotentReplay: false
    };

    if (idemRef) {
      tx.set(idemRef, {
        key: cleanIdemKey,
        scope: `recon_unexclude_${cleanTxId}`,
        payloadHash,
        responseSnapshot: response,
        actorUid: actor.uid,
        actorEmail,
        createdAt: serverNow,
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

module.exports = {
  MATCH_SUGGESTION_MIN_SCORE,
  MATCH_CONFIDENCE_HIGH_MIN,
  MAX_SUGGESTIONS_PER_TX,
  EXCLUSION_CATEGORIES,
  scoreCandidateForBankTx,
  listReconciliationQueue,
  confirmBankReconciliation,
  allocateBankTransactionSplit,
  unlinkBankReconciliation,
  excludeBankTransaction,
  unexcludeBankTransaction
};
