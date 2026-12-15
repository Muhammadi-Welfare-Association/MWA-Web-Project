'use strict';

// Private Cloudflare R2 Evidence Adapter & Claim Attachment Service (#177 / VS-4).
// Enforces magic-byte/MIME validation (PDF, JPEG, PNG, WebP, HEIC/HEIF), SHA-256
// integrity verification, untouched original PDF/image preservation, server-side
// HEIC -> WebP preview transcoding, configurable size/count quotas, local emulator
// filesystem fallback, and 7-year ACNC/NSW statutory non-deletion of submitted evidence.

const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const sharp = require('sharp');
const heicDecode = require('heic-decode');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  validateAttachmentRecord,
  validateExpenseRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  getScopedExpense,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');

const HARD_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB Cloud Functions 2nd Gen rawBody ceiling
const MAX_IMAGE_PIXELS = 45_000_000; // 45 MP safety cap against decompression bombs
const PREVIEW_MAX_DIMENSION = 1600;
const PREVIEW_WEBP_QUALITY = 82;
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const DEFAULT_UPLOAD_POLICY = Object.freeze({
  maxFileBytes: 10 * 1024 * 1024, // 10 MB per file
  maxFilesPerClaim: 10, // 10 active attachments per claim
  maxTotalBytesPerClaim: 25 * 1024 * 1024 // 25 MB active total per claim
});

const USER_UPLOADABLE_KINDS = Object.freeze(['receipt', 'tax_invoice', 'supporting_document']);
const ALL_UPLOADABLE_KINDS = Object.freeze([...USER_UPLOADABLE_KINDS, 'constitutional_evidence']);
const EDITABLE_CLAIM_STATUSES = new Set(['draft', 'returned_for_correction']);
const CONSTITUTIONAL_EVIDENCE_UPLOAD_STATUSES = new Set([
  'submitted',
  'under_portfolio_review',
  'pending_approval',
  'approved',
  'payable'
]);

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis']);
const HEIF_BRANDS = new Set(['mif1', 'msf1', 'heif']);

const EXT_BY_MIME = Object.freeze({
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif'
});

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function sanitizeFileName(rawName, fallbackExt = 'bin') {
  const rawBase = path.basename(String(rawName || '').replace(/\\/g, '/'));
  let cleaned = '';
  for (let i = 0; i < rawBase.length; i += 1) {
    const code = rawBase.charCodeAt(i);
    if (code >= 32 && code !== 127 && rawBase[i] !== '"') {
      cleaned += rawBase[i];
    }
  }
  const base = cleaned.trim();
  if (!base) return `receipt.${fallbackExt}`;
  return base.slice(0, 180);
}

