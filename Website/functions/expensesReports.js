'use strict';

// Filtered Operational Reports, Server Vector PDF & Configurable OBA CSV/XLSX Export Service (#190 / VS-17).
// - Enforces `reports.read_filtered` (Treasurer, President, Secretary, Auditor only; hard 403 for
//   SoD-only Super Admin, Portfolio Manager, Volunteer) on report queries and exports.
// - Enforces `settings.manage` (Treasurer, Super Admin) with optimistic concurrency (`version`) and
//   idempotency keys for saving/archiving custom OBA column-mapping presets in `expenseSettings`.
// - Strictly integer-cents AUD math, masked bank details only (never calls decryptPayeeBankDetails),
//   spreadsheet formula-injection neutralisation on CSV/XLSX cells, native vector PDF (`pdf-lib`,
//   A4 Landscape), and immutable `financeAudit` logging (`entityType: 'reports'`) on every export.

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const ExcelJS = require('exceljs');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  EXPENSE_STATUSES,
  SETTLEMENT_MODES,
  assertNoPlaintextBankSecrets
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { serializeClaim, loadCalendarEvents } = require('./expensesClaims');

const OBA_PRESETS_DOC_ID = 'obaExportPresets';
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FY_PATTERN = /^FY(\d{4})-(\d{2})$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CUSTOM_PRESETS = 25;
const MAX_EXPORT_ROWS = 5000;
const MAX_PDF_ROWS = 1500;

const REPORT_GRANULARITIES = Object.freeze(['claims', 'line_items']);
const REPORT_FORMATS = Object.freeze(['pdf', 'csv', 'xlsx']);
const RECONCILIATION_FILTER_STATES = Object.freeze([
  'unreconciled',
  'paid_unreconciled',
  'partially_reconciled',
  'reconciled'
]);

const EXPENSE_STATUS_SET = new Set(EXPENSE_STATUSES);
const SETTLEMENT_MODE_SET = new Set(SETTLEMENT_MODES);
const RECONCILIATION_STATE_SET = new Set(RECONCILIATION_FILTER_STATES);
const DEFAULT_EXCLUDED_STATUSES = new Set(['draft', 'withdrawn']);

const STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  submitted: 'Submitted',
  returned_for_correction: 'Returned',
  under_portfolio_review: 'Portfolio Review',
  pending_approval: 'Pending Approval',
  approved: 'Approved',
  payable: 'Payable',
  payment_initiated: 'Payment Initiated',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  reconciled: 'Reconciled',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  voided: 'Voided'
});

const SETTLEMENT_MODE_LABELS = Object.freeze({
  personal_reimbursement: 'Personal Reimbursement',
  direct_supplier_invoice: 'Direct Supplier Invoice',
  already_paid_acquittal: 'Already Paid / Petty Cash'
});

const RECONCILIATION_LABELS = Object.freeze({
  unreconciled: 'Unreconciled',
  paid_unreconciled: 'Paid (Unreconciled)',
  partially_reconciled: 'Partially Reconciled',
  reconciled: 'Reconciled'
});

const REPORT_FIELD_CATALOG = Object.freeze([
  { key: 'claimNumber', defaultHeader: 'Claim Number', granularity: 'both', type: 'text' },
  { key: 'lineItemIndex', defaultHeader: 'Line #', granularity: 'line_items', type: 'integer' },
  { key: 'incurredDate', defaultHeader: 'Incurred Date', granularity: 'both', type: 'date' },
  { key: 'financialYear', defaultHeader: 'Financial Year', granularity: 'both', type: 'text' },
  { key: 'statusLabel', defaultHeader: 'Status', granularity: 'both', type: 'text' },
  {
    key: 'reconciliationStateLabel',
    defaultHeader: 'Reconciliation State',
    granularity: 'both',
    type: 'text'
  },
  {
    key: 'settlementModeLabel',
    defaultHeader: 'Settlement Mode',
    granularity: 'both',
    type: 'text'
  },
  { key: 'portfolioName', defaultHeader: 'Portfolio', granularity: 'both', type: 'text' },
  { key: 'eventTitle', defaultHeader: 'Calendar Event', granularity: 'both', type: 'text' },
  { key: 'category', defaultHeader: 'Category', granularity: 'both', type: 'text' },
  { key: 'description', defaultHeader: 'Description', granularity: 'both', type: 'text' },
  {
    key: 'claimDescription',
    defaultHeader: 'Claim Summary',
    granularity: 'line_items',
    type: 'text'
  },
  { key: 'claimantName', defaultHeader: 'Claimant', granularity: 'both', type: 'text' },
  { key: 'claimantEmail', defaultHeader: 'Claimant Email', granularity: 'both', type: 'text' },
  { key: 'supplierName', defaultHeader: 'Supplier / Payee', granularity: 'both', type: 'text' },
  { key: 'supplierAbn', defaultHeader: 'Supplier ABN', granularity: 'both', type: 'text' },
  {
    key: 'invoiceNumber',
    defaultHeader: 'Invoice / Receipt Ref',
    granularity: 'both',
    type: 'text'
  },
  {
    key: 'purchaseRequestId',
    defaultHeader: 'Purchase Request Ref',
    granularity: 'both',
    type: 'text'
  },
  { key: 'netExGstAud', defaultHeader: 'Net ex-GST (AUD)', granularity: 'both', type: 'money' },
  { key: 'gstAud', defaultHeader: 'GST (AUD)', granularity: 'both', type: 'money' },
  { key: 'amountAud', defaultHeader: 'Total (AUD)', granularity: 'both', type: 'money' },
  { key: 'paidAmountAud', defaultHeader: 'Paid (AUD)', granularity: 'claims', type: 'money' },
  {
    key: 'reconciledAmountAud',
    defaultHeader: 'Reconciled (AUD)',
    granularity: 'claims',
    type: 'money'
  },
  {
    key: 'outstandingAmountAud',
    defaultHeader: 'Outstanding (AUD)',
    granularity: 'claims',
    type: 'money'
  },
  {
    key: 'payeeBankMasked',
    defaultHeader: 'Payee Bank (Masked)',
    granularity: 'both',
    type: 'text'
  },
  { key: 'approvedByEmail', defaultHeader: 'Approved By', granularity: 'both', type: 'text' },
  { key: 'approvedDate', defaultHeader: 'Approved Date', granularity: 'both', type: 'date' },
  { key: 'paidDate', defaultHeader: 'Paid Date', granularity: 'both', type: 'date' },
  { key: 'ecMinutesRef', defaultHeader: 'EC Minutes Ref', granularity: 'both', type: 'text' },
  {
    key: 'paymentMethodNote',
    defaultHeader: 'Payment Method Note',
    granularity: 'both',
    type: 'text'
  },
  {
    key: 'attachmentCount',
    defaultHeader: 'Attachments',
    granularity: 'claims',
    type: 'integer'
  },
  { key: 'lineItemCount', defaultHeader: 'Line Items', granularity: 'claims', type: 'integer' }
]);

const FIELD_CATALOG_MAP = new Map(REPORT_FIELD_CATALOG.map((f) => [f.key, f]));

function makeColumnsFromKeys(keys) {
  return keys.map((key) => {
    const meta = FIELD_CATALOG_MAP.get(key);
    return { key, header: meta ? meta.defaultHeader : key };
  });
}

const BUILTIN_OBA_PRESETS = Object.freeze([
  Object.freeze({
    id: 'oba_claim_register',
    name: 'Standard OBA Claim Register',
    description:
      'One row per expense claim with AUD net/GST/total columns, portfolio, supplier ABN, and reconciliation state for manual OBA entry.',
    granularity: 'claims',
    builtIn: true,
    active: true,
    columns: Object.freeze(
      makeColumnsFromKeys([
        'incurredDate',
        'claimNumber',
        'financialYear',
        'portfolioName',
        'eventTitle',
        'category',
        'supplierName',
        'supplierAbn',
        'invoiceNumber',
        'description',
        'settlementModeLabel',
        'statusLabel',
        'reconciliationStateLabel',
        'netExGstAud',
        'gstAud',
        'amountAud',
        'paidAmountAud',
        'reconciledAmountAud',
        'payeeBankMasked',
        'approvedByEmail',
        'paidDate',
        'ecMinutesRef'
      ])
    )
  }),
  Object.freeze({
    id: 'oba_line_item_coding',
    name: 'OBA Line-Item Account Coding',
    description:
      'One row per expense line item for category-level OBA coding, GST splits, and event/portfolio allocation.',
    granularity: 'line_items',
    builtIn: true,
    active: true,
    columns: Object.freeze(
      makeColumnsFromKeys([
        'incurredDate',
        'claimNumber',
        'lineItemIndex',
        'financialYear',
        'portfolioName',
        'eventTitle',
        'category',
        'supplierName',
        'supplierAbn',
        'invoiceNumber',
        'description',
        'settlementModeLabel',
        'statusLabel',
        'reconciliationStateLabel',
        'netExGstAud',
        'gstAud',
        'amountAud',
        'payeeBankMasked',
        'ecMinutesRef'
      ])
    )
  }),
  Object.freeze({
    id: 'auditor_governance_pack',
    name: 'Auditor Governance & Reconciliation Pack',
    description:
      'Full claim-level governance register including claimant identity, PR reference, EC minutes, masked payee status, and attachment counts.',
    granularity: 'claims',
    builtIn: true,
    active: true,
    columns: Object.freeze(
      makeColumnsFromKeys([
        'claimNumber',
        'incurredDate',
        'financialYear',
        'claimantName',
        'claimantEmail',
        'portfolioName',
        'eventTitle',
        'supplierName',
        'supplierAbn',
        'invoiceNumber',
        'purchaseRequestId',
        'settlementModeLabel',
        'statusLabel',
        'reconciliationStateLabel',
        'amountAud',
        'gstAud',
        'paidAmountAud',
        'reconciledAmountAud',
        'payeeBankMasked',
        'approvedByEmail',
        'approvedDate',
        'paidDate',
        'ecMinutesRef',
        'attachmentCount'
      ])
    )
  })
]);

const BUILTIN_PRESET_MAP = new Map(BUILTIN_OBA_PRESETS.map((p) => [p.id, p]));

