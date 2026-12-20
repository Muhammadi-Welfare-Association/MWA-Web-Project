'use strict';

// Bank Statement CSV/XLSX Upload Wizard, Mapping Presets & Canonical Bank Register (#184 / VS-11).
// - Enforces `bank.import_reconcile` (Treasurer only; hard 403 `super-admin-sod-blocked` for
//   Super Admin without Treasurer role, and 403 `missing-capability` for other roles) on all
//   upload preview/commit, bank-account/custom-mapping, and void-import mutations.
// - Grants read-only oversight of `bankImports` and `bankTransactions` to Office Bearers
//   (President, Secretary) and Auditor (`claims.read_all`), while barring Super-Admin-only
//   accounts from raw bank transaction narratives.
// - Hardens `.xlsx` parsing with `yauzl` ZIP-bomb / macro / external-link / encrypted-archive
//   checks and formula-cell rejection, alongside RFC-4180 CSV parsing (`<= 2 MB`, `<= 2,000` rows).
// - Ships all 7 schema presets (`cba_netbank_csv` headerless 4-col primary default, `cba_commbiz`
//   CSV/XLSX with preamble skipping & split/signed amount support, `westpac`, `nab`, `anz`,
//   `stgeorge`, and saveable per-account `custom` column mappings).
// - Deduplicates overlapping statements via exact-file `fileSha256` guard + cross-format row
//   `fingerprint` (`sha256(bankAccountId|date|signedCents|normalizedNarrative)`) with running-
//   balance tie-breaking and per-fingerprint occurrence counting so legitimate identical same-day
//   transactions within a statement are preserved while overlapping re-uploads deduplicate cleanly.

const { createHash, randomBytes } = require('node:crypto');
const yauzl = require('yauzl');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { httpError } = require('./expensesAccess');
const { CURRENCY, assertAudCents, parseAudToCents, sumAudCents } = require('./expensesMoney');
const {
  SCHEMA_VERSION,
  BANK_PRESETS,
  BANK_DIRECTIONS,
  BANK_RECONCILIATION_STATUSES,
  assertIsoDateOnly,
  assertNoPlaintextBankSecrets,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  validateBankImportRecord,
  validateBankTransactionRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');

const MAX_STATEMENT_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_EXPANDED_XLSX_BYTES = 16 * 1024 * 1024; // 16 MB uncompressed XML ceiling
const MAX_WORKSHEETS = 5;
const MAX_RAW_ROWS = 2500;
const MAX_TRANSACTIONS_PER_IMPORT = 2000;
const MAX_COLUMNS = 40;
const SINGLE_TX_ROW_LIMIT = 450; // Single Firestore tx <= 500 writes
const CHUNK_BATCH_SIZE = 400;
const VOID_TX_CHUNK_SIZE = 200; // <= 200 reads + 200 writes per Firestore tx
const IMPORT_LOCK_TTL_MS = 45 * 1000; // 45s heartbeat lease (renewed per chunk)
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BANK_ACCOUNTS_DOC_ID = 'bankAccounts';

const SAFE_ACCOUNT_HEADER_ALLOWLIST = new Set([
  'account balance',
  'account description',
  'account activity',
  'account type',
  'account label',
  'account summary',
  'account category'
]);

const SENSITIVE_BANK_HEADER_RE =
  /\b(account|acct|bsb|iban|swift|bic|routing|sort\s*code|pan)\b|\ba\s*c\b|\bcard\s*(?:no|num|number|id)\b/i;

const PLAIN_DATE_CELL_RE = /^(?:\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/.]\d{2}[-/.]\d{4})$/;
const STRICT_IBAN_BODY_RE =
  '[A-Z]{2}\\d{2}(?:(?=(?:[A-Z0-9]*\\d){4})[A-Z0-9]{11,30}|(?: [A-Z]{4})?(?: (?=[A-Z0-9]*\\d)[A-Z0-9]{4}){2,6}(?: \\d{1,4})?)';
const STANDALONE_STRICT_IBAN_RE = new RegExp(`^${STRICT_IBAN_BODY_RE}$`);
const EMBEDDED_STRICT_IBAN_RE = new RegExp(`\\b${STRICT_IBAN_BODY_RE}\\b`, 'g');

