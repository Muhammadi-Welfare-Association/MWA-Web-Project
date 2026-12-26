// Pending Approvals Workspace, Single/Bulk Officer Review & Constitutional Evidence Service (#181 / VS-8).
// Implements RBAC-scoped approval queue listing (Portfolio Managers, Office Bearers, read-only Auditor),
// advisory Portfolio Manager endorsement (`claims.review_portfolio`), single & per-item-isolated bulk
// Office-Bearer approve/return/reject (`claims.approve`, hard Super Admin SoD 403, anti-self-approval),
// distinct-officer 2nd Office Bearer co-authorisation + EC resolution/minutes recording
// (`governance.record_ec_evidence`), and automatic `approved` <-> `payable` Two-Step Constitutional Gate promotion.

const { randomBytes } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, OFFICE_BEARER_ROLES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  assertIsoDateOnly,
  validateApprovalActionRecord,
  validateExpenseRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  listScopedExpenses,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { volunteerPayeeId } = require('./expensesPayeeVault');
const { findDuplicateSupplierInvoices, normalizeInvoiceNumber } = require('./expensesSuppliers');
const { computeBudgetIndicatorsForClaims } = require('./expensesBudgets');
const {
  assertCanApproveClaim,
  evaluateClaimPolicyGate,
  loadActiveApprovalPolicy,
  matchApprovalBand
} = require('./expensesApprovalPolicies');
const {
  NOTIFICATION_TEMPLATES,
  enqueueClaimNotificationInTx,
  resolveOfficeBearerRecipients
} = require('./expensesNotifications');

const REVIEWABLE_STATUSES = new Set(['submitted', 'under_portfolio_review', 'pending_approval']);
const CONSTITUTIONAL_RECORDABLE_STATUSES = new Set([
  'submitted',
  'under_portfolio_review',
  'pending_approval',
  'approved',
  'payable'
]);
const APPROVAL_VIEWS = Object.freeze(['needs_review', 'awaiting_gate', 'payable', 'all']);
const MAX_BULK_ITEMS = 25;
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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

function isClaimOwner(actor, claim) {
  if (!actor || !claim) return false;
  return isSamePerson(actor, { uid: claim.claimantUid, email: claim.claimantEmail });
}

function primaryActorRole(actor, preferOfficeBearer = false) {
  const roles = Array.isArray(actor?.roles) ? actor.roles : [];
  if (preferOfficeBearer) {
    const ob = roles.find((r) => OFFICE_BEARER_ROLES.includes(r));
    if (ob) return ob;
  }
  return roles[0] || 'unknown';
}

function serializeApprovalSummary(raw = null) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const approvers = Array.isArray(s.approvers)
    ? s.approvers.map((a) => ({
        uid: a?.uid || null,
        email: normalizeEmail(a?.email || ''),
        role: a?.role || '',
        approvedAt: serializeTimestamp(a?.approvedAt)
      }))
    : [];
  return {
    endorsedByUid: s.endorsedByUid || null,
    endorsedByEmail: s.endorsedByEmail || null,
    endorsedAt: serializeTimestamp(s.endorsedAt),
    endorsementNote: typeof s.endorsementNote === 'string' ? s.endorsementNote : '',
    approvers,
    coAuthorisedByUid: s.coAuthorisedByUid || null,
    coAuthorisedByEmail: s.coAuthorisedByEmail || null,
    coAuthorisedRole: s.coAuthorisedRole || null,
    coAuthorisedAt: serializeTimestamp(s.coAuthorisedAt),
    paymentAuthorisedByUid: s.paymentAuthorisedByUid || null,
    paymentAuthorisedByEmail: s.paymentAuthorisedByEmail || null,
    paymentAuthorisedRole: s.paymentAuthorisedRole || null,
    paymentAuthorisedAt: serializeTimestamp(s.paymentAuthorisedAt),
    ecRecordedByUid: s.ecRecordedByUid || null,
    ecRecordedByEmail: s.ecRecordedByEmail || null,
    ecMeetingDate: s.ecMeetingDate || null,
    ecRecordedAt: serializeTimestamp(s.ecRecordedAt),
    ecAttachmentId: s.ecAttachmentId || null,
    constitutionalNote: typeof s.constitutionalNote === 'string' ? s.constitutionalNote : ''
  };
}

function serializeApprovalAction(docData = {}) {
  return {
    id: docData.id || '',
    expenseId: docData.expenseId || '',
    expenseVersion: Number(docData.expenseVersion ?? 1),
    decision: docData.decision || '',
    actorUid: docData.actorUid || '',
    actorEmail: docData.actorEmail || '',
    actorRole: docData.actorRole || '',
    policyVersion: Number(docData.policyVersion ?? 1),
    amountCentsSnapshot: Number(docData.amountCentsSnapshot ?? 0),
    note: docData.note || '',
    constitutionalRef: docData.constitutionalRef || null,
    createdAt: serializeTimestamp(docData.createdAt)
  };
}

function hasActorAlreadyApproved(actor, claim) {
  const summary = serializeApprovalSummary(claim?.approvalSummary);
  if (summary.approvers.some((a) => isSamePerson(actor, a))) return true;
  if (
    (claim?.approvedByUid || claim?.approvedByEmail) &&
    isSamePerson(actor, { uid: claim.approvedByUid, email: claim.approvedByEmail })
  ) {
    return true;
  }
  return false;
}

function hasDistinctInitialApproverForActor(actor, claim) {
  const summary = serializeApprovalSummary(claim?.approvalSummary);
  if (summary.approvers.length > 0) {
    return summary.approvers.some((a) => !isSamePerson(actor, a));
  }
  if (claim?.approvedByUid || claim?.approvedByEmail) {
    return !isSamePerson(actor, { uid: claim.approvedByUid, email: claim.approvedByEmail });
  }
  return false;
}

