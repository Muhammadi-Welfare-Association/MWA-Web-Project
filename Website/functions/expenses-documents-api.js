'use strict';

// Isolated HTTP handler for `expensesDocumentsApi` (1GiB, Node.js 22, australia-southeast1).
// Serves `/api/expenses/documents/**` with raw binary upload (`application/octet-stream`),
// authenticated binary streaming (`original` and HEIC `preview` WebP), attachment listing,
// and non-destructive removal/superseding (#177 / VS-4).

const { expensesEnvironment } = require('./expensesNamespace');
const { resolveExpensesPrincipal } = require('./expensesAccess');
const {
  createExpensesDocumentStore,
  loadUploadPolicy,
  uploadClaimAttachment,
  listClaimAttachments,
  readClaimAttachmentContent,
  removeOrSupersedeClaimAttachment
} = require('./expensesDocuments');
const {
  loadDeclarationTemplates,
  generateNoReceiptCertificate
} = require('./expensesDeclarations');
const {
  listBackupJobs,
  createAndRunBackupJob,
  downloadBackupJobZip,
  expireStaleBackupJobs
} = require('./expensesBackups');

const ALLOWED_CORS_HEADERS = [
  'Authorization',
  'Content-Type',
  'X-Expense-Claim-Id',
  'X-Expense-File-Name',
  'X-Expense-Mime-Type',
  'X-Expense-Kind',
  'X-Expense-Line-Item-Id',
  'X-Idempotency-Key'
].join(', ');

function normalizeDocumentsSubPath(rawPath) {
  const clean = String(rawPath || '/').replace(/\/+$/, '') || '/';
  if (clean === '/api/expenses/documents') return '/';
  if (clean.startsWith('/api/expenses/documents/')) {
    return clean.slice('/api/expenses/documents'.length);
  }
  if (clean === '/api/expenses/backups') return '/backups';
  if (clean.startsWith('/api/expenses/backups/')) {
    return clean.slice('/api/expenses'.length);
  }
  return clean;
}

async function authenticate(req, { db, getAuth, env }) {
  try {
    const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!match) return null;
    const token = await getAuth().verifyIdToken(match[1], true);
    return await resolveExpensesPrincipal(db, token.uid, token, { env });
  } catch {
    return null;
  }
}

function decodeHeaderOrQuery(rawValue) {
  if (typeof rawValue !== 'string' || !rawValue) return '';
  try {
    return decodeURIComponent(rawValue);
  } catch {
    return rawValue;
  }
}

function extractBinaryBody(req) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.body instanceof Uint8Array) return Buffer.from(req.body);
  return null;
}

