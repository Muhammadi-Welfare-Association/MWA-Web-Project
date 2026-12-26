// Optional Purchase Requests service (#189 / VS-16).
// Supports draft/submit, optional Portfolio Manager endorsement (`purchase_requests.review_portfolio`),
// Office Bearer approval/rejection (`claims.approve`, strict anti-self-approval & Super Admin SoD),
// 1:1 atomic conversion into a pre-filled Draft Expense Claim, and non-destructive voiding
// (draft-only discard). All mutations use optimistic concurrency (`version`), idempotency keys,
// integer AUD cents, and immutable `financeAudit` entries.

const { randomBytes } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, OFFICE_BEARER_ROLES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  PURCHASE_REQUEST_STATUSES,
  assertIsoDateOnly,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  extractSydneyCalendarDate,
  validateExpenseRecord,
  validateLineItemRecord,
  validatePurchaseRequestRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { volunteerPayeeId } = require('./expensesPayeeVault');

const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REVIEWABLE_PR_STATUSES = new Set(['submitted', 'endorsed']);
const VOIDABLE_PR_STATUSES = new Set(['draft', 'submitted', 'endorsed', 'approved']);

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function todaySydneyIsoDate(now = new Date()) {
  const { year, month, day } = extractSydneyCalendarDate(now);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isSameRequester(actor, pr) {
  if (!actor || !pr) return false;
  if (actor.uid && pr.requesterUid && actor.uid === pr.requesterUid) return true;
  const a = normalizeEmail(actor.email || '');
  const b = normalizeEmail(pr.requesterEmail || '');
  return Boolean(a && b && a === b);
}

function primaryActorRole(actor, preferOfficeBearer = false) {
  const roles = Array.isArray(actor?.roles) ? actor.roles : [];
  if (preferOfficeBearer) {
    const ob = roles.find((r) => OFFICE_BEARER_ROLES.includes(r));
    if (ob) return ob;
  }
  return roles[0] || 'unknown';
}

function computePurchaseRequestPermissions(principal, pr) {
  if (!principal || !principal.email || !pr) {
    return {
      isSelfRequest: false,
      canEdit: false,
      canSubmit: false,
      canDiscardDraft: false,
      canEndorse: false,
      canApprove: false,
      canReject: false,
      canConvert: false,
      canVoid: false
    };
  }

  const isSelf = isSameRequester(principal, pr);
  const canSubmitCap = canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed;
  const canEndorseCap = canPerform(principal, CAPABILITIES.PURCHASE_REQUESTS_REVIEW_PORTFOLIO, {
    portfolioId: pr.portfolioId
  }).allowed;
  const canApproveCap = canPerform(principal, CAPABILITIES.CLAIMS_APPROVE).allowed;

  const isDraft = pr.status === 'draft';
  const isSubmitted = pr.status === 'submitted';
  const isReviewable = REVIEWABLE_PR_STATUSES.has(pr.status);
  const isApproved = pr.status === 'approved' && !pr.convertedExpenseId;
  const isVoidable = VOIDABLE_PR_STATUSES.has(pr.status);

  return {
    isSelfRequest: isSelf,
    canEdit: isDraft && isSelf && canSubmitCap,
    canSubmit: isDraft && isSelf && canSubmitCap,
    canDiscardDraft: isDraft && isSelf && canSubmitCap,
    canEndorse: isSubmitted && canEndorseCap && !isSelf,
    canApprove: isReviewable && canApproveCap && !isSelf,
    canReject: isReviewable && canApproveCap && !isSelf,
    canConvert: isApproved && canSubmitCap && (isSelf || canApproveCap),
    canVoid: isVoidable && ((isSelf && canSubmitCap) || canApproveCap)
  };
}

function serializePurchaseRequest(docData = {}, { principal = null, supplierName = null } = {}) {
  const serialized = {
    id: docData.id || '',
    requesterUid: docData.requesterUid || '',
    requesterEmail: docData.requesterEmail || '',
    requesterName: docData.requesterName || '',
    portfolioId: docData.portfolioId || '',
    eventId: docData.eventId || null,
    supplierId: docData.supplierId || null,
    supplierName: supplierName || docData.supplierName || null,
    category: docData.category || null,
    status: docData.status || 'draft',
    currency: docData.currency || 'AUD',
    estimatedAmountCents: Number(docData.estimatedAmountCents ?? 0),
    description: docData.description || '',
    justification: docData.justification || null,
    requestedDate: docData.requestedDate || '',
    financialYear: docData.financialYear || '',
    retentionUntil: docData.retentionUntil || '',
    endorsedByUid: docData.endorsedByUid || null,
    endorsedByEmail: docData.endorsedByEmail || null,
    endorsedAt: serializeTimestamp(docData.endorsedAt),
    endorsementNote: docData.endorsementNote || '',
    approvedByUid: docData.approvedByUid || null,
    approvedByEmail: docData.approvedByEmail || null,
    approvedRole: docData.approvedRole || null,
    approvedAt: serializeTimestamp(docData.approvedAt),
    approvalNote: docData.approvalNote || '',
    rejectedByUid: docData.rejectedByUid || null,
    rejectedByEmail: docData.rejectedByEmail || null,
    rejectedAt: serializeTimestamp(docData.rejectedAt),
    rejectionReason: docData.rejectionReason || '',
    convertedExpenseId: docData.convertedExpenseId || null,
    convertedByUid: docData.convertedByUid || null,
    convertedByEmail: docData.convertedByEmail || null,
    convertedAt: serializeTimestamp(docData.convertedAt),
    voidReason: docData.voidReason || null,
    voidedByEmail: docData.voidedByEmail || null,
    voidedAt: serializeTimestamp(docData.voidedAt),
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };

  if (principal) {
    serialized.actorPermissions = computePurchaseRequestPermissions(principal, serialized);
  }
  return serialized;
}

function canReadPurchaseRequest(principal, pr) {
  if (!principal || !principal.email || !pr) return false;
  if (canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed) return true;
  if (isSameRequester(principal, pr)) {
    return (
      canPerform(principal, CAPABILITIES.CLAIMS_READ_OWN).allowed ||
      canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed
    );
  }
  const canReadPortfolio =
    canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO, { portfolioId: pr.portfolioId })
      .allowed ||
    canPerform(principal, CAPABILITIES.PURCHASE_REQUESTS_REVIEW_PORTFOLIO, {
      portfolioId: pr.portfolioId
    }).allowed;
  return canReadPortfolio;
}