function computeActorClaimPermissions(principal, claim, policyGate = null) {
  if (!principal || !principal.email || !claim) {
    return {
      isSelfClaim: false,
      alreadyApprovedByActor: false,
      alreadyEndorsed: false,
      canEndorse: false,
      canApprove: false,
      canReturn: false,
      canReject: false,
      canCoAuthorise: false,
      canRecordEcEvidence: false,
      coAuthoriseBlockedReason: 'unauthenticated'
    };
  }

  const isSelfClaim = isClaimOwner(principal, claim);
  const reviewable = REVIEWABLE_STATUSES.has(claim.status);
  const recordable = CONSTITUTIONAL_RECORDABLE_STATUSES.has(claim.status);
  const summary = serializeApprovalSummary(claim.approvalSummary);
  const alreadyApprovedByActor = hasActorAlreadyApproved(principal, claim);
  const alreadyEndorsed = Boolean(summary.endorsedByEmail);
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));

  const canReviewPortfolio = canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO, {
    portfolioId: claim.portfolioId
  }).allowed;
  const canApproveCap = canPerform(principal, CAPABILITIES.CLAIMS_APPROVE, { claim }).allowed;
  const canRecordEcCap = canPerform(principal, CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE).allowed;
  const inPortfolioOrOfficeBearer =
    isOfficeBearer ||
    (Array.isArray(principal.portfolioIds) && principal.portfolioIds.includes(claim.portfolioId));

  const canEndorse =
    reviewable &&
    !isSelfClaim &&
    canReviewPortfolio &&
    !isSamePerson(principal, {
      uid: summary.endorsedByUid,
      email: summary.endorsedByEmail
    });
  const canApprove =
    reviewable && !isSelfClaim && canApproveCap && isOfficeBearer && !alreadyApprovedByActor;
  const canReturn =
    reviewable && !isSelfClaim && ((canApproveCap && isOfficeBearer) || canReviewPortfolio);
  const canReject = reviewable && !isSelfClaim && canApproveCap && isOfficeBearer;

  let coAuthoriseBlockedReason = null;
  let canCoAuthorise = false;
  const hasInitialApproval =
    summary.approvers.length > 0 ||
    Boolean(claim.approvedByEmail) ||
    claim.status === 'approved' ||
    claim.status === 'payable';
  const distinctFromInitialApprover = hasDistinctInitialApproverForActor(principal, claim);

  if (!recordable) {
    coAuthoriseBlockedReason = 'status-not-recordable';
  } else if (!isOfficeBearer) {
    coAuthoriseBlockedReason = 'office-bearer-required';
  } else if (isSelfClaim) {
    coAuthoriseBlockedReason = 'self-approval-blocked';
  } else if (!hasInitialApproval) {
    coAuthoriseBlockedReason = 'initial-approval-required-first';
  } else if (!distinctFromInitialApprover) {
    coAuthoriseBlockedReason = 'distinct-office-bearer-required';
  } else {
    const expGate = policyGate?.payabilityGate?.expenditureAuthorisation;
    const payGate = policyGate?.payabilityGate?.paymentAuthorisation;
    const needsTwoOb = expGate?.type === 'two_office_bearers' && !expGate?.satisfied;
    const needsDualPay = Boolean(payGate?.required) && !payGate?.satisfied;
    canCoAuthorise = needsTwoOb || needsDualPay;
    if (!canCoAuthorise) {
      coAuthoriseBlockedReason = 'already-satisfied';
    }
  }

  const canRecordEcEvidence =
    recordable && !isSelfClaim && canRecordEcCap && inPortfolioOrOfficeBearer;

  return {
    isSelfClaim,
    alreadyApprovedByActor,
    alreadyEndorsed,
    canEndorse,
    canApprove,
    canReturn,
    canReject,
    canCoAuthorise,
    canRecordEcEvidence,
    coAuthoriseBlockedReason
  };
}

function resolvePayeeLookupId(claim) {
  if (claim?.payeeVaultId) return claim.payeeVaultId;
  if (claim?.settlementMode === 'personal_reimbursement' && claim?.claimantEmail) {
    return volunteerPayeeId(claim.claimantEmail);
  }
  return null;
}

function normalizeDecision(rawDecision) {
  const clean = typeof rawDecision === 'string' ? rawDecision.trim().toLowerCase() : '';
  if (clean === 'endorse' || clean === 'portfolio_endorsed') return 'portfolio_endorsed';
  if (clean === 'approve' || clean === 'approved') return 'approved';
  if (clean === 'return' || clean === 'returned') return 'returned';
  if (clean === 'reject' || clean === 'rejected') return 'rejected';
  throw httpError(
    400,
    'Decision must be one of: portfolio_endorsed, approved, returned, rejected.',
    'invalid-decision'
  );
}

function assertCanAccessApprovalsWorkspace(principal) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const allowed =
    canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_APPROVE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  if (!allowed) {
    const roles = Array.isArray(principal.roles) ? principal.roles : [];
    if (roles.includes('super_admin') && !principal.hasOfficeBearerRole) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(
      403,
      'Your account does not have permission to access Pending Approvals.',
      'missing-capability'
    );
  }
}

