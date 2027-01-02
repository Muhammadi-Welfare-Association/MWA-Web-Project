'use strict';

// Server-Side Streaming R2 ZIP + SHA-256 manifest.csv Backup Jobs Service (#191 / VS-18).
// - Runs inside `expensesDocumentsApi` (1GiB, R2-only secrets — zero payee vault decryption keys).
// - Trigger & ZIP download strictly gated by `backups.export` (`Treasurer` & `Super Admin`);
//   read-only job history also visible to `audit.read` (`Auditor`, `President`, `Secretary`).
// - Never reads `_expensePayeeVault`; zero bank numbers appear in `manifest.csv`, `claims-index.csv`,
//   `README.txt`, or `expenseExportJobs`.
// - Verifies every archived R2 receipt/certificate against its stored SHA-256 and assembles a
//   deterministic PKZIP archive (`STORE` for untouched compressed media/PDFs, `DEFLATE` for CSV/TXT)
//   stored under private R2 `backups/{jobId}/{fileName}` with a 7-day archive expiry.
// - Expired cleanup deletes ONLY temporary `backups/...` objects and never touches `claims/...`.

const zlib = require('node:zlib');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  assertNoPlaintextBankSecrets,
  validateExportJobRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const { serializeClaim } = require('./expensesClaims');
const { neutralizeSpreadsheetText } = require('./expensesReports');

const BACKUP_EXPIRY_DAYS = 7;
const BACKUP_EXPIRY_MS = BACKUP_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BACKUP_FILES = 2000;
const MAX_BACKUP_ZIP_BYTES = 200 * 1024 * 1024; // 200 MB archive safety cap
const MAX_SINGLE_OBJECT_BYTES = 15 * 1024 * 1024; // 15 MB per attachment read cap

const FY_PATTERN = /^FY(\d{4})-(\d{2})$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_EXCLUDED_STATUSES = new Set(['draft', 'withdrawn']);
const COMPRESSIBLE_EXTENSIONS = new Set(['.csv', '.txt', '.json', '.md']);