function contentDispositionFileName(fileName) {
  const ascii = String(fileName || 'document')
    .replace(/[^\x20-\x7E]+/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(String(fileName || 'document'));
  return `filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function serializeAttachment(docData = {}) {
  return {
    id: docData.id || '',
    expenseId: docData.expenseId || '',
    lineItemId: docData.lineItemId || null,
    kind: docData.kind || 'receipt',
    status: docData.status || 'active',
    r2BucketEnv: docData.r2BucketEnv || 'uat',
    originalFileName: docData.originalFileName || '',
    mimeType: docData.mimeType || 'application/octet-stream',
    sizeBytes: Number(docData.sizeBytes ?? 0),
    sha256: docData.sha256 || '',
    hasPreview: Boolean(docData.previewR2Key),
    uploadedByUid: docData.uploadedByUid || '',
    uploadedByEmail: docData.uploadedByEmail || '',
    financialYear: docData.financialYear || '',
    retentionUntil: docData.retentionUntil || '',
    supersededReason: docData.supersededReason || '',
    declaration: docData.declaration || null,
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

function clampPositiveInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < min) return fallback;
  return Math.min(num, max);
}

async function loadUploadPolicy(db, env = process.env) {
  try {
    const settingsCol = expensesCollection('settings', env);
    const snap = await db.doc(`${settingsCol}/uploadPolicy`).get();
    if (!snap.exists) return { ...DEFAULT_UPLOAD_POLICY };
    const data = snap.data() || {};
    const maxFileBytes = clampPositiveInt(
      data.maxFileBytes,
      DEFAULT_UPLOAD_POLICY.maxFileBytes,
      64 * 1024,
      HARD_MAX_FILE_BYTES
    );
    const maxFilesPerClaim = clampPositiveInt(
      data.maxFilesPerClaim,
      DEFAULT_UPLOAD_POLICY.maxFilesPerClaim,
      1,
      50
    );
    const maxTotalBytesPerClaim = clampPositiveInt(
      data.maxTotalBytesPerClaim,
      DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim,
      maxFileBytes,
      100 * 1024 * 1024
    );
    return { maxFileBytes, maxFilesPerClaim, maxTotalBytesPerClaim };
  } catch {
    return { ...DEFAULT_UPLOAD_POLICY };
  }
}

function normalizeDeclaredMime(rawMime) {
  const clean = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!clean || clean === 'application/octet-stream') return '';
  if (clean === 'image/jpg') return 'image/jpeg';
  if (clean === 'image/heic-sequence') return 'image/heic';
  if (clean === 'image/heif-sequence') return 'image/heif';
  return clean;
}

function detectMagicSignature(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return null;

  // PDF: %PDF-
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { kind: 'pdf', mimeType: 'application/pdf' };
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'raster', format: 'jpeg', mimeType: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { kind: 'raster', format: 'png', mimeType: 'image/png' };
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { kind: 'raster', format: 'webp', mimeType: 'image/webp' };
  }

  // ISO-BMFF HEIC / HEIF: [4-byte box length]['ftyp'][4-byte majorBrand][4-byte minorVer][compatibleBrands...]
  if (bytes.length >= 16 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxSize = bytes.readUInt32BE(0);
    const ftypEnd =
      boxSize >= 16 ? Math.min(boxSize, bytes.length, 128) : Math.min(bytes.length, 32);
    const brands = [];
    const majorBrand = bytes.subarray(8, 12).toString('ascii').toLowerCase();
    brands.push(majorBrand);
    for (let offset = 16; offset + 4 <= ftypEnd; offset += 4) {
      brands.push(
        bytes
          .subarray(offset, offset + 4)
          .toString('ascii')
          .toLowerCase()
      );
    }
    if (brands.some((b) => HEIC_BRANDS.has(b))) {
      return { kind: 'heif', mimeType: 'image/heic', majorBrand };
    }
    if (brands.some((b) => HEIF_BRANDS.has(b))) {
      return { kind: 'heif', mimeType: 'image/heif', majorBrand };
    }
  }

  return null;
}

async function detectAndValidateDocument(
  bytes,
  {
    declaredMime = '',
    originalFileName = '',
    maxFileBytes = DEFAULT_UPLOAD_POLICY.maxFileBytes,
    heicDecoder = heicDecode
  } = {}
) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw httpError(
      400,
      'Choose a non-empty PDF, JPEG, PNG, WebP, or HEIC receipt file.',
      'empty-document'
    );
  }
  if (bytes.length > maxFileBytes) {
    const mb = (maxFileBytes / (1024 * 1024)).toFixed(0);
    throw httpError(413, `File exceeds the ${mb} MB per-document limit.`, 'file-too-large');
  }

  const normalizedDeclared = normalizeDeclaredMime(declaredMime);
  const sig = detectMagicSignature(bytes);
  if (!sig) {
    throw httpError(
      400,
      'Unsupported or spoofed file format. Upload a valid PDF, JPEG, PNG, WebP, or HEIC/HEIF receipt.',
      'spoofed-or-unsupported-mime'
    );
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');

  if (sig.kind === 'pdf') {
    if (normalizedDeclared && normalizedDeclared !== 'application/pdf') {
      throw httpError(
        400,
        `File content is PDF but declared MIME type was "${normalizedDeclared}".`,
        'spoofed-or-unsupported-mime'
      );
    }
    const tailWindow = bytes.subarray(Math.max(0, bytes.length - 4096)).toString('latin1');
    if (!tailWindow.includes('%%EOF') && !bytes.toString('latin1').includes('%%EOF')) {
      throw httpError(
        400,
        'The uploaded PDF file appears truncated or corrupted (missing %%EOF trailer).',
        'corrupted-pdf'
      );
    }
    return {
      mimeType: 'application/pdf',
      extension: 'pdf',
      sizeBytes: bytes.length,
      sha256,
      originalBytes: bytes,
      previewBytes: null,
      width: null,
      height: null
    };
  }

  if (sig.kind === 'raster') {
    if (normalizedDeclared && normalizedDeclared !== sig.mimeType) {
      throw httpError(
        400,
        `File signature is ${sig.mimeType} but declared MIME type was "${normalizedDeclared}".`,
        'spoofed-or-unsupported-mime'
      );
    }
    let meta;
    try {
      meta = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error' }).metadata();
    } catch {
      throw httpError(
        400,
        'This receipt image could not be decoded. Choose a valid JPEG, PNG, or WebP file.',
        'corrupted-image'
      );
    }
    if (
      meta.format !== sig.format ||
      !meta.width ||
      !meta.height ||
      meta.width * meta.height > MAX_IMAGE_PIXELS
    ) {
      throw httpError(
        400,
        'Choose a valid receipt image up to 45 megapixels.',
        'invalid-image-dimensions'
      );
    }
    return {
      mimeType: sig.mimeType,
      extension: EXT_BY_MIME[sig.mimeType],
      sizeBytes: bytes.length,
      sha256,
      originalBytes: bytes,
      previewBytes: null,
      width: meta.width,
      height: meta.height
    };
  }

  // HEIC / HEIF: retain untouched original bytes + generate server-side WebP preview.
  if (
    normalizedDeclared &&
    normalizedDeclared !== 'image/heic' &&
    normalizedDeclared !== 'image/heif'
  ) {
    throw httpError(
      400,
      `File signature is HEIC/HEIF but declared MIME type was "${normalizedDeclared}".`,
      'spoofed-or-unsupported-mime'
    );
  }

  const lowerName = String(originalFileName || '').toLowerCase();
  const canonicalHeifMime =
    sig.mimeType === 'image/heic' || lowerName.endsWith('.heic') ? 'image/heic' : 'image/heif';

  let decoded;
  try {
    decoded = await heicDecoder({ buffer: bytes });
  } catch {
    throw httpError(
      400,
      'This HEIC/HEIF photo could not be decoded. Choose a valid HEIC photo, JPEG, PNG, or PDF.',
      'invalid-heic-image'
    );
  }
  const width = Number(decoded?.width || 0);
  const height = Number(decoded?.height || 0);
  if (
    !width ||
    !height ||
    width * height > MAX_IMAGE_PIXELS ||
    !decoded?.data ||
    decoded.data.byteLength < width * height * 4
  ) {
    throw httpError(
      400,
      'Decoded HEIC/HEIF dimensions are invalid or exceed 45 megapixels.',
      'invalid-image-dimensions'
    );
  }

  let previewBytes;
  try {
    const rawBuffer = Buffer.isBuffer(decoded.data)
      ? decoded.data
      : Buffer.from(
          decoded.data.buffer || decoded.data,
          decoded.data.byteOffset || 0,
          width * height * 4
        );
    previewBytes = await sharp(rawBuffer, {
      raw: { width, height, channels: 4 },
      limitInputPixels: MAX_IMAGE_PIXELS
    })
      .resize({
        width: PREVIEW_MAX_DIMENSION,
        height: PREVIEW_MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true
      })
      .webp({ quality: PREVIEW_WEBP_QUALITY })
      .toBuffer();
  } catch {
    throw httpError(
      400,
      'Could not generate WebP preview for HEIC/HEIF receipt.',
      'heic-preview-failed'
    );
  }

  return {
    mimeType: canonicalHeifMime,
    extension: EXT_BY_MIME[canonicalHeifMime],
    sizeBytes: bytes.length,
    sha256,
    originalBytes: bytes,
    previewBytes,
    width,
    height
  };
}

function buildAttachmentObjectKeys({ expenseId, attachmentId, extension, hasPreview }) {
  if (!/^[a-zA-Z0-9._:-]+$/.test(expenseId) || !/^[a-zA-Z0-9._:-]+$/.test(attachmentId)) {
    throw httpError(400, 'Invalid attachment storage identifiers.', 'invalid-storage-key');
  }
  if (!/^[a-z0-9]{2,5}$/.test(extension)) {
    throw httpError(400, 'Invalid attachment extension.', 'invalid-storage-key');
  }
  const r2Key = `claims/${expenseId}/${attachmentId}/original.${extension}`;
  const previewR2Key = hasPreview ? `claims/${expenseId}/${attachmentId}/preview.webp` : null;
  return { r2Key, previewR2Key };
}

function resolveBucketConfig(env = process.env) {
  const r2BucketEnv = expensesEnvironment(env);
  if (r2BucketEnv === 'production') {
    const bucket = (env.MWA_EXPENSES_R2_PROD_BUCKET || 'expense-documents').trim();
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.endsWith('-uat')) {
      throw httpError(
        503,
        'Production Expenses R2 bucket configuration is invalid.',
        'storage-not-configured'
      );
    }
    return { r2BucketEnv, bucket };
  }
  const bucket = (env.MWA_EXPENSES_R2_UAT_BUCKET || 'expense-documents-uat').trim();
  if (
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
    bucket === 'expense-documents' ||
    !bucket.includes('uat')
  ) {
    throw httpError(
      503,
      'UAT Expenses R2 bucket must target an isolated *-uat bucket (e.g. expense-documents-uat).',
      'storage-not-configured'
    );
  }
  return { r2BucketEnv, bucket };
}

function resolveSecretValue(secretOrFn, envFallback = '') {
  if (typeof secretOrFn === 'function') {
    try {
      const val = secretOrFn();
      if (typeof val === 'string' && val.trim()) return val.trim();
    } catch {
      // Unset in local emulator; handled below.
    }
  } else if (typeof secretOrFn === 'string' && secretOrFn.trim()) {
    return secretOrFn.trim();
  }
  return typeof envFallback === 'string' ? envFallback.trim() : '';
}

function createLocalFilesystemStore({ bucket, r2BucketEnv, localRoot }) {
  const rootDir = path.resolve(
    localRoot || path.join(os.tmpdir(), 'mwa-expenses-r2-emulator', bucket)
  );

  function resolveSafePath(objectKey) {
    const clean = String(objectKey || '').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\\')) {
      throw httpError(400, 'Invalid storage object key.', 'invalid-storage-key');
    }
    const resolved = path.resolve(rootDir, clean);
    if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
      throw httpError(400, 'Storage key escapes emulator bucket root.', 'invalid-storage-key');
    }
    return resolved;
  }

  return {
    mode: 'emulator-local',
    bucket,
    r2BucketEnv,
    async putObject({ key, body }) {
      const target = resolveSafePath(key);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body);
    },
    async getObject({ key, maxBytes = HARD_MAX_FILE_BYTES }) {
      const target = resolveSafePath(key);
      let bytes;
      try {
        bytes = await fs.readFile(target);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          throw httpError(404, 'Stored document object not found.', 'not-found');
        }
        throw httpError(503, 'Document storage read failed.', 'storage-unavailable');
      }
      if (bytes.length > maxBytes) {
        throw httpError(503, 'Stored document exceeds configured size limit.', 'stored-too-large');
      }
      return bytes;
    },
    async deleteObject({ key }) {
      const target = resolveSafePath(key);
      try {
        await fs.unlink(target);
      } catch (err) {
        if (!err || err.code !== 'ENOENT') throw err;
      }
    }
  };
}

function createExpensesDocumentStore({
  env = process.env,
  r2AccessKeyId = null,
  r2SecretAccessKey = null,
  s3Client = null,
  localRoot = null
} = {}) {
  const { r2BucketEnv, bucket } = resolveBucketConfig(env);
  const accountId = (env.MWA_EXPENSES_R2_ACCOUNT_ID || env.MWA_R2_ACCOUNT_ID || '').trim();
  const accessKeyId = resolveSecretValue(r2AccessKeyId, env.MWA_EXPENSES_R2_ACCESS_KEY_ID);
  const secretAccessKey = resolveSecretValue(
    r2SecretAccessKey,
    env.MWA_EXPENSES_R2_SECRET_ACCESS_KEY
  );

  const hasCloudConfig = Boolean(accountId || accessKeyId || secretAccessKey || s3Client);
  if (!hasCloudConfig && env.FUNCTIONS_EMULATOR === 'true') {
    return createLocalFilesystemStore({ bucket, r2BucketEnv, localRoot });
  }

  if (!s3Client) {
    if (!/^[a-f0-9]{32}$/.test(accountId) || !accessKeyId || !secretAccessKey) {
      throw httpError(
        503,
        'Expenses document storage (R2) is not configured.',
        'storage-not-configured'
      );
    }
  }

  const client =
    s3Client ||
    new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey }
    });

  return {
    mode: 'cloudflare-r2',
    bucket,
    r2BucketEnv,
    async putObject({ key, body, contentType, sha256 = '' }) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: contentType || 'application/octet-stream',
            CacheControl: 'private, no-store',
            ...(sha256 ? { Metadata: { sha256 } } : {})
          })
        );
      } catch {
        throw httpError(
          503,
          'Expenses document storage is temporarily unavailable.',
          'storage-unavailable'
        );
      }
    },
    async getObject({ key, maxBytes = HARD_MAX_FILE_BYTES }) {
      let result;
      try {
        result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      } catch (err) {
        if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
          throw httpError(404, 'Stored document object not found.', 'not-found');
        }
        throw httpError(
          503,
          'Expenses document storage is temporarily unavailable.',
          'storage-unavailable'
        );
      }
      if (result.ContentLength && result.ContentLength > maxBytes) {
        throw httpError(503, 'Stored document exceeds configured size limit.', 'stored-too-large');
      }
      if (Buffer.isBuffer(result.Body)) {
        if (result.Body.length > maxBytes) {
          throw httpError(
            503,
            'Stored document exceeds configured size limit.',
            'stored-too-large'
          );
        }
        return result.Body;
      }
      const chunks = [];
      let total = 0;
      for await (const chunk of result.Body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          throw httpError(
            503,
            'Stored document exceeds configured size limit.',
            'stored-too-large'
          );
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks, total);
    },
    async deleteObject({ key }) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch {
        // Best-effort draft cleanup only.
      }
    }
  };
}

function isClaimOwner(actor, claim) {
  if (!actor || !claim) return false;
  if (actor.uid && claim.claimantUid && actor.uid === claim.claimantUid) return true;
  return Boolean(
    claim.claimantEmail && normalizeEmail(claim.claimantEmail) === normalizeEmail(actor.email)
  );
}

function assertUploadPermissionAndStatus(actor, expense, cleanKind) {
  if (cleanKind === 'constitutional_evidence') {
    assertCapability(actor, CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE);
    if (isClaimOwner(actor, expense)) {
      throw httpError(403, 'Forbidden: self-approval-blocked', 'self-approval-blocked');
    }
    if (!actor.hasOfficeBearerRole) {
      assertCapability(actor, CAPABILITIES.CLAIMS_READ_PORTFOLIO, {
        portfolioId: expense.portfolioId
      });
    }
    if (!CONSTITUTIONAL_EVIDENCE_UPLOAD_STATUSES.has(expense.status)) {
      throw httpError(
        400,
        `Constitutional evidence cannot be attached while claim is in status "${expense.status}".`,
        'claim-not-reviewable'
      );
    }
    return;
  }

  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  if (!isClaimOwner(actor, expense)) {
    throw httpError(403, 'Forbidden: other-claimant-record', 'other-claimant-record');
  }
  if (!EDITABLE_CLAIM_STATUSES.has(expense.status)) {
    throw httpError(
      400,
      `Attachments cannot be added while claim is in status "${expense.status}".`,
      'claim-not-editable'
    );
  }
}

async function uploadClaimAttachment(
  db,
  {
    actor,
    claimId,
    lineItemId = null,
    kind = 'receipt',
    originalFileName = '',
    declaredMime = '',
    bytes,
    idempotencyKey = null,
    store,
    env = process.env,
    heicDecoder = heicDecode
  }
) {
  if (!store) {
    throw httpError(503, 'Expenses document storage is unavailable.', 'storage-not-configured');
  }

  const cleanKind = typeof kind === 'string' && kind.trim() ? kind.trim() : 'receipt';
  if (!ALL_UPLOADABLE_KINDS.includes(cleanKind)) {
    throw httpError(
      400,
      `Attachment kind must be one of: ${ALL_UPLOADABLE_KINDS.join(', ')}.`,
      'invalid-attachment-kind'
    );
  }

  if (cleanKind === 'constitutional_evidence') {
    assertCapability(actor, CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE);
  } else {
    assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  }

  const cleanClaimId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanClaimId || cleanClaimId.includes('/') || !/^[a-zA-Z0-9._:-]+$/.test(cleanClaimId)) {
    throw httpError(400, 'A valid claimId is required to attach a document.', 'invalid-claim-id');
  }

  const cleanLineItemId =
    typeof lineItemId === 'string' && lineItemId.trim() ? lineItemId.trim() : null;
  if (cleanLineItemId && !/^[a-zA-Z0-9._:-]+$/.test(cleanLineItemId)) {
    throw httpError(400, 'Invalid lineItemId.', 'invalid-line-item');
  }

  const expensesCol = expensesCollection('expenses', env);
  const attachmentsCol = expensesCollection('attachments', env);
  const lineItemsCol = expensesCollection('lineItems', env);
  const idemCol = expensesCollection('idempotency', env);

  // Fast pre-flight check before decoding HEIC or writing bytes to R2.
  const preExpenseSnap = await db.doc(`${expensesCol}/${cleanClaimId}`).get();
  if (!preExpenseSnap.exists) {
    throw httpError(404, 'Expense claim not found.', 'not-found');
  }
  const preExpense = preExpenseSnap.data();
  assertUploadPermissionAndStatus(actor, preExpense, cleanKind);

  const policy = await loadUploadPolicy(db, env);
  const inspected = await detectAndValidateDocument(bytes, {
    declaredMime,
    originalFileName,
    maxFileBytes: policy.maxFileBytes,
    heicDecoder
  });
  const safeFileName = sanitizeFileName(originalFileName, inspected.extension);

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = 'expenses:attachment.upload';
    payloadHash = hashIdempotencyPayload({
      claimId: cleanClaimId,
      lineItemId: cleanLineItemId,
      kind: cleanKind,
      originalFileName: safeFileName,
      sha256: inspected.sha256,
      sizeBytes: inspected.sizeBytes
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);

    const existingIdem = await idemRef.get();
    if (existingIdem.exists) {
      const prev = existingIdem.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different attachment payload.',
          'idempotency-payload-mismatch'
        );
      }
      return prev.response;
    }
  }

  const attachmentId = `att_${randomBytes(8).toString('hex')}`;
  const { r2Key, previewR2Key } = buildAttachmentObjectKeys({
    expenseId: cleanClaimId,
    attachmentId,
    extension: inspected.extension,
    hasPreview: Boolean(inspected.previewBytes)
  });

  // Upload untouched original bytes (and optional HEIC WebP preview) to private R2 first.
  await store.putObject({
    key: r2Key,
    body: inspected.originalBytes,
    contentType: inspected.mimeType,
    sha256: inspected.sha256
  });
  if (previewR2Key && inspected.previewBytes) {
    try {
      await store.putObject({
        key: previewR2Key,
        body: inspected.previewBytes,
        contentType: 'image/webp'
      });
    } catch (err) {
      await store.deleteObject({ key: r2Key });
      throw err;
    }
  }

  const expenseRef = db.doc(`${expensesCol}/${cleanClaimId}`);
  const attachmentRef = db.doc(`${attachmentsCol}/${attachmentId}`);
  const lineItemRef = cleanLineItemId ? db.doc(`${lineItemsCol}/${cleanLineItemId}`) : null;

  try {
    return await db.runTransaction(async (tx) => {
      const reads = [
        tx.get(expenseRef),
        tx.get(db.collection(attachmentsCol).where('expenseId', '==', cleanClaimId))
      ];
      if (idemRef) reads.push(tx.get(idemRef));
      if (lineItemRef) reads.push(tx.get(lineItemRef));

      const results = await Promise.all(reads);
      const expenseSnap = results[0];
      const attQuerySnap = results[1];
      let cursor = 2;
      const idemSnap = idemRef ? results[cursor++] : null;
      const lineItemSnap = lineItemRef ? results[cursor++] : null;

      if (idemSnap && idemSnap.exists) {
        const prev = idemSnap.data();
        if (prev.payloadHash !== payloadHash) {
          throw httpError(
            409,
            'Idempotency key has already been used with a different attachment payload.',
            'idempotency-payload-mismatch'
          );
        }
        return prev.response;
      }

      if (!expenseSnap.exists) {
        throw httpError(404, 'Expense claim not found.', 'not-found');
      }
      const expense = expenseSnap.data();
      assertUploadPermissionAndStatus(actor, expense, cleanKind);

      if (lineItemRef) {
        if (!lineItemSnap.exists || lineItemSnap.data()?.expenseId !== cleanClaimId) {
          throw httpError(
            400,
            'Selected line item does not belong to this expense claim.',
            'invalid-line-item'
          );
        }
      }

      let activeCount = 0;
      let activeBytes = 0;
      attQuerySnap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        if ((d.status || 'active') === 'active') {
          activeCount += 1;
          activeBytes += Number(d.sizeBytes ?? 0);
        }
      });

      if (activeCount + 1 > policy.maxFilesPerClaim) {
        throw httpError(
          413,
          `A claim can have at most ${policy.maxFilesPerClaim} active attachments.`,
          'claim-attachment-count-exceeded'
        );
      }
      if (activeBytes + inspected.sizeBytes > policy.maxTotalBytesPerClaim) {
        const maxMb = (policy.maxTotalBytesPerClaim / (1024 * 1024)).toFixed(0);
        throw httpError(
          413,
          `Total active attachments exceed the ${maxMb} MB per-claim limit.`,
          'claim-attachment-bytes-exceeded'
        );
      }

      const incurredDate = expense.incurredDate || undefined;
      const fy = computeAustralianFinancialYear(incurredDate || new Date());
      const retentionUntil =
        expense.retentionUntil || computeStatutoryRetentionUntil(incurredDate || new Date());

      const validatedAttachment = validateAttachmentRecord({
        schemaVersion: SCHEMA_VERSION,
        id: attachmentId,
        expenseId: cleanClaimId,
        lineItemId: cleanLineItemId,
        kind: cleanKind,
        status: 'active',
        r2BucketEnv: store.r2BucketEnv,
        r2Key,
        previewR2Key,
        originalFileName: safeFileName,
        mimeType: inspected.mimeType,
        sizeBytes: inspected.sizeBytes,
        sha256: inspected.sha256,
        incurredDate,
        uploadedByUid: actor.uid,
        uploadedByEmail: normalizeEmail(actor.email),
        financialYear: expense.financialYear || fy.label,
        retentionUntil,
        version: 1
      });

      const serverNow = FieldValue.serverTimestamp();
      const attachmentRecord = {
        ...validatedAttachment,
        width: inspected.width,
        height: inspected.height,
        supersededReason: '',
        createdAt: serverNow,
        updatedAt: serverNow
      };

      const nextExpenseVersion = Number(expense.version ?? 1) + 1;
      const nextAttachmentCount = activeCount + 1;
      const validatedExpense = validateExpenseRecord({
        ...expense,
        attachmentCount: nextAttachmentCount,
        version: nextExpenseVersion
      });
      const updatedExpense = {
        ...expense,
        ...validatedExpense,
        updatedAt: serverNow
      };

      tx.set(attachmentRef, attachmentRecord);
      tx.set(expenseRef, updatedExpense);

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'attachments',
          entityId: attachmentId,
          entityVersion: 1,
          action:
            cleanKind === 'constitutional_evidence'
              ? 'attachment.constitutional_evidence_uploaded'
              : 'attachment.uploaded',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `${safeFileName} (${inspected.mimeType}, ${inspected.sizeBytes} bytes)`,
          before: null,
          after: {
            expenseId: cleanClaimId,
            lineItemId: cleanLineItemId,
            kind: cleanKind,
            mimeType: inspected.mimeType,
            sizeBytes: inspected.sizeBytes,
            sha256: inspected.sha256,
            r2BucketEnv: store.r2BucketEnv,
            hasPreview: Boolean(previewR2Key)
          },
          timestamp: serverNow
        },
        env
      );

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: cleanClaimId,
          entityVersion: nextExpenseVersion,
          action:
            cleanKind === 'constitutional_evidence'
              ? 'claim.constitutional_evidence_uploaded'
              : 'claim.attachment_uploaded',
          actor,
          idempotencyKey: cleanIdemKey,
          note:
            cleanKind === 'constitutional_evidence'
              ? `Attached constitutional evidence ${safeFileName}`
              : `Attached ${safeFileName}`,
          before: {
            attachmentCount: Number(expense.attachmentCount ?? 0),
            version: Number(expense.version ?? 1)
          },
          after: {
            status: expense.status,
            attachmentId,
            attachmentCount: nextAttachmentCount,
            version: nextExpenseVersion
          },
          timestamp: serverNow
        },
        env
      );

      const response = {
        attachment: serializeAttachment(attachmentRecord),
        claimVersion: nextExpenseVersion,
        attachmentCount: nextAttachmentCount
      };

      if (idemRef) {
        tx.set(idemRef, {
          scope: 'expenses:attachment.upload',
          actorUid: actor.uid,
          payloadHash,
          response,
          createdAt: serverNow,
          expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
        });
      }

      return response;
    });
  } catch (err) {
    // Clean up newly written R2 objects if the Firestore transaction rejected the upload.
    await store.deleteObject({ key: r2Key });
    if (previewR2Key) await store.deleteObject({ key: previewR2Key });
    throw err;
  }
}

async function listClaimAttachments(db, principal, claimId, { env = process.env } = {}) {
  const cleanClaimId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanClaimId || cleanClaimId.includes('/')) {
    throw httpError(400, 'Valid claimId is required.', 'invalid-claim-id');
  }
  await getScopedExpense(db, principal, cleanClaimId, { env });

  const attachmentsCol = expensesCollection('attachments', env);
  const snap = await db
    .collection(attachmentsCol)
    .where('expenseId', '==', cleanClaimId)
    .orderBy('createdAt', 'asc')
    .get();

  const items = [];
  snap.forEach((docSnap) => {
    items.push(serializeAttachment({ id: docSnap.id, ...docSnap.data() }));
  });
  return items;
}

async function readClaimAttachmentContent(
  db,
  principal,
  attachmentId,
  { variant = 'original', store, env = process.env } = {}
) {
  if (!store) {
    throw httpError(503, 'Expenses document storage is unavailable.', 'storage-not-configured');
  }
  const cleanId = typeof attachmentId === 'string' ? attachmentId.trim() : '';
  if (!cleanId || cleanId.includes('/') || !/^[a-zA-Z0-9._:-]+$/.test(cleanId)) {
    throw httpError(400, 'Valid attachmentId is required.', 'invalid-attachment-id');
  }

  const attachmentsCol = expensesCollection('attachments', env);
  const attSnap = await db.doc(`${attachmentsCol}/${cleanId}`).get();
  if (!attSnap.exists) {
    throw httpError(404, 'Expense attachment not found.', 'not-found');
  }
  const attachment = attSnap.data();

  // Enforce RBAC scoped read on parent claim (blocks other claimants, out-of-scope
  // portfolio managers, and SoD-locked super_admin-only accounts with 403).
  await getScopedExpense(db, principal, attachment.expenseId, { env });

  const wantsPreview = variant === 'preview' && Boolean(attachment.previewR2Key);
  const targetKey = wantsPreview ? attachment.previewR2Key : attachment.r2Key;
  const contentType = wantsPreview ? 'image/webp' : attachment.mimeType;

  const bytes = await store.getObject({
    key: targetKey,
    maxBytes: HARD_MAX_FILE_BYTES
  });

  if (!wantsPreview) {
    const actualSha256 = createHash('sha256').update(bytes).digest('hex');
    if (actualSha256 !== String(attachment.sha256 || '').toLowerCase()) {
      throw httpError(
        503,
        'Stored attachment failed SHA-256 integrity verification.',
        'sha256-integrity-mismatch'
      );
    }
  }

  const baseName = attachment.originalFileName || `${cleanId}.bin`;
  const fileName = wantsPreview ? `${baseName}.preview.webp` : baseName;

  return {
    attachment: serializeAttachment({ id: cleanId, ...attachment }),
    bytes,
    contentType,
    isPreview: wantsPreview,
    fileName,
    contentDisposition: contentDispositionFileName(fileName)
  };
}

async function removeOrSupersedeClaimAttachment(
  db,
  {
    actor,
    attachmentId,
    reason = '',
    expectedClaimVersion = null,
    idempotencyKey = null,
    store,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  const cleanId = typeof attachmentId === 'string' ? attachmentId.trim() : '';
  if (!cleanId || cleanId.includes('/') || !/^[a-zA-Z0-9._:-]+$/.test(cleanId)) {
    throw httpError(400, 'Valid attachmentId is required.', 'invalid-attachment-id');
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';

  const expensesCol = expensesCollection('expenses', env);
  const attachmentsCol = expensesCollection('attachments', env);
  const attachmentRef = db.doc(`${attachmentsCol}/${cleanId}`);

  // Pre-read attachment to resolve parent expenseRef for transactional read-before-write.
  const preAttSnap = await db.doc(`${attachmentsCol}/${cleanId}`).get();
  if (!preAttSnap.exists) {
    throw httpError(404, 'Expense attachment not found.', 'not-found');
  }
  const preAtt = preAttSnap.data();
  const expenseRef = db.doc(`${expensesCol}/${preAtt.expenseId}`);

  let r2KeysToDeleteAfterCommit = [];

  const result = await db.runTransaction(async (tx) => {
    const [attSnap, expenseSnap, siblingsSnap] = await Promise.all([
      tx.get(attachmentRef),
      tx.get(expenseRef),
      tx.get(db.collection(attachmentsCol).where('expenseId', '==', preAtt.expenseId))
    ]);

    if (!attSnap.exists) {
      throw httpError(404, 'Expense attachment not found.', 'not-found');
    }
    if (!expenseSnap.exists) {
      throw httpError(404, 'Parent expense claim not found.', 'not-found');
    }

    const attachment = attSnap.data();
    const expense = expenseSnap.data();

    if (!isClaimOwner(actor, expense)) {
      throw httpError(403, 'Forbidden: other-claimant-record', 'other-claimant-record');
    }

    const currentClaimVersion = Number(expense.version ?? 1);
    if (expectedClaimVersion !== null && expectedClaimVersion !== currentClaimVersion) {
      throw httpError(
        409,
        'Claim changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    // Hard statutory lock: submitted+ claims (and anything other than unsubmitted draft or
    // returned_for_correction) prohibit attachment removal or superseding (409).
    if (!EDITABLE_CLAIM_STATUSES.has(expense.status)) {
      throw httpError(
        409,
        `Submitted expense evidence is locked under 7-year statutory retention (claim status "${expense.status}") and cannot be deleted.`,
        'destructive-delete-prohibited'
      );
    }

    if ((attachment.status || 'active') === 'superseded') {
      throw httpError(
        400,
        'This attachment is already marked as superseded.',
        'already-superseded'
      );
    }

    let remainingActiveCount = 0;
    siblingsSnap.forEach((docSnap) => {
      if (docSnap.id === cleanId) return;
      if ((docSnap.data()?.status || 'active') === 'active') {
        remainingActiveCount += 1;
      }
    });

    const serverNow = FieldValue.serverTimestamp();
    const nextClaimVersion = currentClaimVersion + 1;
    const validatedExpense = validateExpenseRecord({
      ...expense,
      attachmentCount: remainingActiveCount,
      version: nextClaimVersion
    });
    const updatedExpense = {
      ...expense,
      ...validatedExpense,
      updatedAt: serverNow
    };

    const isUnsubmittedDraft = expense.status === 'draft' && !expense.submittedAt;

    if (isUnsubmittedDraft) {
      if (typeof tx.delete === 'function') {
        tx.delete(attachmentRef);
      }
      tx.set(expenseRef, updatedExpense);

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: preAtt.expenseId,
          entityVersion: nextClaimVersion,
          action: 'claim.draft_attachment_removed',
          actor,
          idempotencyKey: idempotencyKey || null,
          note: `Removed draft attachment ${attachment.originalFileName}`,
          before: {
            attachmentId: cleanId,
            attachmentCount: Number(expense.attachmentCount ?? 0),
            version: currentClaimVersion
          },
          after: {
            status: expense.status,
            attachmentCount: remainingActiveCount,
            version: nextClaimVersion
          },
          timestamp: serverNow
        },
        env
      );

      r2KeysToDeleteAfterCommit = [attachment.r2Key, attachment.previewR2Key].filter(Boolean);
      return {
        outcome: 'deleted_draft_attachment',
        attachment: null,
        claimVersion: nextClaimVersion,
        attachmentCount: remainingActiveCount
      };
    }

    // Previously submitted claim returned for correction: retain R2 bytes & Firestore record,
    // mark status = 'superseded' so replacement receipts can be uploaded cleanly.
    const nextAttVersion = Number(attachment.version ?? 1) + 1;
    const validatedSuperseded = validateAttachmentRecord({
      ...attachment,
      id: cleanId,
      status: 'superseded',
      version: nextAttVersion
    });
    const supersededRecord = {
      ...attachment,
      ...validatedSuperseded,
      supersededReason: cleanReason || 'Superseded during returned-claim correction',
      updatedAt: serverNow
    };

    tx.set(attachmentRef, supersededRecord);
    tx.set(expenseRef, updatedExpense);

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'attachments',
        entityId: cleanId,
        entityVersion: nextAttVersion,
        action: 'attachment.superseded',
        actor,
        idempotencyKey: idempotencyKey || null,
        note: supersededRecord.supersededReason,
        before: { status: 'active', version: Number(attachment.version ?? 1) },
        after: { status: 'superseded', version: nextAttVersion },
        timestamp: serverNow
      },
      env
    );

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenses',
        entityId: preAtt.expenseId,
        entityVersion: nextClaimVersion,
        action: 'claim.attachment_superseded',
        actor,
        idempotencyKey: idempotencyKey || null,
        note: `Superseded ${attachment.originalFileName}`,
        before: {
          attachmentCount: Number(expense.attachmentCount ?? 0),
          version: currentClaimVersion
        },
        after: {
          status: expense.status,
          attachmentId: cleanId,
          attachmentCount: remainingActiveCount,
          version: nextClaimVersion
        },
        timestamp: serverNow
      },
      env
    );

    return {
      outcome: 'superseded',
      attachment: serializeAttachment(supersededRecord),
      claimVersion: nextClaimVersion,
      attachmentCount: remainingActiveCount
    };
  });

  if (store && r2KeysToDeleteAfterCommit.length > 0) {
    await Promise.allSettled(r2KeysToDeleteAfterCommit.map((key) => store.deleteObject({ key })));
  }

  return result;
}

module.exports = {
  HARD_MAX_FILE_BYTES,
  MAX_IMAGE_PIXELS,
  DEFAULT_UPLOAD_POLICY,
  USER_UPLOADABLE_KINDS,
  sanitizeFileName,
  contentDispositionFileName,
  serializeAttachment,
  loadUploadPolicy,
  detectMagicSignature,
  detectAndValidateDocument,
  buildAttachmentObjectKeys,
  resolveBucketConfig,
  createExpensesDocumentStore,
  uploadClaimAttachment,
  listClaimAttachments,
  readClaimAttachmentContent,
  removeOrSupersedeClaimAttachment
};