function isSensitiveAccountHeader(header) {
  const raw = String(header || '').trim();
  if (!raw) return false;
  if (/\ba\s*\/\s*c\b|\bcard\s*#/i.test(raw)) return true;
  const norm = normalizeHeaderKey(raw);
  if (!norm) return false;
  if (SAFE_ACCOUNT_HEADER_ALLOWLIST.has(norm)) return false;
  return SENSITIVE_BANK_HEADER_RE.test(norm);
}

function isExplicitBankSecretValue(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return false;
  if (PLAIN_DATE_CELL_RE.test(trimmed)) return false;
  // Standalone BSB + optional account label + grouped/contiguous account number:
  // "062-000 1234 5678", "BSB 062-000 ACC 12345678", "062 000 12345678", "062000 12345678"
  if (
    /^(?:bsb\s*[:#-]?\s*)?\d{3}[-\s]?\d{3}[\s,;/:-]+(?:(?:acct?\.?|account(?:\s*(?:no|num|number|#))?|a\/c)\s*[:#-]?\s*)?\d(?:[\s-]?\d){4,15}$/i.test(
      trimmed
    )
  ) {
    return true;
  }
  // Standalone prefixed account number: "Account 1234 5678", "Acct: 12-3456-78", "A/C 062-000 12345678"
  if (
    /^(?:acct?\.?|account(?:\s*(?:no|num|number|#))?|a\/c)\s*[:#-]?\s*\d(?:[\s-]?\d){4,17}$/i.test(
      trimmed
    )
  ) {
    return true;
  }
  // Standalone BSB: "062-000", "BSB 062-000", "BSB 062000", "BSB 062 000"
  if (/^(?:bsb\s*[:#-]?\s*)?\d{3}-\d{3}$/i.test(trimmed)) return true;
  if (/^bsb\s*[:#-]?\s*\d{3}\s?\d{3}$/i.test(trimmed)) return true;
  // Standalone IBAN (explicitly prefixed or strict contiguous / 4-char-block format)
  if (/^iban\s*[:#-]?\s*[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30}$/i.test(trimmed)) return true;
  if (STANDALONE_STRICT_IBAN_RE.test(trimmed)) return true;
  return false;
}

function isStandaloneBankAccountValue(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return false;
  // Exclude plain ISO & Australian date cells like "2026-12-14", "14-12-2026", "14/12/2026"
  if (PLAIN_DATE_CELL_RE.test(trimmed)) return false;
  if (isExplicitBankSecretValue(trimmed)) return true;
  // Pure or space/hyphen-grouped 6..16 digit numeric string (e.g. "12345678", "1234 5678", "12-3456-78", "4111 2222 3333 4444")
  if (/^\d(?:[\s-]?\d){5,15}$/.test(trimmed)) return true;
  return false;
}

function maskLast4Digits(rawDigits) {
  const digits = String(rawDigits || '').replace(/\D/g, '');
  return digits.length >= 4 ? `****${digits.slice(-4)}` : '****';
}

function redactBankSecretsInNarrative(text) {
  let out = String(text ?? '');
  if (!out) return '';
  // 1. Hyphenated or space-separated 3+3 BSB + optional account label + grouped/contiguous account digits
  //    e.g. "062-000 12345678", "062 000 12345678", "BSB 062-000 Acc 1234 5678", "062-000 12-3456-78"
  out = out.replace(
    /\b(?:bsb\s*[:#-]?\s*)?\d{3}[-\s]\d{3}(?:[\s,;/:-]+(?:(?:acct?\.?|account(?:\s*(?:no|num|number|#))?|a\/c)\s*[:#-]?\s*)?)(\d(?:[\s-]?\d){4,15})\b/gi,
    (_m, acct) => `***-*** ${maskLast4Digits(acct)}`
  );
  // 2a. Explicitly tagged 6-digit BSB (no hyphen) + optional account label + grouped/contiguous account digits
  //     e.g. "BSB 062000 12345678", "BSB 062000 Acc 1234 5678", "062000 Acc 12345678"
  out = out.replace(
    /\bbsb\s*[:#-]?\s*\d{6}(?:[\s,;/:-]+(?:(?:acct?\.?|account(?:\s*(?:no|num|number|#))?|a\/c)\s*[:#-]?\s*)?)(\d(?:[\s-]?\d){4,15})\b/gi,
    (_m, acct) => `***-*** ${maskLast4Digits(acct)}`
  );
  out = out.replace(
    /\b\d{6}[\s,;/:-]+(?:acct?\.?|account(?:\s*(?:no|num|number|#))?|a\/c)\s*[:#-]?\s*(\d(?:[\s-]?\d){4,15})\b/gi,
    (_m, acct) => `***-*** ${maskLast4Digits(acct)}`
  );
  // 2b. Untagged 6-digit BSB + account digits, skipping common non-BSB numeric pairs
  //     (BPAY biller+CRN, EFTPOS date+time, INV/REF/CHQ/CRN references)
  out = out.replace(
    /(?<!\b(?:bpay|eftpos|inv|invoice|ref|receipt|chq|cheque|crn|biller|pos|card)[\s:#/-]{1,3})\b\d{6}[\s,;/:-]+(\d(?:[\s-]?\d){4,15})\b/gi,
    (_m, acct) => `***-*** ${maskLast4Digits(acct)}`
  );
  // 3. Explicit "BSB 062-000" / "BSB 062000" / "BSB 062 000" (without trailing account digits)
  out = out.replace(/\bbsb\s*[:#-]?\s*\d{3}[-\s]?\d{3}\b/gi, 'BSB ***-***');
  // 4. Explicit account-number tag with contiguous or grouped digits: "Account 1234 5678", "Acct: 12-3456-78", "A/C 12345678"
  out = out.replace(
    /\b(acct?\.?|account(?:\s*(?:no|num|number|#))?|a\/c)\s*[:#-]?\s*(\d(?:[\s-]?\d){5,15})\b/gi,
    (_m, prefix, acct) => `${prefix} ${maskLast4Digits(acct)}`
  );
  // 5. Embedded IBAN strings (explicitly prefixed or strict contiguous / 4-char-block format)
  out = out.replace(
    /\biban\s*[:#-]?\s*([A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30})\b/gi,
    (_m, iban) => `IBAN ${maskLast4Digits(iban)}`
  );
  out = out.replace(EMBEDDED_STRICT_IBAN_RE, (match) => `IBAN ${maskLast4Digits(match)}`);
  return out;
}

const DATE_FORMATS = Object.freeze([
  'auto',
  'DD/MM/YYYY',
  'YYYY-MM-DD',
  'DD MMM YYYY',
  'MM/DD/YYYY'
]);

const MONTH_INDEX_BY_ABBR = Object.freeze({
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12
});

const DEFAULT_BANK_ACCOUNTS = Object.freeze([
  Object.freeze({
    id: 'cba-operating',
    label: 'MWA CBA Operating Account',
    institution: 'CBA',
    maskedSuffix: null,
    defaultPreset: 'cba_netbank_csv',
    status: 'active',
    customMapping: null
  })
]);

const PRESET_CATALOG = Object.freeze([
  Object.freeze({
    id: 'cba_netbank_csv',
    label: 'Commonwealth Bank — NetBank CSV (4-column headerless)',
    shortLabel: 'CBA NetBank CSV',
    institution: 'CBA',
    primary: true,
    supportsXlsx: false,
    description:
      'Standard CBA NetBank CSVData.csv export: Date (DD/MM/YYYY), Signed Amount (±0.00), Narrative, Running Balance.'
  }),
  Object.freeze({
    id: 'cba_commbiz',
    label: 'Commonwealth Bank — CommBiz CSV / XLSX',
    shortLabel: 'CBA CommBiz',
    institution: 'CBA',
    primary: true,
    supportsXlsx: true,
    description:
      'CBA CommBiz Transaction History / Statement CSV or XLSX (auto-skips preamble rows; supports split Debit/Credit or signed Amount + DR/CR).'
  }),
  Object.freeze({
    id: 'westpac',
    label: 'Westpac — Live / Corporate CSV & XLSX',
    shortLabel: 'Westpac',
    institution: 'Westpac',
    primary: false,
    supportsXlsx: true,
    description: 'Westpac export with Date, Narrative, Debit Amount, Credit Amount, and Balance.'
  }),
  Object.freeze({
    id: 'nab',
    label: 'NAB — Internet Banking / NAB Connect CSV & XLSX',
    shortLabel: 'NAB',
    institution: 'NAB',
    primary: false,
    supportsXlsx: true,
    description: 'NAB export (headered or headerless) with Date, Signed Amount, Details, Balance.'
  }),
  Object.freeze({
    id: 'anz',
    label: 'ANZ — Internet Banking / Transactive CSV & XLSX',
    shortLabel: 'ANZ',
    institution: 'ANZ',
    primary: false,
    supportsXlsx: true,
    description: 'ANZ 3/4-column headerless or headered Date, Amount, Details/Particulars export.'
  }),
  Object.freeze({
    id: 'stgeorge',
    label: 'St.George — Internet Banking CSV & XLSX',
    shortLabel: 'St.George',
    institution: 'St.George',
    primary: false,
    supportsXlsx: true,
    description: 'St.George export with Date, Description, Debit, Credit, and Balance.'
  }),
  Object.freeze({
    id: 'custom',
    label: 'Custom Column Mapping (Saveable per Account)',
    shortLabel: 'Custom Mapping',
    institution: 'Custom',
    primary: false,
    supportsXlsx: true,
    description:
      'Map header names or 1-based column positions for any Australian bank CSV or XLSX export.'
  })
]);

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function todaySydneyIsoDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
}

function assertCanViewBankRegister(principal) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const canReconcile = canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE).allowed;
  const canReadAllClaims = canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  if (!canReconcile && !canReadAllClaims) {
    const roles = Array.isArray(principal.roles) ? principal.roles : [];
    if (
      roles.includes('super_admin') &&
      !principal.hasOfficeBearerRole &&
      !roles.includes('auditor')
    ) {
      throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
    }
    throw httpError(
      403,
      'Your account does not have permission to view Bank Reconciliation.',
      'missing-capability'
    );
  }
  return true;
}

function assertCanManageBankImports(principal) {
  if (!principal || !principal.email || !principal.uid) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const decision = canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE);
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

function slugifyAccountId(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function validateMaskedSuffix(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const trimmed = String(raw).trim();
  if (/^\d{3,4}$/.test(trimmed)) {
    return `****${trimmed}`;
  }
  if (!/^\*{4}\d{3,4}$/.test(trimmed)) {
    throw httpError(
      400,
      'maskedSuffix must be empty or last 3–4 digits only (e.g. "****1234"). Never enter a full BSB or bank account number.',
      'invalid-masked-suffix'
    );
  }
  return trimmed;
}

function validateCustomMapping(input, { required = false } = {}) {
  if (input === null || input === undefined) {
    if (required) {
      throw httpError(
        400,
        'Custom preset requires a column mapping configuration.',
        'missing-custom-mapping'
      );
    }
    return null;
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'customMapping must be an object.', 'invalid-custom-mapping');
  }
  assertNoPlaintextBankSecrets(input, 'customMapping');

  const hasHeaderRow = input.hasHeaderRow !== false;
  const skipTopRows =
    input.skipTopRows === undefined || input.skipTopRows === null || input.skipTopRows === ''
      ? 0
      : Number(input.skipTopRows);
  if (!Number.isInteger(skipTopRows) || skipTopRows < 0 || skipTopRows > 50) {
    throw httpError(400, 'skipTopRows must be an integer between 0 and 50.', 'invalid-skip-rows');
  }

  const dateFormat =
    typeof input.dateFormat === 'string' && input.dateFormat.trim()
      ? input.dateFormat.trim()
      : 'auto';
  if (!DATE_FORMATS.includes(dateFormat)) {
    throw httpError(
      400,
      `dateFormat must be one of: ${DATE_FORMATS.join(', ')}.`,
      'invalid-date-format'
    );
  }

  const cleanCol = (val, field, isReq) => {
    const str = val === null || val === undefined ? '' : String(val).trim();
    if (!str) {
      if (isReq) {
        throw httpError(400, `Custom mapping requires ${field}.`, 'invalid-custom-mapping');
      }
      return null;
    }
    if (str.length > 120) {
      throw httpError(400, `${field} must not exceed 120 characters.`, 'invalid-custom-mapping');
    }
    if (!hasHeaderRow) {
      const idx = Number(str);
      if (!Number.isInteger(idx) || idx < 1 || idx > MAX_COLUMNS) {
        throw httpError(
          400,
          `${field} must be a 1-based column number (1..${MAX_COLUMNS}) when header row is disabled.`,
          'invalid-custom-mapping'
        );
      }
      return String(idx);
    }
    return str;
  };

  const amountMode = input.amountMode === 'split' ? 'split' : 'signed';
  const dateColumn = cleanCol(input.dateColumn, 'dateColumn', true);
  const narrativeColumn = cleanCol(input.narrativeColumn, 'narrativeColumn', true);
  const secondaryNarrativeColumn = cleanCol(
    input.secondaryNarrativeColumn,
    'secondaryNarrativeColumn',
    false
  );
  if (hasHeaderRow) {
    if (isSensitiveAccountHeader(narrativeColumn)) {
      throw httpError(
        400,
        `Custom mapping narrativeColumn ("${narrativeColumn}") cannot target a bank account, BSB, IBAN, or card number column.`,
        'plaintext-bank-secret-forbidden'
      );
    }
    if (secondaryNarrativeColumn && isSensitiveAccountHeader(secondaryNarrativeColumn)) {
      throw httpError(
        400,
        `Custom mapping secondaryNarrativeColumn ("${secondaryNarrativeColumn}") cannot target a bank account, BSB, IBAN, or card number column.`,
        'plaintext-bank-secret-forbidden'
      );
    }
  }
  const balanceColumn = cleanCol(input.balanceColumn, 'balanceColumn', false);

  let amountColumn = null;
  let directionColumn = null;
  let debitColumn = null;
  let creditColumn = null;

  if (amountMode === 'signed') {
    amountColumn = cleanCol(input.amountColumn, 'amountColumn', true);
    directionColumn = cleanCol(input.directionColumn, 'directionColumn', false);
  } else {
    debitColumn = cleanCol(input.debitColumn, 'debitColumn', true);
    creditColumn = cleanCol(input.creditColumn, 'creditColumn', true);
  }

  return {
    hasHeaderRow,
    skipTopRows,
    dateColumn,
    dateFormat,
    amountMode,
    amountColumn,
    directionColumn,
    debitColumn,
    creditColumn,
    narrativeColumn,
    secondaryNarrativeColumn,
    balanceColumn
  };
}

function normalizeBankAccountEntry(entry) {
  const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
  if (!id || id.length > 80 || !/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
    throw httpError(
      400,
      'bankAccountId must be 1..80 lowercase alphanumeric/hyphen characters.',
      'invalid-bank-account-id'
    );
  }
  const label = typeof entry?.label === 'string' ? entry.label.trim() : '';
  if (!label || label.length > 120) {
    throw httpError(
      400,
      'Bank account label must be 1..120 characters.',
      'invalid-bank-account-label'
    );
  }
  // Guard against pasting raw BSB (062-xxx) or >=6 consecutive account digits into label.
  if (/\b\d{3}-\d{3}\b/.test(label) || /\b\d{6,}\b/.test(label)) {
    throw httpError(
      400,
      'Do not include raw BSB or full account numbers in the account label; use the optional 4-digit masked suffix instead.',
      'plaintext-bank-secret-forbidden'
    );
  }
  const institution =
    typeof entry?.institution === 'string' && entry.institution.trim()
      ? entry.institution.trim().slice(0, 60)
      : 'CBA';
  const maskedSuffix = validateMaskedSuffix(entry?.maskedSuffix);
  const defaultPreset =
    typeof entry?.defaultPreset === 'string' && BANK_PRESETS.includes(entry.defaultPreset)
      ? entry.defaultPreset
      : 'cba_netbank_csv';
  const status = entry?.status === 'archived' ? 'archived' : 'active';
  const customMapping = entry?.customMapping
    ? validateCustomMapping(entry.customMapping, { required: false })
    : null;

  const clean = {
    id,
    label,
    institution,
    maskedSuffix,
    defaultPreset,
    status,
    customMapping
  };
  assertNoPlaintextBankSecrets(clean, 'bankAccount');
  return clean;
}

async function loadBankAccountsConfig(db, { env = process.env } = {}) {
  const settingsCol = expensesCollection('settings', env);
  const generalSnap = await db.doc(`${settingsCol}/general`).get();
  const defaultBankPreset =
    generalSnap.exists && BANK_PRESETS.includes(generalSnap.data()?.defaultBankPreset)
      ? generalSnap.data().defaultBankPreset
      : 'cba_netbank_csv';

  const snap = await db.doc(`${settingsCol}/${BANK_ACCOUNTS_DOC_ID}`).get();
  if (!snap.exists) {
    return {
      version: 0,
      defaultBankPreset,
      accounts: DEFAULT_BANK_ACCOUNTS.map((a) => ({ ...a }))
    };
  }
  const data = snap.data() || {};
  const rawAccounts = Array.isArray(data.accounts) ? data.accounts : [];
  const accounts =
    rawAccounts.length > 0
      ? rawAccounts.map((a) => ({
          id: a.id,
          label: a.label,
          institution: a.institution || 'CBA',
          maskedSuffix: a.maskedSuffix || null,
          defaultPreset: BANK_PRESETS.includes(a.defaultPreset)
            ? a.defaultPreset
            : defaultBankPreset,
          status: a.status === 'archived' ? 'archived' : 'active',
          customMapping: a.customMapping || null
        }))
      : DEFAULT_BANK_ACCOUNTS.map((a) => ({ ...a }));

  return {
    version: Number(data.version ?? 1),
    defaultBankPreset,
    accounts
  };
}

async function upsertBankAccount(
  db,
  {
    actor,
    accountId = null,
    label,
    institution = 'CBA',
    maskedSuffix = null,
    defaultPreset = 'cba_netbank_csv',
    status = 'active',
    customMapping = null,
    expectedVersion = null,
    idempotencyKey = null,
    note = '',
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const resolvedId =
    typeof accountId === 'string' && accountId.trim()
      ? accountId.trim().toLowerCase()
      : slugifyAccountId(label);
  if (!resolvedId) {
    throw httpError(
      400,
      'Provide a valid bank account label or identifier.',
      'invalid-bank-account-id'
    );
  }

  const normalizedAccount = normalizeBankAccountEntry({
    id: resolvedId,
    label,
    institution,
    maskedSuffix,
    defaultPreset,
    status,
    customMapping
  });

  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  const cleanIdemKey = idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null;
  const payloadHash = cleanIdemKey
    ? hashIdempotencyPayload({ account: normalizedAccount, expectedVersion })
    : null;

  const settingsCol = expensesCollection('settings', env);
  const idemCol = expensesCollection('idempotency', env);
  const docRef = db.doc(`${settingsCol}/${BANK_ACCOUNTS_DOC_ID}`);
  const idemRef = cleanIdemKey
    ? db.doc(
        `${idemCol}/${buildIdempotencyDocId({
          scope: 'settings:bankAccount.saved',
          actorUid: actor.uid,
          idempotencyKey: cleanIdemKey
        })}`
      )
    : null;

  return db.runTransaction(async (tx) => {
    const reads = [tx.get(docRef)];
    if (idemRef) reads.push(tx.get(idemRef));
    const [docSnap, idemSnap] = await Promise.all(reads);

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data() || {};
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key already used with a different bank-account payload.',
          'idempotency-payload-mismatch'
        );
      }
      return prev.response;
    }

    const before = docSnap.exists ? docSnap.data() : null;
    const currentVersion = before ? Number(before.version ?? 1) : 0;
    if (expectedVersion !== null && expectedVersion !== undefined) {
      if (Number(expectedVersion) !== currentVersion) {
        throw httpError(
          409,
          `Version conflict on bankAccounts settings: expected ${expectedVersion}, found ${currentVersion}.`,
          'version-conflict'
        );
      }
    }

    const existingList =
      before && Array.isArray(before.accounts) && before.accounts.length > 0
        ? before.accounts.map((a) => ({ ...a }))
        : DEFAULT_BANK_ACCOUNTS.map((a) => ({ ...a }));

    if (existingList.length >= 25 && !existingList.some((a) => a.id === normalizedAccount.id)) {
      throw httpError(
        400,
        'Maximum of 25 configured bank accounts reached.',
        'too-many-bank-accounts'
      );
    }

    const idx = existingList.findIndex((a) => a.id === normalizedAccount.id);
    const isNew = idx === -1;
    if (isNew) {
      existingList.push(normalizedAccount);
    } else {
      existingList[idx] = normalizedAccount;
    }

    if (!existingList.some((a) => a.status === 'active')) {
      throw httpError(
        400,
        'At least one MWA bank account must remain active.',
        'last-active-bank-account'
      );
    }

    const nextVersion = currentVersion + 1;
    const serverNow = FieldValue.serverTimestamp();
    const nextDoc = {
      schemaVersion: SCHEMA_VERSION,
      id: BANK_ACCOUNTS_DOC_ID,
      accounts: existingList,
      version: nextVersion,
      createdAt: before?.createdAt ?? serverNow,
      createdBy: before?.createdBy ?? actor.email,
      updatedAt: serverNow,
      updatedBy: actor.email
    };
    assertNoPlaintextBankSecrets(nextDoc, 'expenseSettings.bankAccounts');

    tx.set(docRef, nextDoc);

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'settings',
        entityId: BANK_ACCOUNTS_DOC_ID,
        entityVersion: nextVersion,
        action: isNew ? 'bankAccount.created' : 'bankAccount.updated',
        actor,
        idempotencyKey: cleanIdemKey,
        note: cleanNote || `${isNew ? 'Added' : 'Updated'} bank account ${normalizedAccount.label}`,
        before: before ? { accounts: before.accounts, version: currentVersion } : null,
        after: { account: normalizedAccount, version: nextVersion },
        timestamp: serverNow
      },
      env
    );

    const response = {
      account: normalizedAccount,
      accounts: existingList,
      version: nextVersion
    };

    if (idemRef) {
      tx.set(idemRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'settings:bankAccount.saved',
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

// ---------------------------------------------------------------------------
// File decoding, hardened XLSX ZIP/formula inspection & RFC-4180 CSV parsing
// ---------------------------------------------------------------------------

function decodeStatementBase64(contentBase64) {
  if (typeof contentBase64 !== 'string' || !contentBase64.trim()) {
    throw httpError(
      400,
      'Choose a non-empty CSV or XLSX bank statement file.',
      'empty-statement-file'
    );
  }
  const stripped = contentBase64.trim();
  const maxBase64Len = Math.ceil(MAX_STATEMENT_BYTES / 3) * 4 + 8;
  if (
    stripped.length > maxBase64Len ||
    stripped.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)
  ) {
    throw httpError(
      400,
      'Choose a valid CSV or XLSX bank statement smaller than 2 MB.',
      'invalid-statement-encoding'
    );
  }
  const bytes = Buffer.from(stripped, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_STATEMENT_BYTES) {
    throw httpError(
      400,
      'Bank statement file must be between 1 byte and 2 MB.',
      'statement-file-size-exceeded'
    );
  }
  return bytes;
}

function detectFileKind(fileName, bytes) {
  const cleanName = typeof fileName === 'string' ? fileName.trim() : '';
  const lower = cleanName.toLowerCase();
  const isPkZip =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;
  const isLegacyOle =
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0;

  if (isLegacyOle || lower.endsWith('.xls')) {
    throw httpError(
      400,
      'Legacy binary .xls files are not supported. Export or save the statement as .csv or .xlsx.',
      'unsupported-xls-format'
    );
  }
  if (isPkZip || lower.endsWith('.xlsx')) {
    if (!isPkZip) {
      throw httpError(
        400,
        'File has an .xlsx extension but is not a valid XLSX archive.',
        'invalid-xlsx-archive'
      );
    }
    return 'xlsx';
  }
  if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    return 'csv';
  }
  throw httpError(
    400,
    'Unsupported file extension. Upload a .csv or .xlsx bank statement.',
    'unsupported-statement-extension'
  );
}

function inspectStatementZip(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error) {
          return reject(
            httpError(
              400,
              'Choose an unencrypted standard XLSX bank statement.',
              'invalid-xlsx-archive'
            )
          );
        }
        let entryCount = 0;
        let declaredUncompressed = 0;
        let actualUncompressed = 0;
        let sheetCount = 0;
        let settled = false;
        const names = new Set();

        const fail = (
          msg = 'XLSX archive is invalid, contains macros/links, or exceeds safe expansion limits.',
          code = 'unsafe-xlsx-archive'
        ) => {
          if (settled) return;
          settled = true;
          try {
            zip.close();
          } catch {
            // ignore close error
          }
          reject(httpError(400, msg, code));
        };

        zip.on('error', () => fail());
        zip.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            zip.close();
          } catch {
            // ignore
          }
          if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) {
            return reject(
              httpError(400, 'Choose a standard XLSX workbook.', 'invalid-xlsx-archive')
            );
          }
          resolve();
        });

        zip.on('entry', (entry) => {
          entryCount += 1;
          declaredUncompressed += entry.uncompressedSize;
          if (
            entryCount > 1000 ||
            declaredUncompressed > MAX_EXPANDED_XLSX_BYTES ||
            entry.uncompressedSize > 8 * 1024 * 1024 ||
            Boolean(entry.generalPurposeBitFlag & 1) ||
            ![0, 8].includes(entry.compressionMethod) ||
            names.has(entry.fileName) ||
            /vbaProject|externalLinks|\.bin$/i.test(entry.fileName)
          ) {
            return fail();
          }
          names.add(entry.fileName);
          const isWorksheet = /^xl\/worksheets\/sheet[0-9]+\.xml$/.test(entry.fileName);
          if (isWorksheet) {
            sheetCount += 1;
            if (sheetCount > MAX_WORKSHEETS) {
              return fail(
                `XLSX statement workbooks may contain at most ${MAX_WORKSHEETS} worksheets.`,
                'too-many-worksheets'
              );
            }
          }

          zip.openReadStream(entry, (err, stream) => {
            if (err) return fail();
            const inspectXml =
              isWorksheet || /^xl\/(sharedStrings|styles)\.xml$/.test(entry.fileName);
            const chunks = [];
            stream.on('error', () => fail());
            stream.on('data', (chunk) => {
              actualUncompressed += chunk.length;
              if (inspectXml) chunks.push(chunk);
              if (actualUncompressed > MAX_EXPANDED_XLSX_BYTES) {
                stream.destroy();
                fail();
              }
            });
            stream.on('end', () => {
              if (inspectXml) {
                const xml = Buffer.concat(chunks).toString('utf8');
                const rowTags = isWorksheet
                  ? (xml.match(/<(?:[\w.-]+:)?row(?:\s|\/?>)/g) || []).length
                  : 0;
                const cellTags = isWorksheet
                  ? (xml.match(/<(?:[\w.-]+:)?c(?:\s|\/?>)/g) || []).length
                  : 0;
                const siTags = (xml.match(/<(?:[\w.-]+:)?si(?:\s|\/?>)/g) || []).length;
                if (rowTags > MAX_RAW_ROWS + 50 || cellTags > 80_000 || siTags > 25_000) {
                  return fail(
                    `XLSX statement exceeds maximum supported rows (${MAX_TRANSACTIONS_PER_IMPORT}) or cell count.`,
                    'statement-row-limit-exceeded'
                  );
                }
              }
              if (!settled) zip.readEntry();
            });
          });
        });

        zip.readEntry();
      }
    );
  });
}

function normalizeXlsxCellValue(rawValue, rowNumber, colNumber) {
  if (rawValue === null || rawValue === undefined) return '';
  let val = rawValue;

  if (typeof val === 'object' && !(val instanceof Date)) {
    if ('formula' in val || 'sharedFormula' in val) {
      throw httpError(
        400,
        `Worksheet row ${rowNumber}, column ${colNumber} contains a spreadsheet formula. Export or paste values only.`,
        'formula-cell-prohibited'
      );
    }
    if ('error' in val) {
      throw httpError(
        400,
        `Worksheet row ${rowNumber}, column ${colNumber} contains a spreadsheet formula error (${String(val.error)}).`,
        'worksheet-error-cell'
      );
    }
    if (Array.isArray(val.richText)) {
      val = val.richText.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
    } else if (typeof val.text === 'string') {
      val = val.text;
    } else if ('result' in val) {
      throw httpError(
        400,
        `Worksheet row ${rowNumber}, column ${colNumber} contains a calculated cell. Export values only.`,
        'formula-cell-prohibited'
      );
    } else {
      throw httpError(
        400,
        `Worksheet row ${rowNumber}, column ${colNumber} has an unsupported Excel object value.`,
        'unsupported-cell-type'
      );
    }
  }

  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) {
      throw httpError(
        400,
        `Worksheet row ${rowNumber}, column ${colNumber} contains an invalid Excel date.`,
        'invalid-excel-date'
      );
    }
    return val.toISOString().slice(0, 10);
  }

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw httpError(
        400,
        `Worksheet row ${rowNumber}, column ${colNumber} contains a non-finite number.`,
        'invalid-excel-number'
      );
    }
    const scaled = val * 100;
    const roundedCents = Math.round(scaled);
    if (Math.abs(scaled - roundedCents) > 1e-6) {
      // Preserve full string so money parser reports clear >2-decimal validation error if mapped to amount.
      return String(val);
    }
    if (Number.isInteger(val)) return String(val);
    return (roundedCents / 100).toFixed(2);
  }

  if (typeof val === 'boolean') {
    return val ? 'TRUE' : 'FALSE';
  }

  return String(val).trim();
}

async function parseXlsxGrid(bytes, requestedWorksheetName = null) {
  await inspectStatementZip(bytes);
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes);
  } catch {
    throw httpError(
      400,
      'The XLSX workbook could not be read. Ensure it is a standard unencrypted .xlsx export.',
      'unreadable-xlsx-workbook'
    );
  }

  if (!workbook.worksheets || workbook.worksheets.length === 0) {
    throw httpError(400, 'The XLSX workbook contains no worksheets.', 'empty-xlsx-workbook');
  }

  const worksheetNames = workbook.worksheets.map((ws) => ws.name);
  let targetSheet = workbook.worksheets[0];
  if (typeof requestedWorksheetName === 'string' && requestedWorksheetName.trim()) {
    const found = workbook.getWorksheet(requestedWorksheetName.trim());
    if (!found) {
      throw httpError(
        400,
        `Worksheet "${requestedWorksheetName.trim()}" was not found in the workbook.`,
        'worksheet-not-found'
      );
    }
    targetSheet = found;
  } else {
    const firstNonEmpty = workbook.worksheets.find((ws) => ws.rowCount > 0);
    if (firstNonEmpty) targetSheet = firstNonEmpty;
  }

  if (targetSheet.rowCount > MAX_RAW_ROWS) {
    throw httpError(
      400,
      `Worksheet "${targetSheet.name}" has ${targetSheet.rowCount} rows (maximum ${MAX_RAW_ROWS} rows per upload).`,
      'statement-row-limit-exceeded'
    );
  }

  const colCount = Math.min(Math.max(targetSheet.columnCount || 1, 1), MAX_COLUMNS);
  const rows = [];
  for (let r = 1; r <= targetSheet.rowCount; r += 1) {
    const rowObj = targetSheet.getRow(r);
    const cells = [];
    let lastNonEmpty = -1;
    const width = Math.min(Math.max(rowObj.cellCount || colCount, colCount), MAX_COLUMNS);
    for (let c = 1; c <= width; c += 1) {
      const text = normalizeXlsxCellValue(rowObj.getCell(c).value, r, c);
      cells.push(text);
      if (text !== '') lastNonEmpty = c - 1;
    }
    rows.push({
      rowNumber: r,
      cells: lastNonEmpty >= 0 ? cells.slice(0, lastNonEmpty + 1) : []
    });
  }

  return {
    fileKind: 'xlsx',
    worksheetNames,
    selectedWorksheet: targetSheet.name,
    rows
  };
}

function detectCsvDelimiter(text) {
  const firstLines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 10);
  if (firstLines.length === 0) return ',';
  let commaScore = 0;
  let tabScore = 0;
  for (const line of firstLines) {
    commaScore += (line.match(/,/g) || []).length;
    tabScore += (line.match(/\t/g) || []).length;
  }
  return tabScore > commaScore && commaScore === 0 ? '\t' : ',';
}

function parseCsvGrid(bytes) {
  for (let i = 0; i < Math.min(bytes.length, 8192); i += 1) {
    if (bytes[i] === 0x00) {
      throw httpError(
        400,
        'CSV file contains binary NUL bytes. Upload a UTF-8 CSV or standard XLSX file.',
        'binary-csv-rejected'
      );
    }
  }

  let text = bytes.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  if (!text.trim()) {
    throw httpError(400, 'CSV bank statement file is empty.', 'empty-statement-file');
  }

  const delimiter = detectCsvDelimiter(text);
  const rows = [];
  let currentCells = [];
  let currentField = '';
  let inQuotes = false;
  let currentLineStart = 1;
  let lineCounter = 1;

  const flushRow = () => {
    currentCells.push(currentField.trim());
    currentField = '';
    if (currentCells.length > MAX_COLUMNS) {
      throw httpError(
        400,
        `CSV row ${currentLineStart} exceeds ${MAX_COLUMNS} columns.`,
        'too-many-columns'
      );
    }
    let lastNonEmpty = -1;
    for (let k = 0; k < currentCells.length; k += 1) {
      if (currentCells[k] !== '') lastNonEmpty = k;
    }
    rows.push({
      rowNumber: currentLineStart,
      cells: lastNonEmpty >= 0 ? currentCells.slice(0, lastNonEmpty + 1) : []
    });
    if (rows.length > MAX_RAW_ROWS) {
      throw httpError(
        400,
        `Statement exceeds maximum supported rows (${MAX_RAW_ROWS}). Split large archives by quarter or month.`,
        'statement-row-limit-exceeded'
      );
    }
    currentCells = [];
    currentLineStart = lineCounter;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') lineCounter += 1;
        else if (ch === '\r' && text[i + 1] !== '\n') lineCounter += 1;
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.trim() === '') {
      inQuotes = true;
      currentField = '';
      continue;
    }

    if (ch === delimiter) {
      currentCells.push(currentField.trim());
      currentField = '';
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      lineCounter += 1;
      flushRow();
      continue;
    }

    currentField += ch;
  }

  if (inQuotes) {
    throw httpError(
      400,
      `CSV file has an unclosed quoted field starting near row ${currentLineStart}.`,
      'malformed-csv-quotes'
    );
  }
  if (currentField.length > 0 || currentCells.length > 0) {
    flushRow();
  }

  return {
    fileKind: 'csv',
    worksheetNames: [],
    selectedWorksheet: null,
    rows
  };
}

// ---------------------------------------------------------------------------
// Date, integer-cents money, preset column resolution & fingerprinting
// ---------------------------------------------------------------------------

function buildValidIsoDate(year, month, day) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1990 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  try {
    return assertIsoDateOnly(iso, 'transactionDate');
  } catch {
    return null;
  }
}

function expandTwoDigitYear(yy) {
  const n = Number(yy);
  if (!Number.isInteger(n) || n < 0 || n > 99) return null;
  return n < 70 ? 2000 + n : 1900 + n;
}

function parseStatementDate(raw, dateFormat = 'auto') {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;

  // Allow timestamps like "14/12/2026 09:41:00" or "2026-12-14T00:00:00Z" by taking leading date part.
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(cleaned);
  if (isoMatch && (dateFormat === 'auto' || dateFormat === 'YYYY-MM-DD')) {
    return buildValidIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  const slashMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s+.*)?$/.exec(cleaned);
  if (slashMatch) {
    const a = Number(slashMatch[1]);
    const b = Number(slashMatch[2]);
    const y =
      slashMatch[3].length === 2 ? expandTwoDigitYear(slashMatch[3]) : Number(slashMatch[3]);
    if (!y) return null;
    if (dateFormat === 'MM/DD/YYYY') {
      return buildValidIsoDate(y, a, b);
    }
    if (dateFormat === 'YYYY-MM-DD' || dateFormat === 'DD MMM YYYY') {
      return null;
    }
    // Australian standard: DD/MM/YYYY
    return buildValidIsoDate(y, b, a);
  }

  const wordMatch = /^(\d{1,2})[\s/-]+([A-Za-z]{3,9})[\s,/-]+(\d{2}|\d{4})(?:\s+.*)?$/.exec(
    cleaned
  );
  if (wordMatch && (dateFormat === 'auto' || dateFormat === 'DD MMM YYYY')) {
    const day = Number(wordMatch[1]);
    const monthKey = wordMatch[2].slice(0, 4).toLowerCase();
    const month = MONTH_INDEX_BY_ABBR[monthKey] || MONTH_INDEX_BY_ABBR[monthKey.slice(0, 3)];
    const year =
      wordMatch[3].length === 2 ? expandTwoDigitYear(wordMatch[3]) : Number(wordMatch[3]);
    if (!month || !year) return null;
    return buildValidIsoDate(year, month, day);
  }

  return null;
}

function parseStatementMoneyCents(raw, { field = 'amount', allowZero = false } = {}) {
  if (raw === null || raw === undefined) return null;
  let text = String(raw).trim();
  if (!text) return null;

  let explicitSign = 0;

  // Handle parentheses negative: "(143.50)" or "($1,243.50)"
  const parenMatch = /^\(\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*\)$/.exec(text);
  if (parenMatch) {
    text = parenMatch[1];
    explicitSign = -1;
  } else {
    // Handle trailing CR/DR or trailing minus: "143.50 DR", "5,250.00 CR", "143.50-"
    const drCrMatch = /^(.+?)\s*(DR|CR|DB)\.?$/i.exec(text);
    if (drCrMatch) {
      text = drCrMatch[1].trim();
      const tag = drCrMatch[2].toUpperCase();
      explicitSign = tag === 'CR' ? 1 : -1;
    } else if (text.endsWith('-') && !text.startsWith('-')) {
      text = text.slice(0, -1).trim();
      explicitSign = -1;
    }
  }

  // Strip currency label prefix/suffix like "AUD 143.50"
  text = text
    .replace(/^AUD\s*/i, '')
    .replace(/\s*AUD$/i, '')
    .trim();

  const parsed = parseAudToCents(text, {
    field,
    allowZero: true,
    allowNegative: true
  });

  let signed = parsed;
  if (explicitSign !== 0) {
    signed = explicitSign * Math.abs(parsed);
  }

  return assertAudCents(signed, {
    field,
    allowZero,
    allowNegative: true
  });
}

function normalizeHeaderKey(header) {
  return String(header || '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function maskSensitiveRawSampleRows(rows, headers = []) {
  const sensitiveCols = new Set();
  headers.forEach((h, idx) => {
    if (isSensitiveAccountHeader(h)) {
      sensitiveCols.add(idx);
    }
  });
  return rows.map((r) => ({
    rowNumber: r.rowNumber,
    cells: r.cells.map((cell, idx) => {
      const str = String(cell ?? '');
      if (sensitiveCols.has(idx) || isStandaloneBankAccountValue(str)) {
        return maskLast4Digits(str);
      }
      return redactBankSecretsInNarrative(str);
    })
  }));
}

function findMatchingColumnIndex(headers, patterns) {
  const normalized = headers.map((h) => normalizeHeaderKey(h));
  for (const pattern of patterns) {
    const idx = normalized.findIndex((h) =>
      typeof pattern === 'string' ? h === pattern : pattern.test(h)
    );
    if (idx !== -1) return idx;
  }
  return -1;
}

const COMMON_HEADER_PATTERNS = Object.freeze({
  date: [
    'date',
    'transaction date',
    'process date',
    'processed date',
    'effective date',
    'value date',
    'posted date',
    /\bdate\b/
  ],
  narrative: [
    'narrative',
    'transaction description',
    'transaction details',
    'description',
    'details',
    'particulars',
    'merchant name',
    'memo',
    'payee'
  ],
  secondaryNarrative: [
    'reference',
    'payment reference',
    'customer reference',
    'serial',
    'serial number',
    'cheque number'
  ],
  amount: ['amount', 'transaction amount', 'aud amount', 'net amount', 'amount aud'],
  debit: ['debit amount', 'debit', 'withdrawal', 'withdrawals', 'debit aud', 'money out'],
  credit: ['credit amount', 'credit', 'deposit', 'deposits', 'credit aud', 'money in'],
  direction: ['dr cr', 'drcr', 'debit credit', 'type', 'transaction type', 'direction', 'cr dr'],
  balance: ['running balance', 'balance', 'closing balance', 'account balance', 'balance aud']
});

function detectHeaderRowAndColumns(nonEmptyRows, maxScan = 25) {
  const limit = Math.min(nonEmptyRows.length, maxScan);
  for (let i = 0; i < limit; i += 1) {
    const candidate = nonEmptyRows[i];
    if (candidate.cells.length < 2) continue;
    // A header row never starts with a valid calendar date in cell 0.
    if (parseStatementDate(candidate.cells[0], 'auto')) continue;

    const dateIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.date);
    if (dateIdx === -1) continue;

    const narrativeIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.narrative);
    const amountIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.amount);
    const debitIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.debit);
    const creditIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.credit);

    const hasAmountMapping = amountIdx !== -1 || (debitIdx !== -1 && creditIdx !== -1);
    if (!hasAmountMapping || narrativeIdx === -1) continue;

    const secondaryNarrativeIdx = findMatchingColumnIndex(
      candidate.cells,
      COMMON_HEADER_PATTERNS.secondaryNarrative
    );
    const directionIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.direction);
    const balanceIdx = findMatchingColumnIndex(candidate.cells, COMMON_HEADER_PATTERNS.balance);

    return {
      headerRowIndexInNonEmpty: i,
      headerRowNumber: candidate.rowNumber,
      headers: candidate.cells,
      mapping: {
        dateIdx,
        narrativeIdx,
        secondaryNarrativeIdx: secondaryNarrativeIdx !== narrativeIdx ? secondaryNarrativeIdx : -1,
        amountMode: debitIdx !== -1 && creditIdx !== -1 ? 'split' : 'signed',
        amountIdx,
        debitIdx,
        creditIdx,
        directionIdx: directionIdx !== narrativeIdx ? directionIdx : -1,
        balanceIdx,
        dateFormat: 'auto'
      }
    };
  }
  return null;
}