function assertCanListPurchaseRequests(principal, scope = 'scoped') {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  if (scope === 'mine') {
    const ok =
      canPerform(principal, CAPABILITIES.CLAIMS_READ_OWN).allowed ||
      canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed;
    if (!ok) throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
    return;
  }
  const ok =
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO).allowed ||
    canPerform(principal, CAPABILITIES.PURCHASE_REQUESTS_REVIEW_PORTFOLIO).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_OWN).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed;
  if (!ok) {
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }
}

async function listPurchaseRequests(
  db,
  principal,
  {
    scope = 'scoped',
    status = null,
    portfolioId = null,
    financialYear = null,
    limit = 100,
    env = process.env
  } = {}
) {
  assertCanListPurchaseRequests(principal, scope);
  const prCol = expensesCollection('purchaseRequests', env);
  const snap = await db.collection(prCol).get();
  const cleanStatus =
    typeof status === 'string' && PURCHASE_REQUEST_STATUSES.includes(status.trim())
      ? status.trim()
      : null;
  const cleanPortfolio =
    typeof portfolioId === 'string' && portfolioId.trim() ? portfolioId.trim() : null;
  const cleanFy =
    typeof financialYear === 'string' && financialYear.trim() ? financialYear.trim() : null;
  const maxItems = Math.max(1, Math.min(200, Number.isFinite(limit) ? limit : 100));

  const items = [];
  if (snap && typeof snap.forEach === 'function') {
    snap.forEach((docSnap) => {
      const data = { id: docSnap.id, ...(docSnap.data() || {}) };
      if (scope === 'mine') {
        if (!isSameRequester(principal, data)) return;
      } else if (!canReadPurchaseRequest(principal, data)) {
        return;
      }
      if (cleanStatus && data.status !== cleanStatus) return;
      if (cleanPortfolio && data.portfolioId !== cleanPortfolio) return;
      if (cleanFy && data.financialYear !== cleanFy) return;
      items.push(serializePurchaseRequest(data, { principal }));
    });
  }

  items.sort((a, b) => {
    const aTime = a.updatedAt || a.createdAt || a.requestedDate || '';
    const bTime = b.updatedAt || b.createdAt || b.requestedDate || '';
    return bTime.localeCompare(aTime);
  });

  return items.slice(0, maxItems);
}