async function listApprovalQueue(
  db,
  principal,
  {
    view = 'needs_review',
    portfolioId = null,
    bandId = null,
    settlementMode = null,
    status = null,
    limit = 100,
    env = process.env
  } = {}
) {
  assertCanAccessApprovalsWorkspace(principal);

  const cleanView = APPROVAL_VIEWS.includes(view) ? view : 'needs_review';
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);

  const [rawClaims, activePolicy] = await Promise.all([
    listScopedExpenses(db, principal, {
      portfolioId: portfolioId || null,
      status: status || null,
      limit: 200,
      env
    }),
    loadActiveApprovalPolicy(db, { env, autoSeed: true })
  ]);

  // Never expose unsubmitted volunteer drafts in the officer review workspace.
  const nonDraftClaims = rawClaims.filter((c) => c && c.status !== 'draft');

  // Batch-resolve payee verification status for unique payeeVaultIds.
  const payeeIds = new Set();
  for (const c of nonDraftClaims) {
    const pid = resolvePayeeLookupId(c);
    if (pid) payeeIds.add(pid);
  }

  const payeeStatusById = new Map();
  if (payeeIds.size > 0) {
    const payeeCol = expensesCollection('payeeVault', env);
    await Promise.all(
      [...payeeIds].map(async (pid) => {
        try {
          const snap = await db.doc(`${payeeCol}/${pid}`).get();
          if (snap.exists) {
            payeeStatusById.set(pid, snap.data()?.verificationStatus || null);
          }
        } catch {
          // Non-fatal fallback to stored constitutionalGate.payeeVerified.
        }
      })
    );
  }

  const { serializeClaim } = require('./expensesClaims');

  const counts = {
    needsReview: 0,
    awaitingGate: 0,
    payable: 0,
    all: 0
  };

  const enriched = [];
  for (const raw of nonDraftClaims) {
    const claim = serializeClaim(raw);
    const pid = resolvePayeeLookupId(claim);
    const payeeStatus = pid ? (payeeStatusById.get(pid) ?? null) : null;
    const policyGate = evaluateClaimPolicyGate(
      {
        totalAmountCents: claim.totalAmountCents,
        settlementMode: claim.settlementMode,
        constitutionalGate: claim.constitutionalGate,
        payeeStatus
      },
      activePolicy
    );

    if (REVIEWABLE_STATUSES.has(claim.status)) counts.needsReview += 1;
    if (claim.status === 'approved') counts.awaitingGate += 1;
    if (claim.status === 'payable') counts.payable += 1;
    counts.all += 1;

    if (cleanView === 'needs_review' && !REVIEWABLE_STATUSES.has(claim.status)) continue;
    if (cleanView === 'awaiting_gate' && claim.status !== 'approved') continue;
    if (cleanView === 'payable' && claim.status !== 'payable') continue;
    if (bandId && policyGate.matchedBand?.id !== bandId) continue;
    if (settlementMode && claim.settlementMode !== settlementMode) continue;

    enriched.push({
      claim,
      policyGate,
      duplicateInvoices: [],
      budgetIndicators: [],
      actorPermissions: computeActorClaimPermissions(principal, claim, policyGate)
    });
  }

  const sliced = enriched.slice(0, safeLimit);

  // Batch-resolve indexed duplicate supplier invoices for visible queue rows.
  const dupKeys = new Map();
  for (const entry of sliced) {
    const sid = entry.claim.supplierId;
    const invNorm = normalizeInvoiceNumber(entry.claim.invoiceNumber);
    if (sid && invNorm) {
      const key = `${sid}|${invNorm}`;
      if (!dupKeys.has(key)) {
        dupKeys.set(key, { supplierId: sid, invoiceNumber: entry.claim.invoiceNumber });
      }
    }
  }
  if (dupKeys.size > 0) {
    const dupResults = new Map();
    await Promise.all(
      [...dupKeys.entries()].map(async ([key, pair]) => {
        try {
          const matches = await findDuplicateSupplierInvoices(db, {
            supplierId: pair.supplierId,
            invoiceNumber: pair.invoiceNumber,
            excludeClaimId: null,
            includeReviewerDetails: true,
            env
          });
          dupResults.set(key, matches);
        } catch {
          dupResults.set(key, []);
        }
      })
    );
    for (const entry of sliced) {
      const sid = entry.claim.supplierId;
      const invNorm = normalizeInvoiceNumber(entry.claim.invoiceNumber);
      if (sid && invNorm) {
        const allMatches = dupResults.get(`${sid}|${invNorm}`) || [];
        entry.duplicateInvoices = allMatches.filter((m) => m.claimId !== entry.claim.id);
      }
    }
  }

  try {
    const budgetByClaimId = await computeBudgetIndicatorsForClaims(
      db,
      sliced.map((e) => e.claim),
      { env }
    );
    for (const entry of sliced) {
      entry.budgetIndicators = budgetByClaimId.get(entry.claim.id) || [];
    }
  } catch {
    // Non-fatal: keep approval queue usable if budgets cannot be computed.
  }

  return {
    view: cleanView,
    counts,
    activePolicy,
    items: sliced
  };
}