function resolveCustomColumnIndex(headers, hasHeaderRow, spec, fieldName) {
  if (!spec) return -1;
  if (!hasHeaderRow) {
    const oneBased = Number(spec);
    if (!Number.isInteger(oneBased) || oneBased < 1 || oneBased > MAX_COLUMNS) {
      throw httpError(400, `Invalid 1-based column index for ${fieldName}.`, 'invalid-column-map');
    }
    return oneBased - 1;
  }
  const exactIdx = headers.findIndex((h) => String(h).trim() === spec);
  if (exactIdx !== -1) return exactIdx;
  const normSpec = normalizeHeaderKey(spec);
  const normIdx = headers.findIndex((h) => normalizeHeaderKey(h) === normSpec);
  if (normIdx !== -1) return normIdx;
  if (/^\d+$/.test(spec)) {
    const numeric = Number(spec);
    if (numeric >= 1 && numeric <= Math.max(headers.length, MAX_COLUMNS)) {
      return numeric - 1;
    }
  }
  throw httpError(
    400,
    `Mapped column "${spec}" for ${fieldName} was not found in statement headers (${headers.filter(Boolean).join(', ') || 'none'}).`,
    'mapped-column-not-found'
  );
}

function resolvePresetStrategy(preset, nonEmptyRows, customMapping) {
  if (!BANK_PRESETS.includes(preset)) {
    throw httpError(
      400,
      `preset must be one of: ${BANK_PRESETS.join(', ')}.`,
      'invalid-bank-preset'
    );
  }

  if (preset === 'custom') {
    const validCustom = validateCustomMapping(customMapping, { required: true });
    const afterSkip = nonEmptyRows.filter((r) => r.rowNumber > validCustom.skipTopRows);
    if (afterSkip.length === 0) {
      throw httpError(
        400,
        'No rows remain after applying skipTopRows.',
        'empty-statement-after-skip'
      );
    }
    let headers = [];
    let dataStartIdx = 0;
    let preambleRows = nonEmptyRows.filter((r) => r.rowNumber <= validCustom.skipTopRows);
    if (validCustom.hasHeaderRow) {
      headers = afterSkip[0].cells;
      dataStartIdx = 1;
    }
    const narrativeIdx = resolveCustomColumnIndex(
      headers,
      validCustom.hasHeaderRow,
      validCustom.narrativeColumn,
      'narrativeColumn'
    );
    const secondaryNarrativeIdx = resolveCustomColumnIndex(
      headers,
      validCustom.hasHeaderRow,
      validCustom.secondaryNarrativeColumn,
      'secondaryNarrativeColumn'
    );
    if (validCustom.hasHeaderRow) {
      const mappedPrimaryHeader = headers[narrativeIdx] || '';
      const mappedSecondaryHeader =
        secondaryNarrativeIdx >= 0 ? headers[secondaryNarrativeIdx] || '' : '';
      if (isSensitiveAccountHeader(mappedPrimaryHeader)) {
        throw httpError(
          400,
          `Custom mapping narrativeColumn resolved to sensitive header "${mappedPrimaryHeader}". Map a transaction description column instead of an account/BSB column.`,
          'plaintext-bank-secret-forbidden'
        );
      }
      if (mappedSecondaryHeader && isSensitiveAccountHeader(mappedSecondaryHeader)) {
        throw httpError(
          400,
          `Custom mapping secondaryNarrativeColumn resolved to sensitive header "${mappedSecondaryHeader}". Map a reference/description column instead of an account/BSB column.`,
          'plaintext-bank-secret-forbidden'
        );
      }
    }
    const mapping = {
      dateIdx: resolveCustomColumnIndex(
        headers,
        validCustom.hasHeaderRow,
        validCustom.dateColumn,
        'dateColumn'
      ),
      narrativeIdx,
      secondaryNarrativeIdx,
      amountMode: validCustom.amountMode,
      amountIdx:
        validCustom.amountMode === 'signed'
          ? resolveCustomColumnIndex(
              headers,
              validCustom.hasHeaderRow,
              validCustom.amountColumn,
              'amountColumn'
            )
          : -1,
      directionIdx:
        validCustom.amountMode === 'signed'
          ? resolveCustomColumnIndex(
              headers,
              validCustom.hasHeaderRow,
              validCustom.directionColumn,
              'directionColumn'
            )
          : -1,
      debitIdx:
        validCustom.amountMode === 'split'
          ? resolveCustomColumnIndex(
              headers,
              validCustom.hasHeaderRow,
              validCustom.debitColumn,
              'debitColumn'
            )
          : -1,
      creditIdx:
        validCustom.amountMode === 'split'
          ? resolveCustomColumnIndex(
              headers,
              validCustom.hasHeaderRow,
              validCustom.creditColumn,
              'creditColumn'
            )
          : -1,
      balanceIdx: resolveCustomColumnIndex(
        headers,
        validCustom.hasHeaderRow,
        validCustom.balanceColumn,
        'balanceColumn'
      ),
      dateFormat: validCustom.dateFormat
    };
    return {
      headers,
      preambleRows,
      dataRows: afterSkip.slice(dataStartIdx),
      mapping
    };
  }

  if (preset === 'cba_netbank_csv') {
    // Primary Default #1: CBA NetBank 4-column headerless CSV (Date, Signed Amount, Narrative, Balance)
    const first = nonEmptyRows[0];
    const hasOptionalHeader =
      first &&
      !parseStatementDate(first.cells[0], 'auto') &&
      /\bdate\b/i.test(String(first.cells[0] || ''));
    return {
      headers: hasOptionalHeader
        ? first.cells
        : ['Date (Col 1)', 'Signed Amount (Col 2)', 'Narrative (Col 3)', 'Running Balance (Col 4)'],
      preambleRows: [],
      dataRows: hasOptionalHeader ? nonEmptyRows.slice(1) : nonEmptyRows,
      mapping: {
        dateIdx: 0,
        amountMode: 'signed',
        amountIdx: 1,
        directionIdx: -1,
        debitIdx: -1,
        creditIdx: -1,
        narrativeIdx: 2,
        secondaryNarrativeIdx: -1,
        balanceIdx: 3,
        dateFormat: 'auto'
      }
    };
  }

  // Header-first detection for CBA CommBiz, Westpac, NAB, ANZ, St.George
  const detected = detectHeaderRowAndColumns(nonEmptyRows, 25);
  if (detected) {
    return {
      headers: detected.headers,
      preambleRows: nonEmptyRows.slice(0, detected.headerRowIndexInNonEmpty),
      dataRows: nonEmptyRows.slice(detected.headerRowIndexInNonEmpty + 1),
      mapping: detected.mapping
    };
  }

  // Headerless fallbacks for ANZ (3/4-col) and NAB (6/7-col) and headerless CommBiz
  const firstRow = nonEmptyRows[0];
  if (firstRow && parseStatementDate(firstRow.cells[0], 'auto')) {
    if (preset === 'anz' && firstRow.cells.length >= 3) {
      return {
        headers: ['Date (Col 1)', 'Amount (Col 2)', 'Details (Col 3)', 'Balance (Col 4)'],
        preambleRows: [],
        dataRows: nonEmptyRows,
        mapping: {
          dateIdx: 0,
          amountMode: 'signed',
          amountIdx: 1,
          directionIdx: -1,
          debitIdx: -1,
          creditIdx: -1,
          narrativeIdx: 2,
          secondaryNarrativeIdx: -1,
          balanceIdx: firstRow.cells.length >= 4 ? 3 : -1,
          dateFormat: 'auto'
        }
      };
    }

    if (preset === 'nab' && firstRow.cells.length >= 6) {
      // NAB headerless: Date, Amount, Account#, Empty/Type, Type, Details/Merchant, Balance
      const narrativeCol = firstRow.cells.length >= 7 ? 5 : 4;
      const balanceCol = firstRow.cells.length >= 7 ? 6 : 5;
      return {
        headers: [
          'Date (Col 1)',
          'Amount (Col 2)',
          '[Account Masked]',
          'Code',
          'Type',
          'Details',
          'Balance'
        ],
        preambleRows: [],
        dataRows: nonEmptyRows,
        mapping: {
          dateIdx: 0,
          amountMode: 'signed',
          amountIdx: 1,
          directionIdx: -1,
          debitIdx: -1,
          creditIdx: -1,
          narrativeIdx: narrativeCol,
          secondaryNarrativeIdx: -1,
          balanceIdx: balanceCol,
          dateFormat: 'auto'
        }
      };
    }

    if (preset === 'cba_commbiz' && firstRow.cells.length >= 4) {
      return {
        headers: ['Date (Col 1)', 'Amount (Col 2)', 'Narrative (Col 3)', 'Balance (Col 4)'],
        preambleRows: [],
        dataRows: nonEmptyRows,
        mapping: {
          dateIdx: 0,
          amountMode: 'signed',
          amountIdx: 1,
          directionIdx: -1,
          debitIdx: -1,
          creditIdx: -1,
          narrativeIdx: 2,
          secondaryNarrativeIdx: -1,
          balanceIdx: 3,
          dateFormat: 'auto'
        }
      };
    }
  }

  throw httpError(
    400,
    `Could not locate expected ${preset} columns in this statement. Choose the matching preset or switch to Custom Column Mapping.`,
    'preset-header-mismatch'
  );
}