const SETTLEMENT_MODE_LABELS = Object.freeze({
  personal_reimbursement: 'Personal Reimbursement',
  direct_supplier_invoice: 'Direct Supplier Invoice',
  already_paid_acquittal: 'Already Paid / Petty Cash'
});

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function formatAudDecimal(cents) {
  const n = Number.isSafeInteger(cents) ? cents : Number(cents || 0);
  const neg = n < 0;
  const abs = Math.abs(Math.round(n));
  const whole = String(Math.trunc(abs / 100));
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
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

function buildBackupJobId(dateObj = new Date()) {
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
  const suffix = randomBytes(3).toString('hex').toUpperCase();
  return `BKP-${ymd}-${suffix}`;
}

function escapeCsvCell(raw) {
  const str = String(raw ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sanitizeZipPathSegment(raw, fallback = 'item') {
  const base = path.basename(String(raw || '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._]+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function toDosDateTime(dateObj = new Date()) {
  const y = Math.max(1980, Math.min(2107, dateObj.getUTCFullYear()));
  const m = dateObj.getUTCMonth() + 1;
  const d = dateObj.getUTCDate();
  const hh = dateObj.getUTCHours();
  const mm = dateObj.getUTCMinutes();
  const ss = Math.floor(dateObj.getUTCSeconds() / 2);
  const dosTime = (hh << 11) | (mm << 5) | ss;
  const dosDate = ((y - 1980) << 9) | (m << 5) | d;
  return { dosTime, dosDate };
}

// Deterministic, zero-dependency PKZIP 2.0 archive builder using Node 22 built-in zlib.crc32.
// Uses STORE (0) for untouched binary receipts/PDFs and DEFLATE (8) for CSV/TXT metadata.
function buildDeterministicZipBuffer(entries, { timestamp = new Date() } = {}) {
  if (!Array.isArray(entries)) {
    throw httpError(400, 'ZIP entries must be an array.', 'invalid-zip-entries');
  }
  const { dosTime, dosDate } = toDosDateTime(timestamp);
  const localParts = [];
  const centralParts = [];
  const seenNames = new Set();
  let offset = 0;

  for (const entry of entries) {
    const entryName = String(entry?.name || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    if (!entryName || entryName.includes('..') || entryName.includes('\0')) {
      throw httpError(400, `Unsafe ZIP entry path "${entryName}".`, 'invalid-zip-path');
    }
    if (seenNames.has(entryName)) {
      throw httpError(400, `Duplicate ZIP entry path "${entryName}".`, 'duplicate-zip-path');
    }
    seenNames.add(entryName);

    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const nameBuf = Buffer.from(entryName, 'utf8');
    const crc = zlib.crc32(rawBuf) >>> 0;

    const ext = path.extname(entryName).toLowerCase();
    const shouldCompress = entry.compress ?? COMPRESSIBLE_EXTENSIONS.has(ext);
    let method = 0;
    let payload = rawBuf;
    if (shouldCompress && rawBuf.length > 0) {
      const deflated = zlib.deflateRawSync(rawBuf, { level: 6 });
      if (deflated.length < rawBuf.length) {
        method = 8;
        payload = deflated;
      }
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory file header signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE(0, 38); // External file attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;

    if (offset > MAX_BACKUP_ZIP_BYTES) {
      throw httpError(
        413,
        `Backup archive exceeds the ${Math.round(MAX_BACKUP_ZIP_BYTES / (1024 * 1024))} MB limit. Split by a narrower date range or Financial Year.`,
        'backup-too-large'
      );
    }
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8); // Entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // Total entries
  eocd.writeUInt32LE(centralSize, 12); // Size of central directory
  eocd.writeUInt32LE(offset, 16); // Offset of central directory
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function normalizeBackupScope(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawType = typeof input.scopeType === 'string' ? input.scopeType.trim().toLowerCase() : '';
  let scopeType = rawType;
  if (!scopeType) {
    if (input.financialYear && String(input.financialYear).trim().toLowerCase() !== 'all') {
      scopeType = 'financial_year';
    } else if (input.dateFrom || input.dateTo) {
      scopeType = 'date_range';
    } else {
      scopeType = 'all';
    }
  }

  if (!['financial_year', 'date_range', 'all'].includes(scopeType)) {
    throw httpError(
      400,
      'scopeType must be "financial_year", "date_range", or "all".',
      'invalid-backup-scope'
    );
  }

  let financialYear = null;
  let dateFrom = null;
  let dateTo = null;

  if (scopeType === 'financial_year') {
    const cleanFy =
      typeof input.financialYear === 'string' ? input.financialYear.trim().toUpperCase() : '';
    const m = FY_PATTERN.exec(cleanFy);
    if (!m) {
      throw httpError(
        400,
        'financialYear must match AU format (e.g. FY2026-27).',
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
  } else if (scopeType === 'date_range') {
    if (typeof input.dateFrom === 'string' && input.dateFrom.trim()) {
      const clean = input.dateFrom.trim();
      if (!ISO_DATE_PATTERN.test(clean)) {
        throw httpError(400, 'dateFrom must be YYYY-MM-DD.', 'invalid-date-range');
      }
      dateFrom = clean;
    }
    if (typeof input.dateTo === 'string' && input.dateTo.trim()) {
      const clean = input.dateTo.trim();
      if (!ISO_DATE_PATTERN.test(clean)) {
        throw httpError(400, 'dateTo must be YYYY-MM-DD.', 'invalid-date-range');
      }
      dateTo = clean;
    }
    if (!dateFrom && !dateTo) {
      throw httpError(
        400,
        'Provide dateFrom and/or dateTo for a date-range backup.',
        'invalid-date-range'
      );
    }
    if (dateFrom && dateTo && dateFrom > dateTo) {
      throw httpError(400, 'dateFrom must be on or before dateTo.', 'invalid-date-range');
    }
  }

  const includeSuperseded = input.includeSuperseded !== false;
  const includeDraftsWithdrawn = input.includeDraftsWithdrawn === true;

  return {
    scopeType,
    financialYear,
    dateFrom,
    dateTo,
    includeSuperseded,
    includeDraftsWithdrawn
  };
}

function describeBackupScope(scope) {
  if (scope.scopeType === 'financial_year' && scope.financialYear) {
    return scope.financialYear;
  }
  if (scope.scopeType === 'date_range') {
    return `${scope.dateFrom || 'Start'} to ${scope.dateTo || 'Latest'}`;
  }
  return 'All Financial Years';
}

function buildBackupZipFileName(scope, jobId) {
  let tag = 'AllFY';
  if (scope.scopeType === 'financial_year' && scope.financialYear) {
    tag = scope.financialYear;
  } else if (scope.scopeType === 'date_range') {
    tag = `${scope.dateFrom || 'start'}_to_${scope.dateTo || 'latest'}`;
  }
  return `MWA-Expenses-Backup-${tag}-${jobId}.zip`;
}

function buildManifestCsvBuffer(manifestRows) {
  const headers = [
    'Claim Number',
    'Financial Year',
    'Incurred Date',
    'Portfolio',
    'Supplier / Payee',
    'Claim Status',
    'Settlement Mode',
    'Claim Total (AUD)',
    'Claim GST (AUD)',
    'Attachment ID',
    'Attachment Kind',
    'Attachment Status',
    'ZIP Path',
    'Original File Name',
    'MIME Type',
    'Size Bytes',
    'Recorded SHA-256',
    'Actual SHA-256',
    'Integrity Status',
    'Retention Until',
    'Uploaded By',
    'Uploaded At'
  ];

  const lines = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of manifestRows) {
    const cells = [
      neutralizeSpreadsheetText(row.claimNumber),
      neutralizeSpreadsheetText(row.financialYear),
      neutralizeSpreadsheetText(row.incurredDate),
      neutralizeSpreadsheetText(row.portfolioName),
      neutralizeSpreadsheetText(row.supplierName),
      neutralizeSpreadsheetText(row.claimStatus),
      neutralizeSpreadsheetText(row.settlementModeLabel),
      formatAudDecimal(row.claimTotalCents),
      formatAudDecimal(row.claimGstCents),
      neutralizeSpreadsheetText(row.attachmentId),
      neutralizeSpreadsheetText(row.kind),
      neutralizeSpreadsheetText(row.attachmentStatus),
      neutralizeSpreadsheetText(row.zipPath),
      neutralizeSpreadsheetText(row.originalFileName),
      neutralizeSpreadsheetText(row.mimeType),
      String(Number(row.sizeBytes || 0)),
      neutralizeSpreadsheetText(row.recordedSha256),
      neutralizeSpreadsheetText(row.actualSha256),
      neutralizeSpreadsheetText(row.integrityStatus),
      neutralizeSpreadsheetText(row.retentionUntil),
      neutralizeSpreadsheetText(row.uploadedByEmail),
      neutralizeSpreadsheetText(row.uploadedAt)
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}

function buildClaimsIndexCsvBuffer(claimRows) {
  const headers = [
    'Claim Number',
    'Financial Year',
    'Incurred Date',
    'Portfolio',
    'Supplier / Payee',
    'Supplier ABN',
    'Invoice Ref',
    'Settlement Mode',
    'Status',
    'Net ex-GST (AUD)',
    'GST (AUD)',
    'Total (AUD)',
    'Paid (AUD)',
    'Reconciled (AUD)',
    'Archived Files',
    'EC Minutes Ref',
    'Retention Until'
  ];

  const lines = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const c of claimRows) {
    const total = Math.max(0, Number(c.totalAmountCents || 0));
    const gst = Math.max(0, Number(c.totalGstCents || 0));
    const net = Math.max(0, total - gst);
    const cells = [
      neutralizeSpreadsheetText(c.claimNumber),
      neutralizeSpreadsheetText(c.financialYear),
      neutralizeSpreadsheetText(c.incurredDate),
      neutralizeSpreadsheetText(c.portfolioName),
      neutralizeSpreadsheetText(c.supplierName),
      neutralizeSpreadsheetText(c.supplierAbn),
      neutralizeSpreadsheetText(c.invoiceNumber),
      neutralizeSpreadsheetText(c.settlementModeLabel),
      neutralizeSpreadsheetText(c.status),
      formatAudDecimal(net),
      formatAudDecimal(gst),
      formatAudDecimal(total),
      formatAudDecimal(c.paidAmountCents),
      formatAudDecimal(c.reconciledAmountCents),
      String(Number(c.archivedFileCount || 0)),
      neutralizeSpreadsheetText(c.ecMinutesRef),
      neutralizeSpreadsheetText(c.retentionUntil)
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}

function buildBackupReadmeText({
  jobId,
  environment,
  scope,
  requestedByEmail,
  generatedAtText,
  claimCount,
  fileCount,
  verifiedCount,
  mismatchCount,
  missingCount,
  manifestSha256
}) {
  return [
    'MUHAMMADI WELFARE ASSOCIATION — EXPENSES EVIDENCE BACKUP PACKAGE',
    '================================================================',
    `Job ID:             ${jobId}`,
    `Environment:        ${environment === 'production' ? 'PRODUCTION' : 'UAT SANDBOX (_expensesUat_*)'}`,
    `Backup Scope:       ${describeBackupScope(scope)}`,
    `Include Superseded: ${scope.includeSuperseded ? 'Yes (full 7-year audit trail)' : 'No (active files only)'}`,
    `Include Drafts:     ${scope.includeDraftsWithdrawn ? 'Yes' : 'No (operational claims only)'}`,
    `Requested By:       ${requestedByEmail}`,
    `Generated At:       ${generatedAtText}`,
    '',
    'PACKAGE CONTENTS',
    '----------------',
    `Matched Claims:     ${claimCount}`,
    `Archived Files:     ${fileCount} (original untouched receipts, Certificates & governance evidence)`,
    `SHA-256 Verified:   ${verifiedCount}`,
    `SHA-256 Mismatches: ${mismatchCount}`,
    `Missing in R2:      ${missingCount}`,
    `manifest.csv SHA256:${manifestSha256}`,
    '',
    'FILES INCLUDED',
    '--------------',
    '1. manifest.csv     - Per-file SHA-256 verification ledger for all scoped attachments.',
    '2. claims-index.csv - Operational claim summary index for the backup scope.',
    '3. evidence/<FY>/<ClaimNumber>/<AttachmentId>_<FileName> - Untouched original R2 files.',
    '',
    'GOVERNANCE & PRIVACY NOTICE',
    '---------------------------',
    '- Zero plaintext or masked bank BSB/account numbers are included in this backup package.',
    '- OBA remains MWA authoritative statutory accounting and GST reporting ledger.',
    '- Original R2 evidence remains retained under MWA 7-year ACNC/NSW retention rules.',
    ''
  ].join('\r\n');
}

function serializeBackupJob(docData = {}, nowMs = Date.now()) {
  const expiresAtIso = serializeTimestamp(docData.expiresAt);
  const expiresMs = expiresAtIso ? Date.parse(expiresAtIso) : null;
  const rawState = docData.state || 'queued';
  const isExpired =
    rawState === 'expired' ||
    (rawState === 'completed' &&
      expiresMs !== null &&
      Number.isFinite(expiresMs) &&
      expiresMs <= nowMs);

  return {
    id: docData.id || '',
    kind: docData.kind || 'r2_zip_backup',
    state: isExpired ? 'expired' : rawState,
    rawState,
    scope: docData.scope || {
      scopeType: 'all',
      financialYear: null,
      dateFrom: null,
      dateTo: null,
      includeSuperseded: true,
      includeDraftsWithdrawn: false
    },
    scopeLabel: docData.scopeLabel || describeBackupScope(docData.scope || { scopeType: 'all' }),
    requestedByUid: docData.requestedByUid || '',
    requestedByEmail: docData.requestedByEmail || '',
    fileName: docData.fileName || '',
    zipSizeBytes: Number(docData.zipSizeBytes ?? 0),
    zipSha256: docData.zipSha256 || null,
    manifestSha256: docData.manifestSha256 || null,
    claimCount: Number(docData.claimCount ?? 0),
    fileCount: Number(docData.fileCount ?? 0),
    verifiedCount: Number(docData.verifiedCount ?? 0),
    mismatchCount: Number(docData.mismatchCount ?? 0),
    missingCount: Number(docData.missingCount ?? 0),
    errorMessage: docData.errorMessage || null,
    downloadable: rawState === 'completed' && !isExpired && Boolean(docData.r2OutputKey),
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    completedAt: serializeTimestamp(docData.completedAt),
    expiresAt: expiresAtIso,
    expiredAt: serializeTimestamp(docData.expiredAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

function assertCanListBackupJobs(actor) {
  if (!actor || !actor.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const canExport = canPerform(actor, CAPABILITIES.BACKUPS_EXPORT).allowed;
  const canAudit = canPerform(actor, CAPABILITIES.AUDIT_READ).allowed;
  if (!canExport && !canAudit) {
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }
  return { canExport, canAudit };
}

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

async function listBackupJobs(db, actor, { limit = 30, env = process.env } = {}) {
  const { canExport } = assertCanListBackupJobs(actor);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
  const snap = await db.collection(expensesCollection('exportJobs', env)).get();
  const nowMs = Date.now();
  const items = [];
  snap.forEach((d) => {
    const data = { id: d.id, ...d.data() };
    if (data.kind && data.kind !== 'r2_zip_backup') return;
    items.push(serializeBackupJob(data, nowMs));
  });
  items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  // Available Financial Years from claims for launcher dropdown
  const fySet = new Set();
  try {
    const claimsSnap = await db.collection(expensesCollection('expenses', env)).get();
    claimsSnap.forEach((d) => {
      const fy = d.data()?.financialYear;
      if (typeof fy === 'string' && fy) fySet.add(fy);
    });
  } catch {
    // Non-fatal
  }

  return {
    items: items.slice(0, safeLimit),
    availableFinancialYears: [...fySet].sort().reverse(),
    canExport,
    expiryDays: BACKUP_EXPIRY_DAYS
  };
}

async function createAndRunBackupJob(
  db,
  {
    actor,
    scopeType = null,
    financialYear = null,
    dateFrom = null,
    dateTo = null,
    includeSuperseded = true,
    includeDraftsWithdrawn = false,
    idempotencyKey = null,
    store,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.BACKUPS_EXPORT);
  if (!store || typeof store.putObject !== 'function' || typeof store.getObject !== 'function') {
    throw httpError(503, 'Expenses backup storage adapter is unavailable.', 'storage-unavailable');
  }

  const scope = normalizeBackupScope({
    scopeType,
    financialYear,
    dateFrom,
    dateTo,
    includeSuperseded,
    includeDraftsWithdrawn
  });
  const scopeLabel = describeBackupScope(scope);
  const envName = expensesEnvironment(env);
  const actorEmail = normalizeEmail(actor.email);
  const actorUid = String(actor.uid || actorEmail);
  const idemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = idemKey ? hashIdempotencyPayload({ op: 'backup.create', scope }) : null;

  // 1. Check idempotency and create durable `running` exportJob record
  const now = new Date();
  const jobId = buildBackupJobId(now);
  const fileName = buildBackupZipFileName(scope, jobId);
  const jobsCol = expensesCollection('exportJobs', env);
  const jobRef = db.collection(jobsCol).doc(jobId);

  const initialRecord = validateExportJobRecord({
    id: jobId,
    kind: 'r2_zip_backup',
    state: 'running',
    requestedByUid: actorUid,
    requestedByEmail: actorEmail,
    r2OutputKey: null,
    manifestSha256: null,
    errorMessage: null,
    version: 1
  });

  const replayResult = await db.runTransaction(async (tx) => {
    if (idemKey) {
      const idemRef = db.collection(expensesCollection('idempotency', env)).doc(
        buildIdempotencyDocId({
          scope: 'backup.create',
          actorUid,
          idempotencyKey: idemKey
        })
      );
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const prev = idemSnap.data();
        if (prev.requestHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key was already used with a different backup scope.',
            'idempotency-conflict'
          );
        }
        return prev.response;
      }
    }

    tx.set(jobRef, {
      ...initialRecord,
      environment: envName,
      scope,
      scopeLabel,
      fileName,
      zipSizeBytes: 0,
      zipSha256: null,
      claimCount: 0,
      fileCount: 0,
      verifiedCount: 0,
      mismatchCount: 0,
      missingCount: 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });

    writeFinanceAuditInTx(
      tx,
      db,
      {
        environment: envName,
        entityType: 'exportJobs',
        entityId: jobId,
        entityVersion: 1,
        action: 'backup.job_started',
        actor,
        idempotencyKey: idemKey,
        note: `Started R2 ZIP backup job (${scopeLabel})`,
        after: { jobId, scope, scopeLabel, state: 'running' }
      },
      env
    );
    return null;
  });

  if (replayResult) {
    return replayResult;
  }

  // 2. Gather scoped claims & attachments (NEVER reads _expensePayeeVault!)
  try {
    const [claimsSnap, attachmentsSnap, suppliersSnap, portfolioMap] = await Promise.all([
      db.collection(expensesCollection('expenses', env)).get(),
      db.collection(expensesCollection('attachments', env)).get(),
      db.collection(expensesCollection('suppliers', env)).get(),
      loadPortfoliosMap(db)
    ]);

    const supplierMap = new Map();
    suppliersSnap.forEach((d) => supplierMap.set(d.id, { id: d.id, ...d.data() }));

    const matchedClaims = [];
    const matchedClaimIds = new Set();

    claimsSnap.forEach((d) => {
      const claim = serializeClaim({ id: d.id, ...d.data() });
      if (!scope.includeDraftsWithdrawn && DEFAULT_EXCLUDED_STATUSES.has(claim.status)) {
        return;
      }
      if (scope.scopeType === 'financial_year' && claim.financialYear !== scope.financialYear) {
        return;
      }
      if (scope.scopeType === 'date_range') {
        if (scope.dateFrom && (!claim.incurredDate || claim.incurredDate < scope.dateFrom)) return;
        if (scope.dateTo && (!claim.incurredDate || claim.incurredDate > scope.dateTo)) return;
      }
      matchedClaims.push(claim);
      matchedClaimIds.add(claim.id);
    });

    matchedClaims.sort((a, b) => {
      const fyCmp = (a.financialYear || '').localeCompare(b.financialYear || '');
      if (fyCmp !== 0) return fyCmp;
      return (a.claimNumber || a.id).localeCompare(b.claimNumber || b.id);
    });

    const attachmentsByClaim = new Map();
    attachmentsSnap.forEach((d) => {
      const att = { id: d.id, ...d.data() };
      if (!matchedClaimIds.has(att.expenseId)) return;
      const attStatus = att.status || 'active';
      if (!scope.includeSuperseded && attStatus !== 'active') return;
      if (!attachmentsByClaim.has(att.expenseId)) attachmentsByClaim.set(att.expenseId, []);
      attachmentsByClaim.get(att.expenseId).push(att);
    });

    const zipEntries = [];
    const manifestRows = [];
    const claimsIndexRows = [];
    const usedZipPaths = new Set();

    let fileCount = 0;
    let verifiedCount = 0;
    let mismatchCount = 0;
    let missingCount = 0;

    for (const claim of matchedClaims) {
      const portfolioName =
        portfolioMap.get(claim.portfolioId) || claim.portfolioId || 'Unassigned';
      const supplier = claim.supplierId ? supplierMap.get(claim.supplierId) : null;
      const supplierName = claim.supplierName || supplier?.name || claim.claimantDisplayName || '';
      const supplierAbn = supplier?.abn || '';
      const settlementModeLabel =
        SETTLEMENT_MODE_LABELS[claim.settlementMode] || claim.settlementMode;

      const claimAttachments = (attachmentsByClaim.get(claim.id) || []).sort((a, b) =>
        String(a.id).localeCompare(String(b.id))
      );

      let archivedForClaim = 0;

      for (const att of claimAttachments) {
        if (fileCount >= MAX_BACKUP_FILES) {
          throw httpError(
            413,
            `Backup exceeds the ${MAX_BACKUP_FILES}-file limit. Narrow the Financial Year or date range.`,
            'backup-file-limit-exceeded'
          );
        }

        const fyDir = sanitizeZipPathSegment(
          att.financialYear || claim.financialYear || 'UnknownFY'
        );
        const claimDir = sanitizeZipPathSegment(claim.claimNumber || claim.id);
        const origName = sanitizeZipPathSegment(att.originalFileName || `${att.id}.bin`);
        const attIdSeg = sanitizeZipPathSegment(att.id);
        let zipPath = `evidence/${fyDir}/${claimDir}/${attIdSeg}_${origName}`;
        let dedup = 1;
        while (usedZipPaths.has(zipPath)) {
          zipPath = `evidence/${fyDir}/${claimDir}/${attIdSeg}_${dedup}_${origName}`;
          dedup += 1;
        }

        let actualSha256 = '';
        let actualSize = Number(att.sizeBytes ?? 0);
        let integrityStatus = 'verified';

        try {
          const objBytes = await store.getObject({
            key: att.r2Key,
            maxBytes: MAX_SINGLE_OBJECT_BYTES
          });
          actualSha256 = createHash('sha256').update(objBytes).digest('hex');
          actualSize = objBytes.length;
          if (att.sha256 && actualSha256 !== att.sha256) {
            integrityStatus = 'sha256_mismatch';
            mismatchCount += 1;
          } else {
            integrityStatus = 'verified';
            verifiedCount += 1;
          }
          usedZipPaths.add(zipPath);
          zipEntries.push({ name: zipPath, data: objBytes, compress: false });
          fileCount += 1;
          archivedForClaim += 1;
        } catch (readErr) {
          if (readErr?.status === 404 || readErr?.code === 'not-found') {
            integrityStatus = 'missing_in_storage';
            missingCount += 1;
            zipPath = '';
          } else {
            throw readErr;
          }
        }

        manifestRows.push({
          claimNumber: claim.claimNumber || claim.id,
          financialYear: att.financialYear || claim.financialYear || '',
          incurredDate: claim.incurredDate || '',
          portfolioName,
          supplierName,
          claimStatus: claim.status,
          settlementModeLabel,
          claimTotalCents: claim.totalAmountCents,
          claimGstCents: claim.totalGstCents,
          attachmentId: att.id,
          kind: att.kind || 'receipt',
          attachmentStatus: att.status || 'active',
          zipPath,
          originalFileName: att.originalFileName || '',
          mimeType: att.mimeType || 'application/octet-stream',
          sizeBytes: actualSize,
          recordedSha256: att.sha256 || '',
          actualSha256,
          integrityStatus,
          retentionUntil: att.retentionUntil || claim.retentionUntil || '',
          uploadedByEmail: att.uploadedByEmail || '',
          uploadedAt: serializeTimestamp(att.createdAt) || ''
        });
      }

      claimsIndexRows.push({
        claimNumber: claim.claimNumber || claim.id,
        financialYear: claim.financialYear || '',
        incurredDate: claim.incurredDate || '',
        portfolioName,
        supplierName,
        supplierAbn,
        invoiceNumber: claim.invoiceNumber || '',
        settlementModeLabel,
        status: claim.status,
        totalAmountCents: claim.totalAmountCents,
        totalGstCents: claim.totalGstCents,
        paidAmountCents: claim.paidAmountCents,
        reconciledAmountCents: claim.reconciledAmountCents,
        archivedFileCount: archivedForClaim,
        ecMinutesRef: claim.constitutionalGate?.ecMinutesRef || '',
        retentionUntil: claim.retentionUntil || ''
      });
    }

    const manifestBuf = buildManifestCsvBuffer(manifestRows);
    const manifestSha256 = createHash('sha256').update(manifestBuf).digest('hex');
    const claimsIndexBuf = buildClaimsIndexCsvBuffer(claimsIndexRows);
    const completedAtDate = new Date();
    const readmeText = buildBackupReadmeText({
      jobId,
      environment: envName,
      scope,
      requestedByEmail: actorEmail,
      generatedAtText: formatSydneyTimestamp(completedAtDate),
      claimCount: matchedClaims.length,
      fileCount,
      verifiedCount,
      mismatchCount,
      missingCount,
      manifestSha256
    });
    const readmeBuf = Buffer.from(readmeText, 'utf8');

    const finalEntries = [
      { name: 'README.txt', data: readmeBuf, compress: true },
      { name: 'manifest.csv', data: manifestBuf, compress: true },
      { name: 'claims-index.csv', data: claimsIndexBuf, compress: true },
      ...zipEntries
    ];

    const zipBuffer = buildDeterministicZipBuffer(finalEntries, { timestamp: completedAtDate });
    const zipSha256 = createHash('sha256').update(zipBuffer).digest('hex');
    const r2OutputKey = `backups/${jobId}/${fileName}`;

    await store.putObject({
      key: r2OutputKey,
      body: zipBuffer,
      contentType: 'application/zip',
      sha256: zipSha256
    });

    const expiresAtDate = new Date(completedAtDate.getTime() + BACKUP_EXPIRY_MS);
    const validatedDone = validateExportJobRecord({
      id: jobId,
      kind: 'r2_zip_backup',
      state: 'completed',
      requestedByUid: actorUid,
      requestedByEmail: actorEmail,
      r2OutputKey,
      manifestSha256,
      errorMessage: null,
      version: 2
    });

    const completedPayload = {
      ...validatedDone,
      environment: envName,
      scope,
      scopeLabel,
      fileName,
      zipSizeBytes: zipBuffer.length,
      zipSha256,
      claimCount: matchedClaims.length,
      fileCount,
      verifiedCount,
      mismatchCount,
      missingCount,
      completedAt: Timestamp.fromDate(completedAtDate),
      expiresAt: Timestamp.fromDate(expiresAtDate),
      updatedAt: FieldValue.serverTimestamp()
    };

    const auditAfter = {
      jobId,
      scope,
      scopeLabel,
      fileName,
      zipSizeBytes: zipBuffer.length,
      zipSha256,
      manifestSha256,
      claimCount: matchedClaims.length,
      fileCount,
      verifiedCount,
      mismatchCount,
      missingCount,
      expiresAt: expiresAtDate.toISOString()
    };
    assertNoPlaintextBankSecrets(auditAfter, 'backupCompletedAudit');

    const serializedJob = serializeBackupJob(
      {
        ...completedPayload,
        createdAt: now.toISOString(),
        completedAt: completedAtDate.toISOString(),
        expiresAt: expiresAtDate.toISOString(),
        updatedAt: completedAtDate.toISOString()
      },
      completedAtDate.getTime()
    );
    const response = { job: serializedJob };

    await db.runTransaction(async (tx) => {
      tx.set(jobRef, completedPayload, { merge: true });
      writeFinanceAuditInTx(
        tx,
        db,
        {
          environment: envName,
          entityType: 'exportJobs',
          entityId: jobId,
          entityVersion: 2,
          action: 'backup.job_completed',
          actor,
          idempotencyKey: idemKey,
          note: `Completed R2 ZIP backup (${fileCount} files across ${matchedClaims.length} claims)`,
          after: auditAfter
        },
        env
      );
      if (idemKey) {
        const idemRef = db.collection(expensesCollection('idempotency', env)).doc(
          buildIdempotencyDocId({
            scope: 'backup.create',
            actorUid,
            idempotencyKey: idemKey
          })
        );
        tx.set(idemRef, {
          schemaVersion: SCHEMA_VERSION,
          requestHash: payloadHash,
          response,
          createdAt: FieldValue.serverTimestamp(),
          expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
        });
      }
    });

    return response;
  } catch (err) {
    const safeMsg = String(err?.message || 'Backup job failed.').slice(0, 480);
    try {
      await db.runTransaction(async (tx) => {
        tx.set(
          jobRef,
          {
            state: 'failed',
            errorMessage: safeMsg,
            version: 2,
            updatedAt: FieldValue.serverTimestamp()
          },
          { merge: true }
        );
        writeFinanceAuditInTx(
          tx,
          db,
          {
            environment: envName,
            entityType: 'exportJobs',
            entityId: jobId,
            entityVersion: 2,
            action: 'backup.job_failed',
            actor,
            idempotencyKey: idemKey,
            note: `Backup job failed: ${safeMsg}`,
            after: { jobId, state: 'failed', errorMessage: safeMsg }
          },
          env
        );
      });
    } catch {
      // Best-effort failure status update
    }
    throw err;
  }
}

async function downloadBackupJobZip(db, { actor, jobId, store, env = process.env }) {
  assertCapability(actor, CAPABILITIES.BACKUPS_EXPORT);
  const cleanId = typeof jobId === 'string' ? jobId.trim() : '';
  if (!cleanId || !/^[a-zA-Z0-9._:-]+$/.test(cleanId)) {
    throw httpError(400, 'Invalid backup job ID.', 'invalid-job-id');
  }
  if (!store || typeof store.getObject !== 'function') {
    throw httpError(503, 'Expenses backup storage adapter is unavailable.', 'storage-unavailable');
  }

  const envName = expensesEnvironment(env);
  const jobRef = db.collection(expensesCollection('exportJobs', env)).doc(cleanId);
  const snap = await jobRef.get();
  if (!snap.exists) {
    throw httpError(404, 'Backup job not found.', 'not-found');
  }
  const data = { id: snap.id, ...snap.data() };
  if (data.kind && data.kind !== 'r2_zip_backup') {
    throw httpError(404, 'Backup job not found.', 'not-found');
  }

  if (data.state === 'failed') {
    throw httpError(
      409,
      'This backup job failed and has no downloadable archive.',
      'backup-failed'
    );
  }
  if (data.state === 'queued' || data.state === 'running') {
    throw httpError(409, 'This backup job is still running.', 'backup-in-progress');
  }

  const expiresIso = serializeTimestamp(data.expiresAt);
  const isExpired =
    data.state === 'expired' ||
    (expiresIso && Number.isFinite(Date.parse(expiresIso)) && Date.parse(expiresIso) <= Date.now());

  if (isExpired) {
    // Lazily delete temporary `backups/...` archive only (never source `claims/...` evidence)
    if (
      data.state !== 'expired' &&
      typeof data.r2OutputKey === 'string' &&
      data.r2OutputKey.startsWith('backups/')
    ) {
      if (typeof store.deleteObject === 'function') {
        try {
          await store.deleteObject({ key: data.r2OutputKey });
        } catch {
          // Best-effort temp archive cleanup
        }
      }
      await db.runTransaction(async (tx) => {
        tx.set(
          jobRef,
          {
            state: 'expired',
            r2OutputKey: null,
            expiredAt: FieldValue.serverTimestamp(),
            version: Number(data.version ?? 2) + 1,
            updatedAt: FieldValue.serverTimestamp()
          },
          { merge: true }
        );
        writeFinanceAuditInTx(
          tx,
          db,
          {
            environment: envName,
            entityType: 'exportJobs',
            entityId: cleanId,
            entityVersion: Number(data.version ?? 2) + 1,
            action: 'backup.job_expired',
            actor,
            note: `Backup archive ${cleanId} expired after ${BACKUP_EXPIRY_DAYS} days and temporary ZIP was purged`,
            after: { jobId: cleanId, state: 'expired' }
          },
          env
        );
      });
    }
    throw httpError(
      410,
      `This backup archive expired after ${BACKUP_EXPIRY_DAYS} days. Run a fresh backup job to generate a new ZIP.`,
      'backup-expired'
    );
  }

  if (typeof data.r2OutputKey !== 'string' || !data.r2OutputKey.startsWith('backups/')) {
    throw httpError(404, 'Backup archive key is unavailable.', 'not-found');
  }

  const bytes = await store.getObject({
    key: data.r2OutputKey,
    maxBytes: MAX_BACKUP_ZIP_BYTES
  });

  const fileName = data.fileName || `MWA-Expenses-Backup-${cleanId}.zip`;
  const zipSha256 = data.zipSha256 || createHash('sha256').update(bytes).digest('hex');

  await db.runTransaction(async (tx) => {
    writeFinanceAuditInTx(
      tx,
      db,
      {
        environment: envName,
        entityType: 'exportJobs',
        entityId: cleanId,
        entityVersion: Number(data.version ?? 2),
        action: 'backup.zip_downloaded',
        actor,
        note: `Downloaded backup ZIP ${fileName} (${bytes.length} bytes)`,
        after: {
          jobId: cleanId,
          fileName,
          zipSizeBytes: bytes.length,
          zipSha256,
          manifestSha256: data.manifestSha256 || null
        }
      },
      env
    );
  });

  return {
    jobId: cleanId,
    fileName,
    bytes,
    sizeBytes: bytes.length,
    zipSha256,
    manifestSha256: data.manifestSha256 || ''
  };
}

async function expireStaleBackupJobs(db, { actor, store, now = new Date(), env = process.env }) {
  assertCapability(actor, CAPABILITIES.BACKUPS_EXPORT);
  const envName = expensesEnvironment(env);
  const jobsCol = expensesCollection('exportJobs', env);
  const snap = await db.collection(jobsCol).get();
  const nowMs = now.getTime();
  const purgedIds = [];

  for (const docSnap of snap.docs) {
    const data = docSnap.data() || {};
    if (data.kind && data.kind !== 'r2_zip_backup') continue;
    if (data.state !== 'completed') continue;
    const expiresIso = serializeTimestamp(data.expiresAt);
    if (!expiresIso || Date.parse(expiresIso) > nowMs) continue;

    // Strictly delete ONLY temporary `backups/...` archives — NEVER `claims/...` evidence
    if (
      typeof data.r2OutputKey === 'string' &&
      data.r2OutputKey.startsWith('backups/') &&
      typeof store?.deleteObject === 'function'
    ) {
      try {
        await store.deleteObject({ key: data.r2OutputKey });
      } catch {
        // Best-effort R2 deletion
      }
    }

    const nextVersion = Number(data.version ?? 2) + 1;
    await db.runTransaction(async (tx) => {
      tx.set(
        docSnap.ref,
        {
          state: 'expired',
          r2OutputKey: null,
          expiredAt: FieldValue.serverTimestamp(),
          version: nextVersion,
          updatedAt: FieldValue.serverTimestamp()
        },
        { merge: true }
      );
      writeFinanceAuditInTx(
        tx,
        db,
        {
          environment: envName,
          entityType: 'exportJobs',
          entityId: docSnap.id,
          entityVersion: nextVersion,
          action: 'backup.job_expired',
          actor,
          note: `Purged expired backup archive ${docSnap.id}`,
          after: { jobId: docSnap.id, state: 'expired' }
        },
        env
      );
    });
    purgedIds.push(docSnap.id);
  }

  return {
    purgedCount: purgedIds.length,
    purgedIds
  };
}

module.exports = {
  BACKUP_EXPIRY_DAYS,
  BACKUP_EXPIRY_MS,
  MAX_BACKUP_FILES,
  MAX_BACKUP_ZIP_BYTES,
  buildDeterministicZipBuffer,
  normalizeBackupScope,
  describeBackupScope,
  buildBackupZipFileName,
  buildManifestCsvBuffer,
  buildClaimsIndexCsvBuffer,
  buildBackupReadmeText,
  serializeBackupJob,
  listBackupJobs,
  createAndRunBackupJob,
  downloadBackupJobZip,
  expireStaleBackupJobs
};
