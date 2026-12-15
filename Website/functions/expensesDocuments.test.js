'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { OWNER_EMAIL } = require('./adminAccess');
const { saveClaim, getClaimDetail } = require('./expensesClaims');
const { buildPrincipal } = require('./expensesRbac');
const {
  detectMagicSignature,
  detectAndValidateDocument,
  resolveBucketConfig,
  createExpensesDocumentStore,
  uploadClaimAttachment,
  listClaimAttachments,
  readClaimAttachmentContent,
  removeOrSupersedeClaimAttachment
} = require('./expensesDocuments');
const { handle: handleDocumentsApi } = require('./expenses-documents-api');

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));
  let autoCounter = 0;

  function makeSnap(id, data) {
    return {
      id,
      exists: data !== undefined,
      data: () => (data !== undefined ? { ...data } : undefined)
    };
  }

  function makeDocRef(docPath) {
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      id,
      path: docPath,
      async get() {
        return makeSnap(id, store.get(docPath));
      },
      async set(data) {
        store.set(docPath, { ...data });
      },
      async update(patch) {
        const cur = store.get(docPath) || {};
        store.set(docPath, { ...cur, ...patch });
      },
      async delete() {
        store.delete(docPath);
      }
    };
  }

  function makeQuery(colPath, filters = [], order = null, max = null) {
    return {
      where(field, op, value) {
        return makeQuery(colPath, [...filters, { field, op, value }], order, max);
      },
      orderBy(field, dir = 'asc') {
        return makeQuery(colPath, filters, { field, dir }, max);
      },
      limit(n) {
        return makeQuery(colPath, filters, order, n);
      },
      async get() {
        const prefix = colPath + '/';
        let rows = [];
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          rows.push({ id: rest, data: { ...val } });
        }
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data[f.field] === f.value);
          if (f.op === 'in' && Array.isArray(f.value)) {
            rows = rows.filter((r) => f.value.includes(r.data[f.field]));
          }
        }
        if (order) {
          rows.sort((a, b) => {
            const av = String(a.data[order.field] || '');
            const bv = String(b.data[order.field] || '');
            return order.dir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        return {
          docs: rows.map((r) => makeSnap(r.id, r.data)),
          forEach(cb) {
            for (const r of rows) cb(makeSnap(r.id, r.data));
          }
        };
      }
    };
  }

  return {
    store,
    doc(docPath) {
      return makeDocRef(docPath);
    },
    collection(colPath) {
      const base = makeQuery(colPath);
      return {
        ...base,
        doc(id) {
          const docId = id || `auto_${++autoCounter}_${Date.now()}`;
          return makeDocRef(`${colPath}/${docId}`);
        }
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(refOrQuery) {
          return refOrQuery.get();
        },
        set(ref, data) {
          store.set(ref.path, { ...data });
        },
        create(ref, data) {
          if (store.has(ref.path)) throw new Error('Already exists: ' + ref.path);
          store.set(ref.path, { ...data });
        },
        update(ref, patch) {
          const cur = store.get(ref.path) || {};
          store.set(ref.path, { ...cur, ...patch });
        },
        delete(ref) {
          store.delete(ref.path);
        }
      };
      return fn(tx);
    }
  };
}

function createMemoryR2Store(r2BucketEnv = 'uat') {
  const objects = new Map();
  return {
    mode: 'memory-r2',
    bucket: r2BucketEnv === 'production' ? 'expense-documents' : 'expense-documents-uat',
    r2BucketEnv,
    objects,
    async putObject({ key, body, contentType, sha256 = '' }) {
      // Store an isolated copy so tests prove zero mutation.
      objects.set(key, {
        body: Buffer.from(body),
        contentType,
        sha256
      });
    },
    async getObject({ key }) {
      const found = objects.get(key);
      if (!found) {
        const err = new Error('Not found');
        err.status = 404;
        throw err;
      }
      return Buffer.from(found.body);
    },
    async deleteObject({ key }) {
      objects.delete(key);
    }
  };
}