function isIgnorableInfoRow(cells, mapping) {
  const dateRaw = String(cells[mapping.dateIdx] ?? '').trim();
  const narrativeRaw = String(cells[mapping.narrativeIdx] ?? '').trim();
  const firstCell = String(cells[0] ?? '').trim();

  // CBA NetBank pending/unsettled transactions have "Pending" instead of a settled date
  if (/^pending$/i.test(dateRaw) || /^pending\s*[-:]/i.test(firstCell)) {
    return 'Unsettled / pending row skipped until bank settlement date is posted';
  }

  // Statement summary / opening / closing balance footer lines without a transaction amount
  if (
    !dateRaw &&
    /^(opening balance|closing balance|totals?|end of statement|page \d+)/i.test(
      narrativeRaw || firstCell
    )
  ) {
    return 'Statement summary / balance footer row skipped';
  }
  if (
    /^(opening balance|closing balance)$/i.test(narrativeRaw) &&
    mapping.amountMode === 'split' &&
    !String(cells[mapping.debitIdx] ?? '').trim() &&
    !String(cells[mapping.creditIdx] ?? '').trim()
  ) {
    return 'Statement opening/closing balance row skipped';
  }

  return null;
}

function resolveSignedAmountFromRow(cells, mapping) {
  if (mapping.amountMode === 'split') {
    const rawDebit = mapping.debitIdx >= 0 ? String(cells[mapping.debitIdx] ?? '').trim() : '';
    const rawCredit = mapping.creditIdx >= 0 ? String(cells[mapping.creditIdx] ?? '').trim() : '';

    const debitCents = rawDebit
      ? parseStatementMoneyCents(rawDebit, { field: 'debitAmount', allowZero: true })
      : 0;
    const creditCents = rawCredit
      ? parseStatementMoneyCents(rawCredit, { field: 'creditAmount', allowZero: true })
      : 0;

    if (debitCents !== 0 && creditCents !== 0) {
      throw httpError(
        400,
        'Row cannot have non-zero amounts in both Debit and Credit columns simultaneously.',
        'ambiguous-split-amount'
      );
    }
    if (debitCents === 0 && creditCents === 0) {
      return 0;
    }
    return debitCents !== 0 ? -Math.abs(debitCents) : Math.abs(creditCents);
  }

  const rawAmount = mapping.amountIdx >= 0 ? String(cells[mapping.amountIdx] ?? '').trim() : '';
  if (!rawAmount) {
    throw httpError(400, 'Missing transaction amount.', 'missing-amount');
  }
  let cents = parseStatementMoneyCents(rawAmount, { field: 'amount', allowZero: true });
  if (cents === 0) return 0;

  if (mapping.directionIdx >= 0) {
    const dirRaw = String(cells[mapping.directionIdx] ?? '')
      .trim()
      .toUpperCase();
    if (dirRaw === 'DR' || dirRaw === 'D' || dirRaw === 'DEBIT' || dirRaw === 'DB') {
      cents = -Math.abs(cents);
    } else if (dirRaw === 'CR' || dirRaw === 'C' || dirRaw === 'CREDIT') {
      cents = Math.abs(cents);
    }
  }

  return cents;
}