async function getPurchaseRequestDetail(
  db,
  principal,
  purchaseRequestId,
  { env = process.env } = {}
) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const cleanId = String(purchaseRequestId || '').trim();
  if (!cleanId) throw httpError(400, 'purchaseRequestId is required.', 'invalid-id');

  const prCol = expensesCollection('purchaseRequests', env);
  const snap = await db.doc(`${prCol}/${cleanId}`).get();
  if (!snap.exists) {
    throw httpError(404, 'Purchase request not found.', 'not-found');
  }
  const data = { id: snap.id, ...(snap.data() || {}) };
  if (!canReadPurchaseRequest(principal, data)) {
    throw httpError(403, 'Forbidden: purchase request out of scope.', 'forbidden');
  }
  return serializePurchaseRequest(data, { principal });
}

async function savePurchaseRequest(
  db,
  {
    actor,
    purchaseRequestId = null,
    mode = 'draft',
    portfolioId,
    eventId = null,
    supplierId = null,
    category = null,
    estimatedAmountCents,
    description,
    justification = null,
    requestedDate = null,
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  const submitMode = mode === 'submit' ? 'submit' : 'draft';
  const cleanId = purchaseRequestId ? String(purchaseRequestId).trim() : null;
  const prId = cleanId || `pr_${randomBytes(6).toString('hex')}`;
  const cleanRequestedDate = requestedDate
    ? assertIsoDateOnly(String(requestedDate).trim(), 'requestedDate')
    : todaySydneyIsoDate();
  const cleanCategory =
    typeof category === 'string' && category.trim() ? category.trim().slice(0, 80) : null;
  const cleanJustification =
    typeof justification === 'string' && justification.trim()
      ? justification.trim().slice(0, 1000)
      : null;

  const targetStatus = submitMode === 'submit' ? 'submitted' : 'draft';

  const prCol = expensesCollection('purchaseRequests', env);
  const suppliersCol = expensesCollection('suppliers', env);
  const idemCol = expensesCollection('idempotency', env);

  const cleanKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = cleanKey
    ? hashIdempotencyPayload({
        op: 'save_purchase_request',
        purchaseRequestId: cleanId,
        mode: submitMode,
        portfolioId,
        eventId: eventId || null,
        supplierId: supplierId || null,
        category: cleanCategory,
        estimatedAmountCents,
        description,
        justification: cleanJustification,
        requestedDate: cleanRequestedDate,
        expectedVersion
      })
    : null;

  const idemDocRef = cleanKey
    ? db.doc(
        `${idemCol}/${buildIdempotencyDocId({
          scope: 'save_purchase_request',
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
            'Idempotency key already used with different purchase request parameters.',
            'idempotency-conflict'
          );
        }
        return { ...(prev.response || {}), replayed: true };
      }
    }

    const prRef = db.doc(`${prCol}/${prId}`);
    const existingSnap = cleanId ? await tx.get(prRef) : null;
    const before = existingSnap?.exists
      ? { id: existingSnap.id, ...(existingSnap.data() || {}) }
      : null;

    if (cleanId && !before) {
      throw httpError(404, 'Purchase request not found.', 'not-found');
    }
    if (before) {
      if (!isSameRequester(actor, before)) {
        throw httpError(
          403,
          'Only the requester can edit their draft purchase request.',
          'forbidden'
        );
      }
      if (before.status !== 'draft') {
        throw httpError(
          409,
          `Purchase request in status "${before.status}" cannot be edited.`,
          'invalid-status-transition'
        );
      }
      const currentVersion = Number(before.version ?? 1);
      if (expectedVersion !== null && expectedVersion !== currentVersion) {
        throw httpError(
          409,
          'Purchase request was modified concurrently. Refresh and try again.',
          'version-conflict'
        );
      }
    }

    let supplierName = null;
    const cleanSupplierId =
      typeof supplierId === 'string' && supplierId.trim() ? supplierId.trim() : null;
    if (cleanSupplierId) {
      const supSnap = await tx.get(db.doc(`${suppliersCol}/${cleanSupplierId}`));
      if (!supSnap.exists) {
        throw httpError(404, 'Selected supplier was not found.', 'supplier-not-found');
      }
      const supData = supSnap.data() || {};
      if (supData.status === 'archived') {
        throw httpError(
          400,
          'Archived suppliers cannot be linked to a new purchase request.',
          'supplier-archived'
        );
      }
      supplierName = supData.name || null;
    }

    const nextVersion = before ? Number(before.version ?? 1) + 1 : 1;
    const validated = validatePurchaseRequestRecord({
      id: prId,
      requesterUid: before?.requesterUid || actor.uid || normalizeEmail(actor.email),
      requesterEmail: before?.requesterEmail || actor.email,
      portfolioId,
      eventId: eventId || null,
      supplierId: cleanSupplierId,
      status: targetStatus,
      currency: 'AUD',
      estimatedAmountCents: Number(estimatedAmountCents),
      description,
      requestedDate: cleanRequestedDate,
      version: nextVersion
    });

    const record = {
      ...validated,
      requesterName: before?.requesterName || actor.displayName || actor.email,
      supplierName,
      category: cleanCategory,
      justification: cleanJustification,
      submittedAt:
        targetStatus === 'submitted' ? FieldValue.serverTimestamp() : before?.submittedAt || null,
      createdAt: before?.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(prRef, record, { merge: false });
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'purchaseRequests',
        entityId: prId,
        entityVersion: nextVersion,
        action:
          targetStatus === 'submitted'
            ? before
              ? 'purchase_request_submitted'
              : 'purchase_request_created_and_submitted'
            : before
              ? 'purchase_request_draft_updated'
              : 'purchase_request_draft_created',
        actor,
        before,
        after: validated,
        note: `${targetStatus} (${validated.financialYear}, ${validated.estimatedAmountCents}c)`
      },
      env
    );

    const response = {
      purchaseRequest: serializePurchaseRequest(
        {
          ...record,
          createdAt: before?.createdAt
            ? serializeTimestamp(before.createdAt)
            : new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        { principal: actor, supplierName }
      ),
      replayed: false
    };

    if (idemDocRef) {
      tx.set(idemDocRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'save_purchase_request',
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

async function reviewPurchaseRequest(
  db,
  {
    actor,
    purchaseRequestId,
    decision,
    note = '',
    expectedVersion,
    idempotencyKey,
    env = process.env
  }
) {
  const cleanId = String(purchaseRequestId || '').trim();
  if (!cleanId) throw httpError(400, 'purchaseRequestId is required.', 'invalid-id');
  const cleanDecision = String(decision || '')
    .trim()
    .toLowerCase();
  if (!['endorse', 'approve', 'reject'].includes(cleanDecision)) {
    throw httpError(400, 'decision must be endorse, approve, or reject.', 'invalid-decision');
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 1000) : '';
  if (cleanDecision === 'reject' && !cleanNote) {
    throw httpError(400, 'A rejection reason note is required.', 'rejection-note-required');
  }

  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const payloadHash = hashIdempotencyPayload({
    op: 'review_purchase_request',
    purchaseRequestId: cleanId,
    decision: cleanDecision,
    note: cleanNote,
    expectedVersion
  });

  const prCol = expensesCollection('purchaseRequests', env);
  const idemCol = expensesCollection('idempotency', env);
  const idemDocRef = db.doc(
    `${idemCol}/${buildIdempotencyDocId({
      scope: 'review_purchase_request',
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
          'Idempotency key already used with different review parameters.',
          'idempotency-conflict'
        );
      }
      return { ...(prev.response || {}), replayed: true };
    }

    const prRef = db.doc(`${prCol}/${cleanId}`);
    const prSnap = await tx.get(prRef);
    if (!prSnap.exists) {
      throw httpError(404, 'Purchase request not found.', 'not-found');
    }
    const before = { id: prSnap.id, ...(prSnap.data() || {}) };
    const currentVersion = Number(before.version ?? 1);
    if (
      expectedVersion !== null &&
      expectedVersion !== undefined &&
      Number(expectedVersion) !== currentVersion
    ) {
      throw httpError(
        409,
        'Purchase request was modified concurrently. Refresh and try again.',
        'version-conflict'
      );
    }

    if (cleanDecision === 'endorse') {
      assertCapability(actor, CAPABILITIES.PURCHASE_REQUESTS_REVIEW_PORTFOLIO, {
        portfolioId: before.portfolioId
      });
      if (isSameRequester(actor, before)) {
        throw httpError(
          403,
          'You cannot endorse your own purchase request.',
          'self-endorsement-blocked'
        );
      }
      if (before.status !== 'submitted') {
        throw httpError(
          409,
          `Only submitted purchase requests can be endorsed (current status: ${before.status}).`,
          'invalid-status-transition'
        );
      }
    } else {
      assertCapability(actor, CAPABILITIES.CLAIMS_APPROVE);
      if (isSameRequester(actor, before)) {
        throw httpError(
          403,
          'Self-approval is prohibited: another Office Bearer must review this purchase request.',
          'self-approval-blocked'
        );
      }
      if (!REVIEWABLE_PR_STATUSES.has(before.status)) {
        throw httpError(
          409,
          `Purchase request in status "${before.status}" cannot be ${cleanDecision}d.`,
          'invalid-status-transition'
        );
      }
    }

    const nextStatus =
      cleanDecision === 'endorse'
        ? 'endorsed'
        : cleanDecision === 'approve'
          ? 'approved'
          : 'rejected';
    const nextVersion = currentVersion + 1;

    const validated = validatePurchaseRequestRecord({
      ...before,
      status: nextStatus,
      version: nextVersion
    });

    const patch = {
      ...before,
      ...validated,
      updatedAt: FieldValue.serverTimestamp()
    };

    if (cleanDecision === 'endorse') {
      patch.endorsedByUid = actor.uid || normalizeEmail(actor.email);
      patch.endorsedByEmail = normalizeEmail(actor.email);
      patch.endorsedAt = FieldValue.serverTimestamp();
      patch.endorsementNote = cleanNote;
    } else if (cleanDecision === 'approve') {
      patch.approvedByUid = actor.uid || normalizeEmail(actor.email);
      patch.approvedByEmail = normalizeEmail(actor.email);
      patch.approvedRole = primaryActorRole(actor, true);
      patch.approvedAt = FieldValue.serverTimestamp();
      patch.approvalNote = cleanNote;
    } else {
      patch.rejectedByUid = actor.uid || normalizeEmail(actor.email);
      patch.rejectedByEmail = normalizeEmail(actor.email);
      patch.rejectedAt = FieldValue.serverTimestamp();
      patch.rejectionReason = cleanNote;
    }

    tx.set(prRef, patch, { merge: false });
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'purchaseRequests',
        entityId: cleanId,
        entityVersion: nextVersion,
        action: `purchase_request_${nextStatus}`,
        actor,
        before,
        after: validated,
        note: cleanNote || `Marked ${nextStatus}`
      },
      env
    );

    const nowIso = new Date().toISOString();
    const response = {
      purchaseRequest: serializePurchaseRequest(
        {
          ...patch,
          endorsedAt: cleanDecision === 'endorse' ? nowIso : serializeTimestamp(before.endorsedAt),
          approvedAt: cleanDecision === 'approve' ? nowIso : serializeTimestamp(before.approvedAt),
          rejectedAt: cleanDecision === 'reject' ? nowIso : serializeTimestamp(before.rejectedAt),
          createdAt: serializeTimestamp(before.createdAt),
          updatedAt: nowIso
        },
        { principal: actor }
      ),
      replayed: false
    };

    tx.set(idemDocRef, {
      schemaVersion: SCHEMA_VERSION,
      scope: 'review_purchase_request',
      actorUid: actor.uid || actor.email,
      requestHash: payloadHash,
      response,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
    });

    return response;
  });
}