async function reviewClaim(
  db,
  {
    actor,
    claimId,
    decision,
    note = '',
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  if (!actor || !actor.email || !actor.uid) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const cleanId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid claimId is required.', 'invalid-claim-id');
  }

  const normalizedDecision = normalizeDecision(decision);
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  if ((normalizedDecision === 'returned' || normalizedDecision === 'rejected') && !cleanNote) {
    throw httpError(
      400,
      normalizedDecision === 'returned'
        ? 'A return reason is required so the claimant knows what to correct.'
        : 'A rejection reason is required when rejecting an expense claim.',
      'reason-required'
    );
  }

  // Up-front capability check for Super Admin SoD before touching transaction state.
  if (normalizedDecision === 'approved' || normalizedDecision === 'rejected') {
    const roles = Array.isArray(actor.roles) ? actor.roles : [];
    const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
    if (!isOfficeBearer) {
      if (roles.includes('super_admin')) {
        throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
      }
      throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
    }
  }

  const activePolicy = await loadActiveApprovalPolicy(db, { env, autoSeed: true });
  const expensesCol = expensesCollection('expenses', env);
  const actionsCol = expensesCollection('approvalActions', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const idemCol = expensesCollection('idempotency', env);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = `expenses:approval.${normalizedDecision}`;
    payloadHash = hashIdempotencyPayload({
      claimId: cleanId,
      decision: normalizedDecision,
      note: cleanNote,
      expectedVersion
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  let officeBearerEmails = [];
  if (normalizedDecision === 'portfolio_endorsed') {
    try {
      officeBearerEmails = await resolveOfficeBearerRecipients(db, {
        excludeEmails: [actor.email],
        env
      });
    } catch {
      officeBearerEmails = [];
    }
  }

  const { serializeClaim } = require('./expensesClaims');
  const expenseRef = db.doc(`${expensesCol}/${cleanId}`);

  return db.runTransaction(async (tx) => {
    const preReads = [tx.get(expenseRef)];
    if (idemRef) preReads.push(tx.get(idemRef));
    const [expenseSnap, idemSnap] = await Promise.all(preReads);

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different approval payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { ...prev.response, replayed: true };
    }

    if (!expenseSnap.exists) {
      throw httpError(404, 'Expense claim not found.', 'not-found');
    }
    const before = expenseSnap.data();

    // Perform any dependent reads (payee vault + department name) BEFORE any writes.
    const payeeLookupId = resolvePayeeLookupId(before);
    const deptRef = before.portfolioId ? db.doc(`departments/${before.portfolioId}`) : null;
    const [payeeSnap, deptSnap] = await Promise.all([
      payeeLookupId ? tx.get(db.doc(`${payeeCol}/${payeeLookupId}`)) : Promise.resolve(null),
      deptRef ? tx.get(deptRef).catch(() => null) : Promise.resolve(null)
    ]);

    const portfolioName =
      deptSnap?.exists && typeof deptSnap.data()?.name === 'string' && deptSnap.data().name.trim()
        ? deptSnap.data().name.trim()
        : before.portfolioId || '';

    // Enforce RBAC, SoD, portfolio scope, and anti-self-approval per decision type.
    if (normalizedDecision === 'portfolio_endorsed') {
      assertCapability(actor, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO, {
        portfolioId: before.portfolioId
      });
      if (isClaimOwner(actor, before)) {
        throw httpError(403, 'Forbidden: self-approval-blocked', 'self-approval-blocked');
      }
    } else if (normalizedDecision === 'returned') {
      if (isClaimOwner(actor, before)) {
        throw httpError(403, 'Forbidden: self-approval-blocked', 'self-approval-blocked');
      }
      const roles = Array.isArray(actor.roles) ? actor.roles : [];
      const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
      const canApprove =
        isOfficeBearer && canPerform(actor, CAPABILITIES.CLAIMS_APPROVE, { claim: before }).allowed;
      const canReviewPortfolio = canPerform(actor, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO, {
        portfolioId: before.portfolioId
      }).allowed;
      if (!canApprove && !canReviewPortfolio) {
        if (roles.includes('super_admin') && !isOfficeBearer) {
          throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
        }
        const hasPortfolioRole = roles.includes('portfolio_manager');
        throw httpError(
          403,
          hasPortfolioRole ? 'Forbidden: portfolio-out-of-scope' : 'Forbidden: missing-capability',
          hasPortfolioRole ? 'portfolio-out-of-scope' : 'missing-capability'
        );
      }
    } else {
      // 'approved' or 'rejected'
      assertCanApproveClaim(actor, before);
    }

    if (!REVIEWABLE_STATUSES.has(before.status)) {
      throw httpError(
        400,
        `Claims in status "${before.status}" cannot be reviewed or approved.`,
        'invalid-state-transition'
      );
    }

    const currentVersion = Number(before.version ?? 1);
    if (expectedVersion !== null && Number(expectedVersion) !== currentVersion) {
      throw httpError(
        409,
        `Claim changed since you loaded it (current version v${currentVersion}). Refresh and retry.`,
        'version-conflict'
      );
    }

    const nextVersion = currentVersion + 1;
    const serverNow = FieldValue.serverTimestamp();
    const nowIso = new Date().toISOString();
    const actorEmail = normalizeEmail(actor.email);
    const prevSummary = serializeApprovalSummary(before.approvalSummary);
    const payeeStatus = payeeSnap?.exists ? payeeSnap.data()?.verificationStatus || null : null;
    const livePayeeVerified =
      before.settlementMode === 'already_paid_acquittal' ? false : payeeStatus === 'verified';

    let nextStatus = before.status;
    let nextGate = {
      payeeVerified: livePayeeVerified || Boolean(before.constitutionalGate?.payeeVerified),
      expenditureAuthorised: Boolean(before.constitutionalGate?.expenditureAuthorised),
      paymentAuthorised: Boolean(before.constitutionalGate?.paymentAuthorised),
      ecMinutesRef: before.constitutionalGate?.ecMinutesRef || null
    };
    if (before.settlementMode !== 'already_paid_acquittal' && payeeSnap) {
      nextGate.payeeVerified = payeeStatus === 'verified';
    }

    let nextSummary = { ...prevSummary };
    let auditAction = 'claim.reviewed';
    let auditNote = cleanNote;
    const extraFields = {};

    if (normalizedDecision === 'portfolio_endorsed') {
      nextStatus = 'pending_approval';
      nextSummary = {
        ...prevSummary,
        endorsedByUid: actor.uid,
        endorsedByEmail: actorEmail,
        endorsedAt: nowIso,
        endorsementNote: cleanNote
      };
      auditAction = 'claim.portfolio_endorsed';
      auditNote = cleanNote || `Endorsed for Office Bearer approval (${before.claimNumber})`;
    } else if (normalizedDecision === 'returned') {
      nextStatus = 'returned_for_correction';
      nextSummary = {
        ...prevSummary,
        approvers: []
      };
      extraFields.returnReason = cleanNote;
      auditAction = 'claim.returned';
      auditNote = cleanNote;
    } else if (normalizedDecision === 'rejected') {
      nextStatus = 'rejected';
      extraFields.rejectionReason = cleanNote;
      extraFields.rejectedByUid = actor.uid;
      extraFields.rejectedByEmail = actorEmail;
      extraFields.rejectedAt = serverNow;
      auditAction = 'claim.rejected';
      auditNote = cleanNote;
    } else if (normalizedDecision === 'approved') {
      if (hasActorAlreadyApproved(actor, before)) {
        throw httpError(
          409,
          'You have already recorded an approval on this claim; a distinct Office Bearer is required.',
          'duplicate-approver'
        );
      }

      const actorRole = primaryActorRole(actor, true);
      const nextApprovers = [
        ...prevSummary.approvers,
        {
          uid: actor.uid,
          email: actorEmail,
          role: actorRole,
          approvedAt: nowIso
        }
      ];
      nextSummary = {
        ...prevSummary,
        approvers: nextApprovers
      };

      const matchedBand = matchApprovalBand(before.totalAmountCents, activePolicy);
      const requiredApprovers = Math.max(1, Number(matchedBand.initialApproversRequired ?? 1));

      // If 2+ distinct Office Bearers have approved in-app, satisfy Two Office Bearers & Dual Payment Auth!
      if (nextApprovers.length >= 2) {
        const requiresEc =
          Number(before.totalAmountCents) > Number(activePolicy.ecResolutionThresholdCents) ||
          Boolean(matchedBand.requiresEcResolution);
        if (!requiresEc && !nextGate.expenditureAuthorised) {
          nextGate.expenditureAuthorised = true;
          nextSummary.coAuthorisedByUid = actor.uid;
          nextSummary.coAuthorisedByEmail = actorEmail;
          nextSummary.coAuthorisedRole = actorRole;
          nextSummary.coAuthorisedAt = nowIso;
        }
        if (before.settlementMode !== 'already_paid_acquittal' && !nextGate.paymentAuthorised) {
          nextGate.paymentAuthorised = true;
          nextSummary.paymentAuthorisedByUid = actor.uid;
          nextSummary.paymentAuthorisedByEmail = actorEmail;
          nextSummary.paymentAuthorisedRole = actorRole;
          nextSummary.paymentAuthorisedAt = nowIso;
        }
      }

      if (nextApprovers.length < requiredApprovers) {
        nextStatus = 'pending_approval';
        auditAction = 'claim.approval_recorded';
        auditNote =
          cleanNote ||
          `Office Bearer approval ${nextApprovers.length}/${requiredApprovers} recorded`;
      } else {
        const evaluated = evaluateClaimPolicyGate(
          {
            totalAmountCents: before.totalAmountCents,
            settlementMode: before.settlementMode,
            constitutionalGate: nextGate,
            payeeStatus
          },
          activePolicy
        );
        nextStatus = evaluated.payabilityGate.payableReady ? 'payable' : 'approved';
        extraFields.approvedByUid = actor.uid;
        extraFields.approvedByEmail = actorEmail;
        extraFields.approvedAt = serverNow;
        if (nextStatus === 'payable') {
          extraFields.payableAt = serverNow;
        }
        auditAction = 'claim.approved';
        auditNote =
          cleanNote ||
          (nextStatus === 'payable'
            ? 'Approved and all Constitutional Payability Gates satisfied (Payable)'
            : `Approved — awaiting Payability Gate (${evaluated.payabilityGate.missingRequirements.join('; ')})`);
      }
    }

    const validatedExpense = validateExpenseRecord({
      ...before,
      status: nextStatus,
      constitutionalGate: nextGate,
      version: nextVersion
    });

    const record = {
      ...before,
      ...validatedExpense,
      ...extraFields,
      approvalSummary: nextSummary,
      updatedAt: serverNow
    };

    const actionId = `act_${randomBytes(8).toString('hex')}`;
    const validatedAction = validateApprovalActionRecord({
      id: actionId,
      expenseId: cleanId,
      expenseVersion: nextVersion,
      decision: normalizedDecision,
      actorUid: actor.uid,
      actorEmail,
      actorRole: primaryActorRole(
        actor,
        normalizedDecision === 'approved' || normalizedDecision === 'rejected'
      ),
      policyVersion: activePolicy.policyVersion,
      amountCentsSnapshot: before.totalAmountCents,
      note: cleanNote || null,
      constitutionalRef: nextGate.ecMinutesRef || null,
      version: 1
    });

    tx.set(expenseRef, record);
    tx.set(db.doc(`${actionsCol}/${actionId}`), {
      ...validatedAction,
      createdAt: serverNow,
      updatedAt: serverNow
    });

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: cleanId,
        entityVersion: nextVersion,
        action: auditAction,
        actor,
        idempotencyKey: cleanIdemKey,
        note: auditNote,
        before: {
          status: before.status,
          constitutionalGate: before.constitutionalGate || null,
          version: currentVersion
        },
        after: {
          status: record.status,
          decision: normalizedDecision,
          policyVersion: activePolicy.policyVersion,
          constitutionalGate: record.constitutionalGate,
          version: nextVersion
        },
        timestamp: serverNow
      },
      env
    );

    const queuedNotifications = [];
    if (normalizedDecision === 'returned') {
      queuedNotifications.push(
        enqueueClaimNotificationInTx(tx, db, {
          template: NOTIFICATION_TEMPLATES.CLAIM_RETURNED,
          claim: record,
          recipientEmail: record.claimantEmail,
          audience: 'claimant',
          portfolioName,
          note: cleanNote,
          env
        })
      );
    } else if (normalizedDecision === 'rejected') {
      queuedNotifications.push(
        enqueueClaimNotificationInTx(tx, db, {
          template: NOTIFICATION_TEMPLATES.CLAIM_REJECTED,
          claim: record,
          recipientEmail: record.claimantEmail,
          audience: 'claimant',
          portfolioName,
          note: cleanNote,
          env
        })
      );
    } else if (
      normalizedDecision === 'approved' &&
      (nextStatus === 'approved' || nextStatus === 'payable')
    ) {
      queuedNotifications.push(
        enqueueClaimNotificationInTx(tx, db, {
          template: NOTIFICATION_TEMPLATES.CLAIM_APPROVED,
          claim: record,
          recipientEmail: record.claimantEmail,
          audience: 'claimant',
          portfolioName,
          note: cleanNote,
          env
        })
      );
    } else if (normalizedDecision === 'portfolio_endorsed') {
      const claimantEmailNorm = normalizeEmail(record.claimantEmail || '');
      for (const obEmail of officeBearerEmails) {
        if (obEmail === claimantEmailNorm) continue;
        queuedNotifications.push(
          enqueueClaimNotificationInTx(tx, db, {
            template: NOTIFICATION_TEMPLATES.CLAIM_ENDORSED,
            claim: record,
            recipientEmail: obEmail,
            audience: 'reviewer',
            portfolioName,
            note: cleanNote,
            env
          })
        );
      }
    }

    const finalPolicyGate = evaluateClaimPolicyGate(
      {
        totalAmountCents: record.totalAmountCents,
        settlementMode: record.settlementMode,
        constitutionalGate: record.constitutionalGate,
        payeeStatus
      },
      activePolicy
    );
    const serializedClaim = serializeClaim(record);

    const response = {
      claim: serializedClaim,
      approvalAction: serializeApprovalAction({
        ...validatedAction,
        createdAt: nowIso
      }),
      policyGate: finalPolicyGate,
      actorPermissions: computeActorClaimPermissions(actor, serializedClaim, finalPolicyGate),
      notificationsQueued: queuedNotifications.length
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: `expenses:approval.${normalizedDecision}`,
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

async function bulkReviewClaims(
  db,
  { actor, items = [], decision, note = '', idempotencyKey = null, env = process.env }
) {
  if (!actor || !actor.email || !actor.uid) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const normalizedDecision = normalizeDecision(decision);
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  if ((normalizedDecision === 'returned' || normalizedDecision === 'rejected') && !cleanNote) {
    throw httpError(
      400,
      normalizedDecision === 'returned'
        ? 'A return reason is required for bulk return-for-correction.'
        : 'A rejection reason is required for bulk rejection.',
      'reason-required'
    );
  }

  if (!Array.isArray(items) || items.length === 0) {
    throw httpError(400, 'Select at least one claim for bulk review.', 'invalid-bulk-items');
  }
  if (items.length > MAX_BULK_ITEMS) {
    throw httpError(
      400,
      `Bulk review supports at most ${MAX_BULK_ITEMS} claims per batch.`,
      'bulk-limit-exceeded'
    );
  }

  // Up-front Super Admin SoD / capability check before iterating items.
  if (normalizedDecision === 'approved' || normalizedDecision === 'rejected') {
    const roles = Array.isArray(actor.roles) ? actor.roles : [];
    const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
    if (!isOfficeBearer) {
      if (roles.includes('super_admin')) {
        throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
      }
      throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
    }
  } else if (normalizedDecision === 'portfolio_endorsed') {
    assertCapability(actor, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO);
  } else if (normalizedDecision === 'returned') {
    const roles = Array.isArray(actor.roles) ? actor.roles : [];
    const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
    const canApprove = isOfficeBearer && canPerform(actor, CAPABILITIES.CLAIMS_APPROVE).allowed;
    const canReview = canPerform(actor, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed;
    if (!canApprove && !canReview) {
      if (roles.includes('super_admin') && !isOfficeBearer) {
        throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
      }
      throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
    }
  }

  const baseIdem =
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? validateIdempotencyKey(idempotencyKey)
      : null;

  const succeeded = [];
  const failed = [];
  const seenIds = new Set();

  for (const rawItem of items) {
    const claimId =
      typeof rawItem === 'string'
        ? rawItem.trim()
        : typeof rawItem?.claimId === 'string'
          ? rawItem.claimId.trim()
          : '';
    if (!claimId || seenIds.has(claimId)) continue;
    seenIds.add(claimId);

    const expectedVersion =
      rawItem &&
      typeof rawItem === 'object' &&
      rawItem.expectedVersion !== null &&
      rawItem.expectedVersion !== undefined &&
      rawItem.expectedVersion !== ''
        ? Number(rawItem.expectedVersion)
        : null;

    const itemIdemKey = baseIdem ? `${baseIdem}:${claimId}`.slice(0, 128) : null;

    try {
      const outcome = await reviewClaim(db, {
        actor,
        claimId,
        decision: normalizedDecision,
        note: cleanNote,
        expectedVersion,
        idempotencyKey: itemIdemKey,
        env
      });
      succeeded.push({
        claimId,
        claimNumber: outcome.claim.claimNumber,
        status: outcome.claim.status,
        payableReady: Boolean(outcome.policyGate?.payabilityGate?.payableReady)
      });
    } catch (err) {
      failed.push({
        claimId,
        code: err?.code || 'review-failed',
        status: err?.status || 400,
        error: err?.message || 'Could not process review decision for this claim.'
      });
    }
  }

  return {
    decision: normalizedDecision,
    total: seenIds.size,
    succeededCount: succeeded.length,
    failedCount: failed.length,
    succeeded,
    failed
  };
}

async function recordConstitutionalEvidence(
  db,
  {
    actor,
    claimId,
    coAuthoriseExpenditure = false,
    coAuthorisePayment = false,
    ecMinutesRef = null,
    ecMeetingDate = null,
    attachmentId = null,
    note = '',
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  if (!actor || !actor.email || !actor.uid) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const roles = Array.isArray(actor.roles) ? actor.roles : [];
  const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));

  if (!canPerform(actor, CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE).allowed) {
    if (roles.includes('super_admin') && !isOfficeBearer) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }

  const cleanId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid claimId is required.', 'invalid-claim-id');
  }

  const recordSecondOfficerExpenditure = Boolean(coAuthoriseExpenditure);
  const recordDualSignatoryPayment = Boolean(coAuthorisePayment);
  const cleanEcRef =
    typeof ecMinutesRef === 'string' && ecMinutesRef.trim()
      ? ecMinutesRef.trim().slice(0, 200)
      : null;
  const cleanMeetingDate =
    typeof ecMeetingDate === 'string' && ecMeetingDate.trim()
      ? assertIsoDateOnly(ecMeetingDate.trim(), 'ecMeetingDate')
      : null;
  const cleanAttachmentId =
    typeof attachmentId === 'string' && attachmentId.trim() ? attachmentId.trim() : null;
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  if (
    !recordSecondOfficerExpenditure &&
    !recordDualSignatoryPayment &&
    !cleanEcRef &&
    !cleanAttachmentId
  ) {
    throw httpError(
      400,
      'Provide a 2nd Office Bearer co-authorisation, an EC resolution/minutes reference, or constitutional evidence attachment.',
      'missing-constitutional-evidence'
    );
  }

  if ((recordSecondOfficerExpenditure || recordDualSignatoryPayment) && !isOfficeBearer) {
    throw httpError(
      403,
      'Only an Office Bearer (Treasurer, President, or Secretary) can record 2nd Office Bearer or Dual-Payment co-authorisation.',
      'office-bearer-required'
    );
  }

  const activePolicy = await loadActiveApprovalPolicy(db, { env, autoSeed: true });
  const expensesCol = expensesCollection('expenses', env);
  const actionsCol = expensesCollection('approvalActions', env);
  const attachmentsCol = expensesCollection('attachments', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const idemCol = expensesCollection('idempotency', env);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = 'expenses:approval.constitutional';
    const gateFlagsMask =
      (recordSecondOfficerExpenditure ? 1 : 0) | (recordDualSignatoryPayment ? 2 : 0);
    payloadHash = hashIdempotencyPayload({
      claimId: cleanId,
      gateFlagsMask,
      ecMinutesRef: cleanEcRef,
      ecMeetingDate: cleanMeetingDate,
      attachmentId: cleanAttachmentId,
      note: cleanNote,
      expectedVersion
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  const { serializeClaim } = require('./expensesClaims');
  const expenseRef = db.doc(`${expensesCol}/${cleanId}`);

  return db.runTransaction(async (tx) => {
    const preReads = [tx.get(expenseRef)];
    if (idemRef) preReads.push(tx.get(idemRef));
    if (cleanAttachmentId) preReads.push(tx.get(db.doc(`${attachmentsCol}/${cleanAttachmentId}`)));
    const readResults = await Promise.all(preReads);
    const expenseSnap = readResults[0];
    let idx = 1;
    const idemSnap = idemRef ? readResults[idx++] : null;
    const attSnap = cleanAttachmentId ? readResults[idx++] : null;

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different constitutional evidence payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { ...prev.response, replayed: true };
    }

    if (!expenseSnap.exists) {
      throw httpError(404, 'Expense claim not found.', 'not-found');
    }
    const before = expenseSnap.data();

    const payeeLookupId = resolvePayeeLookupId(before);
    const payeeSnap = payeeLookupId ? await tx.get(db.doc(`${payeeCol}/${payeeLookupId}`)) : null;

    if (isClaimOwner(actor, before)) {
      throw httpError(403, 'Forbidden: self-approval-blocked', 'self-approval-blocked');
    }
    if (!isOfficeBearer) {
      assertCapability(actor, CAPABILITIES.CLAIMS_READ_PORTFOLIO, {
        portfolioId: before.portfolioId
      });
    }

    if (!CONSTITUTIONAL_RECORDABLE_STATUSES.has(before.status)) {
      throw httpError(
        400,
        `Constitutional evidence cannot be recorded while claim is in status "${before.status}".`,
        'invalid-state-transition'
      );
    }

    const currentVersion = Number(before.version ?? 1);
    if (expectedVersion !== null && Number(expectedVersion) !== currentVersion) {
      throw httpError(
        409,
        `Claim changed since you loaded it (current version v${currentVersion}). Refresh and retry.`,
        'version-conflict'
      );
    }

    if (cleanAttachmentId) {
      if (!attSnap?.exists || attSnap.data()?.expenseId !== cleanId) {
        throw httpError(
          400,
          'Referenced constitutional evidence attachment does not belong to this claim.',
          'invalid-attachment'
        );
      }
    }

    const prevSummary = serializeApprovalSummary(before.approvalSummary);
    const hasInitialApproval =
      prevSummary.approvers.length > 0 ||
      Boolean(before.approvedByEmail) ||
      before.status === 'approved' ||
      before.status === 'payable';

    if (recordSecondOfficerExpenditure || recordDualSignatoryPayment) {
      if (!hasInitialApproval) {
        throw httpError(
          400,
          'Record the 1st Office Bearer initial approval first before recording 2nd Office Bearer co-authorisation.',
          'initial-approval-required-first'
        );
      }
      if (!hasDistinctInitialApproverForActor(actor, before)) {
        throw httpError(
          403,
          'Dual-control rule: a second, distinct Office Bearer (different from the initial approver) must record co-authorisation.',
          'distinct-office-bearer-required'
        );
      }
    }

    const payeeStatus = payeeSnap?.exists ? payeeSnap.data()?.verificationStatus || null : null;
    const preGate = evaluateClaimPolicyGate(
      {
        totalAmountCents: before.totalAmountCents,
        settlementMode: before.settlementMode,
        constitutionalGate: before.constitutionalGate,
        payeeStatus
      },
      activePolicy
    );

    const requiresEc = preGate.payabilityGate.expenditureAuthorisation.type === 'ec_resolution';
    if (
      recordSecondOfficerExpenditure &&
      requiresEc &&
      !cleanEcRef &&
      !before.constitutionalGate?.ecMinutesRef
    ) {
      throw httpError(
        400,
        'Claims in the Executive Committee band require an EC resolution and minutes reference (ecMinutesRef).',
        'ec-minutes-ref-required'
      );
    }

    const nowIso = new Date().toISOString();
    const serverNow = FieldValue.serverTimestamp();
    const actorEmail = normalizeEmail(actor.email);
    const actorRole = primaryActorRole(actor, isOfficeBearer);

    const formattedEcRef = cleanEcRef
      ? cleanMeetingDate && !cleanEcRef.includes(cleanMeetingDate)
        ? `${cleanEcRef} (${cleanMeetingDate})`
        : cleanEcRef
      : before.constitutionalGate?.ecMinutesRef || null;

    const nextGate = {
      payeeVerified:
        before.settlementMode === 'already_paid_acquittal'
          ? false
          : payeeSnap
            ? payeeStatus === 'verified'
            : Boolean(before.constitutionalGate?.payeeVerified),
      expenditureAuthorised: Boolean(before.constitutionalGate?.expenditureAuthorised),
      paymentAuthorised: Boolean(before.constitutionalGate?.paymentAuthorised),
      ecMinutesRef: formattedEcRef
    };

    const nextSummary = { ...prevSummary };
    const recordedLabels = [];

    if (cleanEcRef) {
      nextSummary.ecRecordedByUid = actor.uid;
      nextSummary.ecRecordedByEmail = actorEmail;
      nextSummary.ecMeetingDate = cleanMeetingDate || prevSummary.ecMeetingDate || null;
      nextSummary.ecRecordedAt = nowIso;
      if (requiresEc) {
        nextGate.expenditureAuthorised = true;
      }
      recordedLabels.push(`EC Resolution (${formattedEcRef})`);
    }

    if (cleanAttachmentId) {
      nextSummary.ecAttachmentId = cleanAttachmentId;
      recordedLabels.push(`Evidence attachment (${cleanAttachmentId})`);
    }

    if (recordSecondOfficerExpenditure && !requiresEc) {
      nextGate.expenditureAuthorised = true;
      nextSummary.coAuthorisedByUid = actor.uid;
      nextSummary.coAuthorisedByEmail = actorEmail;
      nextSummary.coAuthorisedRole = actorRole;
      nextSummary.coAuthorisedAt = nowIso;
      recordedLabels.push('2nd Office Bearer expenditure co-authorisation');
    }

    if (recordDualSignatoryPayment) {
      nextGate.paymentAuthorised = true;
      nextSummary.paymentAuthorisedByUid = actor.uid;
      nextSummary.paymentAuthorisedByEmail = actorEmail;
      nextSummary.paymentAuthorisedRole = actorRole;
      nextSummary.paymentAuthorisedAt = nowIso;
      recordedLabels.push('Dual-signatory / electronic payment authority');
    }

    if (cleanNote) {
      nextSummary.constitutionalNote = cleanNote;
    }

    const postGate = evaluateClaimPolicyGate(
      {
        totalAmountCents: before.totalAmountCents,
        settlementMode: before.settlementMode,
        constitutionalGate: nextGate,
        payeeStatus
      },
      activePolicy
    );

    // Auto-promote `approved` -> `payable` immediately once all payability gates are satisfied.
    let nextStatus = before.status;
    const extraFields = {};
    if (before.status === 'approved' && postGate.payabilityGate.payableReady) {
      nextStatus = 'payable';
      extraFields.payableAt = serverNow;
    }

    const nextVersion = currentVersion + 1;
    const validatedExpense = validateExpenseRecord({
      ...before,
      status: nextStatus,
      constitutionalGate: nextGate,
      version: nextVersion
    });

    const record = {
      ...before,
      ...validatedExpense,
      ...extraFields,
      approvalSummary: nextSummary,
      updatedAt: serverNow
    };

    const actionId = `act_${randomBytes(8).toString('hex')}`;
    const summaryNote = [recordedLabels.join('; '), cleanNote].filter(Boolean).join(' — ');
    const validatedAction = validateApprovalActionRecord({
      id: actionId,
      expenseId: cleanId,
      expenseVersion: nextVersion,
      decision: 'constitutional_recorded',
      actorUid: actor.uid,
      actorEmail,
      actorRole,
      policyVersion: activePolicy.policyVersion,
      amountCentsSnapshot: before.totalAmountCents,
      note: summaryNote || 'Constitutional authorisation evidence recorded',
      constitutionalRef: nextGate.ecMinutesRef || null,
      version: 1
    });

    tx.set(expenseRef, record);
    tx.set(db.doc(`${actionsCol}/${actionId}`), {
      ...validatedAction,
      createdAt: serverNow,
      updatedAt: serverNow
    });

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: cleanId,
        entityVersion: nextVersion,
        action:
          before.status === 'approved' && nextStatus === 'payable'
            ? 'claim.promoted_to_payable'
            : 'claim.constitutional_recorded',
        actor,
        idempotencyKey: cleanIdemKey,
        note:
          before.status === 'approved' && nextStatus === 'payable'
            ? `${summaryNote || 'Constitutional evidence recorded'} -> Promoted to Payable`
            : summaryNote || 'Constitutional evidence recorded',
        before: {
          status: before.status,
          constitutionalGate: before.constitutionalGate || null,
          version: currentVersion
        },
        after: {
          status: record.status,
          constitutionalGate: record.constitutionalGate,
          payableReady: postGate.payabilityGate.payableReady,
          version: nextVersion
        },
        timestamp: serverNow
      },
      env
    );

    const serializedClaim = serializeClaim(record);
    const response = {
      claim: serializedClaim,
      approvalAction: serializeApprovalAction({
        ...validatedAction,
        createdAt: nowIso
      }),
      policyGate: postGate,
      actorPermissions: computeActorClaimPermissions(actor, serializedClaim, postGate),
      promotedToPayable: before.status === 'approved' && nextStatus === 'payable'
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: 'expenses:approval.constitutional',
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

// Re-evaluates open/approved/payable claims linked to a payee after bank details are verified,
// rejected/suspended, or edited back to `pending_verification`.
async function syncPayeeVerificationClaims(
  db,
  { actor, payeeId, ownerEmail = '', verificationStatus, env = process.env }
) {
  if (!payeeId) return { updatedClaimIds: [] };
  const activePolicy = await loadActiveApprovalPolicy(db, { env, autoSeed: false }).catch(
    () => null
  );
  const expensesCol = expensesCollection('expenses', env);
  const cleanOwnerEmail = normalizeEmail(ownerEmail || '');

  const candidateSnaps = await Promise.all([
    db.collection(expensesCol).where('status', '==', 'approved').get(),
    db.collection(expensesCol).where('status', '==', 'payable').get()
  ]);

  const candidateIds = new Set();
  for (const snap of candidateSnaps) {
    if (!snap || typeof snap.forEach !== 'function') continue;
    snap.forEach((docSnap) => {
      const d = docSnap.data() || {};
      if (d.settlementMode === 'already_paid_acquittal') return;
      const matchesVaultId = d.payeeVaultId === payeeId;
      const matchesVolunteer =
        d.settlementMode === 'personal_reimbursement' &&
        cleanOwnerEmail &&
        normalizeEmail(d.claimantEmail || '') === cleanOwnerEmail;
      if (matchesVaultId || matchesVolunteer) {
        candidateIds.add(docSnap.id);
      }
    });
  }

  const updatedClaimIds = [];
  const isVerified = verificationStatus === 'verified';

  for (const cid of candidateIds) {
    const ref = db.doc(`${expensesCol}/${cid}`);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const before = snap.data();
      if (before.status !== 'approved' && before.status !== 'payable') return;

      const nextGate = {
        payeeVerified: isVerified,
        expenditureAuthorised: Boolean(before.constitutionalGate?.expenditureAuthorised),
        paymentAuthorised: Boolean(before.constitutionalGate?.paymentAuthorised),
        ecMinutesRef: before.constitutionalGate?.ecMinutesRef || null
      };

      const evaluated = evaluateClaimPolicyGate(
        {
          totalAmountCents: before.totalAmountCents,
          settlementMode: before.settlementMode,
          constitutionalGate: nextGate,
          payeeStatus: verificationStatus
        },
        activePolicy || undefined
      );

      let nextStatus = before.status;
      if (before.status === 'approved' && evaluated.payabilityGate.payableReady) {
        nextStatus = 'payable';
      } else if (before.status === 'payable' && !evaluated.payabilityGate.payableReady) {
        nextStatus = 'approved';
      }

      const prevVerified = Boolean(before.constitutionalGate?.payeeVerified);
      const prevVaultId = before.payeeVaultId || null;
      if (nextStatus === before.status && prevVerified === isVerified && prevVaultId === payeeId) {
        return;
      }

      const currentVersion = Number(before.version ?? 1);
      const nextVersion = currentVersion + 1;
      const serverNow = FieldValue.serverTimestamp();
      const validated = validateExpenseRecord({
        ...before,
        payeeVaultId: payeeId,
        status: nextStatus,
        constitutionalGate: nextGate,
        version: nextVersion
      });

      const updated = {
        ...before,
        ...validated,
        ...(nextStatus === 'payable' && before.status !== 'payable'
          ? { payableAt: serverNow }
          : {}),
        updatedAt: serverNow
      };

      tx.set(ref, updated);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: cid,
          entityVersion: nextVersion,
          action:
            nextStatus === 'payable' && before.status === 'approved'
              ? 'claim.promoted_to_payable'
              : nextStatus === 'approved' && before.status === 'payable'
                ? 'claim.payable_gated'
                : 'claim.payee_status_synced',
          actor,
          note:
            nextStatus === 'payable' && before.status === 'approved'
              ? 'Payee bank details verified; all Constitutional Payability Gates satisfied (Payable)'
              : !isVerified && before.status === 'payable'
                ? `Payee bank status changed to ${verificationStatus}; claim returned to Approved — Awaiting Payability Gate`
                : `Payee bank verification status synced (${verificationStatus})`,
          before: {
            status: before.status,
            payeeVerified: prevVerified,
            version: currentVersion
          },
          after: {
            status: nextStatus,
            payeeVerified: isVerified,
            version: nextVersion
          },
          timestamp: serverNow
        },
        env
      );
      updatedClaimIds.push(cid);
    });
  }

  return { updatedClaimIds };
}

module.exports = {
  REVIEWABLE_STATUSES,
  CONSTITUTIONAL_RECORDABLE_STATUSES,
  APPROVAL_VIEWS,
  MAX_BULK_ITEMS,
  serializeApprovalSummary,
  serializeApprovalAction,
  hasDistinctInitialApproverForActor,
  computeActorClaimPermissions,
  listApprovalQueue,
  reviewClaim,
  bulkReviewClaims,
  recordConstitutionalEvidence,
  syncPayeeVerificationClaims
};
