// Core 3-mode Expense Claim Service (#176 / VS-3).
// Implements draft creation/editing, submission, resubmission, withdrawal,
// scoped reads, status timelines, sequential per-FY claim numbers, and Overview KPIs.
// Uses pure integer AUD cents, balanced lineItems, optimistic `version`, and financeAudit.

const { randomBytes } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const { CURRENCY, assertAudCents, parseAudToCents, sumAudCents } = require('./expensesMoney');
const {
  SCHEMA_VERSION,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  extractSydneyCalendarDate,
  validateExpenseRecord,
  validateLineItemRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  getScopedExpense,
  hashIdempotencyPayload,
  listScopedExpenses,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { volunteerPayeeId } = require('./expensesPayeeVault');
const {
  NOTIFICATION_TEMPLATES,
  enqueueClaimNotificationInTx,
  resolveSubmitReviewerRecipients,
  serializeOutboxNotification
} = require('./expensesNotifications');
const { loadActiveApprovalPolicy, evaluateClaimPolicyGate } = require('./expensesApprovalPolicies');
const {
  computeActorClaimPermissions,
  serializeApprovalAction,
  serializeApprovalSummary
} = require('./expensesApprovals');
const { getBankRegisterSummaryForOverview } = require('./expensesBankImports');
const { evaluateReconciliationHealth } = require('./expensesReminders');
const {
  NON_DUPLICATE_CLAIM_STATUSES,
  findDuplicateSupplierInvoices,
  normalizeInvoiceNumber
} = require('./expensesSuppliers');

const EXPENSE_CATEGORIES = Object.freeze([
  'Catering & Hospitality',
  'Venue & Equipment Hire',
  'Printing & Stationery',
  'Transport & Fuel',
  'Supplies & Consumables',
  'Utilities & Maintenance',
  'Software & Subscriptions',
  'Youth & Education Materials',
  'Other'
]);

const EDITABLE_STATUSES = new Set(['draft', 'returned_for_correction']);
const WITHDRAWABLE_STATUSES = new Set([
  'draft',
  'submitted',
  'returned_for_correction',
  'under_portfolio_review',
  'pending_approval'
]);

const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Pure integer ATO 1/11th GST calculation (no floating-point currency math).
function computeGst10Cents(amountCents) {
  const valid = assertAudCents(amountCents, {
    field: 'amountCents',
    allowZero: true,
    allowNegative: false
  });
  return Math.floor((valid + 5) / 11);
}

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function serializeClaim(docData = {}) {
  return {
    id: docData.id || '',
    claimNumber: docData.claimNumber || '',
    claimantUid: docData.claimantUid || '',
    claimantEmail: docData.claimantEmail || '',
    claimantDisplayName: docData.claimantDisplayName || '',
    portfolioId: docData.portfolioId || '',
    eventId: docData.eventId || null,
    supplierId: docData.supplierId || null,
    supplierName: docData.supplierName || '',
    invoiceNumber: docData.invoiceNumber || null,
    duplicateInvoiceAcknowledged: Boolean(docData.duplicateInvoiceAcknowledged),
    duplicateInvoiceWarningCount: Number(docData.duplicateInvoiceWarningCount ?? 0),
    paymentMethodNote: docData.paymentMethodNote || '',
    payeeVaultId: docData.payeeVaultId || null,
    purchaseRequestId: docData.purchaseRequestId || null,
    purchaseRequestEstimatedCents:
      docData.purchaseRequestEstimatedCents != null
        ? Number(docData.purchaseRequestEstimatedCents)
        : null,
    purchaseRequestDescription: docData.purchaseRequestDescription || null,
    settlementMode: docData.settlementMode || 'personal_reimbursement',
    status: docData.status || 'draft',
    currency: docData.currency || CURRENCY,
    totalAmountCents: Number(docData.totalAmountCents ?? 0),
    totalGstCents: Number(docData.totalGstCents ?? 0),
    paidAmountCents: Number(docData.paidAmountCents ?? 0),
    reconciledAmountCents: Number(docData.reconciledAmountCents ?? 0),
    lineItemCount: Number(docData.lineItemCount ?? 0),
    attachmentCount: Number(docData.attachmentCount ?? 0),
    description: docData.description || '',
    incurredDate: docData.incurredDate || '',
    financialYear: docData.financialYear || '',
    retentionUntil: docData.retentionUntil || '',
    constitutionalGate: docData.constitutionalGate || {
      payeeVerified: false,
      expenditureAuthorised: false,
      paymentAuthorised: false,
      ecMinutesRef: null
    },
    withdrawnReason: docData.withdrawnReason || '',
    returnReason: docData.returnReason || '',
    rejectionReason: docData.rejectionReason || '',
    voidReason: docData.voidReason || null,
    approvedByEmail: docData.approvedByEmail || null,
    approvedAt: serializeTimestamp(docData.approvedAt),
    payableAt: serializeTimestamp(docData.payableAt),
    paidAt: serializeTimestamp(docData.paidAt),
    approvalSummary: serializeApprovalSummary(docData.approvalSummary),
    version: Number(docData.version ?? 1),
    submittedAt: serializeTimestamp(docData.submittedAt),
    withdrawnAt: serializeTimestamp(docData.withdrawnAt),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

function parseOptionalCents(rawCents, rawString, { field, allowZero = false }) {
  if (rawCents !== undefined && rawCents !== null && rawCents !== '') {
    return assertAudCents(Number(rawCents), { field, allowZero, allowNegative: false });
  }
  if (typeof rawString === 'string' && rawString.trim()) {
    return parseAudToCents(rawString, { field, allowZero, allowNegative: false });
  }
  if (allowZero) return 0;
  throw httpError(400, `${field} is required.`, 'invalid-money');
}

function normalizeLineItems(
  rawItems,
  { expenseId, portfolioId, eventId, incurredDate, version, isDraft }
) {
  if (!Array.isArray(rawItems)) {
    throw httpError(400, 'lineItems must be an array.', 'invalid-line-items');
  }
  if (!isDraft && rawItems.length === 0) {
    throw httpError(
      400,
      'Submitted claims must include at least one line item.',
      'empty-line-items'
    );
  }
  if (rawItems.length > 50) {
    throw httpError(400, 'A claim can contain at most 50 line items.', 'too-many-line-items');
  }

  const validated = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i] || {};
    const amountCents = parseOptionalCents(raw.amountCents, raw.amount, {
      field: `lineItems[${i}].amount`,
      allowZero: false
    });
    let gstCents = 0;
    if (raw.gstCents !== undefined && raw.gstCents !== null && raw.gstCents !== '') {
      gstCents = assertAudCents(Number(raw.gstCents), {
        field: `lineItems[${i}].gstCents`,
        allowZero: true,
        allowNegative: false
      });
    } else if (typeof raw.gstAmount === 'string' && raw.gstAmount.trim()) {
      gstCents = parseAudToCents(raw.gstAmount, {
        field: `lineItems[${i}].gstAmount`,
        allowZero: true,
        allowNegative: false
      });
    } else if (raw.includesGst === true) {
      gstCents = computeGst10Cents(amountCents);
    }

    const lineId = `${expenseId}_li_${String(i + 1).padStart(2, '0')}`;
    const item = validateLineItemRecord({
      id: lineId,
      expenseId,
      lineIndex: i,
      category: raw.category,
      description: raw.description,
      currency: CURRENCY,
      amountCents,
      gstCents,
      incurredDate: raw.incurredDate || incurredDate,
      portfolioId: raw.portfolioId || portfolioId,
      eventId: raw.eventId || eventId || null,
      supplierInvoiceRef: raw.supplierInvoiceRef || null,
      version
    });
    validated.push(item);
  }

  const totalAmountCents = sumAudCents(validated, (x) => x.amountCents, 'lineItems.amountCents');
  const totalGstCents = sumAudCents(validated, (x) => x.gstCents, 'lineItems.gstCents');
  return { validated, totalAmountCents, totalGstCents };
}

function formatClaimNumber(fyLabel, seq) {
  return `EXP-${fyLabel}-${String(seq).padStart(4, '0')}`;
}

async function saveClaim(
  db,
  {
    actor,
    claimId = null,
    mode = 'draft',
    settlementMode = 'personal_reimbursement',
    portfolioId,
    eventId = null,
    description,
    incurredDate,
    invoiceNumber = null,
    supplierId = null,
    supplierName = '',
    duplicateInvoiceAcknowledged = false,
    paymentMethodNote = '',
    lineItems = [],
    displayName = '',
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);

  const cleanMode = mode === 'submit' ? 'submit' : 'draft';
  const isDraft = cleanMode === 'draft';
  const email = normalizeEmail(actor.email);

  const cleanSupplierId =
    typeof supplierId === 'string' && supplierId.trim() ? supplierId.trim() : null;
  const cleanSupplierName =
    typeof supplierName === 'string' ? supplierName.trim().slice(0, 140) : '';
  const cleanPaymentMethod =
    typeof paymentMethodNote === 'string' ? paymentMethodNote.trim().slice(0, 140) : '';
  const cleanDisplayName = typeof displayName === 'string' ? displayName.trim().slice(0, 120) : '';

  const expensesCol = expensesCollection('expenses', env);
  const lineItemsCol = expensesCollection('lineItems', env);
  const attachmentsCol = expensesCollection('attachments', env);
  const settingsCol = expensesCollection('settings', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const suppliersCol = expensesCollection('suppliers', env);
  const idemCol = expensesCollection('idempotency', env);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = `expenses:claim.${cleanMode}`;
    payloadHash = hashIdempotencyPayload({
      claimId,
      mode: cleanMode,
      settlementMode,
      portfolioId,
      eventId,
      description,
      incurredDate,
      invoiceNumber,
      supplierId: cleanSupplierId,
      supplierName: cleanSupplierName,
      duplicateInvoiceAcknowledged: Boolean(duplicateInvoiceAcknowledged),
      paymentMethodNote: cleanPaymentMethod,
      lineItems,
      expectedVersion
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  let reviewerEmails = [];
  let portfolioName = portfolioId || '';
  if (!isDraft) {
    try {
      const [reviewers, deptSnap] = await Promise.all([
        resolveSubmitReviewerRecipients(db, {
          portfolioId,
          excludeEmail: email,
          env
        }),
        portfolioId ? db.doc(`departments/${portfolioId}`).get() : Promise.resolve(null)
      ]);
      reviewerEmails = reviewers;
      if (
        deptSnap?.exists &&
        typeof deptSnap.data()?.name === 'string' &&
        deptSnap.data().name.trim()
      ) {
        portfolioName = deptSnap.data().name.trim();
      }
    } catch {
      reviewerEmails = [];
    }
  }

  return db.runTransaction(async (tx) => {
    if (idemRef) {
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data();
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key has already been used with a different payload.',
            'idempotency-payload-mismatch'
          );
        }
        return prev.response;
      }
    }

    const isUpdate = Boolean(claimId);
    const expenseId = isUpdate ? String(claimId).trim() : `exp_${randomBytes(8).toString('hex')}`;
    const expenseRef = db.doc(`${expensesCol}/${expenseId}`);

    let before = null;
    if (isUpdate) {
      const snap = await tx.get(expenseRef);
      if (!snap.exists) {
        throw httpError(404, 'Expense claim not found.', 'not-found');
      }
      before = snap.data();
      if (before.claimantUid !== actor.uid && normalizeEmail(before.claimantEmail) !== email) {
        throw httpError(403, 'Forbidden: other-claimant-record', 'other-claimant-record');
      }
      if (!EDITABLE_STATUSES.has(before.status)) {
        throw httpError(
          400,
          `Claims in status "${before.status}" cannot be edited.`,
          'claim-not-editable'
        );
      }
      const currentVersion = Number(before.version ?? 1);
      if (expectedVersion !== null && expectedVersion !== currentVersion) {
        throw httpError(
          409,
          'Claim changed since you loaded it. Refresh and retry.',
          'version-conflict'
        );
      }
    }

    const nextVersion = before ? Number(before.version ?? 1) + 1 : 1;
    const { validated, totalAmountCents, totalGstCents } = normalizeLineItems(lineItems, {
      expenseId,
      portfolioId,
      eventId,
      incurredDate,
      version: nextVersion,
      isDraft
    });

    const fy = computeAustralianFinancialYear(incurredDate);
    let claimNumber = before?.claimNumber || null;
    let pendingCounterWrite = null;
    if (!claimNumber) {
      const counterRef = db.doc(`${settingsCol}/claimCounter_${fy.label}`);
      const counterSnap = await tx.get(counterRef);
      const nextSeq = Number(counterSnap.exists ? (counterSnap.data()?.nextSeq ?? 0) : 0) + 1;
      pendingCounterWrite = { counterRef, nextSeq };
      claimNumber = formatClaimNumber(fy.label, nextSeq);
    }

    let resolvedSupplierId = cleanSupplierId;
    let resolvedSupplierName = cleanSupplierName;
    let linkedSupplierDoc = null;
    if (resolvedSupplierId) {
      if (resolvedSupplierId.includes('/')) {
        throw httpError(400, 'Invalid supplierId.', 'invalid-supplier-id');
      }
      const supSnap = await tx.get(db.doc(`${suppliersCol}/${resolvedSupplierId}`));
      if (!supSnap.exists) {
        throw httpError(404, 'Selected supplier was not found.', 'supplier-not-found');
      }
      linkedSupplierDoc = { id: supSnap.id, ...(supSnap.data() || {}) };
      const supplierChanged = !before || before.supplierId !== resolvedSupplierId;
      if (supplierChanged && linkedSupplierDoc.status !== 'active') {
        throw httpError(
          400,
          'Selected supplier is inactive or archived. Choose an active supplier.',
          'supplier-inactive'
        );
      }
      if (!resolvedSupplierName) {
        resolvedSupplierName = linkedSupplierDoc.name || '';
      } else {
        resolvedSupplierName = linkedSupplierDoc.name || resolvedSupplierName;
      }
    }

    let payeeVaultId = before?.payeeVaultId || null;
    let payeeVerified = Boolean(before?.constitutionalGate?.payeeVerified);
    if (settlementMode === 'personal_reimbursement') {
      const volPayeeId = volunteerPayeeId(email);
      const payeeSnap = await tx.get(db.doc(`${payeeCol}/${volPayeeId}`));
      if (payeeSnap.exists) {
        payeeVaultId = volPayeeId;
        payeeVerified = payeeSnap.data()?.verificationStatus === 'verified';
      } else {
        payeeVaultId = null;
        payeeVerified = false;
      }
    } else if (settlementMode === 'direct_supplier_invoice' && linkedSupplierDoc?.payeeVaultId) {
      const supPayeeSnap = await tx.get(db.doc(`${payeeCol}/${linkedSupplierDoc.payeeVaultId}`));
      if (supPayeeSnap.exists) {
        payeeVaultId = linkedSupplierDoc.payeeVaultId;
        payeeVerified = supPayeeSnap.data()?.verificationStatus === 'verified';
      } else {
        payeeVaultId = linkedSupplierDoc.payeeVaultId;
        payeeVerified = false;
      }
    } else {
      payeeVaultId = null;
      payeeVerified = false;
    }

    // Indexed duplicate supplier-invoice check on submit (non-blocking warning with mandatory acknowledgement).
    let duplicateMatchCount = 0;
    const normalizedInv = normalizeInvoiceNumber(invoiceNumber);
    if (!isDraft && resolvedSupplierId && normalizedInv) {
      const dupQuery = db
        .collection(expensesCol)
        .where('supplierId', '==', resolvedSupplierId)
        .where('invoiceNumberNormalized', '==', normalizedInv);
      const dupSnap = await tx.get(dupQuery);
      if (dupSnap && typeof dupSnap.forEach === 'function') {
        dupSnap.forEach((docSnap) => {
          if (docSnap.id === expenseId) return;
          const d = docSnap.data() || {};
          if (!NON_DUPLICATE_CLAIM_STATUSES.has(d.status)) {
            duplicateMatchCount += 1;
          }
        });
      }
      if (duplicateMatchCount > 0 && duplicateInvoiceAcknowledged !== true) {
        throw httpError(
          409,
          'Possible duplicate supplier invoice detected. Confirm this is not a duplicate payment before submitting.',
          'duplicate-invoice-acknowledgement-required'
        );
      }
    }

    const nextStatus = isDraft ? 'draft' : 'submitted';
    const retentionUntil = computeStatutoryRetentionUntil(incurredDate);

    // VS-5 submission evidence gate: submitted claims must have >= 1 active receipt/invoice/supporting
    // document OR a fresh, matching No-Receipt Certificate PDF. Drafts may have 0 attachments.
    let activeAttachmentCount = before?.attachmentCount ?? 0;
    if (!isDraft) {
      const attsSnap = await tx.get(
        db.collection(attachmentsCol).where('expenseId', '==', expenseId)
      );
      const activeAttachments = [];
      if (attsSnap && typeof attsSnap.forEach === 'function') {
        attsSnap.forEach((docSnap) => {
          const data = docSnap.data() || {};
          if ((data.status || 'active') === 'active') {
            activeAttachments.push(data);
          }
        });
      }
      activeAttachmentCount = activeAttachments.length;
      if (activeAttachments.length === 0) {
        throw httpError(
          400,
          'Attach at least one receipt/tax invoice or complete a No-Receipt Declaration before submitting.',
          'missing-evidence'
        );
      }

      const hasUploadedReceipt = activeAttachments.some(
        (att) =>
          att.kind === 'receipt' || att.kind === 'tax_invoice' || att.kind === 'supporting_document'
      );
      if (!hasUploadedReceipt) {
        const hasFreshCertificate = activeAttachments.some((att) => {
          if (att.kind !== 'no_receipt_certificate') return false;
          const decl = att.declaration || null;
          if (!decl) return true;
          return (
            decl.claimSettlementMode === settlementMode &&
            Number(decl.claimTotalAmountCents) === totalAmountCents
          );
        });
        if (!hasFreshCertificate) {
          throw httpError(
            400,
            'Your No-Receipt Certificate no longer matches the claim settlement mode or total amount. Regenerate the Certificate of Expense before submitting.',
            'stale-no-receipt-certificate'
          );
        }
      }
    }

    const amountOrModeChanged =
      Boolean(before) &&
      (Number(before.totalAmountCents) !== totalAmountCents ||
        before.settlementMode !== settlementMode);
    const prevSummary = serializeApprovalSummary(before?.approvalSummary);
    const nextApprovalSummary =
      before?.status === 'returned_for_correction'
        ? {
            ...prevSummary,
            endorsedByUid: null,
            endorsedByEmail: null,
            endorsedAt: null,
            endorsementNote: '',
            approvers: [],
            ...(amountOrModeChanged
              ? {
                  coAuthorisedByUid: null,
                  coAuthorisedByEmail: null,
                  coAuthorisedRole: null,
                  coAuthorisedAt: null,
                  paymentAuthorisedByUid: null,
                  paymentAuthorisedByEmail: null,
                  paymentAuthorisedRole: null,
                  paymentAuthorisedAt: null
                }
              : {})
          }
        : prevSummary;

    const validatedExpense = validateExpenseRecord(
      {
        schemaVersion: SCHEMA_VERSION,
        id: expenseId,
        claimNumber,
        claimantUid: before?.claimantUid || actor.uid,
        claimantEmail: before?.claimantEmail || email,
        portfolioId,
        eventId: eventId || null,
        supplierId: resolvedSupplierId,
        invoiceNumber: invoiceNumber || null,
        payeeVaultId,
        purchaseRequestId: before?.purchaseRequestId || null,
        settlementMode,
        status: nextStatus,
        currency: CURRENCY,
        totalAmountCents,
        totalGstCents,
        paidAmountCents: before?.paidAmountCents ?? 0,
        reconciledAmountCents: before?.reconciledAmountCents ?? 0,
        attachmentCount: activeAttachmentCount,
        description,
        incurredDate,
        financialYear: fy.label,
        retentionUntil,
        constitutionalGate: {
          payeeVerified,
          expenditureAuthorised: amountOrModeChanged
            ? false
            : Boolean(before?.constitutionalGate?.expenditureAuthorised),
          paymentAuthorised: amountOrModeChanged
            ? false
            : Boolean(before?.constitutionalGate?.paymentAuthorised),
          ecMinutesRef: amountOrModeChanged
            ? null
            : before?.constitutionalGate?.ecMinutesRef || null
        },
        voidReason: null,
        version: nextVersion
      },
      { lineItems: validated }
    );

    const serverNow = FieldValue.serverTimestamp();
    const record = {
      ...validatedExpense,
      claimantDisplayName: cleanDisplayName || before?.claimantDisplayName || '',
      supplierName: resolvedSupplierName,
      purchaseRequestEstimatedCents:
        before?.purchaseRequestEstimatedCents != null
          ? Number(before.purchaseRequestEstimatedCents)
          : null,
      purchaseRequestDescription: before?.purchaseRequestDescription || null,
      duplicateInvoiceAcknowledged:
        duplicateMatchCount > 0 && duplicateInvoiceAcknowledged === true,
      duplicateInvoiceWarningCount: duplicateMatchCount,
      paymentMethodNote: cleanPaymentMethod,
      returnReason: nextStatus === 'submitted' ? '' : before?.returnReason || '',
      rejectionReason: before?.rejectionReason || '',
      withdrawnReason: before?.withdrawnReason || '',
      approvalSummary: nextApprovalSummary,
      submittedAt: !isDraft ? serverNow : before?.submittedAt || null,
      withdrawnAt: before?.withdrawnAt || null,
      createdAt: before?.createdAt || serverNow,
      updatedAt: serverNow
    };

    if (pendingCounterWrite) {
      tx.set(pendingCounterWrite.counterRef, {
        financialYear: fy.label,
        nextSeq: pendingCounterWrite.nextSeq,
        updatedAt: serverNow
      });
    }
    tx.set(expenseRef, record);

    // Replace line items cleanly; remove any trailing slots if draft shrunk.
    const previousLineCount = Number(before?.lineItemCount ?? 0);
    for (const item of validated) {
      tx.set(db.doc(`${lineItemsCol}/${item.id}`), {
        ...item,
        updatedAt: serverNow
      });
    }
    for (let i = validated.length; i < previousLineCount; i += 1) {
      const oldId = `${expenseId}_li_${String(i + 1).padStart(2, '0')}`;
      if (typeof tx.delete === 'function') {
        tx.delete(db.doc(`${lineItemsCol}/${oldId}`));
      }
    }

    const action = !before
      ? isDraft
        ? 'claim.draft_created'
        : 'claim.submitted'
      : before.status === 'returned_for_correction' && !isDraft
        ? 'claim.resubmitted'
        : isDraft
          ? 'claim.draft_updated'
          : 'claim.submitted';

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: expenseId,
        entityVersion: nextVersion,
        action,
        actor,
        idempotencyKey: cleanIdemKey,
        note: `${claimNumber} (${settlementMode})`,
        before: before
          ? {
              status: before.status,
              totalAmountCents: before.totalAmountCents,
              totalGstCents: before.totalGstCents,
              lineItemCount: before.lineItemCount,
              version: before.version
            }
          : null,
        after: {
          status: record.status,
          settlementMode: record.settlementMode,
          portfolioId: record.portfolioId,
          totalAmountCents: record.totalAmountCents,
          totalGstCents: record.totalGstCents,
          lineItemCount: record.lineItemCount,
          version: nextVersion
        },
        timestamp: serverNow
      },
      env
    );

    const queuedNotifications = [];
    if (!isDraft) {
      const template =
        action === 'claim.resubmitted'
          ? NOTIFICATION_TEMPLATES.CLAIM_RESUBMITTED
          : NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED;
      queuedNotifications.push(
        enqueueClaimNotificationInTx(tx, db, {
          template,
          claim: record,
          recipientEmail: record.claimantEmail,
          audience: 'claimant',
          portfolioName,
          env
        })
      );
      for (const reviewerEmail of reviewerEmails) {
        queuedNotifications.push(
          enqueueClaimNotificationInTx(tx, db, {
            template,
            claim: record,
            recipientEmail: reviewerEmail,
            audience: 'reviewer',
            portfolioName,
            env
          })
        );
      }
    }

    const response = {
      claim: serializeClaim(record),
      lineItems: validated,
      notificationsQueued: queuedNotifications.length
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: `expenses:claim.${cleanMode}`,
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

async function withdrawClaim(
  db,
  { actor, claimId, reason = '', expectedVersion = null, idempotencyKey = null, env = process.env }
) {
  const cleanId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid claimId is required.', 'invalid-claim-id');
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
  const expensesCol = expensesCollection('expenses', env);
  const ref = db.doc(`${expensesCol}/${cleanId}`);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw httpError(404, 'Expense claim not found.', 'not-found');
    }
    const before = snap.data();

    assertCapability(actor, CAPABILITIES.CLAIMS_WITHDRAW_OWN, { claim: before });

    if (!WITHDRAWABLE_STATUSES.has(before.status)) {
      throw httpError(
        400,
        `Claims in status "${before.status}" cannot be withdrawn.`,
        'claim-not-withdrawable'
      );
    }

    const currentVersion = Number(before.version ?? 1);
    if (expectedVersion !== null && expectedVersion !== currentVersion) {
      throw httpError(
        409,
        'Claim changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    const nextVersion = currentVersion + 1;
    const serverNow = FieldValue.serverTimestamp();
    const validated = validateExpenseRecord({
      ...before,
      status: 'withdrawn',
      version: nextVersion
    });

    const record = {
      ...before,
      ...validated,
      withdrawnReason: cleanReason || 'Withdrawn by claimant',
      withdrawnAt: serverNow,
      updatedAt: serverNow
    };

    tx.set(ref, record);
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: cleanId,
        entityVersion: nextVersion,
        action: 'claim.withdrawn',
        actor,
        idempotencyKey: idempotencyKey || null,
        note: cleanReason || 'Withdrawn by claimant',
        before: { status: before.status, version: currentVersion },
        after: { status: 'withdrawn', version: nextVersion },
        timestamp: serverNow
      },
      env
    );

    return serializeClaim(record);
  });
}