async function convertPurchaseRequestToClaim(
  db,
  { actor, purchaseRequestId, expectedVersion, idempotencyKey, env = process.env }
) {
  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  const cleanId = String(purchaseRequestId || '').trim();
  if (!cleanId) throw httpError(400, 'purchaseRequestId is required.', 'invalid-id');

  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const payloadHash = hashIdempotencyPayload({
    op: 'convert_purchase_request',
    purchaseRequestId: cleanId,
    expectedVersion
  });

  const prCol = expensesCollection('purchaseRequests', env);
  const expensesCol = expensesCollection('expenses', env);
  const lineItemsCol = expensesCollection('lineItems', env);
  const suppliersCol = expensesCollection('suppliers', env);
  const settingsCol = expensesCollection('settings', env);
  const idemCol = expensesCollection('idempotency', env);

  const idemDocRef = db.doc(
    `${idemCol}/${buildIdempotencyDocId({
      scope: 'convert_purchase_request',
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
          'Idempotency key already used with different conversion parameters.',
          'idempotency-conflict'
        );
      }
      return { ...(prev.response || {}), replayed: true };
    }

    const prRef = db.doc(`${prCol}/${cleanId}`);
    const prSnap = await tx.get(prRef);
    if (!prSnap.exists) {
      throw httpError(404, 'Purchase request not found.', 'not-found');
    }
    const before = { id: prSnap.id, ...(prSnap.data() || {}) };
    const currentVersion = Number(before.version ?? 1);
    if (
      expectedVersion !== null &&
      expectedVersion !== undefined &&
      Number(expectedVersion) !== currentVersion
    ) {
      throw httpError(
        409,
        'Purchase request was modified concurrently. Refresh and try again.',
        'version-conflict'
      );
    }

    const isSelf = isSameRequester(actor, before);
    const isOfficeBearer = canPerform(actor, CAPABILITIES.CLAIMS_APPROVE).allowed;
    if (!isSelf && !isOfficeBearer) {
      throw httpError(
        403,
        'Only the requester or an Office Bearer can convert this purchase request into a claim.',
        'forbidden'
      );
    }
    if (before.status === 'converted' || before.convertedExpenseId) {
      throw httpError(
        409,
        'This purchase request has already been converted into an expense claim.',
        'already-converted'
      );
    }
    if (before.status !== 'approved') {
      throw httpError(
        409,
        `Only approved purchase requests can be converted (current status: ${before.status}).`,
        'invalid-status-transition'
      );
    }

    let supplier = null;
    if (before.supplierId) {
      const supSnap = await tx.get(db.doc(`${suppliersCol}/${before.supplierId}`));
      if (supSnap.exists) {
        supplier = { id: supSnap.id, ...(supSnap.data() || {}) };
      }
    }

    const claimId = `exp_${randomBytes(6).toString('hex')}`;
    const lineItemId = `${claimId}_line_0`;
    const incurredDate = todaySydneyIsoDate();
    const fy = computeAustralianFinancialYear(incurredDate);
    const counterRef = db.doc(`${settingsCol}/claimCounter_${fy.label}`);
    const counterSnap = await tx.get(counterRef);
    const nextSeq = Number(counterSnap.exists ? (counterSnap.data()?.nextSeq ?? 0) : 0) + 1;
    const claimNumber = `EXP-${fy.label}-${String(nextSeq).padStart(4, '0')}`;
    const retentionUntil = computeStatutoryRetentionUntil(incurredDate);
    const settlementMode = supplier ? 'direct_supplier_invoice' : 'personal_reimbursement';
    const payeeVaultId =
      settlementMode === 'direct_supplier_invoice'
        ? supplier?.payeeVaultId || null
        : volunteerPayeeId(actor.uid || normalizeEmail(actor.email));
    const lineCategory = before.category || supplier?.defaultCategory || 'Events & Programmes';

    const validatedLineItem = validateLineItemRecord({
      id: lineItemId,
      expenseId: claimId,
      lineIndex: 0,
      category: lineCategory,
      description: before.description.slice(0, 500),
      currency: 'AUD',
      amountCents: Number(before.estimatedAmountCents),
      gstCents: 0,
      incurredDate,
      portfolioId: before.portfolioId,
      eventId: before.eventId || null,
      supplierInvoiceRef: null,
      version: 1
    });

    const validatedClaim = validateExpenseRecord(
      {
        id: claimId,
        claimNumber,
        status: 'draft',
        settlementMode,
        claimantUid: actor.uid || normalizeEmail(actor.email),
        claimantEmail: actor.email,
        portfolioId: before.portfolioId,
        eventId: before.eventId || null,
        supplierId: supplier ? supplier.id : null,
        payeeVaultId,
        purchaseRequestId: cleanId,
        currency: 'AUD',
        totalAmountCents: Number(before.estimatedAmountCents),
        totalGstCents: 0,
        paidAmountCents: 0,
        description: before.description,
        incurredDate,
        financialYear: fy.label,
        retentionUntil,
        version: 1
      },
      { lineItems: [validatedLineItem] }
    );

    const claimDoc = {
      ...validatedClaim,
      claimantName: actor.displayName || actor.email,
      supplierName: supplier?.name || before.supplierName || null,
      purchaseRequestEstimatedCents: Number(before.estimatedAmountCents),
      purchaseRequestDescription: before.description,
      lineItemCount: 1,
      attachmentCount: 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    const lineItemDoc = {
      ...validatedLineItem,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    const nextPrVersion = currentVersion + 1;
    const validatedPr = validatePurchaseRequestRecord({
      ...before,
      status: 'converted',
      version: nextPrVersion
    });

    const prDoc = {
      ...before,
      ...validatedPr,
      convertedExpenseId: claimId,
      convertedByUid: actor.uid || normalizeEmail(actor.email),
      convertedByEmail: normalizeEmail(actor.email),
      convertedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(counterRef, {
      financialYear: fy.label,
      nextSeq,
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.set(db.doc(`${expensesCol}/${claimId}`), claimDoc, { merge: false });
    tx.set(db.doc(`${lineItemsCol}/${lineItemId}`), lineItemDoc, { merge: false });
    tx.set(prRef, prDoc, { merge: false });

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'purchaseRequests',
        entityId: cleanId,
        entityVersion: nextPrVersion,
        action: 'purchase_request_converted',
        actor,
        before,
        after: { ...validatedPr, convertedExpenseId: claimId },
        note: `Converted to draft expense claim ${claimId}`
      },
      env
    );
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: claimId,
        entityVersion: 1,
        action: 'claim_created_from_purchase_request',
        actor,
        before: null,
        after: validatedClaim,
        note: `Pre-filled from approved PR ${cleanId} (estimate ${before.estimatedAmountCents}c)`
      },
      env
    );

    const nowIso = new Date().toISOString();
    const response = {
      purchaseRequest: serializePurchaseRequest(
        {
          ...prDoc,
          convertedAt: nowIso,
          createdAt: serializeTimestamp(before.createdAt),
          updatedAt: nowIso
        },
        { principal: actor }
      ),
      claim: {
        ...claimDoc,
        createdAt: nowIso,
        updatedAt: nowIso
      },
      lineItems: [{ ...validatedLineItem }],
      replayed: false
    };

    tx.set(idemDocRef, {
      schemaVersion: SCHEMA_VERSION,
      scope: 'convert_purchase_request',
      actorUid: actor.uid || actor.email,
      requestHash: payloadHash,
      response,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
    });

    return response;
  });
}

async function voidOrDiscardPurchaseRequest(
  db,
  {
    actor,
    purchaseRequestId,
    action = 'void',
    voidReason = '',
    expectedVersion,
    idempotencyKey,
    env = process.env
  }
) {
  const cleanId = String(purchaseRequestId || '').trim();
  if (!cleanId) throw httpError(400, 'purchaseRequestId is required.', 'invalid-id');
  const cleanAction = action === 'discard' ? 'discard' : 'void';
  const cleanReason = typeof voidReason === 'string' ? voidReason.trim().slice(0, 500) : '';
  if (cleanAction === 'void' && !cleanReason) {
    throw httpError(
      400,
      'A voidReason is required to void a purchase request.',
      'void-reason-required'
    );
  }

  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const payloadHash = hashIdempotencyPayload({
    op: 'void_or_discard_pr',
    purchaseRequestId: cleanId,
    action: cleanAction,
    voidReason: cleanReason,
    expectedVersion
  });

  const prCol = expensesCollection('purchaseRequests', env);
  const idemCol = expensesCollection('idempotency', env);
  const idemDocRef = db.doc(
    `${idemCol}/${buildIdempotencyDocId({
      scope: 'void_or_discard_pr',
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
          'Idempotency key already used with different void/discard parameters.',
          'idempotency-conflict'
        );
      }
      return { ...(prev.response || {}), replayed: true };
    }

    const prRef = db.doc(`${prCol}/${cleanId}`);
    const prSnap = await tx.get(prRef);
    if (!prSnap.exists) {
      throw httpError(404, 'Purchase request not found.', 'not-found');
    }
    const before = { id: prSnap.id, ...(prSnap.data() || {}) };
    const currentVersion = Number(before.version ?? 1);
    if (
      expectedVersion !== null &&
      expectedVersion !== undefined &&
      Number(expectedVersion) !== currentVersion
    ) {
      throw httpError(
        409,
        'Purchase request was modified concurrently. Refresh and try again.',
        'version-conflict'
      );
    }

    const isSelf = isSameRequester(actor, before);
    const canSubmitCap = canPerform(actor, CAPABILITIES.CLAIMS_SUBMIT).allowed;
    const canApproveCap = canPerform(actor, CAPABILITIES.CLAIMS_APPROVE).allowed;

    if (cleanAction === 'discard') {
      if (!isSelf || !canSubmitCap) {
        throw httpError(
          403,
          'Only the requester can discard their draft purchase request.',
          'forbidden'
        );
      }
      if (before.status !== 'draft') {
        throw httpError(
          409,
          'Only unsubmitted draft purchase requests can be discarded; use void for submitted records.',
          'invalid-status-transition'
        );
      }
      tx.delete(prRef);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'purchaseRequests',
          entityId: cleanId,
          entityVersion: currentVersion,
          action: 'purchase_request_draft_discarded',
          actor,
          before,
          after: null,
          note: 'Unsubmitted draft purchase request discarded'
        },
        env
      );

      const response = { discarded: true, purchaseRequestId: cleanId, replayed: false };
      tx.set(idemDocRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'void_or_discard_pr',
        actorUid: actor.uid || actor.email,
        requestHash: payloadHash,
        response,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
      return response;
    }

    if (!((isSelf && canSubmitCap) || canApproveCap)) {
      throw httpError(403, 'You are not permitted to void this purchase request.', 'forbidden');
    }
    if (!VOIDABLE_PR_STATUSES.has(before.status)) {
      throw httpError(
        409,
        `Purchase request in status "${before.status}" cannot be voided.`,
        'invalid-status-transition'
      );
    }

    const nextVersion = currentVersion + 1;
    const validated = validatePurchaseRequestRecord({
      ...before,
      status: 'voided',
      voidReason: cleanReason,
      version: nextVersion
    });
    const patch = {
      ...before,
      ...validated,
      voidedByUid: actor.uid || normalizeEmail(actor.email),
      voidedByEmail: normalizeEmail(actor.email),
      voidedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(prRef, patch, { merge: false });
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'purchaseRequests',
        entityId: cleanId,
        entityVersion: nextVersion,
        action: 'purchase_request_voided',
        actor,
        before,
        after: validated,
        note: cleanReason
      },
      env
    );

    const nowIso = new Date().toISOString();
    const response = {
      purchaseRequest: serializePurchaseRequest(
        {
          ...patch,
          voidedAt: nowIso,
          createdAt: serializeTimestamp(before.createdAt),
          updatedAt: nowIso
        },
        { principal: actor }
      ),
      replayed: false
    };

    tx.set(idemDocRef, {
      schemaVersion: SCHEMA_VERSION,
      scope: 'void_or_discard_pr',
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
  REVIEWABLE_PR_STATUSES,
  VOIDABLE_PR_STATUSES,
  computePurchaseRequestPermissions,
  serializePurchaseRequest,
  listPurchaseRequests,
  getPurchaseRequestDetail,
  savePurchaseRequest,
  reviewPurchaseRequest,
  convertPurchaseRequestToClaim,
  voidOrDiscardPurchaseRequest
};
