// Canonical Firestore domain schema, status enums, 7-year ACNC/NSW statutory
// retention rules, and integer-cents record validators for Expenses Management (#68).

const { normalizeEmail, isValidEmail } = require('./adminAccess');
const {
  CURRENCY,
  assertCurrency,
  assertAudCents,
  assertBalancedCents
} = require('./expensesMoney');

const SCHEMA_VERSION = 1;
const STATUTORY_RETENTION_YEARS = 7;

const SETTLEMENT_MODES = Object.freeze([
  'personal_reimbursement',
  'direct_supplier_invoice',
  'already_paid_acquittal'
]);

const EXPENSE_STATUSES = Object.freeze([
  'draft',
  'submitted',
  'returned_for_correction',
  'under_portfolio_review',
  'pending_approval',
  'approved',
  'payable',
  'payment_initiated',
  'partially_paid',
  'paid',
  'reconciled',
  'rejected',
  'withdrawn',
  'voided'
]);

const ATTACHMENT_KINDS = Object.freeze([
  'receipt',
  'tax_invoice',
  'no_receipt_certificate',
  'constitutional_evidence',
  'supporting_document'
]);

const ATTACHMENT_STATUSES = Object.freeze(['active', 'superseded']);

const APPROVAL_DECISIONS = Object.freeze([
  'approved',
  'returned',
  'rejected',
  'portfolio_endorsed',
  'constitutional_recorded',
  'voided'
]);

const PURCHASE_REQUEST_STATUSES = Object.freeze([
  'draft',
  'submitted',
  'endorsed',
  'approved',
  'rejected',
  'converted',
  'voided'
]);

const SUPPLIER_STATUSES = Object.freeze(['active', 'inactive', 'archived']);
const PAYEE_OWNER_TYPES = Object.freeze(['volunteer', 'supplier']);
const PAYEE_VERIFICATION_STATUSES = Object.freeze([
  'pending_verification',
  'verified',
  'suspended'
]);

const PAYMENT_STATUSES = Object.freeze([
  'initiated',
  'allocated',
  'reconciled',
  'reversed',
  'voided'
]);

const ALLOCATION_STATUSES = Object.freeze(['active', 'reversed']);
const BANK_IMPORT_STATUSES = Object.freeze(['staged', 'completed', 'voided']);
const BANK_PRESETS = Object.freeze([
  'cba_netbank_csv',
  'cba_commbiz',
  'westpac',
  'nab',
  'anz',
  'stgeorge',
  'custom'
]);
const BANK_DIRECTIONS = Object.freeze(['debit', 'credit']);
const BANK_RECONCILIATION_STATUSES = Object.freeze([
  'unmatched',
  'suggested',
  'partially_matched',
  'reconciled',
  'excluded',
  'reversed'
]);

const BUDGET_SCOPES = Object.freeze(['annual', 'portfolio', 'event']);
const BUDGET_STATUSES = Object.freeze(['draft', 'active', 'closed', 'voided']);
const EXPORT_JOB_STATES = Object.freeze(['queued', 'running', 'completed', 'failed', 'expired']);
const OUTBOX_STATES = Object.freeze(['pending', 'processing', 'sent', 'failed', 'cancelled']);

const FORBIDDEN_PLAINTEXT_BANK_KEYS = new Set([
  'bsb',
  'rawbsb',
  'unmaskedbsb',
  'accountnumber',
  'rawaccountnumber',
  'unmaskedaccountnumber',
  'accountholder',
  'accountholdername',
  'bankaccountnumber'
]);

function schemaError(message, code = 'invalid-expense-schema') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function assertNonEmptyString(val, field, maxLen = 200) {
  if (typeof val !== 'string') {
    throw schemaError(`${field} must be a string.`);
  }
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw schemaError(`${field} must be 1..${maxLen} characters.`);
  }
  return trimmed;
}

function assertOptionalString(val, field, maxLen = 500) {
  if (val == null || val === '') return null;
  if (typeof val !== 'string') {
    throw schemaError(`${field} must be a string or null.`);
  }
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw schemaError(`${field} must not exceed ${maxLen} characters.`);
  }
  return trimmed;
}

function assertSafeIdentifier(val, field, maxLen = 128) {
  const clean = assertNonEmptyString(val, field, maxLen);
  if (!/^[a-zA-Z0-9._:-]+$/.test(clean)) {
    throw schemaError(`${field} contains unsupported characters.`);
  }
  return clean;
}

function assertOptionalIdentifier(val, field, maxLen = 128) {
  if (val == null || val === '') return null;
  return assertSafeIdentifier(val, field, maxLen);
}

function assertEnum(val, allowed, field) {
  if (typeof val !== 'string' || !allowed.includes(val)) {
    throw schemaError(`${field} must be one of: ${allowed.join(', ')}.`);
  }
  return val;
}

function assertVersion(val, field = 'version') {
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
    throw schemaError(`${field} must be a positive integer >= 1.`, 'invalid-version');
  }
  return val;
}