async function handle(
  req,
  res,
  {
    db,
    getAuth,
    origins,
    r2AccessKeyId = null,
    r2SecretAccessKey = null,
    storeFactory = createExpensesDocumentStore,
    heicDecoder = undefined,
    env = process.env
  }
) {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');

  const origin = req.get('Origin');
  if (origin && origins.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', ALLOWED_CORS_HEADERS);
    res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.set(
      'Access-Control-Expose-Headers',
      'X-Expense-Sha256, Content-Disposition, X-Backup-Job-Id, X-Backup-Manifest-Sha256'
    );
  }

  if (req.method === 'OPTIONS') {
    return res.status(origin && origins.has(origin) ? 204 : 403).end();
  }

  const subPath = normalizeDocumentsSubPath(req.path);
  const environment = expensesEnvironment(env);

  const principal = await authenticate(req, { db, getAuth, env });
  if (!principal) {
    return res.status(401).json({ error: 'Sign in with an authorised MWA account.' });
  }

  try {
    // GET /api/expenses/backups & POST /api/expenses/backups (VS-18 R2 ZIP Backups)
    if (subPath === '/backups') {
      if (req.method === 'GET') {
        const limit = Number.parseInt(String(req.query?.limit ?? '30'), 10);
        const result = await listBackupJobs(db, principal, {
          limit: Number.isFinite(limit) ? limit : 30,
          env
        });
        return res.json({ ...result, environment });
      }
      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        const body =
          req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
        const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
        const result = await createAndRunBackupJob(db, {
          actor: principal,
          scopeType: body.scopeType || null,
          financialYear: body.financialYear || null,
          dateFrom: body.dateFrom || null,
          dateTo: body.dateTo || null,
          includeSuperseded: body.includeSuperseded !== false,
          includeDraftsWithdrawn: body.includeDraftsWithdrawn === true,
          idempotencyKey: body.idempotencyKey || req.get('X-Idempotency-Key') || null,
          store,
          env
        });
        return res.status(201).json({ ok: true, ...result, environment });
      }
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (subPath === '/backups/purge-expired') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
      const result = await expireStaleBackupJobs(db, { actor: principal, store, env });
      return res.json({ ok: true, ...result, environment });
    }

    const backupDownloadMatch = /^\/backups\/([a-zA-Z0-9._:-]+)\/download$/.exec(subPath);
    if (backupDownloadMatch) {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
      const result = await downloadBackupJobZip(db, {
        actor: principal,
        jobId: backupDownloadMatch[1],
        store,
        env
      });
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('Pragma', 'no-cache');
      res.set('Content-Type', 'application/zip');
      res.set('Content-Disposition', `attachment; filename="${result.fileName}"`);
      res.set('X-Backup-Job-Id', result.jobId);
      res.set('X-Expense-Sha256', result.zipSha256);
      if (result.manifestSha256) {
        res.set('X-Backup-Manifest-Sha256', result.manifestSha256);
      }
      return res.status(200).send(result.bytes);
    }

    // GET /api/expenses/documents/declaration-templates
    if (req.method === 'GET' && subPath === '/declaration-templates') {
      const templates = await loadDeclarationTemplates(db, { env, autoSeed: true });
      return res.json({ templates, environment });
    }

    // POST /api/expenses/documents/no-receipt-certificate (JSON body -> vector PDF in R2)
    if (req.method === 'POST' && subPath === '/no-receipt-certificate') {
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      const body =
        req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
      const rawExpected = body.expectedClaimVersion;
      const expectedClaimVersion =
        rawExpected === null || rawExpected === undefined || rawExpected === ''
          ? null
          : Number(rawExpected);
      if (
        expectedClaimVersion !== null &&
        (!Number.isInteger(expectedClaimVersion) || expectedClaimVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedClaimVersion must be a positive integer or null.' });
      }

      const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
      const result = await generateNoReceiptCertificate(db, {
        actor: principal,
        claimId: body.claimId,
        reasonCode: body.reasonCode,
        explanation: body.explanation,
        vendorName: body.vendorName,
        paymentMethodNote: body.paymentMethodNote,
        declarantName: body.declarantName,
        attested: body.attested === true,
        expectedClaimVersion,
        idempotencyKey: body.idempotencyKey || req.get('X-Idempotency-Key') || null,
        store,
        env
      });

      return res.status(201).json({
        ok: true,
        ...result,
        environment
      });
    }

    // GET /api/expenses/documents?claimId=... (or /claim/:claimId)
    const claimListMatch = /^\/claim\/([a-zA-Z0-9._:-]+)$/.exec(subPath);
    if (req.method === 'GET' && (subPath === '/' || claimListMatch)) {
      const claimId = claimListMatch
        ? claimListMatch[1]
        : typeof req.query?.claimId === 'string'
          ? req.query.claimId.trim()
          : '';
      if (!claimId) {
        return res.status(400).json({ error: 'claimId query parameter is required.' });
      }
      const [items, policy] = await Promise.all([
        listClaimAttachments(db, principal, claimId, { env }),
        loadUploadPolicy(db, env)
      ]);
      return res.json({ items, policy, environment });
    }

    // POST /api/expenses/documents or POST /api/expenses/documents/upload (raw binary body)
    if (req.method === 'POST' && (subPath === '/' || subPath === '/upload')) {
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }

      const bytes = extractBinaryBody(req);
      if (!bytes || bytes.length === 0) {
        return res.status(400).json({
          error: 'Send raw document bytes with Content-Type: application/octet-stream.',
          code: 'empty-document'
        });
      }

      const claimId =
        req.get('X-Expense-Claim-Id') ||
        (typeof req.query?.claimId === 'string' ? req.query.claimId : '');
      const originalFileName = decodeHeaderOrQuery(
        req.get('X-Expense-File-Name') ||
          (typeof req.query?.fileName === 'string' ? req.query.fileName : '')
      );
      const declaredMime =
        req.get('X-Expense-Mime-Type') ||
        (typeof req.query?.mimeType === 'string' ? req.query.mimeType : '') ||
        req.get('Content-Type') ||
        '';
      const kind =
        req.get('X-Expense-Kind') ||
        (typeof req.query?.kind === 'string' ? req.query.kind : 'receipt');
      const lineItemId =
        req.get('X-Expense-Line-Item-Id') ||
        (typeof req.query?.lineItemId === 'string' ? req.query.lineItemId : '');
      const idempotencyKey =
        req.get('X-Idempotency-Key') ||
        (typeof req.query?.idempotencyKey === 'string' ? req.query.idempotencyKey : '');

      const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
      const result = await uploadClaimAttachment(db, {
        actor: principal,
        claimId,
        lineItemId: lineItemId || null,
        kind: kind || 'receipt',
        originalFileName,
        declaredMime,
        bytes,
        idempotencyKey: idempotencyKey || null,
        store,
        env,
        ...(heicDecoder ? { heicDecoder } : {})
      });

      return res.status(201).json({
        ok: true,
        ...result,
        environment
      });
    }

    // POST /api/expenses/documents/:attachmentId/remove or DELETE /api/expenses/documents/:attachmentId
    const removePostMatch = /^\/([a-zA-Z0-9._:-]+)\/remove$/.exec(subPath);
    const deleteMatch = /^\/([a-zA-Z0-9._:-]+)$/.exec(subPath);
    if ((req.method === 'POST' && removePostMatch) || (req.method === 'DELETE' && deleteMatch)) {
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      const attachmentId = removePostMatch ? removePostMatch[1] : deleteMatch[1];
      const body =
        req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
      const rawExpected =
        body.expectedClaimVersion ??
        (req.query?.expectedClaimVersion !== undefined ? req.query.expectedClaimVersion : null);
      const expectedClaimVersion =
        rawExpected === null || rawExpected === undefined || rawExpected === ''
          ? null
          : Number(rawExpected);
      if (
        expectedClaimVersion !== null &&
        (!Number.isInteger(expectedClaimVersion) || expectedClaimVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedClaimVersion must be a positive integer or null.' });
      }

      const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
      const result = await removeOrSupersedeClaimAttachment(db, {
        actor: principal,
        attachmentId,
        reason: typeof body.reason === 'string' ? body.reason : '',
        expectedClaimVersion,
        idempotencyKey: body.idempotencyKey || req.get('X-Idempotency-Key') || null,
        store,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    // GET /api/expenses/documents/:attachmentId (?variant=original|preview&download=1)
    if (req.method === 'GET' && deleteMatch) {
      const attachmentId = deleteMatch[1];
      const variant = req.query?.variant === 'preview' ? 'preview' : 'original';
      const forceDownload = req.query?.download === '1' || req.query?.download === 'true';

      const store = storeFactory({ env, r2AccessKeyId, r2SecretAccessKey });
      const content = await readClaimAttachmentContent(db, principal, attachmentId, {
        variant,
        store,
        env
      });

      const dispositionMode = forceDownload ? 'attachment' : 'inline';
      res.set('Content-Type', content.contentType);
      res.set('Content-Disposition', `${dispositionMode}; ${content.contentDisposition}`);
      if (!content.isPreview && content.attachment.sha256) {
        res.set('X-Expense-Sha256', content.attachment.sha256);
      }
      return res.status(200).send(content.bytes);
    }

    return res.status(404).json({ error: 'Expenses document route not found.' });
  } catch (err) {
    if (err?.status) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code || null
      });
    }
    return res.status(503).json({ error: 'Expenses document service is temporarily unavailable.' });
  }
}

module.exports = {
  handle,
  normalizeDocumentsSubPath
};