function normalizeNarrativeForFingerprint(narrative) {
  return String(narrative || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

function computeBankRowFingerprint({ bankAccountId, transactionDate, amountCents, narrative }) {
  const canonical = `${bankAccountId}|${transactionDate}|${amountCents}|${normalizeNarrativeForFingerprint(narrative)}`;
  return sha256Hex(canonical);
}

async function parseBankStatementPayload({
  bankAccountId,
  preset,
  customMapping = null,
  worksheetName = null,
  fileName,
  contentBase64
}) {
  const cleanFileName = typeof fileName === 'string' ? fileName.trim() : '';
  if (!cleanFileName || cleanFileName.length > 255) {
    throw httpError(400, 'fileName is required (1..255 characters).', 'invalid-file-name');
  }

  const bytes = decodeStatementBase64(contentBase64);
  const fileSha256 = sha256Hex(bytes);
  const fileKind = detectFileKind(cleanFileName, bytes);

  if (fileKind === 'xlsx' && preset === 'cba_netbank_csv') {
    throw httpError(
      400,
      'CBA NetBank preset expects a .csv file. For .xlsx workbooks, select CBA CommBiz or Custom Mapping.',
      'preset-file-kind-mismatch'
    );
  }

  const grid =
    fileKind === 'xlsx' ? await parseXlsxGrid(bytes, worksheetName) : parseCsvGrid(bytes);

  const nonEmptyRows = grid.rows.filter((r) => r.cells.some((c) => String(c || '').trim() !== ''));
  if (nonEmptyRows.length === 0) {
    throw httpError(
      400,
      'The uploaded statement contains no non-empty rows.',
      'empty-statement-rows'
    );
  }

  // If custom preset is selected without customMapping yet (step 1 inspection), return detected headers/sample rows.
  if (preset === 'custom' && !customMapping) {
    const firstCells = nonEmptyRows[0].cells;
    const looksLikeHeader = !parseStatementDate(firstCells[0], 'auto');
    const detectedHeaders = looksLikeHeader
      ? firstCells
      : firstCells.map((_, idx) => `Column ${idx + 1}`);
    return {
      needsCustomMapping: true,
      fileSha256,
      fileKind,
      fileSizeBytes: bytes.length,
      worksheetNames: grid.worksheetNames,
      selectedWorksheet: grid.selectedWorksheet,
      detectedHeaders,
      hasDetectedHeaderRow: looksLikeHeader,
      sampleRawRows: maskSensitiveRawSampleRows(nonEmptyRows.slice(0, 8), detectedHeaders),
      parsedRows: [],
      skippedInfoRows: [],
      invalidRows: []
    };
  }

  const strategy = resolvePresetStrategy(preset, nonEmptyRows, customMapping);
  const skippedInfoRows = strategy.preambleRows.map((r) => ({
    rowNumber: r.rowNumber,
    reason: 'Preamble / metadata row above statement header skipped'
  }));
  const invalidRows = [];
  const rawParsed = [];

  for (const row of strategy.dataRows) {
    const skipReason = isIgnorableInfoRow(row.cells, strategy.mapping);
    if (skipReason) {
      skippedInfoRows.push({ rowNumber: row.rowNumber, reason: skipReason });
      continue;
    }

    const rawDate = String(row.cells[strategy.mapping.dateIdx] ?? '').trim();
    const transactionDate = parseStatementDate(rawDate, strategy.mapping.dateFormat);
    if (!transactionDate) {
      invalidRows.push({
        rowNumber: row.rowNumber,
        reason: `Invalid or missing calendar date "${rawDate.slice(0, 40)}"`
      });
      continue;
    }

    let signedAmountCents;
    try {
      signedAmountCents = resolveSignedAmountFromRow(row.cells, strategy.mapping);
    } catch (err) {
      invalidRows.push({
        rowNumber: row.rowNumber,
        reason: err.message || 'Invalid monetary amount'
      });
      continue;
    }

    if (signedAmountCents === 0) {
      skippedInfoRows.push({
        rowNumber: row.rowNumber,
        reason: 'Zero-dollar ($0.00) informational row skipped'
      });
      continue;
    }

    const rawPrimaryNarrative = String(row.cells[strategy.mapping.narrativeIdx] ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    const rawSecondaryNarrative =
      strategy.mapping.secondaryNarrativeIdx >= 0
        ? String(row.cells[strategy.mapping.secondaryNarrativeIdx] ?? '')
            .trim()
            .replace(/\s+/g, ' ')
        : '';

    if (preset === 'custom') {
      if (isStandaloneBankAccountValue(rawPrimaryNarrative)) {
        throw httpError(
          400,
          `Row ${row.rowNumber}: mapped narrative column appears to contain a raw bank account or BSB number. Map the transaction description column instead.`,
          'plaintext-bank-secret-forbidden'
        );
      }
      if (rawSecondaryNarrative && isExplicitBankSecretValue(rawSecondaryNarrative)) {
        throw httpError(
          400,
          `Row ${row.rowNumber}: mapped secondary narrative column appears to contain a raw bank account or BSB number. Map a reference/description column instead.`,
          'plaintext-bank-secret-forbidden'
        );
      }
    }

    let rawCombinedNarrative = rawPrimaryNarrative;
    if (rawSecondaryNarrative) {
      if (!rawCombinedNarrative.toLowerCase().includes(rawSecondaryNarrative.toLowerCase())) {
        rawCombinedNarrative = rawCombinedNarrative
          ? `${rawCombinedNarrative} · ${rawSecondaryNarrative}`
          : rawSecondaryNarrative;
      }
    }
    if (!rawCombinedNarrative) {
      rawCombinedNarrative = signedAmountCents < 0 ? 'BANK DEBIT' : 'BANK CREDIT';
    }
    if (rawCombinedNarrative.length > 500) {
      rawCombinedNarrative = rawCombinedNarrative.slice(0, 500);
    }

    let narrative = redactBankSecretsInNarrative(rawPrimaryNarrative);
    if (rawSecondaryNarrative) {
      const secondary = redactBankSecretsInNarrative(rawSecondaryNarrative);
      if (secondary && !narrative.toLowerCase().includes(secondary.toLowerCase())) {
        narrative = narrative ? `${narrative} · ${secondary}` : secondary;
      }
    }
    if (!narrative) {
      narrative = signedAmountCents < 0 ? 'BANK DEBIT' : 'BANK CREDIT';
    }
    if (narrative.length > 500) {
      narrative = narrative.slice(0, 500);
    }

    let runningBalanceCents = null;
    if (strategy.mapping.balanceIdx >= 0) {
      const rawBal = String(row.cells[strategy.mapping.balanceIdx] ?? '').trim();
      if (rawBal) {
        try {
          runningBalanceCents = parseStatementMoneyCents(rawBal, {
            field: 'runningBalance',
            allowZero: true
          });
        } catch (err) {
          invalidRows.push({
            rowNumber: row.rowNumber,
            reason: `Invalid running balance "${rawBal.slice(0, 40)}": ${err.message}`
          });
          continue;
        }
      }
    }

    rawParsed.push({
      sourceRowNumber: row.rowNumber,
      transactionDate,
      direction: signedAmountCents < 0 ? 'debit' : 'credit',
      amountCents: signedAmountCents,
      runningBalanceCents,
      narrative,
      fingerprint: computeBankRowFingerprint({
        bankAccountId,
        transactionDate,
        amountCents: signedAmountCents,
        narrative: rawCombinedNarrative
      })
    });
  }

  if (rawParsed.length > MAX_TRANSACTIONS_PER_IMPORT) {
    throw httpError(
      400,
      `Statement contains ${rawParsed.length} transactions (maximum ${MAX_TRANSACTIONS_PER_IMPORT} per upload).`,
      'statement-row-limit-exceeded'
    );
  }

  if (rawParsed.length === 0 && invalidRows.length === 0) {
    throw httpError(
      400,
      'No valid non-zero transactions were found in the uploaded statement.',
      'no-valid-transactions'
    );
  }

  // Detect whether file runs newest-first (like CBA NetBank CSV) or oldest-first so
  // `statementSequence` (`0..N-1`) always increases chronologically (earliest -> latest).
  const isNewestFirst =
    rawParsed.length >= 2 &&
    rawParsed[0].transactionDate > rawParsed[rawParsed.length - 1].transactionDate;

  const chronologicalRows = isNewestFirst ? [...rawParsed].reverse() : [...rawParsed];
  const parsedRows = chronologicalRows.map((row, idx) => ({
    ...row,
    statementSequence: idx
  }));

  return {
    needsCustomMapping: false,
    fileSha256,
    fileKind,
    fileSizeBytes: bytes.length,
    worksheetNames: grid.worksheetNames,
    selectedWorksheet: grid.selectedWorksheet,
    detectedHeaders: strategy.headers,
    hasDetectedHeaderRow: strategy.headers.length > 0,
    sampleRawRows: maskSensitiveRawSampleRows(nonEmptyRows.slice(0, 6), strategy.headers),
    parsedRows,
    skippedInfoRows,
    invalidRows
  };
}

// ---------------------------------------------------------------------------
// Cross-format fingerprint + occurrence-count deduplication engine
// ---------------------------------------------------------------------------

function classifyDuplicateRows(parsedRows, existingActiveTransactions = []) {
  // Group existing non-reversed transactions by fingerprint in chronological order.
  const existingByFingerprint = new Map();
  const sortedExisting = [...existingActiveTransactions]
    .filter((tx) => tx && tx.reconciliationStatus !== 'reversed')
    .sort(
      (a, b) =>
        String(a.transactionDate || '').localeCompare(String(b.transactionDate || '')) ||
        Number(a.statementSequence ?? 0) - Number(b.statementSequence ?? 0)
    );

  for (const tx of sortedExisting) {
    const fp = tx.fingerprint;
    if (!fp) continue;
    if (!existingByFingerprint.has(fp)) existingByFingerprint.set(fp, []);
    existingByFingerprint.get(fp).push(tx);
  }

  // Group incoming row indices by fingerprint (parsedRows is already chronological).
  const incomingIndicesByFp = new Map();
  parsedRows.forEach((row, idx) => {
    if (!incomingIndicesByFp.has(row.fingerprint)) {
      incomingIndicesByFp.set(row.fingerprint, []);
    }
    incomingIndicesByFp.get(row.fingerprint).push(idx);
  });

  const duplicateByIndex = new Map();

  for (const [fp, rowIndices] of incomingIndicesByFp.entries()) {
    const pool = [...(existingByFingerprint.get(fp) || [])];
    if (pool.length === 0) continue;

    const unmatchedIncoming = [];

    // Pass 1: Exact runningBalanceCents tie-breaker when non-null on both sides.
    for (const idx of rowIndices) {
      const incoming = parsedRows[idx];
      if (incoming.runningBalanceCents !== null) {
        const matchPos = pool.findIndex(
          (ex) =>
            ex.runningBalanceCents !== null &&
            ex.runningBalanceCents !== undefined &&
            Number(ex.runningBalanceCents) === incoming.runningBalanceCents
        );
        if (matchPos !== -1) {
          const matched = pool.splice(matchPos, 1)[0];
          duplicateByIndex.set(idx, {
            isDuplicate: true,
            duplicateReason: 'fingerprint_and_balance',
            matchedTransactionId: matched.id,
            matchedBankImportId: matched.bankImportId
          });
          continue;
        }
      }
      unmatchedIncoming.push(idx);
    }

    // Pass 2: Occurrence-count matching across formats when either side lacks runningBalanceCents.
    // (Never match two rows that BOTH carry non-null DIFFERENT running balances, so a morning
    // NetBank export with 1x $50 COLES @ bal $950 never swallows an afternoon 2nd $50 COLES @ bal $900.)
    for (const idx of unmatchedIncoming) {
      if (pool.length === 0) break;
      const incoming = parsedRows[idx];
      const matchPos = pool.findIndex(
        (ex) =>
          incoming.runningBalanceCents === null ||
          ex.runningBalanceCents === null ||
          ex.runningBalanceCents === undefined
      );
      if (matchPos !== -1) {
        const matched = pool.splice(matchPos, 1)[0];
        duplicateByIndex.set(idx, {
          isDuplicate: true,
          duplicateReason: 'fingerprint_occurrence',
          matchedTransactionId: matched.id,
          matchedBankImportId: matched.bankImportId
        });
      }
    }
  }

  return parsedRows.map((row, idx) => {
    const dup = duplicateByIndex.get(idx);
    if (dup) {
      return {
        ...row,
        ...dup
      };
    }
    return {
      ...row,
      isDuplicate: false,
      duplicateReason: null,
      matchedTransactionId: null,
      matchedBankImportId: null
    };
  });
}

function summarizeClassifiedRows(classifiedRows) {
  const newRows = classifiedRows.filter((r) => !r.isDuplicate);
  const duplicateRows = classifiedRows.filter((r) => r.isDuplicate);
  const newDebits = newRows.filter((r) => r.direction === 'debit');
  const newCredits = newRows.filter((r) => r.direction === 'credit');

  const dates = classifiedRows.map((r) => r.transactionDate).sort();

  return {
    totalParsedCount: classifiedRows.length,
    newCount: newRows.length,
    duplicateCount: duplicateRows.length,
    newDebitCount: newDebits.length,
    newDebitTotalCents: sumAudCents(newDebits, (r) => r.amountCents, 'newDebitTotalCents'),
    newCreditCount: newCredits.length,
    newCreditTotalCents: sumAudCents(newCredits, (r) => r.amountCents, 'newCreditTotalCents'),
    dateFrom: dates.length > 0 ? dates[0] : null,
    dateTo: dates.length > 0 ? dates[dates.length - 1] : null
  };
}

function buildAccountLockRef(db, settingsCol, bankAccountId) {
  return db.doc(`${settingsCol}/bankImportLock_${bankAccountId}`);
}

function assertAccountLockAvailable(lockSnap, lockToken) {
  if (!lockSnap || !lockSnap.exists) return;
  const data = lockSnap.data() || {};
  if (data.active !== true) return;
  if (data.lockToken && data.lockToken === lockToken) return;
  const expiresAtMs = Number(data.expiresAtMs || 0);
  const remainingMs = expiresAtMs - Date.now();
  if (remainingMs > 0) {
    const remainingSec = Math.max(1, Math.ceil(remainingMs / 1000));
    throw httpError(
      409,
      `Another bank statement import or void operation is currently in progress for this bank account. Wait ~${remainingSec}s and retry.`,
      'bank-account-import-in-progress'
    );
  }
}

async function renewAccountLock(db, lockRef, lockToken) {
  if (!lockRef || !lockToken) return;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(lockRef);
    if (!snap.exists || snap.data()?.active !== true || snap.data()?.lockToken !== lockToken) {
      throw httpError(
        409,
        'Bank account import lock expired or was superseded during batch commit.',
        'bank-account-import-lock-lost'
      );
    }
    const nowMs = Date.now();
    tx.set(lockRef, {
      ...snap.data(),
      schemaVersion: SCHEMA_VERSION,
      expiresAtMs: nowMs + IMPORT_LOCK_TTL_MS,
      updatedAt: FieldValue.serverTimestamp()
    });
  });
}

async function releaseAccountLock(db, lockRef, lockToken) {
  if (!lockRef || !lockToken) return;
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      if (!snap.exists) return;
      const data = snap.data() || {};
      if (data.lockToken !== lockToken) return;
      tx.set(lockRef, {
        ...data,
        schemaVersion: SCHEMA_VERSION,
        active: false,
        releasedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    });
  } catch (err) {
    console.error('[expensesBankImports] Failed to release account lock:', err?.message || err);
  }
}

function summarizeLiveAccountSnapshots({ impSnap, txSnap, fileSha256 }) {
  const completedImportIds = new Set();
  let matchingImport = null;
  impSnap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    if (data.status === 'completed') {
      completedImportIds.add(docSnap.id);
      if (fileSha256 && data.fileSha256 === fileSha256) {
        matchingImport = { id: docSnap.id, ...data };
      }
    }
  });

  const activeTransactions = [];
  let maxExistingSequence = -1;
  txSnap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const parentCompleted = Boolean(data.bankImportId && completedImportIds.has(data.bankImportId));
    if (data.reconciliationStatus !== 'reversed' && parentCompleted) {
      activeTransactions.push({ id: docSnap.id, ...data });
    }
    const seq = Number(data.statementSequence ?? -1);
    if (Number.isSafeInteger(seq) && seq > maxExistingSequence) {
      maxExistingSequence = seq;
    }
  });

  return {
    activeTransactions,
    maxExistingSequence,
    matchingImport
  };
}

async function loadAccountExistingState(db, bankAccountId, fileSha256, { env = process.env } = {}) {
  const txCol = expensesCollection('bankTransactions', env);
  const impCol = expensesCollection('bankImports', env);

  const [txSnap, impSnap] = await Promise.all([
    db.collection(txCol).where('bankAccountId', '==', bankAccountId).get(),
    db.collection(impCol).where('bankAccountId', '==', bankAccountId).get()
  ]);

  return summarizeLiveAccountSnapshots({ impSnap, txSnap, fileSha256 });
}

// ---------------------------------------------------------------------------
// Public Service Operations: Preview, Commit, List Imports, List Register, Void
// ---------------------------------------------------------------------------