function assertIsoDateOnly(val, field) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    throw schemaError(`${field} must be an ISO calendar date (YYYY-MM-DD).`);
  }
  const parsed = Date.parse(`${val}T00:00:00Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== val) {
    throw schemaError(`${field} is not a real calendar date.`);
  }
  return val;
}

function assertSha256Hex(val, field = 'sha256') {
  if (typeof val !== 'string' || !/^[a-f0-9]{64}$/i.test(val.trim())) {
    throw schemaError(`${field} must be a 64-character hexadecimal SHA-256 digest.`);
  }
  return val.trim().toLowerCase();
}

function assertValidEmailField(val, field) {
  const normalized = normalizeEmail(val);
  if (!isValidEmail(normalized)) {
    throw schemaError(`${field} must be a valid email address.`);
  }
  return normalized;
}

function assertNoPlaintextBankSecrets(obj, label = 'record') {
  const seen = new Set();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const normalizedKey = k.replace(/[_-]/g, '').toLowerCase();
      if (FORBIDDEN_PLAINTEXT_BANK_KEYS.has(normalizedKey)) {
        throw schemaError(
          `Plaintext bank field "${k}" is forbidden on ${label}; use encrypted _expensePayeeVault.`,
          'plaintext-bank-secret-forbidden'
        );
      }
      walk(v);
    }
  }
  walk(obj);
}

function extractSydneyCalendarDate(dateOrIso = new Date()) {
  if (typeof dateOrIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrIso)) {
    assertIsoDateOnly(dateOrIso, 'date');
    const [y, m, d] = dateOrIso.split('-').map(Number);
    return { year: y, month: m, day: d };
  }
  const normalizedInput =
    dateOrIso && typeof dateOrIso.toDate === 'function' ? dateOrIso.toDate() : dateOrIso;
  const dateObj = normalizedInput instanceof Date ? normalizedInput : new Date(normalizedInput);
  if (Number.isNaN(dateObj.getTime())) {
    throw schemaError('Invalid date supplied for Australian financial year calculation.');
  }
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateObj);
  const [y, m, d] = formatted.split('-').map(Number);
  return { year: y, month: m, day: d };
}

// Australian Financial Year runs 1 July -> 30 June (Australia/Sydney).
function computeAustralianFinancialYear(dateOrIso = new Date()) {
  const { year, month } = extractSydneyCalendarDate(dateOrIso);
  const startYear = month >= 7 ? year : year - 1;
  const endYear = startYear + 1;
  const shortEnd = String(endYear % 100).padStart(2, '0');
  return {
    label: `FY${startYear}-${shortEnd}`,
    startDate: `${startYear}-07-01`,
    closeDate: `${endYear}-06-30`,
    endYear
  };
}

// ACNC Act 2012 s 55-5 & NSW Associations Incorporation Act 2009 s 50:
// 7 years (84 months) statutory financial record retention from AU financial year close.
function computeStatutoryRetentionUntil(dateOrIso = new Date()) {
  const fy = computeAustralianFinancialYear(dateOrIso);
  return `${fy.endYear + STATUTORY_RETENTION_YEARS}-06-30`;
}

function isUnderStatutoryRetention(record, asOfDate = new Date()) {
  if (!record || typeof record.retentionUntil !== 'string') return false;
  const retentionUntil = assertIsoDateOnly(record.retentionUntil, 'retentionUntil');
  const { year, month, day } = extractSydneyCalendarDate(asOfDate);
  const todayIso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return todayIso <= retentionUntil;
}

function validateLineItemRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseLineItem');
  const id = assertSafeIdentifier(input?.id, 'lineItem.id');
  const expenseId = assertSafeIdentifier(input?.expenseId, 'lineItem.expenseId');
  if (
    typeof input?.lineIndex !== 'number' ||
    !Number.isSafeInteger(input.lineIndex) ||
    input.lineIndex < 0
  ) {
    throw schemaError('lineItem.lineIndex must be a non-negative integer.');
  }
  const amountCents = assertAudCents(input?.amountCents, {
    field: 'lineItem.amountCents',
    allowZero: false,
    allowNegative: false
  });
  const gstCents = assertAudCents(input?.gstCents ?? 0, {
    field: 'lineItem.gstCents',
    allowZero: true,
    allowNegative: false
  });
  if (gstCents > amountCents) {
    throw schemaError('lineItem.gstCents cannot exceed lineItem.amountCents.', 'invalid-gst-cents');
  }
  const incurredDate = assertIsoDateOnly(input?.incurredDate, 'lineItem.incurredDate');

  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    expenseId,
    lineIndex: input.lineIndex,
    category: assertNonEmptyString(input?.category, 'lineItem.category', 80),
    description: assertNonEmptyString(input?.description, 'lineItem.description', 500),
    currency: assertCurrency(input?.currency ?? CURRENCY, 'lineItem.currency'),
    amountCents,
    gstCents,
    incurredDate,
    portfolioId: assertSafeIdentifier(input?.portfolioId, 'lineItem.portfolioId', 100),
    eventId: assertOptionalIdentifier(input?.eventId, 'lineItem.eventId', 128),
    supplierInvoiceRef: assertOptionalString(
      input?.supplierInvoiceRef,
      'lineItem.supplierInvoiceRef',
      120
    ),
    version: assertVersion(input?.version ?? 1, 'lineItem.version')
  };
}

function validateExpenseRecord(input, { lineItems = null } = {}) {
  assertNoPlaintextBankSecrets(input, 'expense');
  const id = assertSafeIdentifier(input?.id, 'expense.id');
  const status = assertEnum(input?.status, EXPENSE_STATUSES, 'expense.status');
  const settlementMode = assertEnum(
    input?.settlementMode,
    SETTLEMENT_MODES,
    'expense.settlementMode'
  );
  const totalAmountCents = assertAudCents(input?.totalAmountCents, {
    field: 'expense.totalAmountCents',
    allowZero: status === 'draft',
    allowNegative: false
  });
  const totalGstCents = assertAudCents(input?.totalGstCents ?? 0, {
    field: 'expense.totalGstCents',
    allowZero: true,
    allowNegative: false
  });
  if (totalGstCents > totalAmountCents) {
    throw schemaError('expense.totalGstCents cannot exceed expense.totalAmountCents.');
  }
  const paidAmountCents = assertAudCents(input?.paidAmountCents ?? 0, {
    field: 'expense.paidAmountCents',
    allowZero: true,
    allowNegative: false
  });
  const reconciledAmountCents = assertAudCents(input?.reconciledAmountCents ?? 0, {
    field: 'expense.reconciledAmountCents',
    allowZero: true,
    allowNegative: false
  });
  if (paidAmountCents > totalAmountCents || reconciledAmountCents > totalAmountCents) {
    throw schemaError('Paid or reconciled cents cannot exceed expense.totalAmountCents.');
  }

  if (Array.isArray(lineItems)) {
    const validatedItems = lineItems.map((item) => validateLineItemRecord(item));
    if (status !== 'draft' && validatedItems.length === 0) {
      throw schemaError('Submitted expenses must include at least one line item.');
    }
    if (validatedItems.length > 0) {
      assertBalancedCents(totalAmountCents, validatedItems, {
        label: 'expense line item amounts',
        selector: (x) => x.amountCents
      });
      assertBalancedCents(totalGstCents, validatedItems, {
        label: 'expense line item GST amounts',
        selector: (x) => x.gstCents
      });
    }
  }

  const incurredDate = assertIsoDateOnly(input?.incurredDate, 'expense.incurredDate');
  const fy = computeAustralianFinancialYear(incurredDate);
  const retentionUntil = input?.retentionUntil
    ? assertIsoDateOnly(input.retentionUntil, 'expense.retentionUntil')
    : computeStatutoryRetentionUntil(incurredDate);

  const voidReason = assertOptionalString(input?.voidReason, 'expense.voidReason', 500);
  if (status === 'voided' && !voidReason) {
    throw schemaError('Voided expenses require a non-empty voidReason.');
  }

  const supplierId = assertOptionalIdentifier(input?.supplierId, 'expense.supplierId', 128);
  const invoiceNumber = assertOptionalString(input?.invoiceNumber, 'expense.invoiceNumber', 120);
  const invoiceNumberNormalized = invoiceNumber
    ? invoiceNumber.toLowerCase().replace(/\s+/g, '')
    : null;

  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    claimNumber: assertNonEmptyString(input?.claimNumber, 'expense.claimNumber', 40),
    claimantUid: assertSafeIdentifier(input?.claimantUid, 'expense.claimantUid', 128),
    claimantEmail: assertValidEmailField(input?.claimantEmail, 'expense.claimantEmail'),
    portfolioId: assertSafeIdentifier(input?.portfolioId, 'expense.portfolioId', 100),
    eventId: assertOptionalIdentifier(input?.eventId, 'expense.eventId', 128),
    supplierId,
    invoiceNumber,
    invoiceNumberNormalized,
    payeeVaultId: assertOptionalIdentifier(input?.payeeVaultId, 'expense.payeeVaultId', 128),
    purchaseRequestId: assertOptionalIdentifier(
      input?.purchaseRequestId,
      'expense.purchaseRequestId',
      128
    ),
    settlementMode,
    status,
    currency: assertCurrency(input?.currency ?? CURRENCY, 'expense.currency'),
    totalAmountCents,
    totalGstCents,
    paidAmountCents,
    reconciledAmountCents,
    lineItemCount: Array.isArray(lineItems)
      ? lineItems.length
      : Number.isSafeInteger(input?.lineItemCount) && input.lineItemCount >= 0
        ? input.lineItemCount
        : 0,
    attachmentCount:
      Number.isSafeInteger(input?.attachmentCount) && input.attachmentCount >= 0
        ? input.attachmentCount
        : 0,
    description: assertNonEmptyString(input?.description, 'expense.description', 1000),
    incurredDate,
    financialYear: input?.financialYear || fy.label,
    retentionUntil,
    constitutionalGate: {
      payeeVerified: Boolean(input?.constitutionalGate?.payeeVerified),
      expenditureAuthorised: Boolean(input?.constitutionalGate?.expenditureAuthorised),
      paymentAuthorised: Boolean(input?.constitutionalGate?.paymentAuthorised),
      ecMinutesRef: assertOptionalString(
        input?.constitutionalGate?.ecMinutesRef,
        'constitutionalGate.ecMinutesRef',
        200
      )
    },
    voidReason,
    version: assertVersion(input?.version ?? 1, 'expense.version')
  };
}

function validateAttachmentRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseAttachment');
  const sizeBytes = input?.sizeBytes;
  if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw schemaError('attachment.sizeBytes must be a positive integer.');
  }
  const referenceDate = input?.incurredDate
    ? assertIsoDateOnly(input.incurredDate, 'attachment.incurredDate')
    : new Date();
  const fy = computeAustralianFinancialYear(referenceDate);

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'attachment.id'),
    expenseId: assertSafeIdentifier(input?.expenseId, 'attachment.expenseId'),
    lineItemId: assertOptionalIdentifier(input?.lineItemId, 'attachment.lineItemId'),
    kind: assertEnum(input?.kind, ATTACHMENT_KINDS, 'attachment.kind'),
    status: assertEnum(input?.status ?? 'active', ATTACHMENT_STATUSES, 'attachment.status'),
    r2BucketEnv: assertEnum(input?.r2BucketEnv, ['uat', 'production'], 'attachment.r2BucketEnv'),
    r2Key: assertNonEmptyString(input?.r2Key, 'attachment.r2Key', 512),
    previewR2Key: assertOptionalString(input?.previewR2Key, 'attachment.previewR2Key', 512),
    originalFileName: assertNonEmptyString(
      input?.originalFileName,
      'attachment.originalFileName',
      255
    ),
    mimeType: assertNonEmptyString(input?.mimeType, 'attachment.mimeType', 120),
    sizeBytes,
    sha256: assertSha256Hex(input?.sha256, 'attachment.sha256'),
    uploadedByUid: assertSafeIdentifier(input?.uploadedByUid, 'attachment.uploadedByUid'),
    uploadedByEmail: assertValidEmailField(input?.uploadedByEmail, 'attachment.uploadedByEmail'),
    financialYear: input?.financialYear || fy.label,
    retentionUntil: input?.retentionUntil
      ? assertIsoDateOnly(input.retentionUntil, 'attachment.retentionUntil')
      : computeStatutoryRetentionUntil(referenceDate),
    version: assertVersion(input?.version ?? 1, 'attachment.version')
  };
}

function validateApprovalPolicyRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseApprovalPolicy');
  if (!Array.isArray(input?.bands) || input.bands.length === 0) {
    throw schemaError('approvalPolicy.bands must be a non-empty array.');
  }
  const bands = input.bands.map((b, idx) => {
    const minCents = assertAudCents(b?.minCents, {
      field: `bands[${idx}].minCents`,
      allowZero: true
    });
    const maxCents =
      b?.maxCents === null
        ? null
        : assertAudCents(b?.maxCents, { field: `bands[${idx}].maxCents`, allowZero: false });
    if (maxCents !== null && maxCents < minCents) {
      throw schemaError(`bands[${idx}].maxCents must be >= minCents.`);
    }
    return {
      id: assertSafeIdentifier(b?.id, `bands[${idx}].id`, 64),
      minCents,
      maxCents,
      initialApproversRequired: assertVersion(
        b?.initialApproversRequired ?? 1,
        `bands[${idx}].initialApproversRequired`
      ),
      requiresTwoOfficeBearers: Boolean(b?.requiresTwoOfficeBearers),
      requiresEcResolution: Boolean(b?.requiresEcResolution),
      requiresDualPaymentAuthority: Boolean(b?.requiresDualPaymentAuthority)
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'approvalPolicy.id'),
    policyVersion: assertVersion(input?.policyVersion ?? 1, 'approvalPolicy.policyVersion'),
    active: Boolean(input?.active),
    twoOfficeBearerThresholdCents: assertAudCents(input?.twoOfficeBearerThresholdCents ?? 50_000, {
      field: 'twoOfficeBearerThresholdCents'
    }),
    ecResolutionThresholdCents: assertAudCents(input?.ecResolutionThresholdCents ?? 50_000, {
      field: 'ecResolutionThresholdCents'
    }),
    dualSignatoryThresholdCents: assertAudCents(input?.dualSignatoryThresholdCents ?? 20_000, {
      field: 'dualSignatoryThresholdCents'
    }),
    bands,
    version: assertVersion(input?.version ?? 1, 'approvalPolicy.version')
  };
}

function validateApprovalActionRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseApprovalAction');
  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'approvalAction.id'),
    expenseId: assertSafeIdentifier(input?.expenseId, 'approvalAction.expenseId'),
    expenseVersion: assertVersion(input?.expenseVersion, 'approvalAction.expenseVersion'),
    decision: assertEnum(input?.decision, APPROVAL_DECISIONS, 'approvalAction.decision'),
    actorUid: assertSafeIdentifier(input?.actorUid, 'approvalAction.actorUid'),
    actorEmail: assertValidEmailField(input?.actorEmail, 'approvalAction.actorEmail'),
    actorRole: assertNonEmptyString(input?.actorRole, 'approvalAction.actorRole', 40),
    policyVersion: assertVersion(input?.policyVersion ?? 1, 'approvalAction.policyVersion'),
    amountCentsSnapshot: assertAudCents(input?.amountCentsSnapshot, {
      field: 'approvalAction.amountCentsSnapshot'
    }),
    note: assertOptionalString(input?.note, 'approvalAction.note', 1000),
    constitutionalRef: assertOptionalString(
      input?.constitutionalRef,
      'approvalAction.constitutionalRef',
      200
    ),
    version: assertVersion(input?.version ?? 1, 'approvalAction.version')
  };
}

function validatePurchaseRequestRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expensePurchaseRequest');
  const status = assertEnum(input?.status, PURCHASE_REQUEST_STATUSES, 'purchaseRequest.status');
  const requestedDate = assertIsoDateOnly(input?.requestedDate, 'purchaseRequest.requestedDate');
  const fy = computeAustralianFinancialYear(requestedDate);
  const voidReason = assertOptionalString(input?.voidReason, 'purchaseRequest.voidReason', 500);
  if (status === 'voided' && !voidReason) {
    throw schemaError('Voided purchase requests require a non-empty voidReason.');
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'purchaseRequest.id'),
    requesterUid: assertSafeIdentifier(input?.requesterUid, 'purchaseRequest.requesterUid'),
    requesterEmail: assertValidEmailField(input?.requesterEmail, 'purchaseRequest.requesterEmail'),
    portfolioId: assertSafeIdentifier(input?.portfolioId, 'purchaseRequest.portfolioId', 100),
    eventId: assertOptionalIdentifier(input?.eventId, 'purchaseRequest.eventId'),
    supplierId: assertOptionalIdentifier(input?.supplierId, 'purchaseRequest.supplierId'),
    status,
    currency: assertCurrency(input?.currency ?? CURRENCY, 'purchaseRequest.currency'),
    estimatedAmountCents: assertAudCents(input?.estimatedAmountCents, {
      field: 'purchaseRequest.estimatedAmountCents',
      allowZero: status === 'draft'
    }),
    description: assertNonEmptyString(input?.description, 'purchaseRequest.description', 1000),
    requestedDate,
    financialYear: input?.financialYear || fy.label,
    retentionUntil: input?.retentionUntil
      ? assertIsoDateOnly(input.retentionUntil, 'purchaseRequest.retentionUntil')
      : computeStatutoryRetentionUntil(requestedDate),
    voidReason,
    version: assertVersion(input?.version ?? 1, 'purchaseRequest.version')
  };
}

const ABN_WEIGHTS = Object.freeze([10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);

function normalizeAustralianAbn(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const digits = String(raw).replace(/[\s-]+/g, '');
  if (!/^\d{11}$/.test(digits)) {
    throw schemaError(
      'supplier.abn must be an 11-digit Australian Business Number.',
      'invalid-abn'
    );
  }
  const first = Number(digits[0]) - 1;
  let sum = first * ABN_WEIGHTS[0];
  for (let i = 1; i < 11; i += 1) {
    sum += Number(digits[i]) * ABN_WEIGHTS[i];
  }
  if (sum % 89 !== 0) {
    throw schemaError(
      'supplier.abn failed the official ATO 11-digit ABN modulus-89 checksum.',
      'invalid-abn-checksum'
    );
  }
  return digits;
}

function isValidAustralianAbn(raw) {
  try {
    return normalizeAustralianAbn(raw) !== null;
  } catch {
    return false;
  }
}

function validateSupplierRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseSupplier');
  const name = assertNonEmptyString(input?.name, 'supplier.name', 160);
  const abn = normalizeAustralianAbn(input?.abn);

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'supplier.id'),
    name,
    nameNormalized: name.toLowerCase().replace(/\s+/g, ' '),
    abn,
    status: assertEnum(input?.status ?? 'active', SUPPLIER_STATUSES, 'supplier.status'),
    defaultCategory: assertOptionalString(input?.defaultCategory, 'supplier.defaultCategory', 80),
    payeeVaultId: assertOptionalIdentifier(input?.payeeVaultId, 'supplier.payeeVaultId'),
    contactEmail: input?.contactEmail
      ? assertValidEmailField(input.contactEmail, 'supplier.contactEmail')
      : null,
    contactPhone: assertOptionalString(input?.contactPhone, 'supplier.contactPhone', 40),
    notes: assertOptionalString(input?.notes, 'supplier.notes', 1000),
    version: assertVersion(input?.version ?? 1, 'supplier.version')
  };
}

function validatePayeeVaultEnvelope(input) {
  // Reject any accidental plaintext bank details anywhere on the vault record.
  assertNoPlaintextBankSecrets(input, '_expensePayeeVault');

  const maskedBsb = assertNonEmptyString(input?.maskedBsb, 'payeeVault.maskedBsb', 16);
  if (!/^\*{3}-\d{3}$/.test(maskedBsb)) {
    throw schemaError('payeeVault.maskedBsb must be masked in the form "***-123".');
  }
  const maskedAccountNumber = assertNonEmptyString(
    input?.maskedAccountNumber,
    'payeeVault.maskedAccountNumber',
    24
  );
  if (!/^\*{4,}\d{3,4}$/.test(maskedAccountNumber)) {
    throw schemaError('payeeVault.maskedAccountNumber must mask leading digits (e.g. "****6789").');
  }

  const enc = input?.encryptedPayload;
  if (!enc || typeof enc !== 'object') {
    throw schemaError('payeeVault.encryptedPayload is required.');
  }
  if (enc.algorithm !== 'aes-256-gcm') {
    throw schemaError('payeeVault.encryptedPayload.algorithm must be "aes-256-gcm".');
  }

  const editedByUid = assertSafeIdentifier(input?.editedByUid, 'payeeVault.editedByUid');
  const editedByEmail = assertValidEmailField(input?.editedByEmail, 'payeeVault.editedByEmail');
  const verificationStatus = assertEnum(
    input?.verificationStatus,
    PAYEE_VERIFICATION_STATUSES,
    'payeeVault.verificationStatus'
  );
  const verifiedByUid = assertOptionalIdentifier(input?.verifiedByUid, 'payeeVault.verifiedByUid');
  const verifiedByEmail = input?.verifiedByEmail
    ? assertValidEmailField(input.verifiedByEmail, 'payeeVault.verifiedByEmail')
    : null;

  if (verificationStatus === 'verified') {
    if (!verifiedByUid || !verifiedByEmail) {
      throw schemaError('Verified payee records require verifiedByUid and verifiedByEmail.');
    }
    if (verifiedByUid === editedByUid || verifiedByEmail === editedByEmail) {
      throw schemaError(
        'Dual-control violation: payee verifier must be different from editor.',
        'self-payee-verification-blocked'
      );
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'payeeVault.id'),
    ownerType: assertEnum(input?.ownerType, PAYEE_OWNER_TYPES, 'payeeVault.ownerType'),
    ownerId: assertNonEmptyString(input?.ownerId, 'payeeVault.ownerId', 128),
    verificationStatus,
    maskedBsb,
    maskedAccountNumber,
    encryptedPayload: {
      algorithm: 'aes-256-gcm',
      keyVersion: assertVersion(enc.keyVersion, 'encryptedPayload.keyVersion'),
      iv: assertNonEmptyString(enc.iv, 'encryptedPayload.iv', 128),
      authTag: assertNonEmptyString(enc.authTag, 'encryptedPayload.authTag', 128),
      ciphertext: assertNonEmptyString(enc.ciphertext, 'encryptedPayload.ciphertext', 8192)
    },
    editedByUid,
    editedByEmail,
    verifiedByUid,
    verifiedByEmail,
    version: assertVersion(input?.version ?? 1, 'payeeVault.version')
  };
}

function validatePaymentRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expensePayment');
  const status = assertEnum(input?.status, PAYMENT_STATUSES, 'payment.status');
  const paymentDate = assertIsoDateOnly(input?.paymentDate, 'payment.paymentDate');
  const fy = computeAustralianFinancialYear(paymentDate);
  const reversalReason = assertOptionalString(input?.reversalReason, 'payment.reversalReason', 500);
  if ((status === 'reversed' || status === 'voided') && !reversalReason) {
    throw schemaError('Reversed or voided payments require a non-empty reversalReason.');
  }

  const totalAmountCents = assertAudCents(input?.totalAmountCents, {
    field: 'payment.totalAmountCents',
    allowZero: false,
    allowNegative: false
  });
  const allocatedAmountCents = assertAudCents(input?.allocatedAmountCents ?? 0, {
    field: 'payment.allocatedAmountCents',
    allowZero: true,
    allowNegative: false
  });
  if (allocatedAmountCents > totalAmountCents) {
    throw schemaError('payment.allocatedAmountCents cannot exceed payment.totalAmountCents.');
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'payment.id'),
    payeeVaultId: assertOptionalIdentifier(input?.payeeVaultId, 'payment.payeeVaultId'),
    status,
    currency: assertCurrency(input?.currency ?? CURRENCY, 'payment.currency'),
    totalAmountCents,
    allocatedAmountCents,
    paymentDate,
    paymentReference: assertNonEmptyString(input?.paymentReference, 'payment.paymentReference', 80),
    initiatedByUid: assertSafeIdentifier(input?.initiatedByUid, 'payment.initiatedByUid'),
    initiatedByEmail: assertValidEmailField(input?.initiatedByEmail, 'payment.initiatedByEmail'),
    financialYear: input?.financialYear || fy.label,
    retentionUntil: input?.retentionUntil
      ? assertIsoDateOnly(input.retentionUntil, 'payment.retentionUntil')
      : computeStatutoryRetentionUntil(paymentDate),
    reversalReason,
    version: assertVersion(input?.version ?? 1, 'payment.version')
  };
}

function validatePaymentAllocationRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expensePaymentAllocation');
  const status = assertEnum(
    input?.status ?? 'active',
    ALLOCATION_STATUSES,
    'paymentAllocation.status'
  );
  const reversalReason = assertOptionalString(
    input?.reversalReason,
    'paymentAllocation.reversalReason',
    500
  );
  if (status === 'reversed' && !reversalReason) {
    throw schemaError('Reversed payment allocations require a non-empty reversalReason.');
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'paymentAllocation.id'),
    paymentId: assertSafeIdentifier(input?.paymentId, 'paymentAllocation.paymentId'),
    expenseId: assertSafeIdentifier(input?.expenseId, 'paymentAllocation.expenseId'),
    status,
    currency: assertCurrency(input?.currency ?? CURRENCY, 'paymentAllocation.currency'),
    amountCents: assertAudCents(input?.amountCents, {
      field: 'paymentAllocation.amountCents',
      allowZero: false,
      allowNegative: false
    }),
    reversalReason,
    version: assertVersion(input?.version ?? 1, 'paymentAllocation.version')
  };
}

function validateBankImportRecord(input) {
  assertNoPlaintextBankSecrets(input, 'bankImport');
  const rowCount = input?.rowCount;
  if (typeof rowCount !== 'number' || !Number.isSafeInteger(rowCount) || rowCount < 0) {
    throw schemaError('bankImport.rowCount must be a non-negative integer.');
  }
  const importedDate = assertIsoDateOnly(input?.importedDate, 'bankImport.importedDate');
  const fy = computeAustralianFinancialYear(importedDate);

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'bankImport.id'),
    bankAccountId: assertSafeIdentifier(input?.bankAccountId, 'bankImport.bankAccountId', 80),
    preset: assertEnum(input?.preset, BANK_PRESETS, 'bankImport.preset'),
    status: assertEnum(input?.status, BANK_IMPORT_STATUSES, 'bankImport.status'),
    originalFileName: assertNonEmptyString(
      input?.originalFileName,
      'bankImport.originalFileName',
      255
    ),
    fileSha256: assertSha256Hex(input?.fileSha256, 'bankImport.fileSha256'),
    rowCount,
    importedByUid: assertSafeIdentifier(input?.importedByUid, 'bankImport.importedByUid'),
    importedByEmail: assertValidEmailField(input?.importedByEmail, 'bankImport.importedByEmail'),
    importedDate,
    financialYear: input?.financialYear || fy.label,
    retentionUntil: input?.retentionUntil
      ? assertIsoDateOnly(input.retentionUntil, 'bankImport.retentionUntil')
      : computeStatutoryRetentionUntil(importedDate),
    version: assertVersion(input?.version ?? 1, 'bankImport.version')
  };
}

function validateBankTransactionRecord(input) {
  assertNoPlaintextBankSecrets(input, 'bankTransaction');
  const direction = assertEnum(input?.direction, BANK_DIRECTIONS, 'bankTransaction.direction');
  const signedAmountCents = assertAudCents(input?.amountCents, {
    field: 'bankTransaction.amountCents',
    allowZero: false,
    allowNegative: true
  });
  if (direction === 'debit' && signedAmountCents >= 0) {
    throw schemaError('Debit bank transactions must store a negative integer amountCents.');
  }
  if (direction === 'credit' && signedAmountCents <= 0) {
    throw schemaError('Credit bank transactions must store a positive integer amountCents.');
  }
  const absAmountCents = Math.abs(signedAmountCents);
  const allocatedAmountCents = assertAudCents(input?.allocatedAmountCents ?? 0, {
    field: 'bankTransaction.allocatedAmountCents',
    allowZero: true,
    allowNegative: false
  });
  if (allocatedAmountCents > absAmountCents) {
    throw schemaError(
      'bankTransaction.allocatedAmountCents cannot exceed absolute transaction amount.'
    );
  }
  const runningBalanceCents =
    input?.runningBalanceCents == null
      ? null
      : assertAudCents(input.runningBalanceCents, {
          field: 'bankTransaction.runningBalanceCents',
          allowZero: true,
          allowNegative: true
        });
  const statementSequence = input?.statementSequence;
  if (
    typeof statementSequence !== 'number' ||
    !Number.isSafeInteger(statementSequence) ||
    statementSequence < 0
  ) {
    throw schemaError('bankTransaction.statementSequence must be a non-negative integer.');
  }
  const transactionDate = assertIsoDateOnly(
    input?.transactionDate,
    'bankTransaction.transactionDate'
  );
  const fy = computeAustralianFinancialYear(transactionDate);

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'bankTransaction.id'),
    bankImportId: assertSafeIdentifier(input?.bankImportId, 'bankTransaction.bankImportId'),
    bankAccountId: assertSafeIdentifier(input?.bankAccountId, 'bankTransaction.bankAccountId', 80),
    transactionDate,
    statementSequence,
    fingerprint: assertSha256Hex(input?.fingerprint, 'bankTransaction.fingerprint'),
    direction,
    currency: assertCurrency(input?.currency ?? CURRENCY, 'bankTransaction.currency'),
    amountCents: signedAmountCents,
    allocatedAmountCents,
    runningBalanceCents,
    narrative: assertNonEmptyString(input?.narrative, 'bankTransaction.narrative', 500),
    reconciliationStatus: assertEnum(
      input?.reconciliationStatus ?? 'unmatched',
      BANK_RECONCILIATION_STATUSES,
      'bankTransaction.reconciliationStatus'
    ),
    financialYear: input?.financialYear || fy.label,
    retentionUntil: input?.retentionUntil
      ? assertIsoDateOnly(input.retentionUntil, 'bankTransaction.retentionUntil')
      : computeStatutoryRetentionUntil(transactionDate),
    version: assertVersion(input?.version ?? 1, 'bankTransaction.version')
  };
}

function validateReconciliationAllocationRecord(input) {
  assertNoPlaintextBankSecrets(input, 'reconciliationAllocation');
  const status = assertEnum(
    input?.status ?? 'active',
    ALLOCATION_STATUSES,
    'reconciliationAllocation.status'
  );
  const reversalReason = assertOptionalString(
    input?.reversalReason,
    'reconciliationAllocation.reversalReason',
    500
  );
  if (status === 'reversed' && !reversalReason) {
    throw schemaError('Reversed reconciliation allocations require a non-empty reversalReason.');
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'reconciliationAllocation.id'),
    bankTransactionId: assertSafeIdentifier(
      input?.bankTransactionId,
      'reconciliationAllocation.bankTransactionId'
    ),
    expenseId: assertSafeIdentifier(input?.expenseId, 'reconciliationAllocation.expenseId'),
    paymentId: assertOptionalIdentifier(input?.paymentId, 'reconciliationAllocation.paymentId'),
    status,
    currency: assertCurrency(input?.currency ?? CURRENCY, 'reconciliationAllocation.currency'),
    amountCents: assertAudCents(input?.amountCents, {
      field: 'reconciliationAllocation.amountCents',
      allowZero: false,
      allowNegative: false
    }),
    matchedByUid: assertSafeIdentifier(
      input?.matchedByUid,
      'reconciliationAllocation.matchedByUid'
    ),
    matchedByEmail: assertValidEmailField(
      input?.matchedByEmail,
      'reconciliationAllocation.matchedByEmail'
    ),
    reversalReason,
    version: assertVersion(input?.version ?? 1, 'reconciliationAllocation.version')
  };
}

function validateBudgetRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseBudget');
  const scope = assertEnum(input?.scope, BUDGET_SCOPES, 'budget.scope');
  const portfolioId = assertOptionalIdentifier(input?.portfolioId, 'budget.portfolioId', 100);
  const eventId = assertOptionalIdentifier(input?.eventId, 'budget.eventId', 128);
  if (scope === 'portfolio' && !portfolioId) {
    throw schemaError('Portfolio budgets require budget.portfolioId.');
  }
  if (scope === 'event' && !eventId) {
    throw schemaError('Event budgets require budget.eventId.');
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'budget.id'),
    scope,
    financialYear: assertNonEmptyString(input?.financialYear, 'budget.financialYear', 16),
    portfolioId,
    eventId,
    status: assertEnum(input?.status ?? 'active', BUDGET_STATUSES, 'budget.status'),
    currency: assertCurrency(input?.currency ?? CURRENCY, 'budget.currency'),
    allocatedAmountCents: assertAudCents(input?.allocatedAmountCents, {
      field: 'budget.allocatedAmountCents',
      allowZero: true,
      allowNegative: false
    }),
    notes: assertOptionalString(input?.notes, 'budget.notes', 1000),
    version: assertVersion(input?.version ?? 1, 'budget.version')
  };
}

function validateBudgetAllocationRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseBudgetAllocation');
  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'budgetAllocation.id'),
    budgetId: assertSafeIdentifier(input?.budgetId, 'budgetAllocation.budgetId'),
    expenseId: assertOptionalIdentifier(input?.expenseId, 'budgetAllocation.expenseId'),
    purchaseRequestId: assertOptionalIdentifier(
      input?.purchaseRequestId,
      'budgetAllocation.purchaseRequestId'
    ),
    status: assertEnum(input?.status ?? 'active', ALLOCATION_STATUSES, 'budgetAllocation.status'),
    currency: assertCurrency(input?.currency ?? CURRENCY, 'budgetAllocation.currency'),
    amountCents: assertAudCents(input?.amountCents, {
      field: 'budgetAllocation.amountCents',
      allowZero: false,
      allowNegative: false
    }),
    version: assertVersion(input?.version ?? 1, 'budgetAllocation.version')
  };
}

function validateExpenseSettingsRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseSettings');
  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id ?? 'general', 'expenseSettings.id'),
    maxFileBytes: assertVersion(input?.maxFileBytes ?? 10 * 1024 * 1024, 'maxFileBytes'),
    maxClaimFiles: assertVersion(input?.maxClaimFiles ?? 10, 'maxClaimFiles'),
    maxClaimTotalBytes: assertVersion(
      input?.maxClaimTotalBytes ?? 25 * 1024 * 1024,
      'maxClaimTotalBytes'
    ),
    activeApprovalPolicyId: assertSafeIdentifier(
      input?.activeApprovalPolicyId ?? 'default-v1',
      'activeApprovalPolicyId'
    ),
    defaultBankPreset: assertEnum(
      input?.defaultBankPreset ?? 'cba_netbank_csv',
      BANK_PRESETS,
      'defaultBankPreset'
    ),
    retentionYears: STATUTORY_RETENTION_YEARS,
    externalAiOcrEnabled: false,
    version: assertVersion(input?.version ?? 1, 'expenseSettings.version')
  };
}

function validateExportJobRecord(input) {
  assertNoPlaintextBankSecrets(input, 'expenseExportJob');
  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'exportJob.id'),
    kind: assertEnum(
      input?.kind,
      ['r2_zip_backup', 'oba_export', 'filtered_pdf_report'],
      'exportJob.kind'
    ),
    state: assertEnum(input?.state ?? 'queued', EXPORT_JOB_STATES, 'exportJob.state'),
    requestedByUid: assertSafeIdentifier(input?.requestedByUid, 'exportJob.requestedByUid'),
    requestedByEmail: assertValidEmailField(input?.requestedByEmail, 'exportJob.requestedByEmail'),
    r2OutputKey: assertOptionalString(input?.r2OutputKey, 'exportJob.r2OutputKey', 512),
    manifestSha256: input?.manifestSha256
      ? assertSha256Hex(input.manifestSha256, 'exportJob.manifestSha256')
      : null,
    errorMessage: assertOptionalString(input?.errorMessage, 'exportJob.errorMessage', 500),
    version: assertVersion(input?.version ?? 1, 'exportJob.version')
  };
}

function validateOutboxRecord(input) {
  assertNoPlaintextBankSecrets(input, '_expenseOutbox');
  const attempts = input?.attempts ?? 0;
  if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0) {
    throw schemaError('outbox.attempts must be a non-negative integer.');
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    id: assertSafeIdentifier(input?.id, 'outbox.id'),
    template: assertNonEmptyString(input?.template, 'outbox.template', 80),
    entityType: assertNonEmptyString(input?.entityType, 'outbox.entityType', 64),
    entityId: assertSafeIdentifier(input?.entityId, 'outbox.entityId'),
    recipientEmail: assertValidEmailField(input?.recipientEmail, 'outbox.recipientEmail'),
    state: assertEnum(input?.state ?? 'pending', OUTBOX_STATES, 'outbox.state'),
    attempts,
    nextAttempt: assertNonEmptyString(input?.nextAttempt, 'outbox.nextAttempt', 40),
    lastError: assertOptionalString(input?.lastError, 'outbox.lastError', 500),
    version: assertVersion(input?.version ?? 1, 'outbox.version')
  };
}

module.exports = {
  SCHEMA_VERSION,
  STATUTORY_RETENTION_YEARS,
  SETTLEMENT_MODES,
  EXPENSE_STATUSES,
  ATTACHMENT_KINDS,
  ATTACHMENT_STATUSES,
  APPROVAL_DECISIONS,
  PURCHASE_REQUEST_STATUSES,
  SUPPLIER_STATUSES,
  ABN_WEIGHTS,
  PAYEE_OWNER_TYPES,
  PAYEE_VERIFICATION_STATUSES,
  PAYMENT_STATUSES,
  ALLOCATION_STATUSES,
  BANK_IMPORT_STATUSES,
  BANK_PRESETS,
  BANK_DIRECTIONS,
  BANK_RECONCILIATION_STATUSES,
  BUDGET_SCOPES,
  BUDGET_STATUSES,
  EXPORT_JOB_STATES,
  OUTBOX_STATES,
  assertIsoDateOnly,
  assertNoPlaintextBankSecrets,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  extractSydneyCalendarDate,
  isUnderStatutoryRetention,
  validateLineItemRecord,
  validateExpenseRecord,
  validateAttachmentRecord,
  validateApprovalPolicyRecord,
  validateApprovalActionRecord,
  validatePurchaseRequestRecord,
  normalizeAustralianAbn,
  isValidAustralianAbn,
  validateSupplierRecord,
  validatePayeeVaultEnvelope,
  validatePaymentRecord,
  validatePaymentAllocationRecord,
  validateBankImportRecord,
  validateBankTransactionRecord,
  validateReconciliationAllocationRecord,
  validateBudgetRecord,
  validateBudgetAllocationRecord,
  validateExpenseSettingsRecord,
  validateExportJobRecord,
  validateOutboxRecord
};