async function listClaims(
  db,
  principal,
  { scope = 'scoped', portfolioId = null, status = null, limit = 50, env = process.env } = {}
) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);

  if (scope === 'mine') {
    assertCapability(principal, CAPABILITIES.CLAIMS_READ_OWN);
    const colRef = db.collection(expensesCollection('expenses', env));
    let q = colRef.where('claimantUid', '==', principal.uid);
    if (status) q = q.where('status', '==', status);
    const snap = await q.orderBy('createdAt', 'desc').limit(safeLimit).get();
    const rows = [];
    snap.forEach((docSnap) => rows.push(serializeClaim({ id: docSnap.id, ...docSnap.data() })));
    return portfolioId ? rows.filter((r) => r.portfolioId === portfolioId) : rows;
  }

  const raw = await listScopedExpenses(db, principal, {
    portfolioId: portfolioId || null,
    status: status || null,
    limit: safeLimit,
    env
  });
  return raw.map((r) => serializeClaim(r));
}

async function getClaimDetail(db, principal, claimId, { env = process.env } = {}) {
  const cleanId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid claimId is required.', 'invalid-claim-id');
  }
  const expense = await getScopedExpense(db, principal, cleanId, { env });

  const lineItemsCol = expensesCollection('lineItems', env);
  const attachmentsCol = expensesCollection('attachments', env);
  const auditCol = expensesCollection('financeAudit', env);
  const outboxCol = expensesCollection('outbox', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const actionsCol = expensesCollection('approvalActions', env);
  const allocationsCol = expensesCollection('paymentAllocations', env);

  const payeeLookupId =
    expense.payeeVaultId ||
    (expense.settlementMode === 'personal_reimbursement' && expense.claimantEmail
      ? volunteerPayeeId(expense.claimantEmail)
      : null);

  const [
    linesSnap,
    attachmentsSnap,
    auditSnap,
    outboxSnap,
    activePolicy,
    payeeSnap,
    actionsSnap,
    allocationsSnap
  ] = await Promise.all([
    db.collection(lineItemsCol).where('expenseId', '==', cleanId).orderBy('lineIndex', 'asc').get(),
    db
      .collection(attachmentsCol)
      .where('expenseId', '==', cleanId)
      .orderBy('createdAt', 'asc')
      .get(),
    db
      .collection(auditCol)
      .where('entityType', '==', 'expenses')
      .where('entityId', '==', cleanId)
      .orderBy('timestamp', 'desc')
      .limit(30)
      .get(),
    db.collection(outboxCol).where('entityId', '==', cleanId).get(),
    loadActiveApprovalPolicy(db, { env, autoSeed: false }).catch(() => null),
    payeeLookupId
      ? db
          .doc(`${payeeCol}/${payeeLookupId}`)
          .get()
          .catch(() => null)
      : null,
    db
      .collection(actionsCol)
      .where('expenseId', '==', cleanId)
      .orderBy('createdAt', 'asc')
      .get()
      .catch(() => null),
    db
      .collection(allocationsCol)
      .where('expenseId', '==', cleanId)
      .get()
      .catch(() => null)
  ]);

  const lineItems = [];
  linesSnap.forEach((docSnap) => lineItems.push({ id: docSnap.id, ...docSnap.data() }));

  const attachments = [];
  attachmentsSnap.forEach((docSnap) => {
    const a = docSnap.data() || {};
    attachments.push({
      id: docSnap.id,
      expenseId: a.expenseId || cleanId,
      lineItemId: a.lineItemId || null,
      kind: a.kind || 'receipt',
      status: a.status || 'active',
      r2BucketEnv: a.r2BucketEnv || 'uat',
      originalFileName: a.originalFileName || '',
      mimeType: a.mimeType || 'application/octet-stream',
      sizeBytes: Number(a.sizeBytes ?? 0),
      sha256: a.sha256 || '',
      hasPreview: Boolean(a.previewR2Key),
      uploadedByUid: a.uploadedByUid || '',
      uploadedByEmail: a.uploadedByEmail || '',
      financialYear: a.financialYear || '',
      retentionUntil: a.retentionUntil || '',
      supersededReason: a.supersededReason || '',
      version: Number(a.version ?? 1),
      createdAt: serializeTimestamp(a.createdAt),
      updatedAt: serializeTimestamp(a.updatedAt)
    });
  });

  const timeline = [];
  auditSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    timeline.push({
      id: docSnap.id,
      action: d.action || '',
      actorEmail: d.actorEmail || '',
      entityVersion: d.entityVersion ?? null,
      note: d.note || '',
      afterStatus: d.after?.status || null,
      timestamp: serializeTimestamp(d.timestamp)
    });
  });

  const notifications = [];
  outboxSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (d.entityType && d.entityType !== 'expenses') return;
    notifications.push(serializeOutboxNotification({ id: docSnap.id, ...d }));
  });
  notifications.sort((a, b) =>
    String(b.createdAt || b.nextAttempt || '').localeCompare(
      String(a.createdAt || a.nextAttempt || '')
    )
  );

  const payeeStatus = payeeSnap?.exists ? payeeSnap.data()?.verificationStatus || null : null;
  const serializedClaim = serializeClaim(expense);
  const policyGate = evaluateClaimPolicyGate(
    {
      totalAmountCents: serializedClaim.totalAmountCents,
      settlementMode: serializedClaim.settlementMode,
      constitutionalGate: serializedClaim.constitutionalGate,
      payeeStatus
    },
    activePolicy || undefined
  );

  const approvalActions = [];
  if (actionsSnap && typeof actionsSnap.forEach === 'function') {
    actionsSnap.forEach((docSnap) => {
      approvalActions.push(serializeApprovalAction({ id: docSnap.id, ...docSnap.data() }));
    });
  }

  const paymentAllocations = [];
  if (allocationsSnap && typeof allocationsSnap.forEach === 'function') {
    allocationsSnap.forEach((docSnap) => {
      const a = docSnap.data() || {};
      paymentAllocations.push({
        id: docSnap.id,
        paymentId: a.paymentId || '',
        paymentNumber: a.paymentNumber || '',
        paymentReference: a.paymentReference || '',
        paymentDate: a.paymentDate || '',
        status: a.status || 'active',
        amountCents: Number(a.amountCents ?? 0),
        reversalReason: a.reversalReason || null,
        createdAt: serializeTimestamp(a.createdAt),
        reversedAt: serializeTimestamp(a.reversedAt)
      });
    });
    paymentAllocations.sort((a, b) =>
      String(b.createdAt || b.paymentDate || '').localeCompare(
        String(a.createdAt || a.paymentDate || '')
      )
    );
  }

  let duplicateInvoices = [];
  if (serializedClaim.supplierId && serializedClaim.invoiceNumber) {
    try {
      const includeReviewerDetails =
        canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
        canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed;
      duplicateInvoices = await findDuplicateSupplierInvoices(db, {
        supplierId: serializedClaim.supplierId,
        invoiceNumber: serializedClaim.invoiceNumber,
        excludeClaimId: serializedClaim.id,
        includeReviewerDetails,
        env
      });
    } catch {
      duplicateInvoices = [];
    }
  }

  return {
    claim: serializedClaim,
    lineItems,
    attachments,
    timeline,
    notifications,
    approvalActions,
    paymentAllocations,
    duplicateInvoices,
    policyGate,
    actorPermissions: computeActorClaimPermissions(principal, serializedClaim, policyGate)
  };
}

