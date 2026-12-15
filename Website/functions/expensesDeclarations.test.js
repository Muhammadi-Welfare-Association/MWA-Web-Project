'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { PDFDocument } = require('pdf-lib');
const { handle } = require('./expenses-documents-api');
const {
  DECLARATION_TEMPLATES_DOC_ID,
  DEFAULT_DECLARATION_TEMPLATES_V1,
  loadDeclarationTemplates,
  renderCertificateOfExpensePdf,
  sanitizeWinAnsi
} = require('./expensesDeclarations');

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));

  function makeSnap(id, data, ref) {
    return {
      id,
      ref,
      exists: data !== undefined,
      data: () => (data !== undefined ? { ...data } : undefined)
    };
  }

  function makeDocRef(docPath) {
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    const ref = {
      id,
      path: docPath,
      async get() {
        return makeSnap(id, store.get(docPath), ref);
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
    return ref;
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
          rows.push({ id: rest, path: key, data: { ...val } });
        }
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data[f.field] === f.value);
        }
        if (order) {
          rows.sort((a, b) => {
            const av = a.data[order.field];
            const bv = b.data[order.field];
            if (typeof av === 'number' && typeof bv === 'number') {
              return order.dir === 'desc' ? bv - av : av - bv;
            }
            return order.dir === 'desc'
              ? String(bv || '').localeCompare(String(av || ''))
              : String(av || '').localeCompare(String(bv || ''));
          });
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        const docs = rows.map((r) => makeSnap(r.id, r.data, makeDocRef(r.path)));
        return {
          docs,
          forEach(cb) {
            for (const d of docs) cb(d);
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
      let autoCounter = 0;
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
      const writes = [];
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data) {
          writes.push(() => store.set(ref.path, { ...data }));
        },
        delete(ref) {
          writes.push(() => store.delete(ref.path));
        }
      };
      const out = await fn(tx);
      for (const apply of writes) apply();
      return out;
    }
  };
}

function createMemoryR2Store() {
  const objects = new Map();
  return {
    objects,
    mode: 'memory-test',
    r2BucketEnv: 'uat',
    bucket: 'expense-documents-uat',
    async putObject({ key, body, contentType }) {
      objects.set(key, { bytes: Buffer.from(body), contentType });
    },
    async getObject({ key }) {
      const entry = objects.get(key);
      if (!entry) {
        const err = new Error('Not found');
        err.code = 'NoSuchKey';
        throw err;
      }
      return Buffer.from(entry.bytes);
    },
    async deleteObject({ key }) {
      objects.delete(key);
    }
  };
}

function createReq({ method = 'GET', path = '/', headers = {}, query = {}, body = {} } = {}) {
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
  return {
    method,
    path,
    query,
    body,
    get(name) {
      return lowerHeaders[String(name).toLowerCase()] || '';
    }
  };
}

function createRes() {
  const resHeaders = {};
  const res = {
    statusCode: 200,
    headers: resHeaders,
    body: null,
    set(k, v) {
      resHeaders[k.toLowerCase()] = v;
      return res;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(data) {
      res.body = data;
      return res;
    },
    send(data) {
      res.body = data;
      return res;
    },
    end() {
      return res;
    }
  };
  return res;
}

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);