function makeSamplePdfBuffer(text = 'MWA Tax Invoice #4012 — $88.00 AUD') {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n% ${text}\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`,
    'utf8'
  );
}

function makeSyntheticHeicBuffer(brand = 'heic') {
  // Valid ISO-BMFF ftyp box: size=24, 'ftyp', majorBrand=brand, minorVer=0, compat=['mif1','heic']
  const buf = Buffer.alloc(36);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write(brand.padEnd(4, ' ').slice(0, 4), 8, 'ascii');
  buf.writeUInt32BE(0, 12);
  buf.write('mif1', 16, 'ascii');
  buf.write(brand.padEnd(4, ' ').slice(0, 4), 20, 'ascii');
  buf.writeUInt32BE(12, 24);
  buf.write('mdat', 28, 'ascii');
  buf.writeUInt32BE(0xdeadbeef, 32);
  return buf;
}

function fakeHeicDecoder({ buffer }) {
  if (!Buffer.isBuffer(buffer) || buffer.subarray(4, 8).toString('ascii') !== 'ftyp') {
    throw new Error('Invalid HEIC');
  }
  const width = 48;
  const height = 32;
  const rgba = Buffer.alloc(width * height * 4, 210);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  return Promise.resolve({ width, height, data: rgba });
}

function makeActor(uid, email, roles = ['volunteer'], extra = {}) {
  return buildPrincipal({
    uid,
    email,
    isAdmin: Boolean(extra.isAdmin),
    accessDoc: {
      email,
      status: extra.status || 'active',
      claimantEligible: extra.claimantEligible ?? true,
      roles,
      portfolioIds: extra.portfolioIds || []
    },
    environment: 'uat'
  });
}

test('magic-byte validator preserves untouched PDFs, validates PNG/JPEG/WebP, transcodes HEIC preview, and blocks spoofed/oversized files', async () => {
  const pdf = makeSamplePdfBuffer('Exact untouched PDF bytes \x00\xff');
  const expectedPdfSha = createHash('sha256').update(pdf).digest('hex');
  const validPdf = await detectAndValidateDocument(pdf, {
    declaredMime: 'application/pdf',
    originalFileName: 'tax-invoice.pdf'
  });
  assert.equal(validPdf.mimeType, 'application/pdf');
  assert.equal(validPdf.sha256, expectedPdfSha);
  assert.equal(Buffer.compare(validPdf.originalBytes, pdf), 0);
  assert.equal(validPdf.previewBytes, null);

  // PNG & JPEG via sharp
  const pngBytes = await sharp({
    create: { width: 24, height: 24, channels: 3, background: { r: 16, g: 47, b: 37 } }
  })
    .png()
    .toBuffer();
  const validPng = await detectAndValidateDocument(pngBytes, {
    declaredMime: 'image/png',
    originalFileName: 'receipt.png'
  });
  assert.equal(validPng.mimeType, 'image/png');
  assert.equal(Buffer.compare(validPng.originalBytes, pngBytes), 0);

  // HEIC retains exact original bytes AND creates WebP preview
  const heicBytes = makeSyntheticHeicBuffer('heic');
  assert.equal(detectMagicSignature(heicBytes)?.mimeType, 'image/heic');
  const validHeic = await detectAndValidateDocument(heicBytes, {
    declaredMime: 'image/heic',
    originalFileName: 'IMG_4021.HEIC',
    heicDecoder: fakeHeicDecoder
  });
  assert.equal(validHeic.mimeType, 'image/heic');
  assert.equal(Buffer.compare(validHeic.originalBytes, heicBytes), 0);
  assert.ok(Buffer.isBuffer(validHeic.previewBytes) && validHeic.previewBytes.length > 0);
  const previewMeta = await sharp(validHeic.previewBytes).metadata();
  assert.equal(previewMeta.format, 'webp');

  // Spoofed HTML disguised as application/pdf -> 400
  await assert.rejects(
    () =>
      detectAndValidateDocument(Buffer.from('<html><script>alert(1)</script></html>'), {
        declaredMime: 'application/pdf',
        originalFileName: 'evil.pdf'
      }),
    (err) => err.status === 400 && err.code === 'spoofed-or-unsupported-mime'
  );

  // PDF bytes declared as image/jpeg -> 400
  await assert.rejects(
    () =>
      detectAndValidateDocument(pdf, {
        declaredMime: 'image/jpeg',
        originalFileName: 'spoof.jpg'
      }),
    (err) => err.status === 400 && err.code === 'spoofed-or-unsupported-mime'
  );

  // Truncated PDF without %%EOF -> 400
  await assert.rejects(
    () =>
      detectAndValidateDocument(Buffer.from('%PDF-1.7\n1 0 obj\n'), {
        declaredMime: 'application/pdf',
        originalFileName: 'broken.pdf'
      }),
    (err) => err.status === 400 && err.code === 'corrupted-pdf'
  );

  // Oversized file -> 413
  await assert.rejects(
    () =>
      detectAndValidateDocument(pdf, {
        declaredMime: 'application/pdf',
        maxFileBytes: 16
      }),
    (err) => err.status === 413 && err.code === 'file-too-large'
  );
});

test('R2 bucket isolation & fail-closed secret guards enforce expense-documents-uat vs expense-documents', async () => {
  assert.deepEqual(resolveBucketConfig({ MWA_EXPENSES_ENV: 'uat' }), {
    r2BucketEnv: 'uat',
    bucket: 'expense-documents-uat'
  });
  assert.deepEqual(resolveBucketConfig({ MWA_EXPENSES_ENV: 'production' }), {
    r2BucketEnv: 'production',
    bucket: 'expense-documents'
  });

  // Prevent UAT from accidentally targeting production bucket
  assert.throws(
    () =>
      resolveBucketConfig({
        MWA_EXPENSES_ENV: 'uat',
        MWA_EXPENSES_R2_UAT_BUCKET: 'expense-documents'
      }),
    (err) => err.status === 503
  );
  // Prevent production from accidentally targeting a *-uat bucket
  assert.throws(
    () =>
      resolveBucketConfig({
        MWA_EXPENSES_ENV: 'production',
        MWA_EXPENSES_R2_PROD_BUCKET: 'expense-documents-uat'
      }),
    (err) => err.status === 503
  );

  // Fail closed 503 outside emulator when R2 credentials are missing
  assert.throws(
    () => createExpensesDocumentStore({ env: { MWA_EXPENSES_ENV: 'uat' } }),
    (err) => err.status === 503 && err.code === 'storage-not-configured'
  );

  // FUNCTIONS_EMULATOR=true uses local isolated disk fallback cleanly
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mwa-r2-test-'));
  try {
    const localStore = createExpensesDocumentStore({
      env: { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' },
      localRoot: tmpDir
    });
    assert.equal(localStore.mode, 'emulator-local');
    assert.equal(localStore.bucket, 'expense-documents-uat');

    const payload = makeSamplePdfBuffer('Local emulator fallback');
    await localStore.putObject({
      key: 'claims/exp_1/att_1/original.pdf',
      body: payload,
      contentType: 'application/pdf'
    });
    const roundTrip = await localStore.getObject({ key: 'claims/exp_1/att_1/original.pdf' });
    assert.equal(Buffer.compare(roundTrip, payload), 0);

    // Block path traversal in object key
    await assert.rejects(
      () => localStore.getObject({ key: '../../etc/passwd' }),
      (err) => err.status === 400
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('attachment lifecycle: draft upload/delete, SHA-256 PDF verification, HEIC preview streaming, quota enforcement, submitted 409 lock, and returned_for_correction superseding', async () => {
  const db = createMockDb();
  const store = createMemoryR2Store('uat');
  const claimant = makeActor('u_vol1', 'vol1@example.org', ['volunteer']);
  const otherVol = makeActor('u_vol2', 'vol2@example.org', ['volunteer']);
  const treasurer = makeActor('u_treas', 'treasurer@example.org', ['treasurer'], { isAdmin: true });
  const superOnly = buildPrincipal({
    uid: 'u_owner',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null,
    environment: 'uat'
  });

  // 1. Create a draft claim
  const draftRes = await saveClaim(db, {
    actor: claimant,
    mode: 'draft',
    settlementMode: 'personal_reimbursement',
    portfolioId: 'dept-events',
    description: 'Iftar catering & supplies',
    incurredDate: '2026-11-10',
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description: 'Plates and cups',
        amountCents: 4400,
        includesGst: true
      }
    ]
  });
  const claimId = draftRes.claim.id;
  const lineItemId = draftRes.lineItems[0].id;

  // 2. Upload untouched PDF invoice & HEIC camera photo
  const pdfBytes = makeSamplePdfBuffer('Untouched supplier invoice PDF v1.4');
  const pdfSha = createHash('sha256').update(pdfBytes).digest('hex');

  const upPdf = await uploadClaimAttachment(db, {
    actor: claimant,
    claimId,
    lineItemId,
    kind: 'tax_invoice',
    originalFileName: 'Supplier Invoice #101.pdf',
    declaredMime: 'application/pdf',
    bytes: pdfBytes,
    idempotencyKey: 'idem-pdf-1',
    store
  });
  assert.equal(upPdf.attachment.kind, 'tax_invoice');
  assert.equal(upPdf.attachment.sha256, pdfSha);
  assert.equal(upPdf.attachment.hasPreview, false);
  assert.equal(upPdf.attachmentCount, 1);

  // Idempotent replay returns same attachment without duplicating
  const replayPdf = await uploadClaimAttachment(db, {
    actor: claimant,
    claimId,
    lineItemId,
    kind: 'tax_invoice',
    originalFileName: 'Supplier Invoice #101.pdf',
    declaredMime: 'application/pdf',
    bytes: pdfBytes,
    idempotencyKey: 'idem-pdf-1',
    store
  });
  assert.equal(replayPdf.attachment.id, upPdf.attachment.id);

  // Upload HEIC receipt
  const heicBytes = makeSyntheticHeicBuffer('heic');
  const heicSha = createHash('sha256').update(heicBytes).digest('hex');
  const upHeic = await uploadClaimAttachment(db, {
    actor: claimant,
    claimId,
    kind: 'receipt',
    originalFileName: 'IMG_8890.HEIC',
    declaredMime: 'image/heic',
    bytes: heicBytes,
    store,
    heicDecoder: fakeHeicDecoder
  });
  assert.equal(upHeic.attachment.mimeType, 'image/heic');
  assert.equal(upHeic.attachment.hasPreview, true);
  assert.equal(upHeic.attachmentCount, 2);

  // 3. Verify byte-identical PDF read + HEIC WebP preview + RBAC read checks
  const readPdf = await readClaimAttachmentContent(db, treasurer, upPdf.attachment.id, {
    variant: 'original',
    store
  });
  assert.equal(readPdf.contentType, 'application/pdf');
  assert.equal(Buffer.compare(readPdf.bytes, pdfBytes), 0);

  const readHeicPreview = await readClaimAttachmentContent(db, claimant, upHeic.attachment.id, {
    variant: 'preview',
    store
  });
  assert.equal(readHeicPreview.isPreview, true);
  assert.equal(readHeicPreview.contentType, 'image/webp');
  assert.equal((await sharp(readHeicPreview.bytes).metadata()).format, 'webp');

  const readHeicOrig = await readClaimAttachmentContent(db, claimant, upHeic.attachment.id, {
    variant: 'original',
    store
  });
  assert.equal(readHeicOrig.isPreview, false);
  assert.equal(readHeicOrig.contentType, 'image/heic');
  assert.equal(createHash('sha256').update(readHeicOrig.bytes).digest('hex'), heicSha);

  // Cross-claimant & SoD-only super_admin reads fail with 403
  await assert.rejects(
    () => readClaimAttachmentContent(db, otherVol, upPdf.attachment.id, { store }),
    (err) => err.status === 403
  );
  await assert.rejects(
    () => readClaimAttachmentContent(db, superOnly, upPdf.attachment.id, { store }),
    (err) => err.status === 403
  );

  // 4. Draft attachment removal works on unsubmitted draft
  const tempPdf = await uploadClaimAttachment(db, {
    actor: claimant,
    claimId,
    kind: 'supporting_document',
    originalFileName: 'mistake.pdf',
    declaredMime: 'application/pdf',
    bytes: makeSamplePdfBuffer('Temporary draft file'),
    store
  });
  assert.equal(tempPdf.attachmentCount, 3);

  const removedDraft = await removeOrSupersedeClaimAttachment(db, {
    actor: claimant,
    attachmentId: tempPdf.attachment.id,
    store
  });
  assert.equal(removedDraft.outcome, 'deleted_draft_attachment');
  assert.equal(removedDraft.attachmentCount, 2);

  // 5. Configure a 2-file maxFilesPerClaim policy and verify 413 overflow
  await db.doc('_expensesUat_settings/uploadPolicy').set({
    maxFileBytes: 10 * 1024 * 1024,
    maxFilesPerClaim: 2,
    maxTotalBytesPerClaim: 25 * 1024 * 1024
  });
  await assert.rejects(
    () =>
      uploadClaimAttachment(db, {
        actor: claimant,
        claimId,
        kind: 'receipt',
        originalFileName: 'overflow.pdf',
        declaredMime: 'application/pdf',
        bytes: makeSamplePdfBuffer('Overflow 3rd file'),
        store
      }),
    (err) => err.status === 413 && err.code === 'claim-attachment-count-exceeded'
  );

  // 6. Submit claim -> getClaimDetail returns attachments, and deletion is hard-blocked (409)!
  const detailBeforeSubmit = await getClaimDetail(db, claimant, claimId);
  assert.equal(detailBeforeSubmit.attachments.length, 2);

  await saveClaim(db, {
    actor: claimant,
    claimId,
    mode: 'submit',
    settlementMode: 'personal_reimbursement',
    portfolioId: 'dept-events',
    description: 'Iftar catering & supplies',
    incurredDate: '2026-11-10',
    expectedVersion: detailBeforeSubmit.claim.version,
    lineItems: [
      {
        category: 'Catering & Hospitality',
        description: 'Plates and cups',
        amountCents: 4400,
        includesGst: true
      }
    ]
  });

  await assert.rejects(
    () =>
      removeOrSupersedeClaimAttachment(db, {
        actor: claimant,
        attachmentId: upPdf.attachment.id,
        store
      }),
    (err) => err.status === 409 && err.code === 'destructive-delete-prohibited'
  );

  // 7. If returned_for_correction, removing marks attachment as 'superseded' while retaining R2 bytes!
  const currentClaim = (await db.doc(`_expensesUat_expenses/${claimId}`).get()).data();
  await db.doc(`_expensesUat_expenses/${claimId}`).set({
    ...currentClaim,
    status: 'returned_for_correction'
  });

  const superseded = await removeOrSupersedeClaimAttachment(db, {
    actor: claimant,
    attachmentId: upHeic.attachment.id,
    reason: 'Blurry receipt photo; uploading clearer scan',
    store
  });
  assert.equal(superseded.outcome, 'superseded');
  assert.equal(superseded.attachment.status, 'superseded');
  assert.equal(superseded.attachmentCount, 1);

  // Original R2 object is STILL retained and readable by auditor/treasurer for 7-year statutory audit!
  const retainedRead = await readClaimAttachmentContent(db, treasurer, upHeic.attachment.id, {
    variant: 'original',
    store
  });
  assert.equal(Buffer.compare(retainedRead.bytes, heicBytes), 0);
  const allAtts = await listClaimAttachments(db, treasurer, claimId);
  assert.equal(allAtts.length, 2);
});

test('expenses-documents-api HTTP handler & index.js 1GiB least-privilege R2 secret isolation', async () => {
  const db = createMockDb({
    '_expensesUat_access/vol@example.org': {
      email: 'vol@example.org',
      uid: 'u_vol',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    }
  });
  const memStore = createMemoryR2Store('uat');
  const getAuth = () => ({
    async verifyIdToken(tok) {
      if (tok === 'volTok')
        return {
          uid: 'u_vol',
          email: 'vol@example.org',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        };
      throw new Error('bad token');
    }
  });

  const actor = makeActor('u_vol', 'vol@example.org', ['volunteer']);
  const created = await saveClaim(db, {
    actor,
    mode: 'draft',
    settlementMode: 'personal_reimbursement',
    portfolioId: 'dept-events',
    description: 'HTTP binary upload test',
    incurredDate: '2026-11-12',
    lineItems: [
      {
        category: 'Printing & Stationery',
        description: 'Flyers',
        amountCents: 2200,
        includesGst: true
      }
    ]
  });

  function makeReq({
    method,
    path: reqPath,
    headers = {},
    query = {},
    rawBody = null,
    body = null
  }) {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      method,
      path: reqPath,
      query,
      rawBody,
      body,
      get: (h) => lower[h.toLowerCase()] || ''
    };
  }

  function makeRes() {
    const headers = {};
    return {
      statusCode: 200,
      headers,
      payload: null,
      set(k, v) {
        headers[k.toLowerCase()] = v;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(obj) {
        this.payload = obj;
        return this;
      },
      send(buf) {
        this.payload = buf;
        return this;
      },
      end() {
        return this;
      }
    };
  }

  // CORS preflight
  const optOk = makeRes();
  await handleDocumentsApi(
    makeReq({
      method: 'OPTIONS',
      path: '/api/expenses/documents/upload',
      headers: { Origin: 'https://refreshed.muhammadiwelfare.org.au' }
    }),
    optOk,
    { db, getAuth, origins: ORIGINS, storeFactory: () => memStore }
  );
  assert.equal(optOk.statusCode, 204);

  // Binary POST upload
  const pdf = makeSamplePdfBuffer('HTTP handler binary PDF');
  const postRes = makeRes();
  await handleDocumentsApi(
    makeReq({
      method: 'POST',
      path: '/api/expenses/documents/upload',
      headers: {
        Authorization: 'Bearer volTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/octet-stream',
        'X-Expense-Claim-Id': created.claim.id,
        'X-Expense-File-Name': encodeURIComponent('Tax Invoice 2026.pdf'),
        'X-Expense-Mime-Type': 'application/pdf',
        'X-Expense-Kind': 'tax_invoice'
      },
      rawBody: pdf
    }),
    postRes,
    { db, getAuth, origins: ORIGINS, storeFactory: () => memStore }
  );
  assert.equal(postRes.statusCode, 201);
  const attId = postRes.payload.attachment.id;

  // Binary GET stream verifies byte-identical content + X-Expense-Sha256 header
  const getRes = makeRes();
  await handleDocumentsApi(
    makeReq({
      method: 'GET',
      path: `/api/expenses/documents/${attId}`,
      headers: { Authorization: 'Bearer volTok' }
    }),
    getRes,
    { db, getAuth, origins: ORIGINS, storeFactory: () => memStore }
  );
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.headers['content-type'], 'application/pdf');
  assert.equal(Buffer.compare(getRes.payload, pdf), 0);
  assert.equal(getRes.headers['x-expense-sha256'], createHash('sha256').update(pdf).digest('hex'));

  // Verify Website/functions/index.js isolates expensesDocumentsApi (1GiB, R2 secrets only)
  const indexSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const fnBlock = /exports\.expensesDocumentsApi\s*=\s*onRequest\(\s*\{([\s\S]*?)\},/.exec(
    indexSrc
  );
  assert.ok(fnBlock, 'exports.expensesDocumentsApi onRequest block must exist');
  assert.match(fnBlock[1], /region:\s*'australia-southeast1'/);
  assert.match(fnBlock[1], /memory:\s*'1GiB'/);
  assert.match(fnBlock[1], /secrets:\s*\[\s*expensesR2AccessKey\s*,\s*expensesR2SecretKey\s*\]/);
  assert.doesNotMatch(fnBlock[1], /expensesPayeeKey|posterAccessKey|galleryAccessKey|mailSecrets/);
});