async function getOverviewSummary(db, principal, { env = process.env } = {}) {
  const claims = await listClaims(db, principal, { scope: 'scoped', limit: 200, env });
  const summary = {
    totalClaims: claims.length,
    draftCount: 0,
    submittedCount: 0,
    returnedCount: 0,
    approvedCount: 0,
    awaitingGateCount: 0,
    payableCount: 0,
    paymentInitiatedCount: 0,
    partiallyPaidCount: 0,
    paidCount: 0,
    initiatedClaimCount: 0,
    disbursedClaimCount: 0,
    rejectedCount: 0,
    withdrawnCount: 0,
    totalClaimedCents: 0,
    totalPaidCents: 0,
    totalDisbursedCents: 0,
    totalInitiatedCents: 0,
    submittedAmountCents: 0,
    bySettlementMode: {
      personal_reimbursement: 0,
      direct_supplier_invoice: 0,
      already_paid_acquittal: 0
    },
    pendingPayeeVerifications: null,
    ownPayeeStatus: null,
    recentClaims: claims.slice(0, 8),
    recentActivity: [],
    notificationSummary: {
      total: 0,
      queued: 0,
      sent: 0,
      actionRequired: 0,
      suppressed: 0
    }
  };

  for (const c of claims) {
    if (c.status === 'draft') summary.draftCount += 1;
    else if (
      c.status === 'submitted' ||
      c.status === 'under_portfolio_review' ||
      c.status === 'pending_approval'
    ) {
      summary.submittedCount += 1;
      summary.submittedAmountCents += c.totalAmountCents;
    } else if (c.status === 'returned_for_correction') {
      summary.returnedCount += 1;
    } else if (c.status === 'rejected') {
      summary.rejectedCount += 1;
    } else if (
      c.status === 'approved' ||
      c.status === 'payable' ||
      c.status === 'payment_initiated' ||
      c.status === 'partially_paid' ||
      c.status === 'paid' ||
      c.status === 'reconciled'
    ) {
      summary.approvedCount += 1;
      if (c.status === 'approved') summary.awaitingGateCount += 1;
      if (c.status === 'payable' || c.status === 'partially_paid') summary.payableCount += 1;
      if (c.status === 'payment_initiated') summary.paymentInitiatedCount += 1;
      if (c.status === 'partially_paid') summary.partiallyPaidCount += 1;
      if (c.status === 'paid' || c.status === 'reconciled') summary.paidCount += 1;
    } else if (c.status === 'withdrawn') {
      summary.withdrawnCount += 1;
    }

    if (c.status !== 'withdrawn' && c.status !== 'voided' && c.status !== 'rejected') {
      summary.totalClaimedCents += c.totalAmountCents;
    }
    if (Object.hasOwn(summary.bySettlementMode, c.settlementMode)) {
      summary.bySettlementMode[c.settlementMode] += 1;
    }
  }

  // Separate initiated vs. disbursed amounts accurately using active paymentAllocations + payment status
  // (with claim-status fallback when legacy/minimal fixtures have paidAmountCents without allocation docs).
  const initiatedClaimIds = new Set();
  const disbursedClaimIds = new Set();
  for (const c of claims) {
    if (c.status === 'payment_initiated') initiatedClaimIds.add(c.id);
    if (c.status === 'paid' || c.status === 'reconciled') disbursedClaimIds.add(c.id);
  }
  const activeClaimsWithPaid = claims.filter(
    (c) =>
      c.status !== 'withdrawn' &&
      c.status !== 'voided' &&
      c.status !== 'rejected' &&
      Number(c.paidAmountCents ?? 0) > 0
  );
  const applyClaimStatusFallback = (claim) => {
    const fallbackAmt = Number(claim.paidAmountCents ?? 0);
    if (claim.status === 'payment_initiated') {
      summary.totalInitiatedCents += fallbackAmt;
      initiatedClaimIds.add(claim.id);
    } else if (
      claim.status === 'paid' ||
      claim.status === 'reconciled' ||
      claim.status === 'partially_paid'
    ) {
      summary.totalDisbursedCents += fallbackAmt;
      disbursedClaimIds.add(claim.id);
    }
  };
  if (activeClaimsWithPaid.length > 0) {
    const allocationsCol = expensesCollection('paymentAllocations', env);
    const paymentsCol = expensesCollection('payments', env);
    const allocsByClaimId = new Map();
    const paymentIds = new Set();

    try {
      const claimIds = activeClaimsWithPaid.map((c) => c.id);
      const chunks = [];
      for (let i = 0; i < claimIds.length; i += 30) {
        chunks.push(claimIds.slice(i, i + 30));
      }
      const allocSnaps = await Promise.all(
        chunks.map((chunk) =>
          db
            .collection(allocationsCol)
            .where('expenseId', 'in', chunk)
            .where('status', '==', 'active')
            .get()
        )
      );
      for (const snap of allocSnaps) {
        snap.forEach((docSnap) => {
          const ad = docSnap.data() || {};
          if (!ad.expenseId || ad.status !== 'active') return;
          if (!allocsByClaimId.has(ad.expenseId)) allocsByClaimId.set(ad.expenseId, []);
          allocsByClaimId.get(ad.expenseId).push(ad);
          if (ad.paymentId) paymentIds.add(ad.paymentId);
        });
      }

      const paymentStatusById = new Map();
      const paymentIdList = [...paymentIds];
      if (paymentIdList.length > 0) {
        const paymentSnaps = await Promise.all(
          paymentIdList.map((pid) => db.doc(`${paymentsCol}/${pid}`).get())
        );
        for (let i = 0; i < paymentIdList.length; i += 1) {
          if (paymentSnaps[i].exists) {
            paymentStatusById.set(paymentIdList[i], paymentSnaps[i].data()?.status || '');
          }
        }
      }

      for (const c of activeClaimsWithPaid) {
        const claimAllocs = allocsByClaimId.get(c.id) || [];
        if (claimAllocs.length > 0) {
          for (const ad of claimAllocs) {
            const pStatus = paymentStatusById.get(ad.paymentId) || '';
            const amt = Number(ad.amountCents ?? 0);
            if (pStatus === 'initiated') {
              summary.totalInitiatedCents += amt;
              if (amt > 0) initiatedClaimIds.add(c.id);
            } else if (pStatus === 'allocated' || pStatus === 'reconciled') {
              summary.totalDisbursedCents += amt;
              if (amt > 0) disbursedClaimIds.add(c.id);
            }
          }
        } else {
          applyClaimStatusFallback(c);
        }
      }
    } catch (err) {
      console.error(
        '[expensesClaims] Failed to load paymentAllocations for Overview KPI split:',
        err?.message || err
      );
      // Fallback to claim-status split if allocation query is unavailable.
      for (const c of activeClaimsWithPaid) {
        applyClaimStatusFallback(c);
      }
    }
  }
  summary.totalPaidCents = summary.totalDisbursedCents;
  summary.initiatedClaimCount = initiatedClaimIds.size;
  summary.disbursedClaimCount = disbursedClaimIds.size;

  if (
    canPerform(principal, CAPABILITIES.PAYEES_VERIFY).allowed ||
    canPerform(principal, CAPABILITIES.AUDIT_READ).allowed
  ) {
    const vaultSnap = await db.collection(expensesCollection('payeeVault', env)).get();
    let pending = 0;
    vaultSnap.forEach((docSnap) => {
      if (docSnap.data()?.verificationStatus === 'pending_verification') pending += 1;
    });
    summary.pendingPayeeVerifications = pending;
  }

  if (canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed) {
    const ownPayeeSnap = await db
      .doc(`${expensesCollection('payeeVault', env)}/${volunteerPayeeId(principal.email)}`)
      .get();
    summary.ownPayeeStatus = ownPayeeSnap.exists
      ? ownPayeeSnap.data()?.verificationStatus || 'pending_verification'
      : 'missing';
  }

  const canReadAllActivity =
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
    canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
  const visibleClaimIds = new Set(claims.map((c) => c.id));
  const claimNumberById = new Map(claims.map((c) => [c.id, c.claimNumber]));

  try {
    const auditCol = expensesCollection('financeAudit', env);
    const outboxCol = expensesCollection('outbox', env);
    const [auditSnap, outboxSnap] = await Promise.all([
      db
        .collection(auditCol)
        .orderBy('timestamp', 'desc')
        .limit(canReadAllActivity ? 15 : 50)
        .get(),
      db.collection(outboxCol).limit(200).get()
    ]);

    const activity = [];
    auditSnap.forEach((docSnap) => {
      const d = docSnap.data() || {};
      if (!canReadAllActivity) {
        if (d.entityType !== 'expenses' || !visibleClaimIds.has(d.entityId)) return;
      }
      if (activity.length >= 12) return;
      activity.push({
        id: docSnap.id,
        entityType: d.entityType || '',
        entityId: d.entityId || '',
        claimNumber: claimNumberById.get(d.entityId) || null,
        action: d.action || '',
        actorEmail: d.actorEmail || '',
        note: d.note || '',
        afterStatus: d.after?.status || null,
        timestamp: serializeTimestamp(d.timestamp)
      });
    });
    summary.recentActivity = activity;

    outboxSnap.forEach((docSnap) => {
      const d = docSnap.data() || {};
      if (!canReadAllActivity && !visibleClaimIds.has(d.entityId)) return;
      const serialized = serializeOutboxNotification({ id: docSnap.id, ...d });
      summary.notificationSummary.total += 1;
      if (serialized.deliveryStatus === 'sent') summary.notificationSummary.sent += 1;
      else if (serialized.deliveryStatus === 'action_required')
        summary.notificationSummary.actionRequired += 1;
      else if (serialized.deliveryStatus === 'suppressed')
        summary.notificationSummary.suppressed += 1;
      else summary.notificationSummary.queued += 1;
    });
  } catch {
    // Non-fatal: keep KPI summary available if activity/outbox index is empty.
  }

  summary.bankRegisterSummary = await getBankRegisterSummaryForOverview(db, principal, { env });
  try {
    summary.reconciliationHealth = await evaluateReconciliationHealth(db, { principal, env });
  } catch {
    summary.reconciliationHealth = null;
  }
  try {
    const { computeOverviewBudgetSummary } = require('./expensesBudgets');
    summary.budgetSummary = await computeOverviewBudgetSummary(db, principal, { env });
  } catch {
    summary.budgetSummary = null;
  }
  try {
    const { listPurchaseRequests, REVIEWABLE_PR_STATUSES } = require('./expensesPurchaseRequests');
    const prs = await listPurchaseRequests(db, principal, { scope: 'scoped', limit: 200, env });
    summary.pendingPurchaseRequestsCount = prs.filter((p) =>
      REVIEWABLE_PR_STATUSES.has(p.status)
    ).length;
    summary.approvedPurchaseRequestsCount = prs.filter((p) => p.status === 'approved').length;
  } catch {
    summary.pendingPurchaseRequestsCount = 0;
    summary.approvedPurchaseRequestsCount = 0;
  }

  return summary;
}