function makeBaseFixtures() {
  const db = createMockDb({
    '_expensesUat_access/vol1@mwa.org.au': {
      email: 'vol1@mwa.org.au',
      uid: 'uid-vol1',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    },
    '_expensesUat_access/vol2@mwa.org.au': {
      email: 'vol2@mwa.org.au',
      uid: 'uid-vol2',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    },
    'departments/dept-events': { name: 'Events & Programs' },
    '_expensesUat_expenses/exp_draft_1': {
      id: 'exp_draft_1',
      claimNumber: 'EXP-FY2026-27-0011',
      claimantUid: 'uid-vol1',
      claimantEmail: 'vol1@mwa.org.au',
      portfolioId: 'dept-events',
      settlementMode: 'personal_reimbursement',
      status: 'draft',
      currency: 'AUD',
      totalAmountCents: 6500,
      totalGstCents: 591,
      paidAmountCents: 0,
      reconciledAmountCents: 0,
      lineItemCount: 1,
      attachmentCount: 0,
      description: 'Community fruit & tea stall purchase',
      incurredDate: '2026-12-10',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      constitutionalGate: {
        payeeVerified: false,
        expenditureAuthorised: false,
        paymentAuthorised: false,
        ecMinutesRef: null
      },
      version: 1
    },
    '_expensesUat_lineItems/exp_draft_1_li_01': {
      id: 'exp_draft_1_li_01',
      expenseId: 'exp_draft_1',
      lineIndex: 0,
      category: 'Catering & Hospitality',
      description: 'Fresh seasonal fruit & tea supplies',
      currency: 'AUD',
      amountCents: 6500,
      gstCents: 591,
      incurredDate: '2026-12-10',
      portfolioId: 'dept-events',
      version: 1
    },
    '_expensesUat_expenses/exp_returned_1': {
      id: 'exp_returned_1',
      claimNumber: 'EXP-FY2026-27-0012',
      claimantUid: 'uid-vol1',
      claimantEmail: 'vol1@mwa.org.au',
      portfolioId: 'dept-events',
      settlementMode: 'already_paid_acquittal',
      status: 'returned_for_correction',
      currency: 'AUD',
      totalAmountCents: 4200,
      totalGstCents: 0,
      paidAmountCents: 0,
      reconciledAmountCents: 0,
      lineItemCount: 1,
      attachmentCount: 0,
      description: 'Petty cash parking & market consumables',
      incurredDate: '2026-12-11',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      constitutionalGate: {
        payeeVerified: false,
        expenditureAuthorised: false,
        paymentAuthorised: false,
        ecMinutesRef: null
      },
      version: 2
    },
    '_expensesUat_lineItems/exp_returned_1_li_01': {
      id: 'exp_returned_1_li_01',
      expenseId: 'exp_returned_1',
      lineIndex: 0,
      category: 'Transport & Fuel',
      description: 'Council parking meter (no receipt printed)',
      currency: 'AUD',
      amountCents: 4200,
      gstCents: 0,
      incurredDate: '2026-12-11',
      portfolioId: 'dept-events',
      version: 2
    }
  });

  const tokens = {
    vol1Tok: {
      uid: 'uid-vol1',
      email: 'vol1@mwa.org.au',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    vol2Tok: {
      uid: 'uid-vol2',
      email: 'vol2@mwa.org.au',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  };
  const getAuth = () => ({
    async verifyIdToken(tok) {
      if (!tokens[tok]) throw new Error('invalid token');
      return tokens[tok];
    }
  });

  return { db, getAuth, r2Store: createMemoryR2Store() };
}

test('sanitizeWinAnsi normalizes punctuation and strips unsupported Unicode safely', () => {
  const out = sanitizeWinAnsi('Receipt — “lost” at café … 🎉');
  assert.equal(out, 'Receipt - "lost" at café ... ??');
});

test('renderCertificateOfExpensePdf produces valid A4 vector PDFs for all 3 settlement modes', async () => {
  for (const mode of [
    'personal_reimbursement',
    'direct_supplier_invoice',
    'already_paid_acquittal'
  ]) {
    const template = DEFAULT_DECLARATION_TEMPLATES_V1.variants[mode];
    const pdfBytes = await renderCertificateOfExpensePdf({
      claim: {
        id: `exp_${mode}`,
        claimNumber: 'EXP-FY2026-27-0099',
        claimantEmail: 'vol1@mwa.org.au',
        portfolioId: 'dept-events',
        settlementMode: mode,
        totalAmountCents: 12550,
        totalGstCents: 1141,
        description: `Vector test for ${mode} — “special” quotes`,
        incurredDate: '2026-12-15',
        financialYear: 'FY2026-27',
        retentionUntil: '2034-06-30'
      },
      lineItems: [
        {
          category: 'Catering & Hospitality',
          description: 'Fresh produce for community dinner',
          amountCents: 12550,
          gstCents: 1141
        }
      ],
      portfolioName: 'Events & Programs',
      template,
      declaration: {
        declarantName: 'Amina Hassan',
        declarantEmail: 'vol1@mwa.org.au',
        declarantUid: 'uid-vol1',
        vendorName: 'Flemington Markets Stall 14',
        paymentMethodNote: 'Cash',
        reasonCode: template.reasonOptions[0],
        explanation:
          'Purchased fresh produce directly from a cash-only market stall that does not issue printed receipts.'
      },
      environment: 'uat',
      generatedAt: new Date('2026-12-15T05:00:00.000Z')
    });

    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
    const loaded = await PDFDocument.load(pdfBytes);
    assert.equal(loaded.getPageCount(), 1);
    const { width, height } = loaded.getPage(0).getSize();
    assert.ok(Math.abs(width - 595.28) < 1 && Math.abs(height - 841.89) < 1);
    assert.match(loaded.getTitle() || '', /Certificate of Expense/);
  }
});

test('VS-5 API: auto-seeds v1 templates, generates & streams vector Certificate PDF, logs financeAudit, and supersedes on returned claims', async () => {
  const { db, getAuth, r2Store } = makeBaseFixtures();
  const storeFactory = () => r2Store;

  // 1. GET /declaration-templates auto-seeds v1 doc in _expensesUat_settings/declarationTemplates
  const tmplRes = createRes();
  await handle(
    createReq({
      method: 'GET',
      path: '/api/expenses/documents/declaration-templates',
      headers: { Authorization: 'Bearer vol1Tok' }
    }),
    tmplRes,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(tmplRes.statusCode, 200);
  assert.equal(tmplRes.body.templates.templateVersion, 'v1');
  assert.ok(db.store.has(`_expensesUat_settings/${DECLARATION_TEMPLATES_DOC_ID}`));

  // 2. Reject missing attestation (400)
  const badAttestRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/documents/no-receipt-certificate',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au'
      },
      body: {
        claimId: 'exp_draft_1',
        reasonCode: 'Lost or damaged receipt',
        explanation: 'Lost receipt on the way home from the community stall purchase.',
        vendorName: 'Flemington Fruit Stall',
        paymentMethodNote: 'Cash',
        declarantName: 'Amina Hassan',
        attested: false
      }
    }),
    badAttestRes,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(badAttestRes.statusCode, 400);
  assert.equal(badAttestRes.body.code, 'declaration-attestation-required');

  // 3. Reject cross-claimant generation (403)
  const crossRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/documents/no-receipt-certificate',
      headers: {
        Authorization: 'Bearer vol2Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au'
      },
      body: {
        claimId: 'exp_draft_1',
        reasonCode: 'Lost or damaged receipt',
        explanation: 'Attempting to generate certificate on another volunteer claim.',
        vendorName: 'Stall',
        paymentMethodNote: 'Cash',
        declarantName: 'Other User',
        attested: true
      }
    }),
    crossRes,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(crossRes.statusCode, 403);

  // 4. Generate valid Certificate of Expense PDF on draft claim
  const genRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/documents/no-receipt-certificate',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au'
      },
      body: {
        claimId: 'exp_draft_1',
        reasonCode: 'Supplier does not issue receipts (e.g. cash market / stall)',
        explanation: 'Purchased fruit and tea directly at cash-only market stall for MWA Majlis.',
        vendorName: 'Flemington Fresh Stall',
        paymentMethodNote: 'Personal cash',
        declarantName: 'Amina Hassan',
        attested: true,
        expectedClaimVersion: 1,
        idempotencyKey: 'cert-gen-1'
      }
    }),
    genRes,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(genRes.statusCode, 201);
  assert.equal(genRes.body.attachment.kind, 'no_receipt_certificate');
  assert.equal(genRes.body.attachment.mimeType, 'application/pdf');
  assert.equal(genRes.body.attachment.declaration.templateVersion, 'v1');
  assert.equal(genRes.body.attachment.declaration.declarantName, 'Amina Hassan');
  assert.equal(genRes.body.claimVersion, 2);
  assert.equal(genRes.body.attachmentCount, 1);

  const firstAttId = genRes.body.attachment.id;

  // 5. Stream back via GET /api/expenses/documents/:attachmentId & verify byte-identical SHA-256
  const streamRes = createRes();
  await handle(
    createReq({
      method: 'GET',
      path: `/api/expenses/documents/${firstAttId}`,
      headers: { Authorization: 'Bearer vol1Tok' }
    }),
    streamRes,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(streamRes.statusCode, 200);
  assert.equal(streamRes.headers['content-type'], 'application/pdf');
  assert.equal(
    createHash('sha256').update(streamRes.body).digest('hex'),
    genRes.body.attachment.sha256
  );

  // 6. Verify immutable financeAudit recorded templateVersion & declarant attestation
  const auditDocs = [...db.store.entries()]
    .filter(([k]) => k.startsWith('_expensesUat_financeAudit/'))
    .map(([, v]) => v);
  assert.ok(
    auditDocs.some(
      (a) =>
        a.action === 'attachment.certificate_generated' &&
        a.after?.templateVersion === 'v1' &&
        a.after?.declarantName === 'Amina Hassan'
    )
  );
  assert.ok(auditDocs.some((a) => a.action === 'claim.no_receipt_certificate_generated'));

  // 7. Regenerating on `returned_for_correction` supersedes prior certificate while retaining R2 bytes
  const ret1 = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/documents/no-receipt-certificate',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au'
      },
      body: {
        claimId: 'exp_returned_1',
        reasonCode: 'Parking, toll, or petty cash incidental without receipt',
        explanation: 'Council parking meter was out of paper during event setup.',
        vendorName: 'Liverpool City Council Meter',
        paymentMethodNote: 'MWA Petty Cash Float',
        declarantName: 'Amina Hassan',
        attested: true
      }
    }),
    ret1,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(ret1.statusCode, 201);
  const priorRetId = ret1.body.attachment.id;
  const priorRetR2Key = db.store.get(`_expensesUat_attachments/${priorRetId}`).r2Key;

  const ret2 = createRes();
  await handle(
    createReq({
      method: 'POST',
      path: '/api/expenses/documents/no-receipt-certificate',
      headers: {
        Authorization: 'Bearer vol1Tok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au'
      },
      body: {
        claimId: 'exp_returned_1',
        reasonCode: 'Parking, toll, or petty cash incidental without receipt',
        explanation:
          'Updated explanation: council parking meter malfunctioned during event setup at Kemps Creek.',
        vendorName: 'Liverpool City Council Meter',
        paymentMethodNote: 'MWA Petty Cash Float',
        declarantName: 'Amina Hassan',
        attested: true
      }
    }),
    ret2,
    { db, getAuth, origins: ORIGINS, storeFactory }
  );
  assert.equal(ret2.statusCode, 201);
  assert.equal(ret2.body.replacedCount, 1);
  assert.equal(ret2.body.attachmentCount, 1);
  assert.equal(db.store.get(`_expensesUat_attachments/${priorRetId}`).status, 'superseded');
  assert.ok(r2Store.objects.has(priorRetR2Key), 'R2 bytes must be retained on superseded cert');

  // Verify loadDeclarationTemplates returns persisted doc cleanly
  const loadedTemplates = await loadDeclarationTemplates(db, { autoSeed: false });
  assert.equal(loadedTemplates.variants.already_paid_acquittal.templateVersion, 'v1');
});