async function previewBankStatementImport(
  db,
  {
    actor,
    bankAccountId,
    preset = null,
    customMapping = null,
    worksheetName = null,
    fileName,
    contentBase64,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const config = await loadBankAccountsConfig(db, { env });
  const cleanAccountId = typeof bankAccountId === 'string' ? bankAccountId.trim() : '';
  const account = config.accounts.find((a) => a.id === cleanAccountId && a.status === 'active');
  if (!account) {
    throw httpError(
      400,
      'Select an active MWA bank account before previewing a statement.',
      'unknown-bank-account'
    );
  }

  const effectivePreset = preset || account.defaultPreset || config.defaultBankPreset;
  const effectiveCustomMapping =
    effectivePreset === 'custom' ? customMapping || account.customMapping || null : null;

  const parsed = await parseBankStatementPayload({
    bankAccountId: account.id,
    preset: effectivePreset,
    customMapping: effectiveCustomMapping,
    worksheetName,
    fileName,
    contentBase64
  });

  if (parsed.needsCustomMapping) {
    return {
      bankAccount: account,
      preset: effectivePreset,
      needsCustomMapping: true,
      fileName: fileName.trim(),
      fileKind: parsed.fileKind,
      fileSizeBytes: parsed.fileSizeBytes,
      fileSha256: parsed.fileSha256,
      worksheetNames: parsed.worksheetNames,
      selectedWorksheet: parsed.selectedWorksheet,
      detectedHeaders: parsed.detectedHeaders,
      hasDetectedHeaderRow: parsed.hasDetectedHeaderRow,
      sampleRawRows: parsed.sampleRawRows,
      exactFileAlreadyImported: false,
      existingImport: null,
      summary: {
        totalParsedCount: 0,
        newCount: 0,
        duplicateCount: 0,
        newDebitCount: 0,
        newDebitTotalCents: 0,
        newCreditCount: 0,
        newCreditTotalCents: 0,
        dateFrom: null,
        dateTo: null
      },
      rows: [],
      skippedInfoRows: [],
      invalidRows: []
    };
  }

  const existingState = await loadAccountExistingState(db, account.id, parsed.fileSha256, { env });
  const classified = classifyDuplicateRows(parsed.parsedRows, existingState.activeTransactions);
  const summary = summarizeClassifiedRows(classified);

  // Return newest-first in preview table for natural bank-statement reading.
  const previewRows = [...classified].reverse();

  return {
    bankAccount: account,
    preset: effectivePreset,
    needsCustomMapping: false,
    fileName: fileName.trim(),
    fileKind: parsed.fileKind,
    fileSizeBytes: parsed.fileSizeBytes,
    fileSha256: parsed.fileSha256,
    worksheetNames: parsed.worksheetNames,
    selectedWorksheet: parsed.selectedWorksheet,
    detectedHeaders: parsed.detectedHeaders,
    hasDetectedHeaderRow: parsed.hasDetectedHeaderRow,
    sampleRawRows: parsed.sampleRawRows,
    exactFileAlreadyImported: Boolean(existingState.matchingImport),
    existingImport: existingState.matchingImport
      ? serializeBankImport(existingState.matchingImport)
      : null,
    summary,
    rows: previewRows,
    skippedInfoRows: parsed.skippedInfoRows,
    invalidRows: parsed.invalidRows
  };
}

function serializeBankImport(doc = {}) {
  return {
    id: doc.id || '',
    importNumber: doc.importNumber || doc.id || '',
    bankAccountId: doc.bankAccountId || '',
    bankAccountLabel: doc.bankAccountLabel || doc.bankAccountId || '',
    preset: doc.preset || 'cba_netbank_csv',
    status: doc.status || 'completed',
    originalFileName: doc.originalFileName || '',
    fileSha256: doc.fileSha256 || '',
    rowCount: Number(doc.rowCount ?? 0),
    parsedRowCount: Number(doc.parsedRowCount ?? doc.rowCount ?? 0),
    duplicateSkippedCount: Number(doc.duplicateSkippedCount ?? 0),
    skippedInfoCount: Number(doc.skippedInfoCount ?? 0),
    debitCount: Number(doc.debitCount ?? 0),
    debitTotalCents: Number(doc.debitTotalCents ?? 0),
    creditCount: Number(doc.creditCount ?? 0),
    creditTotalCents: Number(doc.creditTotalCents ?? 0),
    dateFrom: doc.dateFrom || null,
    dateTo: doc.dateTo || null,
    importedByUid: doc.importedByUid || '',
    importedByEmail: doc.importedByEmail || '',
    importedDate: doc.importedDate || '',
    financialYear: doc.financialYear || '',
    retentionUntil: doc.retentionUntil || '',
    note: doc.note || '',
    voidReason: doc.voidReason || null,
    voidedByEmail: doc.voidedByEmail || null,
    voidedAt: serializeTimestamp(doc.voidedAt),
    version: Number(doc.version ?? 1),
    createdAt: serializeTimestamp(doc.createdAt),
    updatedAt: serializeTimestamp(doc.updatedAt)
  };
}

function serializeBankTransaction(doc = {}) {
  return {
    id: doc.id || '',
    bankImportId: doc.bankImportId || '',
    bankAccountId: doc.bankAccountId || '',
    bankAccountLabel: doc.bankAccountLabel || doc.bankAccountId || '',
    transactionDate: doc.transactionDate || '',
    statementSequence: Number(doc.statementSequence ?? 0),
    fingerprint: doc.fingerprint || '',
    direction: doc.direction || (Number(doc.amountCents ?? 0) < 0 ? 'debit' : 'credit'),
    currency: doc.currency || CURRENCY,
    amountCents: Number(doc.amountCents ?? 0),
    allocatedAmountCents: Number(doc.allocatedAmountCents ?? 0),
    runningBalanceCents:
      doc.runningBalanceCents === null || doc.runningBalanceCents === undefined
        ? null
        : Number(doc.runningBalanceCents),
    narrative: redactBankSecretsInNarrative(doc.narrative || ''),
    reconciliationStatus: doc.reconciliationStatus || 'unmatched',
    financialYear: doc.financialYear || '',
    retentionUntil: doc.retentionUntil || '',
    version: Number(doc.version ?? 1),
    createdAt: serializeTimestamp(doc.createdAt),
    updatedAt: serializeTimestamp(doc.updatedAt)
  };
}

async function commitBankStatementImport(
  db,
  {
    actor,
    bankAccountId,
    preset = null,
    customMapping = null,
    saveCustomMappingToAccount = false,
    worksheetName = null,
    fileName,
    contentBase64,
    note = '',
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCanManageBankImports(actor);

  const cleanIdemKey = validateIdempotencyKey(idempotencyKey);
  const config = await loadBankAccountsConfig(db, { env });
  const cleanAccountId = typeof bankAccountId === 'string' ? bankAccountId.trim() : '';
  const account = config.accounts.find((a) => a.id === cleanAccountId && a.status === 'active');
  if (!account) {
    throw httpError(
      400,
      'Select an active MWA bank account before importing a statement.',
      'unknown-bank-account'
    );
  }

  const effectivePreset = preset || account.defaultPreset || config.defaultBankPreset;
  const effectiveCustomMapping =
    effectivePreset === 'custom'
      ? validateCustomMapping(customMapping || account.customMapping, { required: true })
      : null;
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  const parsed = await parseBankStatementPayload({
    bankAccountId: account.id,
    preset: effectivePreset,
    customMapping: effectiveCustomMapping,
    worksheetName,
    fileName,
    contentBase64
  });

  if (parsed.invalidRows.length > 0) {
    const sample = parsed.invalidRows[0];
    throw httpError(
      400,
      `Statement contains ${parsed.invalidRows.length} invalid row(s) (first at row ${sample.rowNumber}: ${sample.reason}). Fix the file or choose the matching preset before importing.`,
      'statement-contains-invalid-rows'
    );
  }

  const payloadHash = hashIdempotencyPayload({
    bankAccountId: account.id,
    preset: effectivePreset,
    fileSha256: parsed.fileSha256,
    selectedWorksheet: parsed.selectedWorksheet || null,
    customMapping: effectiveCustomMapping
  });
  const idemCol = expensesCollection('idempotency', env);
  const idemDocId = buildIdempotencyDocId({
    scope: 'bankImports:bankImport.completed',
    actorUid: actor.uid,
    idempotencyKey: cleanIdemKey
  });
  const idemRef = db.doc(`${idemCol}/${idemDocId}`);

  // Fast idempotency replay check prior to classification
  const preIdemSnap = await idemRef.get();
  if (preIdemSnap.exists) {
    const prev = preIdemSnap.data() || {};
    if (prev.payloadHash !== payloadHash) {
      throw httpError(
        409,
        'Idempotency key has already been used with a different bank statement payload.',
        'idempotency-payload-mismatch'
      );
    }
    return { ...prev.response, replayed: true };
  }

  if (saveCustomMappingToAccount && (effectiveCustomMapping || effectivePreset)) {
    await upsertBankAccount(db, {
      actor,
      accountId: account.id,
      label: account.label,
      institution: account.institution,
      maskedSuffix: account.maskedSuffix,
      defaultPreset: effectivePreset,
      status: account.status,
      customMapping: effectiveCustomMapping || account.customMapping,
      idempotencyKey: `${cleanIdemKey}:acct`,
      note: `Saved default preset (${effectivePreset}) during statement import`,
      env
    });
  }

  const importedDate = todaySydneyIsoDate();
  const fy = computeAustralianFinancialYear(importedDate);
  const impCol = expensesCollection('bankImports', env);
  const txCol = expensesCollection('bankTransactions', env);
  const settingsCol = expensesCollection('settings', env);
  const counterRef = db.doc(`${settingsCol}/bankImportCounter_${fy.label}`);
  const lockRef = buildAccountLockRef(db, settingsCol, account.id);
  const lockToken = `imp_${randomBytes(8).toString('hex')}`;

  // Pre-load current account transactions to classify duplicates.
  // Both Path A (<=450) and Path B (>450) re-verify inside a Firestore transaction with the
  // per-account import lock held so concurrent uploads cannot double-write.
  const initialState = await loadAccountExistingState(db, account.id, parsed.fileSha256, { env });
  if (initialState.matchingImport) {
    throw httpError(
      409,
      `This exact statement file (${fileName.trim()}) was already imported on ${initialState.matchingImport.importedDate} (${initialState.matchingImport.importNumber || initialState.matchingImport.id}).`,
      'duplicate-statement-file'
    );
  }

  const initialClassified = classifyDuplicateRows(
    parsed.parsedRows,
    initialState.activeTransactions
  );
  const initialNewRows = initialClassified.filter((r) => !r.isDuplicate);
  if (initialNewRows.length === 0) {
    throw httpError(
      409,
      `All ${initialClassified.length} transaction(s) in this statement have already been imported into ${account.label}. Zero duplicate rows were written.`,
      'all-rows-already-imported'
    );
  }

  // Path A: Single Firestore transaction (<= 450 new rows — standard monthly statements)
  if (initialNewRows.length <= SINGLE_TX_ROW_LIMIT) {
    return db.runTransaction(async (tx) => {
      const [idemSnap, counterSnap, lockSnap, liveTxSnap, liveImpSnap] = await Promise.all([
        tx.get(idemRef),
        tx.get(counterRef),
        tx.get(lockRef),
        tx.get(db.collection(txCol).where('bankAccountId', '==', account.id)),
        tx.get(db.collection(impCol).where('bankAccountId', '==', account.id))
      ]);

      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key has already been used with a different bank statement payload.',
            'idempotency-payload-mismatch'
          );
        }
        return { ...prev.response, replayed: true };
      }

      assertAccountLockAvailable(lockSnap, lockToken);

      const {
        activeTransactions: liveActiveTx,
        maxExistingSequence: maxSeq,
        matchingImport: liveDupImport
      } = summarizeLiveAccountSnapshots({
        impSnap: liveImpSnap,
        txSnap: liveTxSnap,
        fileSha256: parsed.fileSha256
      });
      if (liveDupImport) {
        throw httpError(
          409,
          `This exact statement file (${fileName.trim()}) was already imported on ${liveDupImport.importedDate}.`,
          'duplicate-statement-file'
        );
      }

      const classified = classifyDuplicateRows(parsed.parsedRows, liveActiveTx);
      const summary = summarizeClassifiedRows(classified);
      const newRows = classified.filter((r) => !r.isDuplicate);
      if (newRows.length === 0) {
        throw httpError(
          409,
          `All ${classified.length} transaction(s) in this statement have already been imported into ${account.label}.`,
          'all-rows-already-imported'
        );
      }

      const nextImpSeq = Number(counterSnap.exists ? (counterSnap.data()?.nextSeq ?? 0) : 0) + 1;
      const importNumber = `BIMP-${fy.label}-${String(nextImpSeq).padStart(4, '0')}`;
      const importId = `bimp_${randomBytes(8).toString('hex')}`;
      const serverNow = FieldValue.serverTimestamp();
      const baseSeqOffset = maxSeq + 1;

      const validatedImport = validateBankImportRecord({
        id: importId,
        bankAccountId: account.id,
        preset: effectivePreset,
        status: 'completed',
        originalFileName: fileName.trim(),
        fileSha256: parsed.fileSha256,
        rowCount: newRows.length,
        importedByUid: actor.uid,
        importedByEmail: actor.email,
        importedDate,
        financialYear: fy.label,
        retentionUntil: computeStatutoryRetentionUntil(importedDate),
        version: 1
      });

      const importRecord = {
        ...validatedImport,
        importNumber,
        bankAccountLabel: account.label,
        parsedRowCount: classified.length,
        duplicateSkippedCount: summary.duplicateCount,
        skippedInfoCount: parsed.skippedInfoRows.length,
        debitCount: summary.newDebitCount,
        debitTotalCents: summary.newDebitTotalCents,
        creditCount: summary.newCreditCount,
        creditTotalCents: summary.newCreditTotalCents,
        dateFrom: summary.dateFrom,
        dateTo: summary.dateTo,
        note: cleanNote,
        voidReason: null,
        voidedByUid: null,
        voidedByEmail: null,
        voidedAt: null,
        createdAt: serverNow,
        updatedAt: serverNow
      };
      assertNoPlaintextBankSecrets(importRecord, 'bankImport');

      tx.set(counterRef, { fy: fy.label, nextSeq: nextImpSeq, updatedAt: serverNow });
      tx.set(db.doc(`${impCol}/${importId}`), importRecord);

      for (let i = 0; i < newRows.length; i += 1) {
        const row = newRows[i];
        const txId = `${importId}_${String(i).padStart(4, '0')}`;
        const validatedTx = validateBankTransactionRecord({
          id: txId,
          bankImportId: importId,
          bankAccountId: account.id,
          transactionDate: row.transactionDate,
          statementSequence: baseSeqOffset + i,
          fingerprint: row.fingerprint,
          direction: row.direction,
          currency: CURRENCY,
          amountCents: row.amountCents,
          allocatedAmountCents: 0,
          runningBalanceCents: row.runningBalanceCents,
          narrative: row.narrative,
          reconciliationStatus: 'unmatched',
          version: 1
        });
        const txRecord = {
          ...validatedTx,
          bankAccountLabel: account.label,
          sourceRowNumber: row.sourceRowNumber,
          createdAt: serverNow,
          updatedAt: serverNow
        };
        assertNoPlaintextBankSecrets(txRecord, 'bankTransaction');
        tx.set(db.doc(`${txCol}/${txId}`), txRecord);
      }

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'bankImports',
          entityId: importId,
          entityVersion: 1,
          action: 'bankImport.completed',
          actor,
          idempotencyKey: cleanIdemKey,
          note:
            cleanNote ||
            `Imported ${newRows.length} row(s) from ${fileName.trim()} (${summary.duplicateCount} duplicate(s) skipped)`,
          before: null,
          after: {
            importNumber,
            bankAccountId: account.id,
            preset: effectivePreset,
            rowCount: newRows.length,
            duplicateSkippedCount: summary.duplicateCount,
            debitCount: summary.newDebitCount,
            debitTotalCents: summary.newDebitTotalCents,
            creditCount: summary.newCreditCount,
            creditTotalCents: summary.newCreditTotalCents,
            fileSha256: parsed.fileSha256
          },
          timestamp: serverNow
        },
        env
      );

      const response = {
        replayed: false,
        importRecord: serializeBankImport({
          ...importRecord,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }),
        summary
      };

      tx.set(idemRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'bankImports:bankImport.completed',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });

      return response;
    });
  }

  // Path B: Large statement (451..2,000 rows) — lock + re-verify in staging tx -> chunked batches
  // -> auto-rollback on failure -> complete import + release lock.
  const importId = `bimp_${randomBytes(8).toString('hex')}`;

  const stagedInfo = await db.runTransaction(async (tx) => {
    const [idemSnap, counterSnap, lockSnap, liveTxSnap, liveImpSnap] = await Promise.all([
      tx.get(idemRef),
      tx.get(counterRef),
      tx.get(lockRef),
      tx.get(db.collection(txCol).where('bankAccountId', '==', account.id)),
      tx.get(db.collection(impCol).where('bankAccountId', '==', account.id))
    ]);

    if (idemSnap.exists) {
      const prev = idemSnap.data() || {};
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different bank statement payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { replayedResponse: { ...prev.response, replayed: true } };
    }

    assertAccountLockAvailable(lockSnap, lockToken);

    const {
      activeTransactions: liveActiveTx,
      maxExistingSequence: maxSeq,
      matchingImport: liveDupImport
    } = summarizeLiveAccountSnapshots({
      impSnap: liveImpSnap,
      txSnap: liveTxSnap,
      fileSha256: parsed.fileSha256
    });
    if (liveDupImport) {
      throw httpError(
        409,
        `This exact statement file (${fileName.trim()}) was already imported on ${liveDupImport.importedDate}.`,
        'duplicate-statement-file'
      );
    }

    const classified = classifyDuplicateRows(parsed.parsedRows, liveActiveTx);
    const summary = summarizeClassifiedRows(classified);
    const newRows = classified.filter((r) => !r.isDuplicate);
    if (newRows.length === 0) {
      throw httpError(
        409,
        `All ${classified.length} transaction(s) in this statement have already been imported into ${account.label}. Zero duplicate rows were written.`,
        'all-rows-already-imported'
      );
    }

    const nextImpSeq = Number(counterSnap.exists ? (counterSnap.data()?.nextSeq ?? 0) : 0) + 1;
    const importNumber = `BIMP-${fy.label}-${String(nextImpSeq).padStart(4, '0')}`;
    const serverNow = FieldValue.serverTimestamp();
    const nowMs = Date.now();
    const stagedRecord = {
      ...validateBankImportRecord({
        id: importId,
        bankAccountId: account.id,
        preset: effectivePreset,
        status: 'staged',
        originalFileName: fileName.trim(),
        fileSha256: parsed.fileSha256,
        rowCount: newRows.length,
        importedByUid: actor.uid,
        importedByEmail: actor.email,
        importedDate,
        financialYear: fy.label,
        retentionUntil: computeStatutoryRetentionUntil(importedDate),
        version: 1
      }),
      importNumber,
      bankAccountLabel: account.label,
      parsedRowCount: classified.length,
      duplicateSkippedCount: summary.duplicateCount,
      skippedInfoCount: parsed.skippedInfoRows.length,
      debitCount: summary.newDebitCount,
      debitTotalCents: summary.newDebitTotalCents,
      creditCount: summary.newCreditCount,
      creditTotalCents: summary.newCreditTotalCents,
      dateFrom: summary.dateFrom,
      dateTo: summary.dateTo,
      note: cleanNote,
      voidReason: null,
      voidedByUid: null,
      voidedByEmail: null,
      voidedAt: null,
      createdAt: serverNow,
      updatedAt: serverNow
    };
    assertNoPlaintextBankSecrets(stagedRecord, 'bankImport');

    tx.set(lockRef, {
      schemaVersion: SCHEMA_VERSION,
      active: true,
      bankAccountId: account.id,
      lockToken,
      operation: 'import',
      importId,
      actorUid: actor.uid,
      actorEmail: actor.email,
      acquiredAtMs: nowMs,
      expiresAtMs: nowMs + IMPORT_LOCK_TTL_MS,
      updatedAt: serverNow
    });
    tx.set(counterRef, { fy: fy.label, nextSeq: nextImpSeq, updatedAt: serverNow });
    tx.set(db.doc(`${impCol}/${importId}`), stagedRecord);
    return {
      importNumber,
      stagedRecord,
      newRows,
      summary,
      baseSeqOffset: maxSeq + 1
    };
  });

  if (stagedInfo.replayedResponse) return stagedInfo.replayedResponse;

  const { newRows, summary, baseSeqOffset } = stagedInfo;
  const writtenTxItems = [];

  try {
    for (let start = 0; start < newRows.length; start += CHUNK_BATCH_SIZE) {
      const slice = newRows.slice(start, start + CHUNK_BATCH_SIZE);
      const batch = db.batch();
      const serverNow = FieldValue.serverTimestamp();
      const sliceItems = [];
      slice.forEach((row, offset) => {
        const idx = start + offset;
        const txId = `${importId}_${String(idx).padStart(4, '0')}`;
        const validatedTx = validateBankTransactionRecord({
          id: txId,
          bankImportId: importId,
          bankAccountId: account.id,
          transactionDate: row.transactionDate,
          statementSequence: baseSeqOffset + idx,
          fingerprint: row.fingerprint,
          direction: row.direction,
          currency: CURRENCY,
          amountCents: row.amountCents,
          allocatedAmountCents: 0,
          runningBalanceCents: row.runningBalanceCents,
          narrative: row.narrative,
          reconciliationStatus: 'unmatched',
          version: 1
        });
        const txRecord = {
          ...validatedTx,
          bankAccountLabel: account.label,
          sourceRowNumber: row.sourceRowNumber,
          createdAt: serverNow,
          updatedAt: serverNow
        };
        assertNoPlaintextBankSecrets(txRecord, 'bankTransaction');
        const txRef = db.doc(`${txCol}/${txId}`);
        batch.set(txRef, txRecord);
        sliceItems.push({ ref: txRef, record: txRecord });
      });
      await batch.commit();
      writtenTxItems.push(...sliceItems);
      if (start + CHUNK_BATCH_SIZE < newRows.length) {
        await renewAccountLock(db, lockRef, lockToken);
      }
    }

    return await db.runTransaction(async (tx) => {
      const impRef = db.doc(`${impCol}/${importId}`);
      const [snap, lockSnap] = await Promise.all([tx.get(impRef), tx.get(lockRef)]);
      if (
        !snap.exists ||
        snap.data()?.status !== 'staged' ||
        Number(snap.data()?.version ?? 1) !== 1
      ) {
        throw httpError(
          409,
          'Staged bank statement import was already finalized or voided before completion.',
          'staged-import-state-changed'
        );
      }
      if (
        !lockSnap.exists ||
        lockSnap.data()?.active !== true ||
        lockSnap.data()?.lockToken !== lockToken
      ) {
        throw httpError(
          409,
          'Bank account import lock expired or was superseded during batch commit.',
          'bank-account-import-lock-lost'
        );
      }
      const before = snap.data();
      const serverNow = FieldValue.serverTimestamp();
      const validatedCompletedImport = validateBankImportRecord({
        ...before,
        status: 'completed',
        version: 2
      });
      const completedRecord = {
        ...before,
        ...validatedCompletedImport,
        updatedAt: serverNow
      };
      tx.set(impRef, completedRecord);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'bankImports',
          entityId: importId,
          entityVersion: 2,
          action: 'bankImport.completed',
          actor,
          idempotencyKey: cleanIdemKey,
          note:
            cleanNote ||
            `Imported ${newRows.length} row(s) from ${fileName.trim()} (${summary.duplicateCount} duplicate(s) skipped)`,
          before: { status: 'staged', version: 1 },
          after: {
            importNumber: stagedInfo.importNumber,
            bankAccountId: account.id,
            preset: effectivePreset,
            rowCount: newRows.length,
            duplicateSkippedCount: summary.duplicateCount,
            debitCount: summary.newDebitCount,
            debitTotalCents: summary.newDebitTotalCents,
            creditCount: summary.newCreditCount,
            creditTotalCents: summary.newCreditTotalCents,
            fileSha256: parsed.fileSha256
          },
          timestamp: serverNow
        },
        env
      );

      const response = {
        replayed: false,
        importRecord: serializeBankImport({
          ...completedRecord,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }),
        summary
      };
      tx.set(idemRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'bankImports:bankImport.completed',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
      tx.set(lockRef, {
        ...lockSnap.data(),
        schemaVersion: SCHEMA_VERSION,
        active: false,
        releasedAt: serverNow,
        updatedAt: serverNow
      });
      return response;
    });
  } catch (err) {
    // Auto-rollback any partially written rows and mark the staged import voided (with financeAudit)
    // so it never leaves live partial data or blocks a clean retry.
    const rollbackReason = 'Interrupted large bank statement import auto-rolled back';
    try {
      for (let start = 0; start < writtenTxItems.length; start += CHUNK_BATCH_SIZE) {
        const rollbackBatch = db.batch();
        const serverNow = FieldValue.serverTimestamp();
        for (const item of writtenTxItems.slice(start, start + CHUNK_BATCH_SIZE)) {
          const nextVer = Number(item.record.version ?? 1) + 1;
          const validatedRollbackTx = validateBankTransactionRecord({
            ...item.record,
            reconciliationStatus: 'reversed',
            version: nextVer
          });
          rollbackBatch.set(item.ref, {
            ...item.record,
            ...validatedRollbackTx,
            voidReason: rollbackReason,
            updatedAt: serverNow
          });
        }
        await rollbackBatch.commit();
      }
      await db.runTransaction(async (tx) => {
        const impRef = db.doc(`${impCol}/${importId}`);
        const snap = await tx.get(impRef);
        if (!snap.exists) return;
        const before = snap.data() || {};
        if (before.status !== 'staged') return;
        const currentVer = Number(before.version ?? 1);
        const nextVer = currentVer + 1;
        const serverNow = FieldValue.serverTimestamp();
        const validatedVoidImport = validateBankImportRecord({
          ...before,
          status: 'voided',
          version: nextVer
        });
        tx.set(impRef, {
          ...before,
          ...validatedVoidImport,
          voidReason: rollbackReason,
          voidedByUid: actor.uid,
          voidedByEmail: actor.email,
          voidedAt: serverNow,
          updatedAt: serverNow
        });
        writeFinanceAuditInTx(
          tx,
          db,
          {
            entityType: 'bankImports',
            entityId: importId,
            entityVersion: nextVer,
            action: 'bankImport.voided',
            actor,
            idempotencyKey: cleanIdemKey,
            note: rollbackReason,
            before: { status: 'staged', version: currentVer },
            after: {
              status: 'voided',
              voidReason: rollbackReason,
              voidedTransactionCount: writtenTxItems.length,
              version: nextVer
            },
            timestamp: serverNow
          },
          env
        );
      });
    } catch (rollbackErr) {
      console.error(
        `[expensesBankImports] Auto-rollback failed for staged import ${importId}:`,
        rollbackErr?.message || rollbackErr
      );
    }
    throw err;
  } finally {
    await releaseAccountLock(db, lockRef, lockToken);
  }
}