const ALWAYS_PUBLIC_CALENDAR_DEPARTMENT = 'mwa programs';
const EVENT_PICKER_LOOKBACK_DAYS = 365;
const EVENT_PICKER_HORIZON_DAYS = 90;
const EVENT_PICKER_SCAN_LIMIT = 500;
const EVENT_PICKER_MAX_RESULTS = 200;

function isAlwaysPublicCalendarDepartment(departmentName) {
  return (
    String(departmentName || '')
      .trim()
      .toLowerCase() === ALWAYS_PUBLIC_CALENDAR_DEPARTMENT
  );
}

function formatSydneyDateOnly(rawValue) {
  if (!rawValue) return '';
  try {
    const { year, month, day } = extractSydneyCalendarDate(rawValue);
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

async function loadCalendarEvents(db, { now = new Date() } = {}) {
  try {
    const col = db.collection('events');
    const cutoffDateObj = new Date(
      now.getTime() - EVENT_PICKER_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
    );
    const horizonDateObj = new Date(
      now.getTime() + EVENT_PICKER_HORIZON_DAYS * 24 * 60 * 60 * 1000
    );
    // Pad ISO bounds by ±1 day to cover UTC vs Australia/Sydney (+10/+11) timezone boundaries.
    const queryLowerIso = new Date(cutoffDateObj.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const queryUpperIso = new Date(horizonDateObj.getTime() + 24 * 60 * 60 * 1000).toISOString();
    const cutoffIsoDate = formatSydneyDateOnly(cutoffDateObj);
    const horizonIsoDate = formatSydneyDateOnly(horizonDateObj);

    let snap;
    if (typeof col.where === 'function' && typeof col.orderBy === 'function') {
      try {
        // Uses Firestore's automatic single-field `startAt` descending index (no composite index
        // required). Bounding `startAt` to `[queryLowerIso, queryUpperIso]` prevents far-future
        // recurring series from crowding out recent/past events, and ordering descending ensures
        // today's and recent events are never truncated first; `status === 'confirmed'` is
        // enforced in memory below alongside public visibility rules.
        snap = await col
          .where('startAt', '>=', queryLowerIso)
          .where('startAt', '<=', queryUpperIso)
          .orderBy('startAt', 'desc')
          .limit(EVENT_PICKER_SCAN_LIMIT)
          .get();
      } catch (queryErr) {
        console.error(
          '[expensesClaims] Bounded calendar events query failed, falling back to scan:',
          queryErr?.message || queryErr
        );
        snap = await col.limit(EVENT_PICKER_SCAN_LIMIT).get();
      }
    } else {
      snap = await col.limit(EVENT_PICKER_SCAN_LIMIT).get();
    }

    const items = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data() || {};
      // Mirror Centralised Calendar's publicProjection.js rules strictly:
      // only confirmed events that are explicitly public or belong to MWA Programs.
      const isPublicConfirmed =
        d.status === 'confirmed' &&
        (d.visibility === 'public' || isAlwaysPublicCalendarDepartment(d.departmentName));
      if (!isPublicConfirmed) {
        return;
      }

      const startDate =
        formatSydneyDateOnly(d.startAt) ||
        formatSydneyDateOnly(d.startDate) ||
        formatSydneyDateOnly(d.date);
      if (!startDate) {
        return;
      }
      if (cutoffIsoDate && startDate < cutoffIsoDate) {
        return;
      }
      if (horizonIsoDate && startDate > horizonIsoDate) {
        return;
      }

      const title =
        typeof d.title === 'string' && d.title.trim()
          ? d.title.trim()
          : typeof d.name === 'string' && d.name.trim()
            ? d.name.trim()
            : docSnap.id;
      items.push({
        id: docSnap.id,
        title,
        startDate,
        departmentId: typeof d.departmentId === 'string' ? d.departmentId : ''
      });
    });

    items.sort(
      (a, b) =>
        (b.startDate || '').localeCompare(a.startDate || '') || a.title.localeCompare(b.title)
    );
    return items.slice(0, EVENT_PICKER_MAX_RESULTS);
  } catch (err) {
    console.error('[expensesClaims] loadCalendarEvents failed:', err?.message || err);
    return [];
  }
}

const EVENT_SUMMARY_PENDING_STATUSES = new Set([
  'submitted',
  'returned_for_correction',
  'under_portfolio_review',
  'pending_approval'
]);
const EVENT_SUMMARY_APPROVED_STATUSES = new Set([
  'approved',
  'payable',
  'payment_initiated',
  'partially_paid'
]);
const EVENT_SUMMARY_PAID_STATUSES = new Set(['paid', 'reconciled']);

// Read-only Calendar Event Expenses Rollup (#192 / VS-19).
// Returns integer-cents operational totals, counts, and active Event budget utilisation ONLY
// (zero claimant PII, supplier details, or bank info). Scoped to the caller's Expenses RBAC.
async function getEventExpensesSummary(db, actor, eventId, { env = process.env } = {}) {
  if (!actor || !actor.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const cleanEventId = typeof eventId === 'string' ? eventId.trim() : '';
  if (!cleanEventId || !/^[a-zA-Z0-9._:-]+$/.test(cleanEventId)) {
    throw httpError(400, 'Invalid eventId.', 'invalid-event-id');
  }

  const canReadAll = canPerform(actor, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  const canReadPortfolio = canPerform(actor, CAPABILITIES.CLAIMS_READ_PORTFOLIO).allowed;
  const canReadOwn = canPerform(actor, CAPABILITIES.CLAIMS_READ_OWN).allowed;

  if (!canReadAll && !canReadPortfolio && !canReadOwn) {
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }

  const scope = canReadAll ? 'all' : canReadPortfolio ? 'portfolio' : 'own';
  const allowedPortfolios = new Set(Array.isArray(actor.portfolioIds) ? actor.portfolioIds : []);
  const actorEmail = normalizeEmail(actor.email);

  const [claimsSnap, prsSnap, budgetsSnap] = await Promise.all([
    db.collection(expensesCollection('expenses', env)).where('eventId', '==', cleanEventId).get(),
    db
      .collection(expensesCollection('purchaseRequests', env))
      .where('eventId', '==', cleanEventId)
      .get(),
    db.collection(expensesCollection('budgets', env)).where('eventId', '==', cleanEventId).get()
  ]);

  const inScope = (rec) => {
    if (!rec) return false;
    if (scope === 'all') return true;
    if (scope === 'portfolio') {
      return Boolean(rec.portfolioId && allowedPortfolios.has(rec.portfolioId));
    }
    return (
      (actor.uid && rec.claimantUid === actor.uid) ||
      (actorEmail && normalizeEmail(rec.claimantEmail) === actorEmail)
    );
  };

  let pendingClaimCount = 0;
  let pendingClaimCents = 0;
  let committedPrCount = 0;
  let committedPrCents = 0;
  let approvedClaimCount = 0;
  let approvedCents = 0;
  let paidClaimCount = 0;
  let paidCents = 0;
  let reconciledClaimCount = 0;
  let reconciledCents = 0;

  claimsSnap.forEach((docSnap) => {
    const claim = docSnap.data() || {};
    if (!inScope(claim)) return;
    const amt = Math.max(0, Number(claim.totalAmountCents || 0));
    if (EVENT_SUMMARY_PENDING_STATUSES.has(claim.status)) {
      pendingClaimCount += 1;
      pendingClaimCents += amt;
    } else if (EVENT_SUMMARY_APPROVED_STATUSES.has(claim.status)) {
      approvedClaimCount += 1;
      approvedCents += amt;
    } else if (EVENT_SUMMARY_PAID_STATUSES.has(claim.status)) {
      paidClaimCount += 1;
      paidCents += amt;
      if (claim.status === 'reconciled') {
        reconciledClaimCount += 1;
        reconciledCents += Math.max(0, Number(claim.reconciledAmountCents || amt));
      }
    }
  });

  prsSnap.forEach((docSnap) => {
    const pr = docSnap.data() || {};
    if (pr.status !== 'approved' || pr.convertedExpenseId) return;
    if (scope === 'all') {
      // included
    } else if (scope === 'portfolio') {
      if (!pr.portfolioId || !allowedPortfolios.has(pr.portfolioId)) return;
    } else {
      const sameUser =
        (actor.uid && pr.requesterUid === actor.uid) ||
        (actorEmail && normalizeEmail(pr.requesterEmail) === actorEmail);
      if (!sameUser) return;
    }
    committedPrCount += 1;
    committedPrCents += Math.max(0, Number(pr.estimatedAmountCents || 0));
  });

  const committedCents = pendingClaimCents + committedPrCents;
  const totalClaimCount = pendingClaimCount + approvedClaimCount + paidClaimCount;
  const totalUtilisedCents = committedCents + approvedCents + paidCents;

  let activeBudget = null;
  if (scope === 'all' || scope === 'portfolio') {
    const candidates = [];
    budgetsSnap.forEach((docSnap) => {
      const b = { id: docSnap.id, ...docSnap.data() };
      if (b.scope !== 'event' || b.status !== 'active') return;
      if (scope === 'portfolio' && (!b.portfolioId || !allowedPortfolios.has(b.portfolioId))) {
        return;
      }
      candidates.push(b);
    });
    candidates.sort((a, b) =>
      String(b.financialYear || '').localeCompare(String(a.financialYear || ''))
    );
    if (candidates.length > 0) {
      const b = candidates[0];
      const allocatedAmountCents = Math.max(0, Number(b.allocatedAmountCents || 0));
      const remainingCents = allocatedAmountCents - totalUtilisedCents;
      const utilisationPct =
        allocatedAmountCents > 0
          ? Math.round((totalUtilisedCents / allocatedAmountCents) * 1000) / 10
          : totalUtilisedCents > 0
            ? 100
            : 0;
      const alertLevel =
        totalUtilisedCents > allocatedAmountCents && totalUtilisedCents > 0
          ? 'over'
          : utilisationPct >= 80
            ? 'warning'
            : 'healthy';
      activeBudget = {
        id: b.id,
        financialYear: b.financialYear || '',
        allocatedAmountCents,
        totalUtilisedCents,
        remainingCents,
        utilisationPct,
        alertLevel
      };
    }
  }

  return {
    eventId: cleanEventId,
    scope,
    counts: {
      totalClaims: totalClaimCount,
      pendingClaims: pendingClaimCount,
      committedPurchaseRequests: committedPrCount,
      approvedClaims: approvedClaimCount,
      paidClaims: paidClaimCount,
      reconciledClaims: reconciledClaimCount
    },
    totals: {
      pendingClaimCents,
      committedPrCents,
      committedCents,
      approvedCents,
      paidCents,
      reconciledCents,
      totalUtilisedCents
    },
    activeBudget,
    capabilities: {
      canViewReports: canPerform(actor, CAPABILITIES.REPORTS_READ_FILTERED).allowed,
      canSubmit: canPerform(actor, CAPABILITIES.CLAIMS_SUBMIT).allowed
    }
  };
}

module.exports = {
  EXPENSE_CATEGORIES,
  computeGst10Cents,
  formatClaimNumber,
  serializeClaim,
  saveClaim,
  withdrawClaim,
  listClaims,
  getClaimDetail,
  getOverviewSummary,
  loadCalendarEvents,
  getEventExpensesSummary
};