const PDF_COLORS = Object.freeze({
  primary: rgb(0.067, 0.376, 0.247), // #11603f
  ink: rgb(0.086, 0.141, 0.114), // #16241d
  muted: rgb(0.294, 0.365, 0.325), // #4b5d53
  softBg: rgb(0.949, 0.969, 0.957), // #f2f7f4
  zebraBg: rgb(0.984, 0.992, 0.987),
  line: rgb(0.824, 0.875, 0.847), // #d2dfd8
  white: rgb(1, 1, 1),
  uatBg: rgb(1, 0.965, 0.898), // #fff6e5
  uatInk: rgb(0.604, 0.353, 0) // #9a5a00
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

function formatAudDecimal(cents) {
  const n = Number.isSafeInteger(cents) ? cents : Number(cents || 0);
  const neg = n < 0;
  const abs = Math.abs(Math.round(n));
  const whole = String(Math.trunc(abs / 100));
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

function centsToExcelNumber(cents) {
  const n = Number.isSafeInteger(cents) ? cents : Number(cents || 0);
  return Math.round(n) / 100;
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

function buildReportId(dateObj = new Date()) {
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
  return `RPT-${ymd}-${suffix}`;
}

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function isoDateOnly(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '';
  return isoStr.slice(0, 10);
}

// Neutralise CSV / spreadsheet formula injection (=, +, -, @, tab, CR) on text fields.
function neutralizeSpreadsheetText(raw) {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, ' ')
    .replace(/\n/g, ' ');
  if (!text) return '';
  if (/^[=+\-@\t\r]/.test(text)) {
    return `'${text}`;
  }
  return text;
}

function escapeCsvCell(raw) {
  const str = String(raw ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function deriveClaimReconciliationState(claim) {
  const total = Math.max(0, Number(claim?.totalAmountCents || 0));
  const reconciled = Math.max(0, Number(claim?.reconciledAmountCents || 0));
  const paid = Math.max(0, Number(claim?.paidAmountCents || 0));
  const status = String(claim?.status || '');

  if (status === 'reconciled' || (total > 0 && reconciled >= total)) {
    return 'reconciled';
  }
  if (reconciled > 0 && reconciled < total) {
    return 'partially_reconciled';
  }
  if (
    status === 'paid' ||
    status === 'partially_paid' ||
    status === 'payment_initiated' ||
    paid > 0
  ) {
    return 'paid_unreconciled';
  }
  return 'unreconciled';
}

function formatMaskedPayeeBank(payeeRecord, claim) {
  if (claim?.settlementMode === 'already_paid_acquittal') {
    return 'N/A (Already Paid)';
  }
  if (!payeeRecord) {
    return 'Not on file';
  }
  const bsb = typeof payeeRecord.maskedBsb === 'string' ? payeeRecord.maskedBsb : '';
  const acct = typeof payeeRecord.maskedAccount === 'string' ? payeeRecord.maskedAccount : '';
  const ver =
    payeeRecord.verificationStatus === 'verified'
      ? 'Verified'
      : payeeRecord.verificationStatus === 'suspended'
        ? 'Suspended'
        : 'Pending';
  if (bsb || acct) {
    return `${bsb || '***-***'} / ${acct || '****'} (${ver})`;
  }
  return `Masked (${ver})`;
}

function normalizeReportFilters(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};

  let financialYear = null;
  if (typeof input.financialYear === 'string' && input.financialYear.trim()) {
    const cleanFy = input.financialYear.trim().toUpperCase();
    if (cleanFy !== 'ALL') {
      const m = FY_PATTERN.exec(cleanFy);
      if (!m) {
        throw httpError(
          400,
          'financialYear must match FY2026-27 format or "all".',
          'invalid-financial-year'
        );
      }
      const startYear = Number(m[1]);
      const expectedEnd = String((startYear + 1) % 100).padStart(2, '0');
      if (m[2] !== expectedEnd) {
        throw httpError(
          400,
          `financialYear ${cleanFy} is inconsistent; expected FY${startYear}-${expectedEnd}.`,
          'invalid-financial-year'
        );
      }
      financialYear = cleanFy;
    }
  }

  let dateFrom = null;
  if (typeof input.dateFrom === 'string' && input.dateFrom.trim()) {
    const clean = input.dateFrom.trim();
    if (!ISO_DATE_PATTERN.test(clean)) {
      throw httpError(400, 'dateFrom must be YYYY-MM-DD.', 'invalid-date-range');
    }
    dateFrom = clean;
  }

  let dateTo = null;
  if (typeof input.dateTo === 'string' && input.dateTo.trim()) {
    const clean = input.dateTo.trim();
    if (!ISO_DATE_PATTERN.test(clean)) {
      throw httpError(400, 'dateTo must be YYYY-MM-DD.', 'invalid-date-range');
    }
    dateTo = clean;
  }

  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw httpError(400, 'dateFrom must be on or before dateTo.', 'invalid-date-range');
  }

  const portfolioId =
    typeof input.portfolioId === 'string' &&
    input.portfolioId.trim() &&
    input.portfolioId.trim() !== 'all'
      ? input.portfolioId.trim()
      : null;

  const eventId =
    typeof input.eventId === 'string' && input.eventId.trim() && input.eventId.trim() !== 'all'
      ? input.eventId.trim()
      : null;

  const supplierId =
    typeof input.supplierId === 'string' &&
    input.supplierId.trim() &&
    input.supplierId.trim() !== 'all'
      ? input.supplierId.trim()
      : null;

  const category =
    typeof input.category === 'string' && input.category.trim() && input.category.trim() !== 'all'
      ? input.category.trim()
      : null;

  let statuses = [];
  if (Array.isArray(input.statuses)) {
    statuses = input.statuses.map((s) => String(s || '').trim()).filter(Boolean);
  } else if (typeof input.status === 'string' && input.status.trim()) {
    const rawStatus = input.status.trim();
    if (rawStatus !== 'all') {
      statuses = rawStatus
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  for (const st of statuses) {
    if (!EXPENSE_STATUS_SET.has(st)) {
      throw httpError(400, `Unsupported status filter "${st}".`, 'invalid-status-filter');
    }
  }

  let settlementMode = null;
  if (
    typeof input.settlementMode === 'string' &&
    input.settlementMode.trim() &&
    input.settlementMode.trim() !== 'all'
  ) {
    const cleanMode = input.settlementMode.trim();
    if (!SETTLEMENT_MODE_SET.has(cleanMode)) {
      throw httpError(
        400,
        `Unsupported settlementMode filter "${cleanMode}".`,
        'invalid-settlement-mode'
      );
    }
    settlementMode = cleanMode;
  }

  let reconciliationState = null;
  if (
    typeof input.reconciliationState === 'string' &&
    input.reconciliationState.trim() &&
    input.reconciliationState.trim() !== 'all'
  ) {
    const cleanRec = input.reconciliationState.trim();
    if (!RECONCILIATION_STATE_SET.has(cleanRec)) {
      throw httpError(
        400,
        `Unsupported reconciliationState filter "${cleanRec}".`,
        'invalid-reconciliation-filter'
      );
    }
    reconciliationState = cleanRec;
  }

  const explicitIncludesExcluded = statuses.some((s) => DEFAULT_EXCLUDED_STATUSES.has(s));
  const includeDraftsWithdrawn =
    explicitIncludesExcluded ||
    input.includeDraftsWithdrawn === true ||
    String(input.includeDraftsWithdrawn || '').toLowerCase() === 'true';

  const search = typeof input.search === 'string' ? input.search.trim().slice(0, 120) : '';

  const rawGranularity =
    typeof input.granularity === 'string' && input.granularity.trim()
      ? input.granularity.trim()
      : 'claims';
  if (!REPORT_GRANULARITIES.includes(rawGranularity)) {
    throw httpError(400, 'granularity must be "claims" or "line_items".', 'invalid-granularity');
  }

  const page = Math.max(1, Number.parseInt(String(input.page ?? '1'), 10) || 1);
  const pageSize = Math.min(
    200,
    Math.max(1, Number.parseInt(String(input.pageSize ?? '50'), 10) || 50)
  );

  return {
    financialYear,
    dateFrom,
    dateTo,
    portfolioId,
    eventId,
    supplierId,
    category,
    statuses,
    settlementMode,
    reconciliationState,
    includeDraftsWithdrawn,
    search,
    granularity: rawGranularity,
    page,
    pageSize
  };
}

function validatePresetColumns(rawColumns, granularity) {
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    throw httpError(400, 'At least one export column is required.', 'invalid-preset-columns');
  }
  if (rawColumns.length > 40) {
    throw httpError(
      400,
      'An export preset may contain at most 40 columns.',
      'invalid-preset-columns'
    );
  }
  const seen = new Set();
  const normalized = [];
  for (const col of rawColumns) {
    const key = typeof col === 'string' ? col.trim() : String(col?.key || '').trim();
    const meta = FIELD_CATALOG_MAP.get(key);
    if (!meta) {
      throw httpError(400, `Unknown report column "${key}".`, 'invalid-preset-columns');
    }
    if (meta.granularity !== 'both' && meta.granularity !== granularity) {
      throw httpError(
        400,
        `Column "${key}" is only available for "${meta.granularity}" granularity.`,
        'invalid-preset-columns'
      );
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const customHeader =
      typeof col === 'object' && typeof col?.header === 'string' && col.header.trim()
        ? col.header.trim().slice(0, 60)
        : meta.defaultHeader;
    normalized.push({ key, header: customHeader });
  }
  if (normalized.length === 0) {
    throw httpError(400, 'At least one valid export column is required.', 'invalid-preset-columns');
  }
  return normalized;
}

function buildFilteredReportRows({
  claims = [],
  lineItemsByClaimId = new Map(),
  portfolioMap = new Map(),
  eventMap = new Map(),
  supplierMap = new Map(),
  payeeMap = new Map(),
  filters
}) {
  const f = normalizeReportFilters(filters);
  const searchLower = f.search ? f.search.toLowerCase() : '';

  const matchedClaims = [];
  const lineItemRows = [];

  for (const rawClaim of claims) {
    const claim = serializeClaim(rawClaim);
    const recState = deriveClaimReconciliationState(claim);

    // Status & default draft/withdrawn exclusion
    if (f.statuses.length > 0) {
      if (!f.statuses.includes(claim.status)) continue;
    } else if (!f.includeDraftsWithdrawn && DEFAULT_EXCLUDED_STATUSES.has(claim.status)) {
      continue;
    }

    if (f.financialYear && claim.financialYear !== f.financialYear) continue;
    if (f.dateFrom && (!claim.incurredDate || claim.incurredDate < f.dateFrom)) continue;
    if (f.dateTo && (!claim.incurredDate || claim.incurredDate > f.dateTo)) continue;
    if (f.portfolioId && claim.portfolioId !== f.portfolioId) continue;

    if (f.eventId) {
      if (f.eventId === '__none__') {
        if (claim.eventId) continue;
      } else if (claim.eventId !== f.eventId) {
        continue;
      }
    }

    if (f.supplierId && claim.supplierId !== f.supplierId) continue;
    if (f.settlementMode && claim.settlementMode !== f.settlementMode) continue;

    if (f.reconciliationState) {
      if (f.reconciliationState === 'unreconciled') {
        if (recState !== 'unreconciled' && recState !== 'paid_unreconciled') continue;
      } else if (recState !== f.reconciliationState) {
        continue;
      }
    }

    const claimLines = Array.isArray(lineItemsByClaimId.get(claim.id))
      ? [...lineItemsByClaimId.get(claim.id)].sort(
          (a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)
        )
      : [];

    if (f.category) {
      const hasMatchingCat = claimLines.some((li) => li.category === f.category);
      if (!hasMatchingCat) continue;
    }

    const supplier = claim.supplierId ? supplierMap.get(claim.supplierId) : null;
    const payee = claim.payeeVaultId ? payeeMap.get(claim.payeeVaultId) : null;
    const portfolioName = portfolioMap.get(claim.portfolioId) || claim.portfolioId || 'Unassigned';
    const eventTitle = claim.eventId ? eventMap.get(claim.eventId) || claim.eventId : '';
    const supplierName = claim.supplierName || supplier?.name || claim.claimantDisplayName || '';
    const supplierAbn = supplier?.abn || '';
    const distinctCategories = [...new Set(claimLines.map((li) => li.category).filter(Boolean))];
    const claimCategorySummary =
      distinctCategories.length > 0 ? distinctCategories.join(', ') : 'Uncategorised';

    if (searchLower) {
      const haystack = [
        claim.claimNumber,
        claim.description,
        supplierName,
        supplierAbn,
        claim.claimantDisplayName,
        claim.claimantEmail,
        claim.invoiceNumber,
        claim.purchaseRequestId,
        portfolioName,
        eventTitle,
        claimCategorySummary,
        ...claimLines.map((li) => `${li.category || ''} ${li.description || ''}`)
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(searchLower)) continue;
    }

    const totalCents = Math.max(0, Number(claim.totalAmountCents || 0));
    const gstCents = Math.max(0, Number(claim.totalGstCents || 0));
    const netExGstCents = Math.max(0, totalCents - gstCents);
    const paidCents = Math.max(0, Number(claim.paidAmountCents || 0));
    const reconciledCents = Math.max(0, Number(claim.reconciledAmountCents || 0));
    const outstandingCents = Math.max(0, totalCents - paidCents);
    const payeeBankMasked = formatMaskedPayeeBank(payee, claim);

    const claimRow = {
      rowType: 'claim',
      id: claim.id,
      claimId: claim.id,
      claimNumber: claim.claimNumber || claim.id,
      incurredDate: claim.incurredDate || '',
      financialYear: claim.financialYear || '',
      status: claim.status,
      statusLabel: STATUS_LABELS[claim.status] || claim.status,
      reconciliationState: recState,
      reconciliationStateLabel: RECONCILIATION_LABELS[recState] || recState,
      settlementMode: claim.settlementMode,
      settlementModeLabel: SETTLEMENT_MODE_LABELS[claim.settlementMode] || claim.settlementMode,
      portfolioId: claim.portfolioId || '',
      portfolioName,
      eventId: claim.eventId || null,
      eventTitle,
      category: claimCategorySummary,
      description: claim.description || '',
      claimDescription: claim.description || '',
      claimantName: claim.claimantDisplayName || claim.claimantEmail || '',
      claimantEmail: claim.claimantEmail || '',
      supplierId: claim.supplierId || null,
      supplierName,
      supplierAbn,
      invoiceNumber: claim.invoiceNumber || '',
      purchaseRequestId: claim.purchaseRequestId || '',
      amountCents: totalCents,
      gstCents,
      netExGstCents,
      paidAmountCents: paidCents,
      reconciledAmountCents: reconciledCents,
      outstandingAmountCents: outstandingCents,
      amountAud: formatAudDecimal(totalCents),
      gstAud: formatAudDecimal(gstCents),
      netExGstAud: formatAudDecimal(netExGstCents),
      paidAmountAud: formatAudDecimal(paidCents),
      reconciledAmountAud: formatAudDecimal(reconciledCents),
      outstandingAmountAud: formatAudDecimal(outstandingCents),
      payeeBankMasked,
      approvedByEmail: claim.approvedByEmail || '',
      approvedDate: isoDateOnly(claim.approvedAt),
      paidDate: isoDateOnly(claim.paidAt),
      ecMinutesRef: claim.constitutionalGate?.ecMinutesRef || '',
      paymentMethodNote: claim.paymentMethodNote || '',
      attachmentCount: Number(claim.attachmentCount || 0),
      lineItemCount: claimLines.length || Number(claim.lineItemCount || 0),
      _categoriesForBreakdown: claimLines.length > 0 ? claimLines : null
    };

    matchedClaims.push(claimRow);

    const matchingLines = f.category
      ? claimLines.filter((li) => li.category === f.category)
      : claimLines;

    if (matchingLines.length > 0) {
      matchingLines.forEach((li, idx) => {
        const liAmount = Math.max(0, Number(li.amountCents || 0));
        const liGst = Math.max(0, Number(li.gstCents || 0));
        const liNet = Math.max(0, liAmount - liGst);
        lineItemRows.push({
          ...claimRow,
          rowType: 'line_item',
          id: `${claim.id}:${li.id || idx + 1}`,
          lineItemId: li.id || `${idx + 1}`,
          lineItemIndex: idx + 1,
          category: li.category || 'Uncategorised',
          description: li.description || claim.description || '',
          amountCents: liAmount,
          gstCents: liGst,
          netExGstCents: liNet,
          amountAud: formatAudDecimal(liAmount),
          gstAud: formatAudDecimal(liGst),
          netExGstAud: formatAudDecimal(liNet)
        });
      });
    } else if (!f.category) {
      lineItemRows.push({
        ...claimRow,
        rowType: 'line_item',
        id: `${claim.id}:1`,
        lineItemId: '1',
        lineItemIndex: 1
      });
    }
  }

  // Deterministic sort: incurredDate desc, claimNumber desc, lineItemIndex asc
  const sortClaims = (a, b) => {
    const dCmp = (b.incurredDate || '').localeCompare(a.incurredDate || '');
    if (dCmp !== 0) return dCmp;
    return (b.claimNumber || '').localeCompare(a.claimNumber || '');
  };
  matchedClaims.sort(sortClaims);
  lineItemRows.sort((a, b) => {
    const base = sortClaims(a, b);
    if (base !== 0) return base;
    return Number(a.lineItemIndex || 0) - Number(b.lineItemIndex || 0);
  });

  // Compute integer-cents summary & breakdowns
  let totalAmountCents = 0;
  let totalGstCents = 0;
  let totalPaidCents = 0;
  let totalReconciledCents = 0;
  let totalOutstandingCents = 0;

  const byPortfolioMap = new Map();
  const byCategoryMap = new Map();
  const byStatusMap = new Map();
  const byReconciliationMap = new Map();

  for (const c of matchedClaims) {
    totalAmountCents += c.amountCents;
    totalGstCents += c.gstCents;
    totalPaidCents += c.paidAmountCents;
    totalReconciledCents += c.reconciledAmountCents;
    totalOutstandingCents += c.outstandingAmountCents;

    // Portfolio rollup
    const pKey = c.portfolioId || 'unassigned';
    const pEntry = byPortfolioMap.get(pKey) || {
      id: pKey,
      label: c.portfolioName,
      claimCount: 0,
      amountCents: 0,
      gstCents: 0,
      paidCents: 0,
      reconciledCents: 0
    };
    pEntry.claimCount += 1;
    pEntry.amountCents += c.amountCents;
    pEntry.gstCents += c.gstCents;
    pEntry.paidCents += c.paidAmountCents;
    pEntry.reconciledCents += c.reconciledAmountCents;
    byPortfolioMap.set(pKey, pEntry);

    // Status rollup
    const sEntry = byStatusMap.get(c.status) || {
      id: c.status,
      label: c.statusLabel,
      claimCount: 0,
      amountCents: 0
    };
    sEntry.claimCount += 1;
    sEntry.amountCents += c.amountCents;
    byStatusMap.set(c.status, sEntry);

    // Reconciliation rollup
    const rEntry = byReconciliationMap.get(c.reconciliationState) || {
      id: c.reconciliationState,
      label: c.reconciliationStateLabel,
      claimCount: 0,
      amountCents: 0,
      reconciledCents: 0
    };
    rEntry.claimCount += 1;
    rEntry.amountCents += c.amountCents;
    rEntry.reconciledCents += c.reconciledAmountCents;
    byReconciliationMap.set(c.reconciliationState, rEntry);
  }

  // Category rollup is line-item accurate (respecting category filter if set)
  for (const li of lineItemRows) {
    const catKey = li.category || 'Uncategorised';
    const catEntry = byCategoryMap.get(catKey) || {
      id: catKey,
      label: catKey,
      lineCount: 0,
      amountCents: 0,
      gstCents: 0
    };
    catEntry.lineCount += 1;
    catEntry.amountCents += li.amountCents;
    catEntry.gstCents += li.gstCents;
    byCategoryMap.set(catKey, catEntry);
  }

  const lineItemsTotalCents = lineItemRows.reduce((sum, li) => sum + li.amountCents, 0);
  const lineItemsGstCents = lineItemRows.reduce((sum, li) => sum + li.gstCents, 0);

  const byPortfolio = [...byPortfolioMap.values()].sort((a, b) => b.amountCents - a.amountCents);
  const byCategory = [...byCategoryMap.values()].sort((a, b) => b.amountCents - a.amountCents);
  const byStatus = [...byStatusMap.values()].sort((a, b) => b.amountCents - a.amountCents);
  const byReconciliation = [...byReconciliationMap.values()].sort(
    (a, b) => b.amountCents - a.amountCents
  );

  // Clean internal helper key before returning rows
  const cleanClaims = matchedClaims.map(({ _categoriesForBreakdown: _unused, ...rest }) => rest);
  const cleanLineItems = lineItemRows.map(({ _categoriesForBreakdown: _unused, ...rest }) => rest);

  const activeRows = f.granularity === 'line_items' ? cleanLineItems : cleanClaims;
  const displayAmountCents =
    f.granularity === 'line_items' && f.category ? lineItemsTotalCents : totalAmountCents;
  const displayGstCents =
    f.granularity === 'line_items' && f.category ? lineItemsGstCents : totalGstCents;

  return {
    filters: f,
    rows: activeRows,
    claims: cleanClaims,
    lineItems: cleanLineItems,
    summary: {
      granularity: f.granularity,
      claimCount: cleanClaims.length,
      lineItemCount: cleanLineItems.length,
      rowCount: activeRows.length,
      totalAmountCents: displayAmountCents,
      totalGstCents: displayGstCents,
      totalNetExGstCents: Math.max(0, displayAmountCents - displayGstCents),
      totalPaidCents,
      totalReconciledCents,
      totalOutstandingCents,
      byCategory,
      byPortfolio,
      byStatus,
      byReconciliation
    }
  };
}

function buildFilterSummaryText(
  filters,
  { portfolioMap = new Map(), eventMap = new Map(), supplierMap = new Map() } = {}
) {
  const parts = [];
  if (filters.financialYear) parts.push(`FY: ${filters.financialYear}`);
  if (filters.dateFrom || filters.dateTo) {
    parts.push(`Dates: ${filters.dateFrom || 'Start'} to ${filters.dateTo || 'Latest'}`);
  }
  if (filters.portfolioId) {
    parts.push(`Portfolio: ${portfolioMap.get(filters.portfolioId) || filters.portfolioId}`);
  }
  if (filters.eventId) {
    parts.push(
      `Event: ${filters.eventId === '__none__' ? 'Non-Event Claims' : eventMap.get(filters.eventId) || filters.eventId}`
    );
  }
  if (filters.supplierId) {
    const sup = supplierMap.get(filters.supplierId);
    parts.push(`Supplier: ${sup?.name || filters.supplierId}`);
  }
  if (filters.category) parts.push(`Category: ${filters.category}`);
  if (filters.statuses?.length) {
    parts.push(`Status: ${filters.statuses.map((s) => STATUS_LABELS[s] || s).join(', ')}`);
  } else if (!filters.includeDraftsWithdrawn) {
    parts.push('Excludes Draft & Withdrawn');
  }
  if (filters.settlementMode) {
    parts.push(`Mode: ${SETTLEMENT_MODE_LABELS[filters.settlementMode] || filters.settlementMode}`);
  }
  if (filters.reconciliationState) {
    parts.push(
      `Reconciliation: ${RECONCILIATION_LABELS[filters.reconciliationState] || filters.reconciliationState}`
    );
  }
  if (filters.search) parts.push(`Search: "${filters.search}"`);
  parts.push(`Granularity: ${filters.granularity === 'line_items' ? 'Line Items' : 'Claims'}`);
  return parts.join(' | ');
}

function resolveExportValue(row, colKey) {
  const meta = FIELD_CATALOG_MAP.get(colKey);
  if (!meta) return '';
  if (meta.type === 'money') {
    const centsMap = {
      amountAud: row.amountCents,
      gstAud: row.gstCents,
      netExGstAud: row.netExGstCents,
      paidAmountAud: row.paidAmountCents,
      reconciledAmountAud: row.reconciledAmountCents,
      outstandingAmountAud: row.outstandingAmountCents
    };
    return centsMap[colKey] ?? 0;
  }
  if (meta.type === 'integer') {
    return Number(row[colKey] ?? 0);
  }
  return row[colKey] ?? '';
}

function buildObaCsvBuffer({ rows, columns }) {
  const headerLine = columns
    .map((c) => escapeCsvCell(neutralizeSpreadsheetText(c.header)))
    .join(',');
  const lines = [headerLine];
  for (const row of rows) {
    const cells = columns.map((c) => {
      const meta = FIELD_CATALOG_MAP.get(c.key);
      const val = resolveExportValue(row, c.key);
      if (meta?.type === 'money') {
        return escapeCsvCell(formatAudDecimal(val));
      }
      if (meta?.type === 'integer') {
        return escapeCsvCell(String(Number(val || 0)));
      }
      return escapeCsvCell(neutralizeSpreadsheetText(val));
    });
    lines.push(cells.join(','));
  }
  return Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}

async function buildObaXlsxBuffer({
  rows,
  columns,
  summary,
  presetName,
  reportId,
  environment,
  generatedByEmail,
  generatedAtText,
  filterSummaryText
}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Muhammadi Welfare Association — Expenses Management';
  wb.created = new Date();

  const sheet = wb.addWorksheet('OBA Export', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  sheet.columns = columns.map((c) => {
    const meta = FIELD_CATALOG_MAP.get(c.key);
    let width = Math.max(14, Math.min(36, c.header.length + 4));
    if (c.key === 'description' || c.key === 'claimDescription') width = 36;
    if (c.key === 'payeeBankMasked' || c.key === 'supplierName') width = 26;
    if (meta?.type === 'money') width = 16;
    return {
      header: neutralizeSpreadsheetText(c.header),
      key: c.key,
      width
    };
  });

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF11603F' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 22;

  for (const row of rows) {
    const rowValues = {};
    for (const c of columns) {
      const meta = FIELD_CATALOG_MAP.get(c.key);
      const val = resolveExportValue(row, c.key);
      if (meta?.type === 'money') {
        rowValues[c.key] = centsToExcelNumber(val);
      } else if (meta?.type === 'integer') {
        rowValues[c.key] = Number(val || 0);
      } else {
        rowValues[c.key] = neutralizeSpreadsheetText(val);
      }
    }
    const added = sheet.addRow(rowValues);
    columns.forEach((c, idx) => {
      const meta = FIELD_CATALOG_MAP.get(c.key);
      if (meta?.type === 'money') {
        added.getCell(idx + 1).numFmt = '#,##0.00';
      } else if (meta?.type === 'integer') {
        added.getCell(idx + 1).numFmt = '#,##0';
      }
    });
  }

  // Totals row
  if (rows.length > 0) {
    const totalsValues = {};
    columns.forEach((c, idx) => {
      const meta = FIELD_CATALOG_MAP.get(c.key);
      if (idx === 0) {
        totalsValues[c.key] = `TOTAL (${rows.length} rows)`;
      } else if (meta?.type === 'money') {
        const sumCents = rows.reduce(
          (acc, r) => acc + Number(resolveExportValue(r, c.key) || 0),
          0
        );
        totalsValues[c.key] = centsToExcelNumber(sumCents);
      } else {
        totalsValues[c.key] = '';
      }
    });
    const totalRow = sheet.addRow(totalsValues);
    totalRow.font = { bold: true };
    totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F7F4' } };
    columns.forEach((c, idx) => {
      const meta = FIELD_CATALOG_MAP.get(c.key);
      if (meta?.type === 'money') {
        totalRow.getCell(idx + 1).numFmt = '#,##0.00';
      }
    });
  }

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: columns.length }
  };

  // Summary & Filters sheet
  const sumSheet = wb.addWorksheet('Summary & Filters');
  sumSheet.columns = [
    { key: 'a', width: 28 },
    { key: 'b', width: 24 },
    { key: 'c', width: 18 },
    { key: 'd', width: 18 }
  ];
  const titleRow = sumSheet.addRow([
    'Muhammadi Welfare Association — Operational Expenses Export (OBA Handoff)'
  ]);
  titleRow.font = { bold: true, size: 13, color: { argb: 'FF11603F' } };
  sumSheet.addRow(['Report Reference', reportId]);
  sumSheet.addRow(['Environment', environment === 'production' ? 'PRODUCTION' : 'UAT SANDBOX']);
  sumSheet.addRow(['Export Preset', neutralizeSpreadsheetText(presetName)]);
  sumSheet.addRow(['Generated By', neutralizeSpreadsheetText(generatedByEmail)]);
  sumSheet.addRow(['Generated At', generatedAtText]);
  sumSheet.addRow(['Active Filters', neutralizeSpreadsheetText(filterSummaryText)]);
  sumSheet.addRow([
    'Statutory Notice',
    'Operational Expense Report — OBA remains MWA authoritative statutory accounting ledger. Bank numbers masked.'
  ]);
  sumSheet.addRow([]);

  const kpiHead = sumSheet.addRow(['Metric', 'Value']);
  kpiHead.font = { bold: true };
  sumSheet.addRow(['Matched Claims', summary.claimCount]);
  sumSheet.addRow(['Matched Line Items', summary.lineItemCount]);
  const rTot = sumSheet.addRow([
    'Total Amount (AUD)',
    centsToExcelNumber(summary.totalAmountCents)
  ]);
  rTot.getCell(2).numFmt = '$#,##0.00';
  const rNet = sumSheet.addRow([
    'Net ex-GST (AUD)',
    centsToExcelNumber(summary.totalNetExGstCents)
  ]);
  rNet.getCell(2).numFmt = '$#,##0.00';
  const rGst = sumSheet.addRow(['Total GST (AUD)', centsToExcelNumber(summary.totalGstCents)]);
  rGst.getCell(2).numFmt = '$#,##0.00';
  const rPaid = sumSheet.addRow(['Total Paid (AUD)', centsToExcelNumber(summary.totalPaidCents)]);
  rPaid.getCell(2).numFmt = '$#,##0.00';
  const rRec = sumSheet.addRow([
    'Total Reconciled (AUD)',
    centsToExcelNumber(summary.totalReconciledCents)
  ]);
  rRec.getCell(2).numFmt = '$#,##0.00';
  const rOut = sumSheet.addRow([
    'Total Outstanding (AUD)',
    centsToExcelNumber(summary.totalOutstandingCents)
  ]);
  rOut.getCell(2).numFmt = '$#,##0.00';

  sumSheet.addRow([]);
  const catHead = sumSheet.addRow(['Category Breakdown', 'Line Items', 'GST (AUD)', 'Total (AUD)']);
  catHead.font = { bold: true };
  for (const c of summary.byCategory || []) {
    const r = sumSheet.addRow([
      neutralizeSpreadsheetText(c.label),
      c.lineCount,
      centsToExcelNumber(c.gstCents),
      centsToExcelNumber(c.amountCents)
    ]);
    r.getCell(3).numFmt = '$#,##0.00';
    r.getCell(4).numFmt = '$#,##0.00';
  }

  sumSheet.addRow([]);
  const portHead = sumSheet.addRow(['Portfolio Breakdown', 'Claims', 'Paid (AUD)', 'Total (AUD)']);
  portHead.font = { bold: true };
  for (const p of summary.byPortfolio || []) {
    const r = sumSheet.addRow([
      neutralizeSpreadsheetText(p.label),
      p.claimCount,
      centsToExcelNumber(p.paidCents),
      centsToExcelNumber(p.amountCents)
    ]);
    r.getCell(3).numFmt = '$#,##0.00';
    r.getCell(4).numFmt = '$#,##0.00';
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

function wrapTextLines(font, text, fontSize, maxWidth) {
  const clean = sanitizeWinAnsi(text).replace(/\s+/g, ' ').trim();
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // Hard-clip single very long token
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let slice = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(`${slice}${ch}...`, fontSize) <= maxWidth) {
            slice += ch;
          } else {
            break;
          }
        }
        current = slice ? `${slice}...` : word.slice(0, 8);
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function buildOperationalReportPdf({
  rows,
  summary,
  filters,
  reportId,
  environment,
  generatedByEmail,
  generatedByRoles = [],
  generatedAtText,
  filterSummaryText
}) {
  if (rows.length > MAX_PDF_ROWS) {
    throw httpError(
      400,
      `Filtered report has ${rows.length} rows, exceeding the ${MAX_PDF_ROWS}-row PDF limit. Narrow your filters or export CSV/XLSX for larger datasets.`,
      'pdf-row-limit-exceeded'
    );
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`MWA Operational Expenses Report ${reportId}`);
  pdfDoc.setAuthor('Muhammadi Welfare Association Inc.');
  pdfDoc.setSubject('Operational Expenses Report (Masked Bank Details Only)');
  pdfDoc.setCreator('MWA Expenses Management (pdf-lib vector engine)');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  let logoImage = null;
  const logoBytes = loadMwaLogoBytes();
  if (logoBytes) {
    try {
      logoImage = await pdfDoc.embedPng(logoBytes);
    } catch {
      logoImage = null;
    }
  }

  // A4 Landscape: 841.89 x 595.28 pt
  const pageWidth = 841.89;
  const pageHeight = 595.28;
  const marginX = 32;
  const marginBottom = 42;
  const contentWidth = pageWidth - marginX * 2;
  const isUat = environment !== 'production';

  const pages = [];
  let page = null;
  let y = 0;

  function startPage(isFirst = false) {
    page = pdfDoc.addPage([pageWidth, pageHeight]);
    pages.push(page);
    y = pageHeight - 28;

    // Top brand header strip
    const headerH = isFirst ? 52 : 34;
    page.drawRectangle({
      x: marginX,
      y: y - headerH,
      width: contentWidth,
      height: headerH,
      color: PDF_COLORS.primary
    });

    let titleX = marginX + 12;
    if (logoImage && isFirst) {
      const logoH = 34;
      const logoW = (logoImage.width / logoImage.height) * logoH;
      page.drawImage(logoImage, {
        x: marginX + 10,
        y: y - headerH + (headerH - logoH) / 2,
        width: logoW,
        height: logoH
      });
      titleX = marginX + 18 + logoW;
    }

    page.drawText(
      sanitizeWinAnsi(
        isFirst
          ? 'MUHAMMADI WELFARE ASSOCIATION — OPERATIONAL EXPENSES REPORT'
          : `MWA OPERATIONAL EXPENSES REPORT (${reportId}) — CONTINUED`
      ),
      {
        x: titleX,
        y: isFirst ? y - 22 : y - 21,
        size: isFirst ? 12 : 10,
        font: fontBold,
        color: PDF_COLORS.white
      }
    );

    if (isFirst) {
      const subText = sanitizeWinAnsi(
        `Ref: ${reportId}   |   Generated: ${generatedAtText}   |   By: ${generatedByEmail}${
          generatedByRoles.length ? ` (${generatedByRoles.join(', ')})` : ''
        }`
      );
      page.drawText(subText, {
        x: titleX,
        y: y - 38,
        size: 8,
        font: fontRegular,
        color: rgb(0.88, 0.96, 0.91)
      });
    }

    y -= headerH + 8;

    if (isUat && isFirst) {
      page.drawRectangle({
        x: marginX,
        y: y - 18,
        width: contentWidth,
        height: 18,
        color: PDF_COLORS.uatBg,
        borderColor: PDF_COLORS.uatInk,
        borderWidth: 0.6
      });
      page.drawText(
        sanitizeWinAnsi(
          'UAT SANDBOX PREVIEW — Non-production test dataset (_expensesUat_*). Masked payee bank details only.'
        ),
        {
          x: marginX + 8,
          y: y - 12.5,
          size: 8,
          font: fontBold,
          color: PDF_COLORS.uatInk
        }
      );
      y -= 24;
    }
  }

  function ensureSpace(neededHeight, onNewPage) {
    if (y - neededHeight < marginBottom) {
      startPage(false);
      if (typeof onNewPage === 'function') onNewPage();
    }
  }

  startPage(true);

  // Active Filter Criteria Box
  const filterLines = wrapTextLines(
    fontRegular,
    `Active Filters: ${filterSummaryText}`,
    8,
    contentWidth - 16
  );
  const filterBoxH = Math.max(20, filterLines.length * 11 + 8);
  page.drawRectangle({
    x: marginX,
    y: y - filterBoxH,
    width: contentWidth,
    height: filterBoxH,
    color: PDF_COLORS.softBg,
    borderColor: PDF_COLORS.line,
    borderWidth: 0.6
  });
  filterLines.forEach((line, idx) => {
    page.drawText(line, {
      x: marginX + 8,
      y: y - 12 - idx * 11,
      size: 8,
      font: idx === 0 ? fontBold : fontRegular,
      color: PDF_COLORS.ink
    });
  });
  y -= filterBoxH + 10;

  // Executive KPI Cards (6 across)
  const kpis = [
    {
      label: filters.granularity === 'line_items' ? 'MATCHED ROWS' : 'MATCHED CLAIMS',
      value:
        filters.granularity === 'line_items'
          ? `${summary.lineItemCount} lines (${summary.claimCount} claims)`
          : `${summary.claimCount} claims (${summary.lineItemCount} lines)`
    },
    { label: 'TOTAL AMOUNT', value: formatAudCents(summary.totalAmountCents) },
    { label: 'NET EX-GST', value: formatAudCents(summary.totalNetExGstCents) },
    { label: 'TOTAL GST', value: formatAudCents(summary.totalGstCents) },
    { label: 'PAID TO DATE', value: formatAudCents(summary.totalPaidCents) },
    { label: 'RECONCILED', value: formatAudCents(summary.totalReconciledCents) }
  ];
  const kpiGap = 8;
  const kpiW = (contentWidth - kpiGap * (kpis.length - 1)) / kpis.length;
  const kpiH = 38;
  kpis.forEach((kpi, idx) => {
    const x = marginX + idx * (kpiW + kpiGap);
    page.drawRectangle({
      x,
      y: y - kpiH,
      width: kpiW,
      height: kpiH,
      color: PDF_COLORS.white,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.7
    });
    page.drawText(sanitizeWinAnsi(kpi.label), {
      x: x + 7,
      y: y - 13,
      size: 6.8,
      font: fontBold,
      color: PDF_COLORS.muted
    });
    page.drawText(sanitizeWinAnsi(kpi.value), {
      x: x + 7,
      y: y - 28,
      size: idx === 0 ? 8.5 : 11,
      font: fontBold,
      color: PDF_COLORS.primary
    });
  });
  y -= kpiH + 14;

  // Three Side-by-Side Breakdown Tables: By Category, By Portfolio, By Status & Reconciliation
  const breakdownGap = 10;
  const colW = (contentWidth - breakdownGap * 2) / 3;
  const maxBreakdownRows = 6;

  const catItems = (summary.byCategory || []).slice(0, maxBreakdownRows);
  const portItems = (summary.byPortfolio || []).slice(0, maxBreakdownRows);
  const statusItems = (summary.byStatus || []).slice(0, maxBreakdownRows);
  const maxLines = Math.max(1, catItems.length, portItems.length, statusItems.length);
  const breakdownBoxH = 22 + maxLines * 14 + 6;

  ensureSpace(breakdownBoxH + 10);

  function drawMiniTable(x, title, items, countField) {
    page.drawRectangle({
      x,
      y: y - breakdownBoxH,
      width: colW,
      height: breakdownBoxH,
      color: PDF_COLORS.white,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.6
    });
    page.drawRectangle({
      x,
      y: y - 18,
      width: colW,
      height: 18,
      color: PDF_COLORS.softBg
    });
    page.drawText(sanitizeWinAnsi(title), {
      x: x + 6,
      y: y - 12.5,
      size: 7.5,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    if (items.length === 0) {
      page.drawText('No matching records', {
        x: x + 6,
        y: y - 31,
        size: 7.5,
        font: fontRegular,
        color: PDF_COLORS.muted
      });
      return;
    }
    items.forEach((item, idx) => {
      const rowY = y - 30 - idx * 14;
      const amtStr = formatAudCents(item.amountCents);
      const amtWidth = fontBold.widthOfTextAtSize(amtStr, 7.5);
      const labelMax = colW - amtWidth - 18;
      const labelLines = wrapTextLines(
        fontRegular,
        `${item.label} (${item[countField] ?? 0})`,
        7.5,
        labelMax
      );
      page.drawText(labelLines[0] || '', {
        x: x + 6,
        y: rowY,
        size: 7.5,
        font: fontRegular,
        color: PDF_COLORS.ink
      });
      page.drawText(amtStr, {
        x: x + colW - amtWidth - 6,
        y: rowY,
        size: 7.5,
        font: fontBold,
        color: PDF_COLORS.ink
      });
    });
  }

  drawMiniTable(marginX, 'BY CATEGORY (LINE-ITEM ACCURATE)', catItems, 'lineCount');
  drawMiniTable(marginX + colW + breakdownGap, 'BY PORTFOLIO', portItems, 'claimCount');
  drawMiniTable(marginX + (colW + breakdownGap) * 2, 'BY CLAIM STATUS', statusItems, 'claimCount');
  y -= breakdownBoxH + 14;

  // Full-Dataset Itemised Register Table
  const isLineMode = filters.granularity === 'line_items';
  const tableCols = isLineMode
    ? [
        { key: 'incurredDate', label: 'Date', width: 58, align: 'left' },
        { key: 'claimNumber', label: 'Claim #', width: 76, align: 'left' },
        { key: 'portfolioName', label: 'Portfolio', width: 88, align: 'left' },
        { key: 'category', label: 'Category', width: 92, align: 'left' },
        { key: 'supplierName', label: 'Supplier / Payee', width: 98, align: 'left' },
        { key: 'description', label: 'Line Description', width: 130, align: 'left' },
        { key: 'statusLabel', label: 'Status / Recon', width: 82, align: 'left' },
        { key: 'gstAud', label: 'GST', width: 50, align: 'right' },
        { key: 'amountAud', label: 'Amount', width: 58, align: 'right' },
        { key: 'payeeBankMasked', label: 'Bank (Masked)', width: 45.89, align: 'left' }
      ]
    : [
        { key: 'incurredDate', label: 'Date', width: 56, align: 'left' },
        { key: 'claimNumber', label: 'Claim #', width: 76, align: 'left' },
        { key: 'portfolioName', label: 'Portfolio / Event', width: 94, align: 'left' },
        { key: 'supplierName', label: 'Supplier / Payee', width: 96, align: 'left' },
        { key: 'description', label: 'Description', width: 126, align: 'left' },
        { key: 'statusLabel', label: 'Status', width: 66, align: 'left' },
        { key: 'reconciliationStateLabel', label: 'Reconciliation', width: 72, align: 'left' },
        { key: 'gstAud', label: 'GST', width: 48, align: 'right' },
        { key: 'amountAud', label: 'Total', width: 58, align: 'right' },
        { key: 'paidAmountAud', label: 'Paid', width: 54, align: 'right' },
        { key: 'payeeBankMasked', label: 'Bank', width: 31.89, align: 'left' }
      ];

  function drawTableHeader() {
    page.drawText(
      sanitizeWinAnsi(
        isLineMode
          ? `ITEMISED LINE-ITEM REGISTER (${rows.length} ROWS)`
          : `ITEMISED EXPENSE CLAIM REGISTER (${rows.length} CLAIMS)`
      ),
      {
        x: marginX,
        y: y - 9,
        size: 8.5,
        font: fontBold,
        color: PDF_COLORS.primary
      }
    );
    y -= 15;

    const thH = 18;
    page.drawRectangle({
      x: marginX,
      y: y - thH,
      width: contentWidth,
      height: thH,
      color: PDF_COLORS.primary
    });
    let cx = marginX;
    for (const col of tableCols) {
      const lbl = sanitizeWinAnsi(col.label);
      const tx =
        col.align === 'right' ? cx + col.width - fontBold.widthOfTextAtSize(lbl, 7.2) - 4 : cx + 4;
      page.drawText(lbl, {
        x: tx,
        y: y - 12.2,
        size: 7.2,
        font: fontBold,
        color: PDF_COLORS.white
      });
      cx += col.width;
    }
    y -= thH;
  }

  ensureSpace(46);
  drawTableHeader();

  if (rows.length === 0) {
    page.drawRectangle({
      x: marginX,
      y: y - 24,
      width: contentWidth,
      height: 24,
      color: PDF_COLORS.softBg,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.5
    });
    page.drawText('No expense records matched the selected filter criteria.', {
      x: marginX + 10,
      y: y - 15,
      size: 8,
      font: fontRegular,
      color: PDF_COLORS.muted
    });
    y -= 24;
  } else {
    rows.forEach((row, idx) => {
      const cellTexts = tableCols.map((col) => {
        if (col.key === 'amountAud') return formatAudCents(row.amountCents);
        if (col.key === 'gstAud') return formatAudCents(row.gstCents);
        if (col.key === 'paidAmountAud') return formatAudCents(row.paidAmountCents);
        if (col.key === 'portfolioName' && !isLineMode && row.eventTitle) {
          return `${row.portfolioName} / ${row.eventTitle}`;
        }
        if (col.key === 'statusLabel' && isLineMode) {
          return `${row.statusLabel} (${row.reconciliationStateLabel})`;
        }
        if (col.key === 'payeeBankMasked') {
          if (row.settlementMode === 'already_paid_acquittal') return 'N/A';
          return row.payeeBankMasked.includes('Verified')
            ? 'Ver.'
            : row.payeeBankMasked.includes('Pending')
              ? 'Pend.'
              : 'None';
        }
        return String(row[col.key] ?? '');
      });

      const wrappedCells = tableCols.map((col, cIdx) => {
        const lines = wrapTextLines(fontRegular, cellTexts[cIdx], 7, col.width - 6);
        return lines.slice(0, 2);
      });
      const maxCellLines = Math.max(1, ...wrappedCells.map((l) => l.length));
      const rowH = maxCellLines * 9.5 + 6;

      ensureSpace(rowH + 4, () => {
        drawTableHeader();
      });

      if (idx % 2 === 1) {
        page.drawRectangle({
          x: marginX,
          y: y - rowH,
          width: contentWidth,
          height: rowH,
          color: PDF_COLORS.zebraBg
        });
      }
      page.drawLine({
        start: { x: marginX, y: y - rowH },
        end: { x: marginX + contentWidth, y: y - rowH },
        thickness: 0.35,
        color: PDF_COLORS.line
      });

      let cx = marginX;
      tableCols.forEach((col, cIdx) => {
        const lines = wrappedCells[cIdx];
        const isBoldCol = col.key === 'claimNumber' || col.key === 'amountAud';
        const usedFont = isBoldCol ? fontBold : fontRegular;
        lines.forEach((line, lIdx) => {
          const tx =
            col.align === 'right'
              ? cx + col.width - usedFont.widthOfTextAtSize(line, 7) - 4
              : cx + 4;
          page.drawText(line, {
            x: tx,
            y: y - 10 - lIdx * 9.5,
            size: 7,
            font: usedFont,
            color: PDF_COLORS.ink
          });
        });
        cx += col.width;
      });
      y -= rowH;
    });

    // Grand total row
    ensureSpace(22, () => {
      drawTableHeader();
    });
    const totH = 20;
    page.drawRectangle({
      x: marginX,
      y: y - totH,
      width: contentWidth,
      height: totH,
      color: PDF_COLORS.softBg,
      borderColor: PDF_COLORS.primary,
      borderWidth: 0.7
    });
    page.drawText(
      sanitizeWinAnsi(`GRAND TOTAL (${rows.length} ${isLineMode ? 'line items' : 'claims'})`),
      {
        x: marginX + 6,
        y: y - 13,
        size: 7.8,
        font: fontBold,
        color: PDF_COLORS.primary
      }
    );
    let cx = marginX;
    for (const col of tableCols) {
      let totalVal = '';
      if (col.key === 'gstAud') totalVal = formatAudCents(summary.totalGstCents);
      if (col.key === 'amountAud') totalVal = formatAudCents(summary.totalAmountCents);
      if (col.key === 'paidAmountAud') totalVal = formatAudCents(summary.totalPaidCents);
      if (totalVal) {
        const tx = cx + col.width - fontBold.widthOfTextAtSize(totalVal, 7.6) - 4;
        page.drawText(totalVal, {
          x: tx,
          y: y - 13,
          size: 7.6,
          font: fontBold,
          color: PDF_COLORS.primary
        });
      }
      cx += col.width;
    }
    y -= totH;
  }

  // Stamp consistent footers on all pages
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    p.drawLine({
      start: { x: marginX, y: 28 },
      end: { x: pageWidth - marginX, y: 28 },
      thickness: 0.5,
      color: PDF_COLORS.line
    });
    p.drawText(
      sanitizeWinAnsi(
        "Operational Expense Report — OBA remains MWA's authoritative statutory accounting ledger. Bank details masked."
      ),
      {
        x: marginX,
        y: 16,
        size: 7,
        font: fontRegular,
        color: PDF_COLORS.muted
      }
    );
    const pageTag = sanitizeWinAnsi(`${reportId}  |  Page ${idx + 1} of ${totalPages}`);
    const tagW = fontBold.widthOfTextAtSize(pageTag, 7);
    p.drawText(pageTag, {
      x: pageWidth - marginX - tagW,
      y: 16,
      size: 7,
      font: fontBold,
      color: PDF_COLORS.muted
    });
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

// ---------------------------------------------------------------------------
// Firestore-Backed Dataset & Preset Services
// ---------------------------------------------------------------------------

async function loadPortfoliosMap(db) {
  const map = new Map();
  try {
    const snap = await db.collection('departments').get();
    snap.forEach((docSnap) => {
      const data = docSnap.data() || {};
      const name =
        typeof data.name === 'string' && data.name.trim() ? data.name.trim() : docSnap.id;
      map.set(docSnap.id, name);
    });
  } catch {
    // Non-fatal fallback
  }
  return map;
}

async function loadReportContextMaps(db, env) {
  const [claimsSnap, lineItemsSnap, suppliersSnap, payeeSnap, portfolioMap, calendarEvents] =
    await Promise.all([
      db.collection(expensesCollection('expenses', env)).get(),
      db.collection(expensesCollection('lineItems', env)).get(),
      db.collection(expensesCollection('suppliers', env)).get(),
      db.collection(expensesCollection('payeeVault', env)).get(),
      loadPortfoliosMap(db),
      loadCalendarEvents(db).catch(() => [])
    ]);

  const claims = [];
  const availableFySet = new Set();
  const availableCatSet = new Set();

  claimsSnap.forEach((d) => {
    const data = { id: d.id, ...d.data() };
    claims.push(data);
    if (data.financialYear) availableFySet.add(data.financialYear);
  });

  const lineItemsByClaimId = new Map();
  lineItemsSnap.forEach((d) => {
    const li = { id: d.id, ...d.data() };
    if (li.category) availableCatSet.add(li.category);
    const expId = li.expenseId;
    if (!expId) return;
    if (!lineItemsByClaimId.has(expId)) lineItemsByClaimId.set(expId, []);
    lineItemsByClaimId.get(expId).push(li);
  });

  const supplierMap = new Map();
  const suppliersList = [];
  suppliersSnap.forEach((d) => {
    const data = { id: d.id, ...d.data() };
    supplierMap.set(d.id, data);
    suppliersList.push({
      id: d.id,
      name: data.name || d.id,
      abn: data.abn || null,
      status: data.status || 'active'
    });
  });
  suppliersList.sort((a, b) => a.name.localeCompare(b.name, 'en-AU'));

  // Strictly read MASKED fields only from payeeVault — NEVER ciphertext/iv/authTag.
  const payeeMap = new Map();
  payeeSnap.forEach((d) => {
    const data = d.data() || {};
    payeeMap.set(d.id, {
      id: d.id,
      maskedBsb: typeof data.maskedBsb === 'string' ? data.maskedBsb : '',
      maskedAccount: typeof data.maskedAccount === 'string' ? data.maskedAccount : '',
      verificationStatus: data.verificationStatus || 'pending_verification'
    });
  });

  const eventMap = new Map();
  for (const ev of calendarEvents) {
    eventMap.set(ev.id, ev.title || ev.id);
  }

  return {
    claims,
    lineItemsByClaimId,
    portfolioMap,
    eventMap,
    supplierMap,
    payeeMap,
    filterOptions: {
      financialYears: [...availableFySet].sort().reverse(),
      categories: [...availableCatSet].sort((a, b) => a.localeCompare(b, 'en-AU')),
      suppliers: suppliersList,
      events: calendarEvents
    }
  };
}

async function loadObaPresetsDocument(db, env) {
  const ref = db.collection(expensesCollection('settings', env)).doc(OBA_PRESETS_DOC_ID);
  const snap = await ref.get();
  if (!snap.exists) {
    return {
      version: 0,
      customPresets: [],
      updatedAt: null,
      updatedByEmail: null
    };
  }
  const data = snap.data() || {};
  const customPresets = Array.isArray(data.presets)
    ? data.presets.map((p) => ({
        id: String(p.id || ''),
        name: String(p.name || ''),
        description: typeof p.description === 'string' ? p.description : '',
        granularity: p.granularity === 'line_items' ? 'line_items' : 'claims',
        builtIn: false,
        active: p.active !== false,
        columns: Array.isArray(p.columns) ? p.columns : [],
        updatedAt: serializeTimestamp(p.updatedAt),
        updatedByEmail: p.updatedByEmail || null
      }))
    : [];
  return {
    version: Number(data.version ?? 1),
    customPresets,
    updatedAt: serializeTimestamp(data.updatedAt),
    updatedByEmail: data.updatedByEmail || null
  };
}

async function listObaExportPresets(db, actor, { env = process.env } = {}) {
  assertCapability(actor, CAPABILITIES.REPORTS_READ_FILTERED);
  const doc = await loadObaPresetsDocument(db, env);
  const activeCustom = doc.customPresets.filter((p) => p.active !== false);
  return {
    presets: [...BUILTIN_OBA_PRESETS, ...activeCustom],
    version: doc.version,
    fieldCatalog: REPORT_FIELD_CATALOG
  };
}

async function saveObaExportPreset(
  db,
  {
    actor,
    presetId = null,
    name,
    description = '',
    granularity = 'claims',
    columns,
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.SETTINGS_MANAGE);
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > 80) {
    throw httpError(400, 'Preset name must be 1..80 characters.', 'invalid-preset-name');
  }
  if (!REPORT_GRANULARITIES.includes(granularity)) {
    throw httpError(400, 'granularity must be "claims" or "line_items".', 'invalid-granularity');
  }
  const cleanColumns = validatePresetColumns(columns, granularity);
  const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 240) : '';

  if (presetId && BUILTIN_PRESET_MAP.has(presetId)) {
    throw httpError(
      400,
      'Built-in OBA presets cannot be overwritten; save a new custom preset instead.',
      'builtin-preset-immutable'
    );
  }

  const idemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const settingsRef = db.collection(expensesCollection('settings', env)).doc(OBA_PRESETS_DOC_ID);
  const envName = expensesEnvironment(env);
  const actorEmail = normalizeEmail(actor.email);

  const payloadHash = idemKey
    ? hashIdempotencyPayload({
        op: 'obaPreset.save',
        presetId: presetId || null,
        name: cleanName,
        description: cleanDesc,
        granularity,
        columns: cleanColumns
      })
    : null;

  return db.runTransaction(async (tx) => {
    let idemRef = null;
    if (idemKey) {
      idemRef = db.collection(expensesCollection('idempotency', env)).doc(
        buildIdempotencyDocId({
          scope: `obaPreset.save:${OBA_PRESETS_DOC_ID}`,
          actorUid: actor.uid || actorEmail,
          idempotencyKey: idemKey
        })
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data();
        if (prev.requestHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key was already used with a different preset payload.',
            'idempotency-conflict'
          );
        }
        return prev.response;
      }
    }

    const snap = await tx.get(settingsRef);
    const existing = snap.exists ? snap.data() || {} : {};
    const currentVersion = snap.exists ? Number(existing.version ?? 1) : 0;

    if (expectedVersion !== null && expectedVersion !== currentVersion) {
      throw httpError(
        409,
        `OBA presets changed concurrently (expected v${expectedVersion}, found v${currentVersion}). Reload and try again.`,
        'version-conflict'
      );
    }

    const presets = Array.isArray(existing.presets) ? [...existing.presets] : [];
    const nowIso = new Date().toISOString();
    let targetId = presetId ? String(presetId).trim() : null;
    let action = 'report.preset_created';

    if (targetId) {
      const idx = presets.findIndex((p) => p.id === targetId);
      if (idx === -1) {
        throw httpError(404, 'OBA export preset not found.', 'not-found');
      }
      presets[idx] = {
        ...presets[idx],
        name: cleanName,
        description: cleanDesc,
        granularity,
        active: true,
        columns: cleanColumns,
        updatedAt: nowIso,
        updatedByEmail: actorEmail
      };
      action = 'report.preset_updated';
    } else {
      const activeCount = presets.filter((p) => p.active !== false).length;
      if (activeCount >= MAX_CUSTOM_PRESETS) {
        throw httpError(
          400,
          `At most ${MAX_CUSTOM_PRESETS} active custom OBA presets are supported.`,
          'preset-limit-reached'
        );
      }
      targetId = `custom_${randomBytes(4).toString('hex')}`;
      presets.push({
        id: targetId,
        name: cleanName,
        description: cleanDesc,
        granularity,
        active: true,
        columns: cleanColumns,
        createdAt: nowIso,
        createdByEmail: actorEmail,
        updatedAt: nowIso,
        updatedByEmail: actorEmail
      });
    }

    const nextVersion = currentVersion + 1;
    tx.set(
      settingsRef,
      {
        schemaVersion: SCHEMA_VERSION,
        environment: envName,
        presets,
        version: nextVersion,
        updatedAt: FieldValue.serverTimestamp(),
        updatedByUid: actor.uid || null,
        updatedByEmail: actorEmail
      },
      { merge: true }
    );

    const savedPreset = presets.find((p) => p.id === targetId);
    writeFinanceAuditInTx(
      tx,
      db,
      {
        environment: envName,
        entityType: 'reports',
        entityId: targetId,
        entityVersion: nextVersion,
        action,
        actor,
        idempotencyKey: idemKey,
        note: `${action === 'report.preset_created' ? 'Created' : 'Updated'} OBA preset "${cleanName}" (${granularity}, ${cleanColumns.length} columns)`,
        after: {
          presetId: targetId,
          presetName: cleanName,
          granularity,
          columnCount: cleanColumns.length
        }
      },
      env
    );

    const response = {
      preset: { ...savedPreset, builtIn: false },
      version: nextVersion,
      presets: [
        ...BUILTIN_OBA_PRESETS,
        ...presets.filter((p) => p.active !== false).map((p) => ({ ...p, builtIn: false }))
      ]
    };

    if (idemRef) {
      tx.set(idemRef, {
        schemaVersion: SCHEMA_VERSION,
        requestHash: payloadHash,
        response,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return response;
  });
}

async function archiveObaExportPreset(
  db,
  { actor, presetId, expectedVersion = null, idempotencyKey = null, env = process.env }
) {
  assertCapability(actor, CAPABILITIES.SETTINGS_MANAGE);
  const cleanId = typeof presetId === 'string' ? presetId.trim() : '';
  if (!cleanId) throw httpError(400, 'presetId is required.', 'invalid-preset-id');
  if (BUILTIN_PRESET_MAP.has(cleanId)) {
    throw httpError(400, 'Built-in OBA presets cannot be archived.', 'builtin-preset-immutable');
  }

  const idemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const settingsRef = db.collection(expensesCollection('settings', env)).doc(OBA_PRESETS_DOC_ID);
  const envName = expensesEnvironment(env);
  const actorEmail = normalizeEmail(actor.email);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(settingsRef);
    if (!snap.exists) {
      throw httpError(404, 'OBA export preset not found.', 'not-found');
    }
    const existing = snap.data() || {};
    const currentVersion = Number(existing.version ?? 1);
    if (expectedVersion !== null && expectedVersion !== currentVersion) {
      throw httpError(
        409,
        `OBA presets changed concurrently (expected v${expectedVersion}, found v${currentVersion}).`,
        'version-conflict'
      );
    }

    const presets = Array.isArray(existing.presets) ? [...existing.presets] : [];
    const idx = presets.findIndex((p) => p.id === cleanId && p.active !== false);
    if (idx === -1) {
      throw httpError(404, 'Active OBA export preset not found.', 'not-found');
    }

    presets[idx] = {
      ...presets[idx],
      active: false,
      archivedAt: new Date().toISOString(),
      archivedByEmail: actorEmail
    };

    const nextVersion = currentVersion + 1;
    tx.set(
      settingsRef,
      {
        schemaVersion: SCHEMA_VERSION,
        environment: envName,
        presets,
        version: nextVersion,
        updatedAt: FieldValue.serverTimestamp(),
        updatedByUid: actor.uid || null,
        updatedByEmail: actorEmail
      },
      { merge: true }
    );

    writeFinanceAuditInTx(
      tx,
      db,
      {
        environment: envName,
        entityType: 'reports',
        entityId: cleanId,
        entityVersion: nextVersion,
        action: 'report.preset_archived',
        actor,
        idempotencyKey: idemKey,
        note: `Archived OBA preset "${presets[idx].name}"`,
        after: { presetId: cleanId, presetName: presets[idx].name, active: false }
      },
      env
    );

    return {
      archivedPresetId: cleanId,
      version: nextVersion,
      presets: [
        ...BUILTIN_OBA_PRESETS,
        ...presets.filter((p) => p.active !== false).map((p) => ({ ...p, builtIn: false }))
      ]
    };
  });
}

async function queryExpensesReport(db, actor, rawFilters = {}, { env = process.env } = {}) {
  assertCapability(actor, CAPABILITIES.REPORTS_READ_FILTERED);
  const filters = normalizeReportFilters(rawFilters);
  const [ctx, presetsDoc] = await Promise.all([
    loadReportContextMaps(db, env),
    loadObaPresetsDocument(db, env)
  ]);

  const result = buildFilteredReportRows({ ...ctx, filters });
  const totalRows = result.rows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / filters.pageSize));
  const safePage = Math.min(filters.page, totalPages);
  const start = (safePage - 1) * filters.pageSize;
  const pageRows = result.rows.slice(start, start + filters.pageSize);

  return {
    filters: { ...result.filters, page: safePage },
    summary: result.summary,
    pagination: {
      page: safePage,
      pageSize: filters.pageSize,
      totalRows,
      totalPages
    },
    rows: pageRows,
    filterOptions: ctx.filterOptions,
    presets: [
      ...BUILTIN_OBA_PRESETS,
      ...presetsDoc.customPresets.filter((p) => p.active !== false)
    ],
    presetsVersion: presetsDoc.version,
    fieldCatalog: REPORT_FIELD_CATALOG
  };
}

async function exportExpensesReport(
  db,
  {
    actor,
    format,
    filters = {},
    presetId = null,
    columnsOverride = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.REPORTS_READ_FILTERED);
  const cleanFormat = typeof format === 'string' ? format.trim().toLowerCase() : '';
  if (!REPORT_FORMATS.includes(cleanFormat)) {
    throw httpError(400, 'format must be "pdf", "csv", or "xlsx".', 'invalid-export-format');
  }

  const normalizedFilters = normalizeReportFilters(filters);
  const [ctx, presetsDoc] = await Promise.all([
    loadReportContextMaps(db, env),
    loadObaPresetsDocument(db, env)
  ]);

  // Resolve preset (for CSV/XLSX; optional granularity override)
  const allPresets = [
    ...BUILTIN_OBA_PRESETS,
    ...presetsDoc.customPresets.filter((p) => p.active !== false)
  ];

  let selectedPreset = null;
  if (presetId) {
    selectedPreset = allPresets.find((p) => p.id === presetId);
    if (!selectedPreset) {
      throw httpError(404, `OBA export preset "${presetId}" not found.`, 'preset-not-found');
    }
  } else {
    selectedPreset =
      normalizedFilters.granularity === 'line_items'
        ? BUILTIN_PRESET_MAP.get('oba_line_item_coding')
        : BUILTIN_PRESET_MAP.get('oba_claim_register');
  }

  const effectiveGranularity =
    cleanFormat === 'pdf'
      ? normalizedFilters.granularity
      : filters?.granularity
        ? normalizedFilters.granularity
        : selectedPreset.granularity;

  const effectiveFilters = { ...normalizedFilters, granularity: effectiveGranularity };
  const result = buildFilteredReportRows({ ...ctx, filters: effectiveFilters });

  if (result.rows.length > MAX_EXPORT_ROWS) {
    throw httpError(
      400,
      `Matched ${result.rows.length} rows, exceeding the ${MAX_EXPORT_ROWS}-row synchronous export cap. Narrow your filters.`,
      'export-row-limit-exceeded'
    );
  }

  const columns =
    cleanFormat === 'pdf'
      ? []
      : Array.isArray(columnsOverride) && columnsOverride.length > 0
        ? validatePresetColumns(columnsOverride, effectiveGranularity)
        : validatePresetColumns(
            selectedPreset.granularity === effectiveGranularity
              ? selectedPreset.columns
              : (effectiveGranularity === 'line_items'
                  ? BUILTIN_PRESET_MAP.get('oba_line_item_coding')
                  : BUILTIN_PRESET_MAP.get('oba_claim_register')
                ).columns,
            effectiveGranularity
          );

  const now = new Date();
  const reportId = buildReportId(now);
  const envName = expensesEnvironment(env);
  const generatedAtText = formatSydneyTimestamp(now);
  const filterSummaryText = buildFilterSummaryText(effectiveFilters, ctx);
  const actorEmail = normalizeEmail(actor.email);

  let buffer;
  let contentType;
  let ext;

  if (cleanFormat === 'csv') {
    buffer = buildObaCsvBuffer({ rows: result.rows, columns });
    contentType = 'text/csv; charset=utf-8';
    ext = 'csv';
  } else if (cleanFormat === 'xlsx') {
    buffer = await buildObaXlsxBuffer({
      rows: result.rows,
      columns,
      summary: result.summary,
      presetName: selectedPreset.name,
      reportId,
      environment: envName,
      generatedByEmail: actorEmail,
      generatedAtText,
      filterSummaryText
    });
    contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    ext = 'xlsx';
  } else {
    buffer = await buildOperationalReportPdf({
      rows: result.rows,
      summary: result.summary,
      filters: effectiveFilters,
      reportId,
      environment: envName,
      generatedByEmail: actorEmail,
      generatedByRoles: Array.isArray(actor.roles) ? actor.roles : [],
      generatedAtText,
      filterSummaryText
    });
    contentType = 'application/pdf';
    ext = 'pdf';
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const fyTag = effectiveFilters.financialYear ? `-${effectiveFilters.financialYear}` : '';
  const granTag = effectiveGranularity === 'line_items' ? 'LineItems' : 'Claims';
  const fileName = `MWA-Expenses-Report${fyTag}-${granTag}-${reportId}.${ext}`;

  const auditMetadata = {
    format: cleanFormat,
    granularity: effectiveGranularity,
    presetId: cleanFormat === 'pdf' ? null : selectedPreset.id,
    presetName: cleanFormat === 'pdf' ? null : selectedPreset.name,
    filters: {
      financialYear: effectiveFilters.financialYear,
      dateFrom: effectiveFilters.dateFrom,
      dateTo: effectiveFilters.dateTo,
      portfolioId: effectiveFilters.portfolioId,
      eventId: effectiveFilters.eventId,
      supplierId: effectiveFilters.supplierId,
      category: effectiveFilters.category,
      statuses: effectiveFilters.statuses,
      settlementMode: effectiveFilters.settlementMode,
      reconciliationState: effectiveFilters.reconciliationState,
      includeDraftsWithdrawn: effectiveFilters.includeDraftsWithdrawn,
      hasSearch: Boolean(effectiveFilters.search)
    },
    claimCount: result.summary.claimCount,
    rowCount: result.rows.length,
    totalAmountCents: result.summary.totalAmountCents,
    sha256,
    fileName
  };
  assertNoPlaintextBankSecrets(auditMetadata, 'reportExportAudit');

  const idemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  await db.runTransaction(async (tx) => {
    writeFinanceAuditInTx(
      tx,
      db,
      {
        environment: envName,
        entityType: 'reports',
        entityId: reportId,
        entityVersion: 1,
        action: 'report.exported',
        actor,
        idempotencyKey: idemKey,
        note: `Exported ${cleanFormat.toUpperCase()} report (${result.rows.length} rows, ${granTag})`,
        after: auditMetadata
      },
      env
    );
  });

  return {
    reportId,
    format: cleanFormat,
    contentType,
    fileName,
    sha256,
    rowCount: result.rows.length,
    claimCount: result.summary.claimCount,
    totalAmountCents: result.summary.totalAmountCents,
    buffer
  };
}

module.exports = {
  REPORT_GRANULARITIES,
  REPORT_FORMATS,
  RECONCILIATION_FILTER_STATES,
  REPORT_FIELD_CATALOG,
  BUILTIN_OBA_PRESETS,
  OBA_PRESETS_DOC_ID,
  neutralizeSpreadsheetText,
  deriveClaimReconciliationState,
  normalizeReportFilters,
  validatePresetColumns,
  buildFilteredReportRows,
  buildFilterSummaryText,
  buildObaCsvBuffer,
  buildObaXlsxBuffer,
  buildOperationalReportPdf,
  listObaExportPresets,
  saveObaExportPreset,
  archiveObaExportPreset,
  queryExpensesReport,
  exportExpensesReport
};