async function voidBankImport(
  db,
  { actor, importId, voidReason, expectedVersion = null, idempotencyKey = null, env = process.env }
) {
  assertCanManageBankImports(actor);

  const cleanImportId = typeof importId === 'string' ? importId.trim() : '';
  if (!cleanImportId || !/^[a-zA-Z0-9._:-]+$/.test(cleanImportId)) {
    throw httpError(400, 'Valid importId is required.', 'invalid-import-id');
  }
  const cleanReason = typeof voidReason === 'string' ? voidReason.trim() : '';
  if (cleanReason.length < 3 || cleanReason.length > 500) {
    throw httpError(
      400,
      'Provide a clear voidReason (3..500 characters) explaining why this statement import is being voided.',
      'invalid-void-reason'
    );
  }
  const cleanIdemKey = validateIdempotencyKey(idempotencyKey);
  const payloadHash = hashIdempotencyPayload({
    importId: cleanImportId,
    voidReason: cleanReason,
    expectedVersion
  });

  const impCol = expensesCollection('bankImports', env);
  const txCol = expensesCollection('bankTransactions', env);
  const settingsCol = expensesCollection('settings', env);
  const idemCol = expensesCollection('idempotency', env);
  const impRef = db.doc(`${impCol}/${cleanImportId}`);
  const idemRef = db.doc(
    `${idemCol}/${buildIdempotencyDocId({
      scope: 'bankImports:bankImport.voided',
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    })}`
  );
  const lockToken = `void_${randomBytes(8).toString('hex')}`;

  // Check linked transactions first so both <=450 and >450 imports void safely
  const linkedSnap = await db.collection(txCol).where('bankImportId', '==', cleanImportId).get();
  const linkedDocs = [];
  linkedSnap.forEach((docSnap) => linkedDocs.push({ ref: docSnap.ref, data: docSnap.data() }));

  for (const item of linkedDocs) {
    const st = item.data?.reconciliationStatus;
    const alloc = Number(item.data?.allocatedAmountCents ?? 0);
    if (st === 'reconciled' || st === 'partially_matched' || alloc > 0) {
      throw httpError(
        409,
        'Cannot void a statement import that contains matched or reconciled bank transactions. Reverse those reconciliation allocations first.',
        'import-has-reconciled-transactions'
      );
    }
  }

  if (linkedDocs.length <= SINGLE_TX_ROW_LIMIT) {
    return db.runTransaction(async (tx) => {
      const [idemSnap, impSnap, txQuerySnap] = await Promise.all([
        tx.get(idemRef),
        tx.get(impRef),
        tx.get(db.collection(txCol).where('bankImportId', '==', cleanImportId))
      ]);

      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key has already been used with a different void payload.',
            'idempotency-payload-mismatch'
          );
        }
        return { ...prev.response, replayed: true };
      }

      if (!impSnap.exists) {
        throw httpError(404, 'Bank statement import record not found.', 'not-found');
      }
      const before = impSnap.data() || {};
      if (before.status === 'voided') {
        throw httpError(
          409,
          'This bank statement import has already been voided.',
          'import-already-voided'
        );
      }

      const currentVersion = Number(before.version ?? 1);
      if (
        expectedVersion !== null &&
        expectedVersion !== undefined &&
        Number(expectedVersion) !== currentVersion
      ) {
        throw httpError(
          409,
          `Version conflict on bankImport: expected ${expectedVersion}, found ${currentVersion}.`,
          'version-conflict'
        );
      }

      if (before.bankAccountId) {
        const acctLockRef = buildAccountLockRef(db, settingsCol, before.bankAccountId);
        const lockSnap = await tx.get(acctLockRef);
        assertAccountLockAvailable(lockSnap, lockToken);
      }

      const txToVoid = [];
      txQuerySnap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        if (
          d.reconciliationStatus === 'reconciled' ||
          d.reconciliationStatus === 'partially_matched' ||
          Number(d.allocatedAmountCents ?? 0) > 0
        ) {
          throw httpError(
            409,
            'Cannot void a statement import that contains matched or reconciled bank transactions.',
            'import-has-reconciled-transactions'
          );
        }
        txToVoid.push({ ref: docSnap.ref, data: d });
      });

      const nextVersion = currentVersion + 1;
      const serverNow = FieldValue.serverTimestamp();
      const validatedVoidImport = validateBankImportRecord({
        ...before,
        status: 'voided',
        version: nextVersion
      });
      const nextImport = {
        ...before,
        ...validatedVoidImport,
        voidReason: cleanReason,
        voidedByUid: actor.uid,
        voidedByEmail: actor.email,
        voidedAt: serverNow,
        updatedAt: serverNow
      };
      tx.set(impRef, nextImport);

      for (const item of txToVoid) {
        const curTxVer = Number(item.data.version ?? 1);
        const validatedVoidTx = validateBankTransactionRecord({
          ...item.data,
          reconciliationStatus: 'reversed',
          version: curTxVer + 1
        });
        tx.set(item.ref, {
          ...item.data,
          ...validatedVoidTx,
          voidReason: cleanReason,
          updatedAt: serverNow
        });
      }

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'bankImports',
          entityId: cleanImportId,
          entityVersion: nextVersion,
          action: 'bankImport.voided',
          actor,
          idempotencyKey: cleanIdemKey,
          note: cleanReason,
          before: { status: before.status, version: currentVersion },
          after: {
            status: 'voided',
            voidReason: cleanReason,
            voidedTransactionCount: txToVoid.length,
            version: nextVersion
          },
          timestamp: serverNow
        },
        env
      );

      const response = {
        replayed: false,
        importRecord: serializeBankImport({
          ...nextImport,
          voidedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }),
        voidedTransactionCount: txToVoid.length
      };
      tx.set(idemRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'bankImports:bankImport.voided',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
      return response;
    });
  }

  // Large (>450-row) import voiding:
  // 1) Initial tx enforces idempotency, existence, already-voided, expectedVersion, and acquires account lock.
  // 2) Chunked Firestore transactions re-read every linked row before marking reversed and abort on any
  //    concurrently matched/reconciled row (rolling back earlier chunks if aborted).
  // 3) Closing tx finalizes status='voided', writes financeAudit + idempotency, and releases account lock.
  const initState = await db.runTransaction(async (tx) => {
    const [idemSnap, impSnap] = await Promise.all([tx.get(idemRef), tx.get(impRef)]);

    if (idemSnap.exists) {
      const prev = idemSnap.data() || {};
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different void payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { replayedResponse: { ...prev.response, replayed: true } };
    }

    if (!impSnap.exists) {
      throw httpError(404, 'Bank statement import record not found.', 'not-found');
    }
    const before = impSnap.data() || {};
    if (before.status === 'voided') {
      throw httpError(
        409,
        'This bank statement import has already been voided.',
        'import-already-voided'
      );
    }

    const currentVersion = Number(before.version ?? 1);
    if (
      expectedVersion !== null &&
      expectedVersion !== undefined &&
      Number(expectedVersion) !== currentVersion
    ) {
      throw httpError(
        409,
        `Version conflict on bankImport: expected ${expectedVersion}, found ${currentVersion}.`,
        'version-conflict'
      );
    }

    const lockRef = before.bankAccountId
      ? buildAccountLockRef(db, settingsCol, before.bankAccountId)
      : null;
    if (lockRef) {
      const lockSnap = await tx.get(lockRef);
      assertAccountLockAvailable(lockSnap, lockToken);
      const serverNow = FieldValue.serverTimestamp();
      const nowMs = Date.now();
      tx.set(lockRef, {
        schemaVersion: SCHEMA_VERSION,
        active: true,
        bankAccountId: before.bankAccountId,
        lockToken,
        operation: 'void',
        importId: cleanImportId,
        actorUid: actor.uid,
        actorEmail: actor.email,
        acquiredAtMs: nowMs,
        expiresAtMs: nowMs + IMPORT_LOCK_TTL_MS,
        updatedAt: serverNow
      });
    }

    return { currentVersion, lockRef };
  });

  if (initState.replayedResponse) return initState.replayedResponse;

  const { currentVersion: lockedVersion, lockRef } = initState;
  const reversedSnapshots = [];

  try {
    for (let start = 0; start < linkedDocs.length; start += VOID_TX_CHUNK_SIZE) {
      const chunk = linkedDocs.slice(start, start + VOID_TX_CHUNK_SIZE);
      const chunkReversed = await db.runTransaction(async (tx) => {
        const snaps = await Promise.all(chunk.map((item) => tx.get(item.ref)));
        const toWrite = [];
        for (const snap of snaps) {
          if (!snap.exists) continue;
          const d = snap.data() || {};
          if (
            d.reconciliationStatus === 'reconciled' ||
            d.reconciliationStatus === 'partially_matched' ||
            Number(d.allocatedAmountCents ?? 0) > 0
          ) {
            throw httpError(
              409,
              'Cannot void a statement import that contains matched or reconciled bank transactions. Reverse those reconciliation allocations first.',
              'import-has-reconciled-transactions'
            );
          }
          if (d.reconciliationStatus === 'reversed') continue;
          toWrite.push({ ref: snap.ref, before: d });
        }
        const serverNow = FieldValue.serverTimestamp();
        for (const entry of toWrite) {
          const nextTxVer = Number(entry.before.version ?? 1) + 1;
          const validatedVoidTx = validateBankTransactionRecord({
            ...entry.before,
            reconciliationStatus: 'reversed',
            version: nextTxVer
          });
          tx.set(entry.ref, {
            ...entry.before,
            ...validatedVoidTx,
            voidReason: cleanReason,
            updatedAt: serverNow
          });
        }
        return toWrite;
      });
      reversedSnapshots.push(...chunkReversed);
      if (lockRef && start + VOID_TX_CHUNK_SIZE < linkedDocs.length) {
        await renewAccountLock(db, lockRef, lockToken);
      }
    }

    return await db.runTransaction(async (tx) => {
      const reads = [tx.get(idemRef), tx.get(impRef)];
      if (lockRef) reads.push(tx.get(lockRef));
      const [idemSnap, snap, lockSnap] = await Promise.all(reads);

      if (idemSnap.exists) {
        const prev = idemSnap.data() || {};
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key has already been used with a different void payload.',
            'idempotency-payload-mismatch'
          );
        }
        return { ...prev.response, replayed: true };
      }
      if (
        lockRef &&
        (!lockSnap ||
          !lockSnap.exists ||
          lockSnap.data()?.active !== true ||
          lockSnap.data()?.lockToken !== lockToken)
      ) {
        throw httpError(
          409,
          'Bank account void lock expired or was superseded before finalization.',
          'bank-account-import-lock-lost'
        );
      }
      if (!snap.exists) throw httpError(404, 'Bank import not found.', 'not-found');
      const before = snap.data() || {};
      if (before.status === 'voided') {
        throw httpError(
          409,
          'This bank statement import has already been voided.',
          'import-already-voided'
        );
      }
      const liveVersion = Number(before.version ?? 1);
      if (liveVersion !== lockedVersion) {
        throw httpError(
          409,
          `Version conflict on bankImport: expected ${lockedVersion}, found ${liveVersion}.`,
          'version-conflict'
        );
      }

      const nextVersion = liveVersion + 1;
      const serverNow = FieldValue.serverTimestamp();
      const validatedVoidImport = validateBankImportRecord({
        ...before,
        status: 'voided',
        version: nextVersion
      });
      const nextImport = {
        ...before,
        ...validatedVoidImport,
        voidReason: cleanReason,
        voidedByUid: actor.uid,
        voidedByEmail: actor.email,
        voidedAt: serverNow,
        updatedAt: serverNow
      };
      tx.set(impRef, nextImport);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'bankImports',
          entityId: cleanImportId,
          entityVersion: nextVersion,
          action: 'bankImport.voided',
          actor,
          idempotencyKey: cleanIdemKey,
          note: cleanReason,
          before: { status: before.status, version: liveVersion },
          after: {
            status: 'voided',
            voidReason: cleanReason,
            voidedTransactionCount: linkedDocs.length,
            version: nextVersion
          },
          timestamp: serverNow
        },
        env
      );
      const response = {
        replayed: false,
        importRecord: serializeBankImport({
          ...nextImport,
          voidedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }),
        voidedTransactionCount: linkedDocs.length
      };
      tx.set(idemRef, {
        schemaVersion: SCHEMA_VERSION,
        scope: 'bankImports:bankImport.voided',
        actorUid: actor.uid,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
      if (lockRef && lockSnap && lockSnap.exists && lockSnap.data()?.lockToken === lockToken) {
        tx.set(lockRef, {
          ...lockSnap.data(),
          schemaVersion: SCHEMA_VERSION,
          active: false,
          releasedAt: serverNow,
          updatedAt: serverNow
        });
      }
      return response;
    });
  } catch (err) {
    // If a later chunk aborted (e.g. a row became reconciled concurrently), transactionally restore
    // earlier chunks only when their version/status still matches our reversal write.
    if (reversedSnapshots.length > 0) {
      try {
        for (let start = 0; start < reversedSnapshots.length; start += VOID_TX_CHUNK_SIZE) {
          const restoreChunk = reversedSnapshots.slice(start, start + VOID_TX_CHUNK_SIZE);
          await db.runTransaction(async (tx) => {
            const snaps = await Promise.all(restoreChunk.map((entry) => tx.get(entry.ref)));
            const serverNow = FieldValue.serverTimestamp();
            for (let i = 0; i < restoreChunk.length; i += 1) {
              const snap = snaps[i];
              if (!snap.exists) continue;
              const live = snap.data() || {};
              const entry = restoreChunk[i];
              const expectedReversedVer = Number(entry.before.version ?? 1) + 1;
              if (
                live.reconciliationStatus !== 'reversed' ||
                Number(live.version ?? 0) !== expectedReversedVer
              ) {
                continue;
              }
              const validatedRestoredTx = validateBankTransactionRecord({
                ...entry.before,
                version: expectedReversedVer + 1
              });
              tx.set(entry.ref, {
                ...entry.before,
                ...validatedRestoredTx,
                updatedAt: serverNow
              });
            }
          });
        }
      } catch (restoreErr) {
        console.error(
          `[expensesBankImports] Failed to restore aborted void chunks for ${cleanImportId}:`,
          restoreErr?.message || restoreErr
        );
      }
    }
    throw err;
  } finally {
    await releaseAccountLock(db, lockRef, lockToken);
  }
}

