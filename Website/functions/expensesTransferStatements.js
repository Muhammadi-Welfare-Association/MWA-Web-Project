'use strict';

// Restricted Vector Bank Transfer Statement PDF Service (#182 / VS-9).
// - Enforces `transfer_statements.generate_unmasked` (`Treasurer | President | Secretary` only;
//   hard `403` for Super Admin without Office-Bearer role, Auditor, Portfolio Manager, Volunteer).
// - Decrypts verified `_expensePayeeVault` records strictly in `expensesApi` server memory
//   (never persisting unmasked BSB/account numbers in Firestore, R2, financeAudit, or JSON APIs).
// - Renders MWA-branded A4 pure vector PDFs (`pdf-lib`) with Consolidated Payee EFT Schedule,
//   Itemised Payable Claims, and explicit "Excluded Claims & Reasons" (including 0-payable /
//   all-gated scopes and `already_paid_acquittal` non-EFT notices).
// - Writes a mandatory immutable `financeAudit` download record (`entityType: 'transferStatements'`).

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES, OFFICE_BEARER_ROLES, canPerform } = require('./expensesRbac');
const { httpError } = require('./expensesAccess');
const { assertNoPlaintextBankSecrets } = require('./expensesSchema');
const {
  listScopedExpenses,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { decryptPayeeBankDetails, volunteerPayeeId } = require('./expensesPayeeVault');
const { evaluateClaimPolicyGate, loadActiveApprovalPolicy } = require('./expensesApprovalPolicies');
const { serializeClaim } = require('./expensesClaims');

const MAX_SCOPED_CLAIM_IDS = 100;

const SETTLEMENT_MODE_LABELS = Object.freeze({
  personal_reimbursement: 'Personal Reimbursement',
  direct_supplier_invoice: 'Direct Supplier Invoice',
  already_paid_acquittal: 'Already Paid / Petty Cash Acquittal'
});

const PDF_COLORS = Object.freeze({
  primary: rgb(0.067, 0.376, 0.247), // #11603f
  ink: rgb(0.086, 0.141, 0.114), // #16241d
  muted: rgb(0.294, 0.365, 0.325), // #4b5d53
  softBg: rgb(0.949, 0.969, 0.957), // #f2f7f4
  zebraBg: rgb(0.985, 0.992, 0.988),
  line: rgb(0.824, 0.875, 0.847), // #d2dfd8
  white: rgb(1, 1, 1),
  uatBg: rgb(1, 0.965, 0.898), // #fff6e5
  uatInk: rgb(0.604, 0.353, 0), // #9a5a00
  warnBg: rgb(0.996, 0.953, 0.949), // #fef3f2
  warnInk: rgb(0.58, 0.145, 0.125) // #942520
});

let cachedLogoBytes;
function loadMwaLogoBytes() {
  if (cachedLogoBytes !== undefined) return cachedLogoBytes;
  const candidates = [
    path.join(__dirname, 'assets', 'mwa-logo.png'),
    path.join(__dirname, '..', 'website', 'public', 'images', 'mwa-logo.png')
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        cachedLogoBytes = fs.readFileSync(candidate);
        return cachedLogoBytes;
      }
    } catch {
      // Ignore unreadable candidate and try next.
    }
  }
  cachedLogoBytes = null;
  return null;
}

function sanitizeWinAnsi(raw) {
  const normalized = String(raw ?? '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ')
    .replace(/\u2022/g, '*')
    .replace(/\r\n?/g, '\n');

  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code === 10 || (code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
      out += normalized[i];
    } else if (code === 9) {
      out += ' ';
    } else {
      out += '?';
    }
  }
  return out;
}