function computeRegisterKpis(allTransactions = [], allImports = []) {
  const importStatusById = new Map();
  let completedImportCount = 0;
  let voidedImportCount = 0;
  for (const imp of allImports) {
    if (imp?.id) importStatusById.set(imp.id, imp.status);
    if (imp.status === 'completed') completedImportCount += 1;
    else if (imp.status === 'voided') voidedImportCount += 1;
  }
  const hasImportCatalog = allImports.length > 0;

  let activeTransactionCount = 0;
  let unmatchedDebitCount = 0;
  let unmatchedDebitCents = 0;
  let reconciledDebitCount = 0;
  let reconciledDebitCents = 0;
  let creditCount = 0;
  let creditTotalCents = 0;
  let latestTransactionDate = null;

  for (const tx of allTransactions) {
    if (tx.reconciliationStatus === 'reversed') continue;
    if (hasImportCatalog && tx.bankImportId) {
      if ((importStatusById.get(tx.bankImportId) ?? 'missing') !== 'completed') continue;
    }
    activeTransactionCount += 1;
    if (!latestTransactionDate || tx.transactionDate > latestTransactionDate) {
      latestTransactionDate = tx.transactionDate;
    }
    if (tx.direction === 'debit') {
      if (tx.reconciliationStatus === 'reconciled') {
        reconciledDebitCount += 1;
        reconciledDebitCents += tx.amountCents;
      } else if (tx.reconciliationStatus !== 'excluded') {
        unmatchedDebitCount += 1;
        unmatchedDebitCents += tx.amountCents;
      }
    } else if (tx.direction === 'credit') {
      creditCount += 1;
      creditTotalCents += tx.amountCents;
    }
  }

  return {
    activeTransactionCount,
    unmatchedDebitCount,
    unmatchedDebitCents,
    reconciledDebitCount,
    reconciledDebitCents,
    creditCount,
    creditTotalCents,
    completedImportCount,
    voidedImportCount,
    latestTransactionDate
  };
}

async function listBankImportsWorkspace(
  db,
  principal,
  { bankAccountId = null, limit = 100, env = process.env } = {}
) {
  assertCanViewBankRegister(principal);

  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const canManage =
    roles.includes('treasurer') &&
    canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE).allowed;

  const [config, impSnap, txSnap] = await Promise.all([
    loadBankAccountsConfig(db, { env }),
    db.collection(expensesCollection('bankImports', env)).get(),
    db.collection(expensesCollection('bankTransactions', env)).get()
  ]);

  const accountLabelMap = new Map(config.accounts.map((a) => [a.id, a.label]));
  const allImports = [];
  impSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    allImports.push(
      serializeBankImport({
        id: docSnap.id,
        ...d,
        bankAccountLabel: d.bankAccountLabel || accountLabelMap.get(d.bankAccountId) || ''
      })
    );
  });
  allImports.sort(
    (a, b) =>
      String(b.createdAt || b.importedDate || '').localeCompare(
        String(a.createdAt || a.importedDate || '')
      ) || String(b.id).localeCompare(String(a.id))
  );

  const allTransactions = [];
  txSnap.forEach((docSnap) => {
    allTransactions.push(serializeBankTransaction({ id: docSnap.id, ...docSnap.data() }));
  });

  const cleanAccount = typeof bankAccountId === 'string' ? bankAccountId.trim() : '';
  const filteredImports = cleanAccount
    ? allImports.filter((i) => i.bankAccountId === cleanAccount)
    : allImports;
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);

  return {
    canManage,
    accounts: config.accounts,
    accountsVersion: config.version,
    defaultBankPreset: config.defaultBankPreset,
    presets: PRESET_CATALOG,
    kpis: computeRegisterKpis(
      cleanAccount
        ? allTransactions.filter((t) => t.bankAccountId === cleanAccount)
        : allTransactions,
      filteredImports
    ),
    imports: filteredImports.slice(0, safeLimit)
  };
}

async function listBankTransactions(
  db,
  principal,
  {
    bankAccountId = null,
    direction = null,
    reconciliationStatus = null,
    financialYear = null,
    bankImportId = null,
    dateFrom = null,
    dateTo = null,
    includeVoided = false,
    search = null,
    limit = 200,
    env = process.env
  } = {}
) {
  assertCanViewBankRegister(principal);

  const cleanAccount = typeof bankAccountId === 'string' ? bankAccountId.trim() : '';
  const cleanDirection =
    typeof direction === 'string' && BANK_DIRECTIONS.includes(direction.trim())
      ? direction.trim()
      : '';
  const cleanStatus =
    typeof reconciliationStatus === 'string' &&
    BANK_RECONCILIATION_STATUSES.includes(reconciliationStatus.trim())
      ? reconciliationStatus.trim()
      : '';
  const cleanFy = typeof financialYear === 'string' ? financialYear.trim() : '';
  const cleanImportId = typeof bankImportId === 'string' ? bankImportId.trim() : '';
  const cleanFrom =
    typeof dateFrom === 'string' && dateFrom.trim()
      ? assertIsoDateOnly(dateFrom.trim(), 'dateFrom')
      : '';
  const cleanTo =
    typeof dateTo === 'string' && dateTo.trim() ? assertIsoDateOnly(dateTo.trim(), 'dateTo') : '';
  const cleanSearch = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);

  const txColRef = db.collection(expensesCollection('bankTransactions', env));
  let querySnap;

  // Use composite-indexed query paths when supported by Firestore / Emulator
  if (cleanAccount && typeof txColRef.where === 'function') {
    let q = txColRef.where('bankAccountId', '==', cleanAccount);
    if (typeof q.orderBy === 'function') {
      q = q.orderBy('transactionDate', 'desc').orderBy('statementSequence', 'desc');
    }
    querySnap = await q.get();
  } else if (cleanStatus && typeof txColRef.where === 'function') {
    let q = txColRef.where('reconciliationStatus', '==', cleanStatus);
    if (typeof q.orderBy === 'function') {
      q = q.orderBy('transactionDate', 'desc');
    }
    querySnap = await q.get();
  } else {
    querySnap = await txColRef.get();
  }

  const [config, impSnap] = await Promise.all([
    loadBankAccountsConfig(db, { env }),
    db.collection(expensesCollection('bankImports', env)).get()
  ]);
  const accountLabelMap = new Map(config.accounts.map((a) => [a.id, a.label]));
  const importStatusById = new Map();
  impSnap.forEach((docSnap) => {
    const status = docSnap.data()?.status;
    if (status) importStatusById.set(docSnap.id, status);
  });

  const allAccountScoped = [];
  querySnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    allAccountScoped.push(
      serializeBankTransaction({
        id: docSnap.id,
        ...d,
        bankAccountLabel: d.bankAccountLabel || accountLabelMap.get(d.bankAccountId) || ''
      })
    );
  });

  // Deterministic newest-first sort (transactionDate DESC, statementSequence DESC)
  allAccountScoped.sort(
    (a, b) =>
      String(b.transactionDate).localeCompare(String(a.transactionDate)) ||
      Number(b.statementSequence) - Number(a.statementSequence)
  );

  const filtered = allAccountScoped.filter((tx) => {
    if (cleanAccount && tx.bankAccountId !== cleanAccount) return false;
    if (!includeVoided && cleanStatus !== 'reversed' && tx.reconciliationStatus === 'reversed') {
      return false;
    }
    if (!cleanImportId && tx.bankImportId) {
      const parentStatus = importStatusById.get(tx.bankImportId) ?? 'missing';
      if (parentStatus === 'staged' || parentStatus === 'missing') {
        return false;
      }
      if (parentStatus === 'voided' && !includeVoided && cleanStatus !== 'reversed') {
        return false;
      }
    }
    if (cleanDirection && tx.direction !== cleanDirection) return false;
    if (cleanStatus && tx.reconciliationStatus !== cleanStatus) return false;
    if (cleanFy && tx.financialYear !== cleanFy) return false;
    if (cleanImportId && tx.bankImportId !== cleanImportId) return false;
    if (cleanFrom && tx.transactionDate < cleanFrom) return false;
    if (cleanTo && tx.transactionDate > cleanTo) return false;
    if (cleanSearch) {
      const hay =
        `${tx.narrative} ${tx.transactionDate} ${tx.bankAccountLabel} ${tx.financialYear}`.toLowerCase();
      if (!hay.includes(cleanSearch)) return false;
    }
    return true;
  });

  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const canManage =
    roles.includes('treasurer') &&
    canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE).allowed;

  return {
    canManage,
    totalMatchedCount: filtered.length,
    items: filtered.slice(0, safeLimit)
  };
}

async function getBankRegisterSummaryForOverview(db, principal, { env = process.env } = {}) {
  const canSee =
    canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  if (!canSee) return null;

  try {
    const [impSnap, txSnap] = await Promise.all([
      db.collection(expensesCollection('bankImports', env)).get(),
      db.collection(expensesCollection('bankTransactions', env)).get()
    ]);
    const imports = [];
    impSnap.forEach((d) => imports.push({ id: d.id, ...d.data() }));
    const txs = [];
    txSnap.forEach((d) => txs.push({ id: d.id, ...d.data() }));
    return computeRegisterKpis(txs, imports);
  } catch {
    return null;
  }
}

module.exports = {
  MAX_STATEMENT_BYTES,
  MAX_TRANSACTIONS_PER_IMPORT,
  DATE_FORMATS,
  DEFAULT_BANK_ACCOUNTS,
  PRESET_CATALOG,
  assertCanViewBankRegister,
  assertCanManageBankImports,
  validateCustomMapping,
  loadBankAccountsConfig,
  upsertBankAccount,
  parseStatementDate,
  parseStatementMoneyCents,
  computeBankRowFingerprint,
  classifyDuplicateRows,
  parseBankStatementPayload,
  previewBankStatementImport,
  commitBankStatementImport,
  voidBankImport,
  listBankImportsWorkspace,
  listBankTransactions,
  getBankRegisterSummaryForOverview
};