function formatAudCents(cents) {
  const n = Number.isSafeInteger(cents) ? cents : Number(cents || 0);
  const neg = n < 0;
  const abs = Math.abs(Math.round(n));
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}$${whole}.${frac}`;
}

function formatSydneyTimestamp(dateObj = new Date()) {
  try {
    return (
      new Intl.DateTimeFormat('en-AU', {
        timeZone: 'Australia/Sydney',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      }).format(dateObj) + ' (Australia/Sydney)'
    );
  } catch {
    return dateObj.toISOString();
  }
}

function buildStatementReferenceId(dateObj = new Date()) {
  let ymd = '20260101';
  try {
    ymd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
      .format(dateObj)
      .replace(/-/g, '');
  } catch {
    ymd = dateObj.toISOString().slice(0, 10).replace(/-/g, '');
  }
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `BTS-${ymd}-${suffix}`;
}

function wrapTextToLines(text, font, fontSize, maxWidth) {
  const safe = sanitizeWinAnsi(text);
  const paragraphs = safe.split('\n');
  const lines = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (lines.length > 0) lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
        current = word;
      } else {
        let piece = '';
        for (const ch of word) {
          if (piece && font.widthOfTextAtSize(piece + ch, fontSize) > maxWidth) {
            lines.push(piece);
            piece = ch;
          } else {
            piece += ch;
          }
        }
        current = piece;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : ['-'];
}

function primaryOfficeBearerRole(principal) {
  const roles = Array.isArray(principal?.roles) ? principal.roles : [];
  const ob = roles.find((r) => OFFICE_BEARER_ROLES.includes(r));
  return ob || roles[0] || 'unknown';
}

function assertCanGenerateTransferStatement(principal) {
  if (!principal || !principal.email || !principal.uid) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const decision = canPerform(principal, CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED);
  if (!decision.allowed) {
    throw httpError(403, `Forbidden: ${decision.reason}`, decision.reason);
  }
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
  if (!isOfficeBearer) {
    if (roles.includes('super_admin')) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }
  return true;
}

function assertCanPreviewTransferStatementQueue(principal) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const allowed =
    canPerform(principal, CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED).allowed ||
    canPerform(principal, CAPABILITIES.PAYMENTS_INITIATE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  if (!allowed) {
    const roles = Array.isArray(principal.roles) ? principal.roles : [];
    if (roles.includes('super_admin') && !principal.hasOfficeBearerRole) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(
      403,
      'Your account does not have permission to view Bank Transfer Statement queues.',
      'missing-capability'
    );
  }
  return true;
}

function normalizeScopedClaimIds(rawClaimIds) {
  if (rawClaimIds === undefined || rawClaimIds === null) return [];
  if (!Array.isArray(rawClaimIds)) {
    throw httpError(400, 'claimIds must be an array of claim IDs.', 'invalid-claim-ids');
  }
  const unique = [];
  const seen = new Set();
  for (const raw of rawClaimIds) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || id.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(id)) {
      throw httpError(400, `Invalid claimId "${String(raw)}".`, 'invalid-claim-id');
    }
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  if (unique.length > MAX_SCOPED_CLAIM_IDS) {
    throw httpError(
      400,
      `A scoped Bank Transfer Statement can evaluate at most ${MAX_SCOPED_CLAIM_IDS} claims at once.`,
      'too-many-claims'
    );
  }
  return unique;
}

function buildSuggestedEftReference(claims = [], statementId = '') {
  if (claims.length === 1) {
    const num = String(claims[0]?.claimNumber || claims[0]?.id || '').trim();
    // Produce an 18-char-friendly BECS/NetBank reference while keeping human readability.
    const compact = num.replace(/^EXP-FY(\d{4})-(\d{2})-/, 'EXP$1-$2-');
    return `MWA ${compact}`.slice(0, 18);
  }
  const shortStmt = String(statementId || 'BATCH').replace(/^BTS-/, '');
  return `MWA ${shortStmt}`.slice(0, 18);
}

function summarizeConstitutionalProvenance(claim, policyGate) {
  const summary = claim.approvalSummary || {};
  const parts = [];
  const firstOb =
    summary.approvers?.[0]?.email || claim.approvedByEmail || 'Office Bearer approved';
  parts.push(`1st OB: ${firstOb}`);

  const expGate = policyGate?.payabilityGate?.expenditureAuthorisation;
  if (expGate?.type === 'ec_resolution') {
    if (claim.constitutionalGate?.ecMinutesRef) {
      parts.push(`EC: ${claim.constitutionalGate.ecMinutesRef}`);
    }
  } else if (summary.coAuthorisedByEmail) {
    parts.push(`2nd OB: ${summary.coAuthorisedByEmail}`);
  } else if ((summary.approvers || []).length >= 2) {
    parts.push(`2nd OB: ${summary.approvers[1].email}`);
  }

  const payGate = policyGate?.payabilityGate?.paymentAuthorisation;
  if (payGate?.required && summary.paymentAuthorisedByEmail) {
    parts.push(`Dual Pay: ${summary.paymentAuthorisedByEmail}`);
  }
  return parts.join(' · ');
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

async function resolvePayeeIdForClaim(claim, supplierPayeeBySupplierId) {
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

async function evaluateTransferStatementData(
  db,
  principal,
  {
    claimIds = null,
    portfolioId = null,
    settlementMode = null,
    statementId = 'PREVIEW',
    decryptUnmasked = false,
    rawSecret = '',
    env = process.env
  } = {}
) {
  const scopedIds = normalizeScopedClaimIds(claimIds);
  const scopeMode = scopedIds.length > 0 ? 'scoped' : 'queue';
  const cleanPortfolioId =
    typeof portfolioId === 'string' && portfolioId.trim() ? portfolioId.trim() : null;
  const cleanSettlementMode =
    typeof settlementMode === 'string' && settlementMode.trim() ? settlementMode.trim() : null;

  if (cleanSettlementMode && !Object.hasOwn(SETTLEMENT_MODE_LABELS, cleanSettlementMode)) {
    throw httpError(400, 'Unsupported settlementMode filter.', 'invalid-settlement-mode');
  }

  const expensesCol = expensesCollection('expenses', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const suppliersCol = expensesCollection('suppliers', env);

  const [activePolicy, departmentMap] = await Promise.all([
    loadActiveApprovalPolicy(db, { env, autoSeed: true }),
    loadDepartmentMap(db)
  ]);

  let rawClaims = [];
  if (scopeMode === 'scoped') {
    const snaps = await Promise.all(scopedIds.map((id) => db.doc(`${expensesCol}/${id}`).get()));
    for (let i = 0; i < snaps.length; i += 1) {
      const snap = snaps[i];
      if (!snap.exists) {
        throw httpError(404, `Expense claim "${scopedIds[i]}" was not found.`, 'not-found');
      }
      const data = { id: snap.id, ...snap.data() };
      if (data.status === 'draft') {
        throw httpError(
          400,
          `Unsubmitted draft claim "${data.claimNumber || snap.id}" cannot be included in a Bank Transfer Statement.`,
          'draft-claim-prohibited'
        );
      }
      rawClaims.push(data);
    }
    if (cleanPortfolioId) {
      rawClaims = rawClaims.filter((c) => c.portfolioId === cleanPortfolioId);
    }
    if (cleanSettlementMode) {
      rawClaims = rawClaims.filter((c) => c.settlementMode === cleanSettlementMode);
    }
  } else {
    const fetched = await listScopedExpenses(db, principal, {
      portfolioId: cleanPortfolioId,
      limit: 200,
      env
    });
    const queueCandidateStatuses = new Set(['payable', 'partially_paid', 'approved']);
    rawClaims = fetched.filter((c) => c && queueCandidateStatuses.has(c.status));
    if (cleanSettlementMode) {
      rawClaims = rawClaims.filter((c) => c.settlementMode === cleanSettlementMode);
    }
  }

  const serializedClaims = rawClaims.map((raw) => serializeClaim(raw));
  serializedClaims.sort((a, b) =>
    String(a.claimNumber || a.id).localeCompare(String(b.claimNumber || b.id), 'en-AU')
  );

  // Batch-resolve supplier -> payeeVaultId mappings if any direct_supplier_invoice claims lack payeeVaultId.
  const supplierIds = new Set();
  for (const c of serializedClaims) {
    if (!c.payeeVaultId && c.settlementMode === 'direct_supplier_invoice' && c.supplierId) {
      supplierIds.add(c.supplierId);
    }
  }
  const supplierPayeeBySupplierId = new Map();
  if (supplierIds.size > 0) {
    await Promise.all(
      [...supplierIds].map(async (sid) => {
        try {
          const snap = await db.doc(`${suppliersCol}/${sid}`).get();
          if (snap.exists && snap.data()?.payeeVaultId) {
            supplierPayeeBySupplierId.set(sid, snap.data().payeeVaultId);
          }
        } catch {
          // Non-fatal fallback.
        }
      })
    );
  }

  // Batch-load all referenced payeeVault envelopes.
  const payeeIds = new Set();
  const claimPayeeIdMap = new Map();
  for (const c of serializedClaims) {
    const pid = await resolvePayeeIdForClaim(c, supplierPayeeBySupplierId);
    if (pid) {
      payeeIds.add(pid);
      claimPayeeIdMap.set(c.id, pid);
    }
  }

  const payeeDocById = new Map();
  if (payeeIds.size > 0) {
    await Promise.all(
      [...payeeIds].map(async (pid) => {
        const snap = await db.doc(`${payeeCol}/${pid}`).get();
        if (snap.exists) {
          payeeDocById.set(pid, { id: snap.id, ...snap.data() });
        }
      })
    );
  }

  const payableItems = [];
  const excludedItems = [];
  const payeeGroupMap = new Map();

  for (const claim of serializedClaims) {
    const portfolioName = departmentMap.get(claim.portfolioId) || claim.portfolioId || '—';
    const payeeId = claimPayeeIdMap.get(claim.id) || null;
    const payeeDoc = payeeId ? payeeDocById.get(payeeId) || null : null;
    const payeeStatus = payeeDoc?.verificationStatus || null;
    const outstandingAmountCents = Math.max(
      0,
      Number(claim.totalAmountCents || 0) - Number(claim.paidAmountCents || 0)
    );

    const policyGate = evaluateClaimPolicyGate(
      {
        totalAmountCents: claim.totalAmountCents,
        settlementMode: claim.settlementMode,
        constitutionalGate: claim.constitutionalGate,
        payeeStatus
      },
      activePolicy
    );

    // 1. Non-payout Acquittal claims: explicitly listed in Excluded Claims & Reasons.
    if (claim.settlementMode === 'already_paid_acquittal') {
      excludedItems.push({
        claim,
        portfolioName,
        outstandingAmountCents: 0,
        exclusionCode: 'acquittal_no_payout',
        reasons: ['No EFT bank transfer required — Already Paid by MWA / Petty Cash Acquittal.'],
        policyGate
      });
      continue;
    }

    // 2. Non-payable lifecycle statuses.
    if (
      claim.status === 'payment_initiated' ||
      claim.status === 'paid' ||
      claim.status === 'reconciled' ||
      outstandingAmountCents <= 0
    ) {
      excludedItems.push({
        claim,
        portfolioName,
        outstandingAmountCents,
        exclusionCode: 'already_paid_or_initiated',
        reasons: [
          `Excluded from new EFT batch — claim status is "${claim.status}" (remaining unpaid balance ${formatAudCents(outstandingAmountCents)}).`
        ],
        policyGate
      });
      continue;
    }

    if (claim.status !== 'payable' && claim.status !== 'partially_paid') {
      const reasons = [];
      if (claim.status !== 'approved') {
        reasons.push(
          `Awaiting initial Office Bearer approval (current status: "${claim.status}").`
        );
      }
      for (const reqReason of policyGate.payabilityGate.missingRequirements) {
        reasons.push(reqReason);
      }
      if (reasons.length === 0) {
        reasons.push(`Claim status "${claim.status}" is not yet promoted to Payable.`);
      }
      excludedItems.push({
        claim,
        portfolioName,
        outstandingAmountCents,
        exclusionCode: claim.status === 'approved' ? 'awaiting_payability_gate' : 'not_approved',
        reasons,
        policyGate
      });
      continue;
    }

    // 3. Defense-in-depth live Two-Step Constitutional Gate & Payee Verification re-check!
    if (!policyGate.payabilityGate.payableReady || !payeeDoc || payeeStatus !== 'verified') {
      const reasons = [...policyGate.payabilityGate.missingRequirements];
      if (!payeeDoc) {
        if (!reasons.some((r) => r.toLowerCase().includes('payee'))) {
          reasons.push('Verified payee bank vault record is missing.');
        }
      } else if (payeeStatus !== 'verified') {
        if (!reasons.some((r) => r.toLowerCase().includes('payee'))) {
          reasons.push(`Payee bank record status is "${payeeStatus}" (must be verified).`);
        }
      }
      excludedItems.push({
        claim,
        portfolioName,
        outstandingAmountCents,
        exclusionCode: 'live_gate_blocked',
        reasons:
          reasons.length > 0
            ? reasons
            : ['Blocked by live Constitutional Payability Gate re-verification.'],
        policyGate
      });
      continue;
    }

    // 4. Verified & Gate-Cleared Payable Claim!
    let unmaskedBank = null;
    if (decryptUnmasked) {
      unmaskedBank = decryptPayeeBankDetails(payeeDoc.encryptedPayload, {
        payeeId: payeeDoc.id,
        ownerType: payeeDoc.ownerType,
        ownerId: payeeDoc.ownerId,
        rawSecret,
        env
      });
    }

    const payeeDisplayLabel =
      claim.settlementMode === 'direct_supplier_invoice'
        ? claim.supplierName || payeeDoc.ownerDisplayName || payeeDoc.ownerId
        : claim.claimantDisplayName ||
          payeeDoc.ownerDisplayName ||
          claim.claimantEmail ||
          payeeDoc.ownerEmail;

    const itemEntry = {
      claim,
      portfolioName,
      payeeId: payeeDoc.id,
      payeeOwnerType: payeeDoc.ownerType,
      payeeDisplayLabel,
      maskedAccountHolder: payeeDoc.maskedAccountHolder || '',
      maskedBsb: payeeDoc.maskedBsb || '',
      maskedAccountNumber: payeeDoc.maskedAccountNumber || '',
      verifiedByEmail: payeeDoc.verifiedByEmail || null,
      outstandingAmountCents,
      provenanceSummary: summarizeConstitutionalProvenance(claim, policyGate),
      policyGate
    };
    payableItems.push(itemEntry);

    if (!payeeGroupMap.has(payeeDoc.id)) {
      payeeGroupMap.set(payeeDoc.id, {
        payeeId: payeeDoc.id,
        ownerType: payeeDoc.ownerType,
        payeeDisplayLabel,
        payeeEmail: payeeDoc.ownerEmail || claim.claimantEmail || '',
        maskedAccountHolder: payeeDoc.maskedAccountHolder || '',
        maskedBsb: payeeDoc.maskedBsb || '',
        maskedAccountNumber: payeeDoc.maskedAccountNumber || '',
        verifiedByEmail: payeeDoc.verifiedByEmail || null,
        unmaskedBank,
        claims: [],
        totalPayableCents: 0
      });
    }
    const group = payeeGroupMap.get(payeeDoc.id);
    group.claims.push({
      id: claim.id,
      claimNumber: claim.claimNumber,
      incurredDate: claim.incurredDate,
      portfolioName,
      outstandingAmountCents
    });
    group.totalPayableCents += outstandingAmountCents;
  }

  const payeeGroups = [...payeeGroupMap.values()].map((g) => ({
    ...g,
    claimCount: g.claims.length,
    claimNumbers: g.claims.map((c) => c.claimNumber),
    suggestedBankReference: buildSuggestedEftReference(g.claims, statementId)
  }));

  const totalPayableCents = payableItems.reduce((sum, x) => sum + x.outstandingAmountCents, 0);
  const totalExcludedCents = excludedItems.reduce(
    (sum, x) => sum + Number(x.claim.totalAmountCents || 0),
    0
  );

  return {
    scopeMode,
    scopedIds,
    portfolioFilter: cleanPortfolioId,
    settlementModeFilter: cleanSettlementMode,
    activePolicy,
    payableItems,
    payeeGroups,
    excludedItems,
    totals: {
      evaluatedClaimCount: serializedClaims.length,
      payableClaimCount: payableItems.length,
      payablePayeeCount: payeeGroups.length,
      totalPayableCents,
      excludedClaimCount: excludedItems.length,
      totalExcludedCents
    }
  };
}

// Masked preview endpoint (`GET /api/expenses/transfer-statements/preview`) — NEVER decrypts vault.
async function previewTransferStatementQueue(
  db,
  principal,
  { claimIds = null, portfolioId = null, settlementMode = null, env = process.env } = {}
) {
  assertCanPreviewTransferStatementQueue(principal);

  const data = await evaluateTransferStatementData(db, principal, {
    claimIds,
    portfolioId,
    settlementMode,
    statementId: 'PREVIEW',
    decryptUnmasked: false,
    env
  });

  const canGenerateUnmasked = canPerform(
    principal,
    CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED
  ).allowed;

  return {
    scopeMode: data.scopeMode,
    portfolioFilter: data.portfolioFilter,
    settlementModeFilter: data.settlementModeFilter,
    activePolicy: {
      id: data.activePolicy.id,
      policyVersion: data.activePolicy.policyVersion,
      twoOfficeBearerThresholdCents: data.activePolicy.twoOfficeBearerThresholdCents,
      ecResolutionThresholdCents: data.activePolicy.ecResolutionThresholdCents,
      dualSignatoryThresholdCents: data.activePolicy.dualSignatoryThresholdCents
    },
    canGenerateUnmasked,
    totals: data.totals,
    payeeGroups: data.payeeGroups.map((g) => ({
      payeeId: g.payeeId,
      ownerType: g.ownerType,
      payeeDisplayLabel: g.payeeDisplayLabel,
      payeeEmail: g.payeeEmail,
      maskedAccountHolder: g.maskedAccountHolder,
      maskedBsb: g.maskedBsb,
      maskedAccountNumber: g.maskedAccountNumber,
      verifiedByEmail: g.verifiedByEmail,
      claimCount: g.claimCount,
      claimNumbers: g.claimNumbers,
      suggestedBankReference: g.suggestedBankReference,
      totalPayableCents: g.totalPayableCents
    })),
    payableItems: data.payableItems.map((item) => ({
      claim: item.claim,
      portfolioName: item.portfolioName,
      payeeId: item.payeeId,
      payeeDisplayLabel: item.payeeDisplayLabel,
      maskedBsb: item.maskedBsb,
      maskedAccountNumber: item.maskedAccountNumber,
      verifiedByEmail: item.verifiedByEmail,
      outstandingAmountCents: item.outstandingAmountCents,
      provenanceSummary: item.provenanceSummary
    })),
    excludedItems: data.excludedItems.map((item) => ({
      claim: item.claim,
      portfolioName: item.portfolioName,
      outstandingAmountCents: item.outstandingAmountCents,
      exclusionCode: item.exclusionCode,
      reasons: item.reasons
    }))
  };
}

// Pure server-side A4 vector PDF renderer (`pdf-lib`) for restricted Bank Transfer Statements.
async function renderTransferStatementPdf({
  statementId,
  actor,
  actorRole,
  scopeMode,
  activePolicy,
  payeeGroups = [],
  payableItems = [],
  excludedItems = [],
  totals,
  environment = 'uat',
  generatedAt = new Date()
}) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsi(`MWA Bank Transfer Statement - ${statementId}`));
  pdfDoc.setAuthor('Muhammadi Welfare Association');
  pdfDoc.setSubject('Restricted Bank Transfer Statement (Authorised Office Bearers Only)');
  pdfDoc.setCreator('MWA Expenses Management');
  pdfDoc.setProducer('MWA Expenses Management (pdf-lib vector)');
  pdfDoc.setCreationDate(generatedAt);
  pdfDoc.setModificationDate(generatedAt);

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontOblique = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  let embeddedLogo = null;
  const logoBytes = loadMwaLogoBytes();
  if (logoBytes) {
    try {
      embeddedLogo = await pdfDoc.embedPng(logoBytes);
    } catch {
      embeddedLogo = null;
    }
  }

  const PAGE_W = 595.28; // A4 portrait width (pt)
  const PAGE_H = 841.89; // A4 portrait height (pt)
  const MARGIN = 38;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const FOOTER_Y = 50;
  const MIN_Y = FOOTER_Y + 26;

  const pages = [];

  function drawHeaderOnPage(page, isContinuation = false) {
    const topY = PAGE_H - 32;
    let textStartX = MARGIN;

    if (embeddedLogo) {
      const logoH = 40;
      const logoW = (logoH * embeddedLogo.width) / embeddedLogo.height;
      page.drawImage(embeddedLogo, {
        x: MARGIN,
        y: topY - logoH,
        width: logoW,
        height: logoH
      });
      textStartX = MARGIN + logoW + 10;
    }

    page.drawText('Muhammadi Welfare Association', {
      x: textStartX,
      y: topY - 16,
      size: 15.5,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    page.drawText(sanitizeWinAnsi('FAITH  ·  KNOWLEDGE  ·  COMMUNITY'), {
      x: textStartX,
      y: topY - 29,
      size: 7.4,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    const right1 = sanitizeWinAnsi('RESTRICTED · OFFICE BEARERS ONLY');
    const right2 = sanitizeWinAnsi('KEMPS CREEK · NSW 2178 · Australia');
    page.drawText(right1, {
      x: PAGE_W - MARGIN - fontBold.widthOfTextAtSize(right1, 7.3),
      y: topY - 14,
      size: 7.3,
      font: fontBold,
      color: PDF_COLORS.warnInk
    });
    page.drawText(right2, {
      x: PAGE_W - MARGIN - fontRegular.widthOfTextAtSize(right2, 7.3),
      y: topY - 26,
      size: 7.3,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    const ruleY = topY - 47;
    page.drawLine({
      start: { x: MARGIN, y: ruleY },
      end: { x: PAGE_W - MARGIN, y: ruleY },
      thickness: 1,
      color: PDF_COLORS.line
    });

    if (environment !== 'production') {
      const badgeLabel = 'UAT TEST ENVIRONMENT';
      const badgeW = fontBold.widthOfTextAtSize(badgeLabel, 7) + 14;
      const badgeX = PAGE_W - MARGIN - badgeW;
      const badgeY = ruleY + 5;
      page.drawRectangle({
        x: badgeX,
        y: badgeY,
        width: badgeW,
        height: 14,
        color: PDF_COLORS.uatBg,
        borderColor: PDF_COLORS.uatInk,
        borderWidth: 0.6
      });
      page.drawText(badgeLabel, {
        x: badgeX + 7,
        y: badgeY + 4.2,
        size: 7,
        font: fontBold,
        color: PDF_COLORS.uatInk
      });
    }

    if (isContinuation) {
      const contText = sanitizeWinAnsi(
        `Restricted Bank Transfer Statement (continued) · ${statementId}`
      );
      page.drawText(contText, {
        x: MARGIN,
        y: ruleY - 17,
        size: 9.2,
        font: fontBold,
        color: PDF_COLORS.primary
      });
      return ruleY - 28;
    }

    const bannerH = 62;
    const bannerY = ruleY - 10 - bannerH;
    page.drawRectangle({
      x: MARGIN,
      y: bannerY,
      width: CONTENT_W,
      height: bannerH,
      color: PDF_COLORS.softBg,
      borderColor: PDF_COLORS.primary,
      borderWidth: 0.9
    });

    page.drawText(
      sanitizeWinAnsi('BANK TRANSFER STATEMENT  ·  MANUAL EFT AUTHORISATION SCHEDULE'),
      {
        x: MARGIN + 12,
        y: bannerY + bannerH - 15,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.primary
      }
    );
    page.drawText('Restricted Bank Transfer Statement', {
      x: MARGIN + 12,
      y: bannerY + bannerH - 33,
      size: 13.5,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    const scopeSubtitle =
      scopeMode === 'scoped'
        ? 'Scoped post-approval statement (unmasked verified payee EFT details + gate exclusions)'
        : 'Payable EFT queue snapshot (unmasked verified payee EFT details + gate exclusions)';
    page.drawText(sanitizeWinAnsi(scopeSubtitle), {
      x: MARGIN + 12,
      y: bannerY + 11,
      size: 8.2,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    const refLabel = sanitizeWinAnsi(statementId);
    const policyLabel = sanitizeWinAnsi(`Approval Policy v${activePolicy?.policyVersion ?? 1}`);
    page.drawText(refLabel, {
      x: PAGE_W - MARGIN - 12 - fontBold.widthOfTextAtSize(refLabel, 10.5),
      y: bannerY + bannerH - 27,
      size: 10.5,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    page.drawText(policyLabel, {
      x: PAGE_W - MARGIN - 12 - fontRegular.widthOfTextAtSize(policyLabel, 7.8),
      y: bannerY + 11,
      size: 7.8,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    return bannerY - 14;
  }

  function addPage(isContinuation = false) {
    const p = pdfDoc.addPage([PAGE_W, PAGE_H]);
    pages.push(p);
    const nextY = drawHeaderOnPage(p, isContinuation);
    return { page: p, y: nextY };
  }

  let { page, y } = addPage(false);

  function ensureSpace(requiredHeight) {
    if (y - requiredHeight < MIN_Y) {
      const next = addPage(true);
      page = next.page;
      y = next.y;
    }
  }

  function drawSectionTitle(label) {
    ensureSpace(24);
    page.drawText(sanitizeWinAnsi(label.toUpperCase()), {
      x: MARGIN,
      y: y - 10,
      size: 8.2,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    page.drawLine({
      start: { x: MARGIN, y: y - 14 },
      end: { x: PAGE_W - MARGIN, y: y - 14 },
      thickness: 0.7,
      color: PDF_COLORS.line
    });
    y -= 21;
  }

  // 1. Statement & Governance Summary
  drawSectionTitle('1. Statement & Governance Summary');

  const summaryRows = [
    [
      'Statement Reference',
      statementId,
      'Environment',
      environment === 'production' ? 'Production Finance' : 'UAT Test Sandbox'
    ],
    [
      'Generated By',
      `${normalizeEmail(actor?.email || '')} (${actorRole})`,
      'Generated At',
      formatSydneyTimestamp(generatedAt)
    ],
    [
      'Payable EFT Total',
      `${formatAudCents(totals.totalPayableCents)} (${totals.payableClaimCount} claims / ${totals.payablePayeeCount} payees)`,
      'Excluded / Gated',
      `${totals.excludedClaimCount} claims (${formatAudCents(totals.totalExcludedCents)})`
    ],
    [
      'Constitutional Thresholds',
      `<= ${formatAudCents(activePolicy.twoOfficeBearerThresholdCents)} 2-OB · > ${formatAudCents(activePolicy.ecResolutionThresholdCents)} EC`,
      'Dual Payment Auth',
      `Required above ${formatAudCents(activePolicy.dualSignatoryThresholdCents)}`
    ]
  ];

  const colW = CONTENT_W / 2;
  const rowH = 18;
  const boxH = summaryRows.length * rowH + 10;
  ensureSpace(boxH + 10);
  page.drawRectangle({
    x: MARGIN,
    y: y - boxH,
    width: CONTENT_W,
    height: boxH,
    borderColor: PDF_COLORS.line,
    borderWidth: 0.7,
    color: PDF_COLORS.white
  });

  let rowY = y - 13;
  for (const [k1, v1, k2, v2] of summaryRows) {
    page.drawText(sanitizeWinAnsi(`${k1}:`), {
      x: MARGIN + 8,
      y: rowY,
      size: 7.6,
      font: fontBold,
      color: PDF_COLORS.muted
    });
    page.drawText(sanitizeWinAnsi(String(v1 || '-').slice(0, 44)), {
      x: MARGIN + 102,
      y: rowY,
      size: 8,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    page.drawText(sanitizeWinAnsi(`${k2}:`), {
      x: MARGIN + colW + 8,
      y: rowY,
      size: 7.6,
      font: fontBold,
      color: PDF_COLORS.muted
    });
    page.drawText(sanitizeWinAnsi(String(v2 || '-').slice(0, 44)), {
      x: MARGIN + colW + 96,
      y: rowY,
      size: 8,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    rowY -= rowH;
  }
  y -= boxH + 12;

  // 2. Consolidated EFT Payment Schedule (By Verified Payee)
  drawSectionTitle('2. Consolidated EFT Payment Schedule (By Verified Payee)');

  if (payeeGroups.length === 0) {
    const emptyLines = wrapTextToLines(
      'No claims in this statement scope have cleared all Constitutional Payability Gates for EFT disbursement ($0.00 payable). Refer to Section 4 (Excluded Claims & Reasons) below for pending payee bank verifications, 2nd Office Bearer co-authorisations, EC resolution minutes, or non-EFT acquittals.',
      fontRegular,
      8.3,
      CONTENT_W - 20
    );
    const emptyBoxH = emptyLines.length * 12 + 16;
    ensureSpace(emptyBoxH + 10);
    page.drawRectangle({
      x: MARGIN,
      y: y - emptyBoxH,
      width: CONTENT_W,
      height: emptyBoxH,
      color: PDF_COLORS.uatBg,
      borderColor: PDF_COLORS.uatInk,
      borderWidth: 0.7
    });
    let ey = y - 13;
    for (const line of emptyLines) {
      page.drawText(line, {
        x: MARGIN + 10,
        y: ey,
        size: 8.3,
        font: fontRegular,
        color: PDF_COLORS.ink
      });
      ey -= 12;
    }
    y -= emptyBoxH + 12;
  } else {
    const pColIdxX = MARGIN + 6;
    const pColHolderX = MARGIN + 24;
    const pColBsbX = MARGIN + 194;
    const pColAcctX = MARGIN + 248;
    const pColRefX = MARGIN + 324;
    const pColAmtRight = PAGE_W - MARGIN - 8;

    function drawPayeeTableHeader() {
      ensureSpace(22);
      page.drawRectangle({
        x: MARGIN,
        y: y - 18,
        width: CONTENT_W,
        height: 18,
        color: PDF_COLORS.softBg,
        borderColor: PDF_COLORS.line,
        borderWidth: 0.6
      });
      page.drawText('#', {
        x: pColIdxX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText('Account Holder & Payee', {
        x: pColHolderX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText('BSB', {
        x: pColBsbX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText('Account #', {
        x: pColAcctX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText('EFT Ref & Claims', {
        x: pColRefX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      const amtHdr = 'EFT Total (AUD)';
      page.drawText(amtHdr, {
        x: pColAmtRight - fontBold.widthOfTextAtSize(amtHdr, 7.5),
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      y -= 18;
    }

    drawPayeeTableHeader();

    for (let i = 0; i < payeeGroups.length; i += 1) {
      const grp = payeeGroups[i];
      const bank = grp.unmaskedBank || {};
      const holderLines = wrapTextToLines(
        bank.accountHolder || grp.payeeDisplayLabel || '-',
        fontBold,
        8.2,
        164
      );
      const subPayeeLines = wrapTextToLines(
        `${grp.payeeDisplayLabel}${grp.payeeEmail && grp.payeeEmail !== grp.payeeDisplayLabel ? ` (${grp.payeeEmail})` : ''}`,
        fontRegular,
        7.4,
        164
      );
      const claimsLines = wrapTextToLines(
        `${grp.suggestedBankReference} · ${grp.claimNumbers.join(', ')}`,
        fontRegular,
        7.5,
        122
      );

      const leftCount = holderLines.length + subPayeeLines.length;
      const lineCount = Math.max(leftCount, claimsLines.length, 2);
      const itemH = Math.max(24, lineCount * 10.5 + 8);

      if (y - itemH < MIN_Y) {
        const next = addPage(true);
        page = next.page;
        y = next.y;
        drawPayeeTableHeader();
      }

      page.drawRectangle({
        x: MARGIN,
        y: y - itemH,
        width: CONTENT_W,
        height: itemH,
        borderColor: PDF_COLORS.line,
        borderWidth: 0.45,
        color: i % 2 === 1 ? PDF_COLORS.zebraBg : PDF_COLORS.white
      });

      page.drawText(String(i + 1), {
        x: pColIdxX,
        y: y - 12,
        size: 8,
        font: fontRegular,
        color: PDF_COLORS.muted
      });

      let hy = y - 12;
      for (const hl of holderLines) {
        page.drawText(hl, {
          x: pColHolderX,
          y: hy,
          size: 8.2,
          font: fontBold,
          color: PDF_COLORS.ink
        });
        hy -= 10.5;
      }
      for (const sl of subPayeeLines) {
        page.drawText(sl, {
          x: pColHolderX,
          y: hy,
          size: 7.4,
          font: fontRegular,
          color: PDF_COLORS.muted
        });
        hy -= 10;
      }

      page.drawText(sanitizeWinAnsi(bank.bsb || '-'), {
        x: pColBsbX,
        y: y - 12,
        size: 8.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText(sanitizeWinAnsi(bank.accountNumber || '-'), {
        x: pColAcctX,
        y: y - 12,
        size: 8.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });

      claimsLines.forEach((cl, idx) => {
        page.drawText(cl, {
          x: pColRefX,
          y: y - 12 - idx * 10.5,
          size: 7.5,
          font: idx === 0 ? fontBold : fontRegular,
          color: idx === 0 ? PDF_COLORS.ink : PDF_COLORS.muted
        });
      });

      const amtStr = formatAudCents(grp.totalPayableCents);
      page.drawText(amtStr, {
        x: pColAmtRight - fontBold.widthOfTextAtSize(amtStr, 8.6),
        y: y - 12,
        size: 8.6,
        font: fontBold,
        color: PDF_COLORS.primary
      });

      y -= itemH;
    }

    // Total EFT bar
    ensureSpace(26);
    page.drawRectangle({
      x: MARGIN,
      y: y - 20,
      width: CONTENT_W,
      height: 20,
      color: PDF_COLORS.softBg,
      borderColor: PDF_COLORS.primary,
      borderWidth: 0.8
    });
    page.drawText(
      sanitizeWinAnsi(
        `TOTAL AUTHORISED EFT DISBURSEMENT (${totals.payablePayeeCount} VERIFIED ${totals.payablePayeeCount === 1 ? 'PAYEE' : 'PAYEES'} · ${totals.payableClaimCount} ${totals.payableClaimCount === 1 ? 'CLAIM' : 'CLAIMS'})`
      ),
      {
        x: MARGIN + 10,
        y: y - 13,
        size: 8,
        font: fontBold,
        color: PDF_COLORS.primary
      }
    );
    const totalEftStr = formatAudCents(totals.totalPayableCents);
    page.drawText(totalEftStr, {
      x: pColAmtRight - fontBold.widthOfTextAtSize(totalEftStr, 9.2),
      y: y - 13,
      size: 9.2,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    y -= 30;
  }

  // 3. Itemised Payable Claims & Constitutional Provenance
  if (payableItems.length > 0) {
    drawSectionTitle('3. Itemised Payable Claims & Constitutional Provenance');

    const cColClaimX = MARGIN + 6;
    const cColDescX = MARGIN + 114;
    const cColGovX = MARGIN + 296;
    const cColAmtRight = PAGE_W - MARGIN - 8;

    function drawClaimsTableHeader() {
      ensureSpace(22);
      page.drawRectangle({
        x: MARGIN,
        y: y - 18,
        width: CONTENT_W,
        height: 18,
        color: PDF_COLORS.softBg,
        borderColor: PDF_COLORS.line,
        borderWidth: 0.6
      });
      page.drawText('Claim # & Date', {
        x: cColClaimX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText('Payee, Portfolio & Description', {
        x: cColDescX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText('Constitutional Gate Provenance', {
        x: cColGovX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      const hdrAmt = 'Payable (AUD)';
      page.drawText(hdrAmt, {
        x: cColAmtRight - fontBold.widthOfTextAtSize(hdrAmt, 7.5),
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      y -= 18;
    }

    drawClaimsTableHeader();

    for (let i = 0; i < payableItems.length; i += 1) {
      const item = payableItems[i];
      const c = item.claim;
      const modeShort =
        c.settlementMode === 'direct_supplier_invoice' ? 'Supplier Invoice' : 'Reimbursement';
      const descLines = wrapTextToLines(
        `${item.payeeDisplayLabel} · ${item.portfolioName} (${modeShort}) — ${c.description || '-'}`,
        fontRegular,
        7.6,
        176
      );
      const govLines = wrapTextToLines(
        `${item.provenanceSummary}${item.verifiedByEmail ? ` · Bank verified: ${item.verifiedByEmail}` : ''}`,
        fontRegular,
        7.4,
        154
      );
      const lineCount = Math.max(descLines.length, govLines.length, 2);
      const itemH = Math.max(22, lineCount * 10.2 + 8);

      if (y - itemH < MIN_Y) {
        const next = addPage(true);
        page = next.page;
        y = next.y;
        drawClaimsTableHeader();
      }

      page.drawRectangle({
        x: MARGIN,
        y: y - itemH,
        width: CONTENT_W,
        height: itemH,
        borderColor: PDF_COLORS.line,
        borderWidth: 0.4,
        color: i % 2 === 1 ? PDF_COLORS.zebraBg : PDF_COLORS.white
      });

      page.drawText(sanitizeWinAnsi(c.claimNumber || c.id), {
        x: cColClaimX,
        y: y - 11.5,
        size: 7.8,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText(sanitizeWinAnsi(c.incurredDate || '-'), {
        x: cColClaimX,
        y: y - 21.5,
        size: 7.2,
        font: fontRegular,
        color: PDF_COLORS.muted
      });

      descLines.forEach((dl, idx) => {
        page.drawText(dl, {
          x: cColDescX,
          y: y - 11.5 - idx * 10.2,
          size: 7.6,
          font: fontRegular,
          color: PDF_COLORS.ink
        });
      });

      govLines.forEach((gl, idx) => {
        page.drawText(gl, {
          x: cColGovX,
          y: y - 11.5 - idx * 10.2,
          size: 7.4,
          font: fontRegular,
          color: PDF_COLORS.muted
        });
      });

      const amtStr = formatAudCents(item.outstandingAmountCents);
      page.drawText(amtStr, {
        x: cColAmtRight - fontBold.widthOfTextAtSize(amtStr, 8),
        y: y - 11.5,
        size: 8,
        font: fontBold,
        color: PDF_COLORS.ink
      });

      y -= itemH;
    }
    y -= 12;
  }

  // 4. Excluded Claims & Reasons
  drawSectionTitle(
    payableItems.length > 0
      ? '4. Excluded Claims & Reasons (Omitted from EFT Disbursement)'
      : '3. Excluded Claims & Reasons (Omitted from EFT Disbursement)'
  );

  if (excludedItems.length === 0) {
    ensureSpace(24);
    page.drawRectangle({
      x: MARGIN,
      y: y - 20,
      width: CONTENT_W,
      height: 20,
      color: PDF_COLORS.white,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.6
    });
    page.drawText(
      'None — every evaluated claim in this statement scope satisfied all Constitutional Payability Gates.',
      {
        x: MARGIN + 10,
        y: y - 13,
        size: 8,
        font: fontRegular,
        color: PDF_COLORS.muted
      }
    );
    y -= 28;
  } else {
    const eColClaimX = MARGIN + 6;
    const eColWhoX = MARGIN + 112;
    const eColReasonX = MARGIN + 252;
    const eColAmtRight = PAGE_W - MARGIN - 8;

    function drawExcludedHeader() {
      ensureSpace(22);
      page.drawRectangle({
        x: MARGIN,
        y: y - 18,
        width: CONTENT_W,
        height: 18,
        color: PDF_COLORS.warnBg,
        borderColor: PDF_COLORS.line,
        borderWidth: 0.6
      });
      page.drawText('Claim # & Status', {
        x: eColClaimX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.warnInk
      });
      page.drawText('Claimant / Supplier & Mode', {
        x: eColWhoX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.warnInk
      });
      page.drawText('Exclusion / Missing Gate Reasons', {
        x: eColReasonX,
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.warnInk
      });
      const hdrAmt = 'Claimed (AUD)';
      page.drawText(hdrAmt, {
        x: eColAmtRight - fontBold.widthOfTextAtSize(hdrAmt, 7.5),
        y: y - 12,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.warnInk
      });
      y -= 18;
    }

    drawExcludedHeader();

    for (let i = 0; i < excludedItems.length; i += 1) {
      const ex = excludedItems[i];
      const c = ex.claim;
      const whoText = `${c.supplierName || c.claimantDisplayName || c.claimantEmail} · ${SETTLEMENT_MODE_LABELS[c.settlementMode] || c.settlementMode}`;
      const whoLines = wrapTextToLines(whoText, fontRegular, 7.5, 134);
      const reasonLines = wrapTextToLines(ex.reasons.join(' | '), fontRegular, 7.6, 198);
      const lineCount = Math.max(whoLines.length, reasonLines.length, 2);
      const itemH = Math.max(22, lineCount * 10.2 + 8);

      if (y - itemH < MIN_Y) {
        const next = addPage(true);
        page = next.page;
        y = next.y;
        drawExcludedHeader();
      }

      page.drawRectangle({
        x: MARGIN,
        y: y - itemH,
        width: CONTENT_W,
        height: itemH,
        borderColor: PDF_COLORS.line,
        borderWidth: 0.4,
        color: i % 2 === 1 ? PDF_COLORS.zebraBg : PDF_COLORS.white
      });

      page.drawText(sanitizeWinAnsi(c.claimNumber || c.id), {
        x: eColClaimX,
        y: y - 11.5,
        size: 7.8,
        font: fontBold,
        color: PDF_COLORS.ink
      });
      page.drawText(sanitizeWinAnsi(c.status), {
        x: eColClaimX,
        y: y - 21.5,
        size: 7.1,
        font: fontRegular,
        color: PDF_COLORS.warnInk
      });

      whoLines.forEach((wl, idx) => {
        page.drawText(wl, {
          x: eColWhoX,
          y: y - 11.5 - idx * 10.2,
          size: 7.5,
          font: fontRegular,
          color: PDF_COLORS.ink
        });
      });

      reasonLines.forEach((rl, idx) => {
        page.drawText(rl, {
          x: eColReasonX,
          y: y - 11.5 - idx * 10.2,
          size: 7.6,
          font: fontRegular,
          color: PDF_COLORS.warnInk
        });
      });

      const amtStr = formatAudCents(c.totalAmountCents);
      page.drawText(amtStr, {
        x: eColAmtRight - fontRegular.widthOfTextAtSize(amtStr, 7.8),
        y: y - 11.5,
        size: 7.8,
        font: fontRegular,
        color: PDF_COLORS.muted
      });

      y -= itemH;
    }
    y -= 12;
  }

  // Restricted Handling & Dual-Signatory Notice
  const noticeText = `RESTRICTED FINANCIAL GOVERNANCE NOTICE: Unmasked payee BSB and account numbers on this statement were decrypted strictly in server memory for ${normalizeEmail(actor?.email || '')} (${actorRole}) and recorded in immutable financeAudit (${statementId}). Do not forward unmasked copies outside authorised MWA Office Bearers (Treasurer, President, Secretary). Payouts exceeding ${formatAudCents(activePolicy.dualSignatoryThresholdCents)} require dual-signatory release in CBA NetBank / CommBiz.`;
  const noticeLines = wrapTextToLines(noticeText, fontOblique, 7.6, CONTENT_W - 18);
  const noticeH = noticeLines.length * 10.5 + 14;
  ensureSpace(noticeH + 6);
  page.drawRectangle({
    x: MARGIN,
    y: y - noticeH,
    width: CONTENT_W,
    height: noticeH,
    color: PDF_COLORS.softBg,
    borderColor: PDF_COLORS.line,
    borderWidth: 0.7
  });
  let ny = y - 11.5;
  for (const nl of noticeLines) {
    page.drawText(nl, {
      x: MARGIN + 9,
      y: ny,
      size: 7.6,
      font: fontOblique,
      color: PDF_COLORS.muted
    });
    ny -= 10.5;
  }

  // Footers across all pages
  const totalPages = pages.length;
  const genDateShort = sanitizeWinAnsi(formatSydneyTimestamp(generatedAt));
  pages.forEach((p, idx) => {
    p.drawLine({
      start: { x: MARGIN, y: FOOTER_Y + 13 },
      end: { x: PAGE_W - MARGIN, y: FOOTER_Y + 13 },
      thickness: 0.7,
      color: PDF_COLORS.line
    });
    p.drawText(sanitizeWinAnsi(`RESTRICTED · MWA BANK TRANSFER STATEMENT · ${statementId}`), {
      x: MARGIN,
      y: FOOTER_Y,
      size: 7.5,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    const pageLabel = sanitizeWinAnsi(`${genDateShort}  ·  Page ${idx + 1} of ${totalPages}`);
    p.drawText(pageLabel, {
      x: PAGE_W - MARGIN - fontRegular.widthOfTextAtSize(pageLabel, 7.5),
      y: FOOTER_Y,
      size: 7.5,
      font: fontRegular,
      color: PDF_COLORS.muted
    });
  });

  const saved = await pdfDoc.save();
  return Buffer.from(saved);
}

// Restricted endpoint (`POST /api/expenses/transfer-statements`) — Office Bearers only.
async function generateTransferStatementPdf(
  db,
  {
    actor,
    claimIds = null,
    portfolioId = null,
    settlementMode = null,
    note = '',
    idempotencyKey = null,
    rawSecret = '',
    generatedAt = new Date(),
    env = process.env
  } = {}
) {
  assertCanGenerateTransferStatement(actor);

  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  const statementId = buildStatementReferenceId(generatedAt);
  const environment = expensesEnvironment(env);
  const actorRole = primaryOfficeBearerRole(actor);

  const evaluated = await evaluateTransferStatementData(db, actor, {
    claimIds,
    portfolioId,
    settlementMode,
    statementId,
    decryptUnmasked: true,
    rawSecret,
    env
  });

  if (evaluated.payableItems.length === 0 && evaluated.excludedItems.length === 0) {
    throw httpError(
      400,
      'No approved or payable claims match the requested Bank Transfer Statement scope.',
      'no-claims-in-scope'
    );
  }

  const pdfBuffer = await renderTransferStatementPdf({
    statementId,
    actor,
    actorRole,
    scopeMode: evaluated.scopeMode,
    activePolicy: evaluated.activePolicy,
    payeeGroups: evaluated.payeeGroups,
    payableItems: evaluated.payableItems,
    excludedItems: evaluated.excludedItems,
    totals: evaluated.totals,
    environment,
    generatedAt
  });

  const pdfSha256 = createHash('sha256').update(pdfBuffer).digest('hex');

  const auditAfter = {
    statementId,
    scopeMode: evaluated.scopeMode,
    portfolioFilter: evaluated.portfolioFilter,
    settlementModeFilter: evaluated.settlementModeFilter,
    policyVersion: evaluated.activePolicy.policyVersion,
    payableClaimCount: evaluated.totals.payableClaimCount,
    payablePayeeCount: evaluated.totals.payablePayeeCount,
    totalPayableCents: evaluated.totals.totalPayableCents,
    payableClaimIds: evaluated.payableItems.map((x) => x.claim.id),
    payableClaimNumbers: evaluated.payableItems.map((x) => x.claim.claimNumber),
    excludedClaimCount: evaluated.totals.excludedClaimCount,
    totalExcludedCents: evaluated.totals.totalExcludedCents,
    excludedClaims: evaluated.excludedItems.map((x) => ({
      claimId: x.claim.id,
      claimNumber: x.claim.claimNumber,
      status: x.claim.status,
      exclusionCode: x.exclusionCode,
      amountCents: x.claim.totalAmountCents,
      reasons: x.reasons
    })),
    pdfSha256,
    pdfSizeBytes: pdfBuffer.length
  };

  // Defense-in-depth guarantee: zero unmasked bank details can ever enter financeAudit.
  assertNoPlaintextBankSecrets(auditAfter, 'transferStatementAudit');

  const defaultAuditNote =
    cleanNote ||
    `Generated restricted Bank Transfer Statement ${statementId} (${evaluated.totals.payableClaimCount} payable / ${formatAudCents(evaluated.totals.totalPayableCents)}, ${evaluated.totals.excludedClaimCount} excluded)`;

  const { auditId } = await db.runTransaction(async (tx) =>
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'transferStatements',
        entityId: statementId,
        entityVersion: 1,
        action: 'transferStatement.generated',
        actor,
        idempotencyKey: cleanIdemKey,
        note: defaultAuditNote,
        before: null,
        after: auditAfter,
        timestamp: FieldValue.serverTimestamp()
      },
      env
    )
  );

  return {
    statementId,
    fileName: `MWA-Bank-Transfer-Statement-${statementId}.pdf`,
    pdfBuffer,
    pdfSha256,
    auditId,
    totals: evaluated.totals
  };
}

module.exports = {
  MAX_SCOPED_CLAIM_IDS,
  buildStatementReferenceId,
  buildSuggestedEftReference,
  assertCanGenerateTransferStatement,
  assertCanPreviewTransferStatementQueue,
  previewTransferStatementQueue,
  renderTransferStatementPdf,
  generateTransferStatementPdf
};
