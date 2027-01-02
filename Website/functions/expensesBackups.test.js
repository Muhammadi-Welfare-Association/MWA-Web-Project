'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const yauzl = require('yauzl');
const { handle } = require('./expenses-documents-api');
const {
  buildDeterministicZipBuffer,
  normalizeBackupScope,
  buildManifestCsvBuffer,
  buildClaimsIndexCsvBuffer
} = require('./expensesBackups');

function extractZipWithYauzl(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      const entries = new Map();
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr) return reject(streamErr);
          const chunks = [];
          readStream.on('data', (c) => chunks.push(c));
          readStream.on('error', reject);
          readStream.on('end', () => {
            entries.set(entry.fileName, {
              compressionMethod: entry.compressionMethod,
              data: Buffer.concat(chunks)
            });
            zipfile.readEntry();
          });
        });
      });
      zipfile.on('error', reject);
      zipfile.on('end', () => resolve(entries));
    });
  });
}

test('VS-18 buildDeterministicZipBuffer produces valid yauzl-extractable ZIP with STORE binary & DEFLATE CSV/TXT', async () => {
  const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'latin1');
  const csvData = Buffer.from(
    '\uFEFFClaim,Amount\r\n' + 'EXP-FY2026-27-0001,123.45\r\n'.repeat(20),
    'utf8'
  );
  const readmeData = Buffer.from('MWA Backup README\r\n'.repeat(10), 'utf8');

  const zipBuf = buildDeterministicZipBuffer(
    [
      { name: 'README.txt', data: readmeData, compress: true },
      { name: 'manifest.csv', data: csvData, compress: true },
      {
        name: 'evidence/FY2026-27/EXP-FY2026-27-0001/att1_receipt.pdf',
        data: fakePdf,
        compress: false
      }
    ],
    { timestamp: new Date('2026-12-26T00:00:00Z') }
  );

  // PKZIP local header magic
  assert.equal(zipBuf.subarray(0, 4).toString('hex'), '504b0304');

  const extracted = await extractZipWithYauzl(zipBuf);
  assert.equal(extracted.size, 3);
  assert.equal(
    extracted.get('evidence/FY2026-27/EXP-FY2026-27-0001/att1_receipt.pdf').compressionMethod,
    0,
    'Binary PDF must be stored untouched (STORE method 0)'
  );
  assert.deepEqual(
    extracted.get('evidence/FY2026-27/EXP-FY2026-27-0001/att1_receipt.pdf').data,
    fakePdf
  );
  assert.equal(extracted.get('manifest.csv').compressionMethod, 8, 'CSV should use DEFLATE');
  assert.deepEqual(extracted.get('manifest.csv').data, csvData);
  assert.deepEqual(extracted.get('README.txt').data, readmeData);

  // Unsafe & duplicate paths rejected
  assert.throws(
    () => buildDeterministicZipBuffer([{ name: '../escape.txt', data: Buffer.from('x') }]),
    /Unsafe ZIP entry path/
  );
  assert.throws(
    () =>
      buildDeterministicZipBuffer([
        { name: 'a.txt', data: Buffer.from('x') },
        { name: 'a.txt', data: Buffer.from('y') }
      ]),
    /Duplicate ZIP entry path/
  );
});

test('VS-18 normalizeBackupScope & CSV formula-injection neutralization (zero bank details)', () => {
  const fyScope = normalizeBackupScope({ scopeType: 'financial_year', financialYear: 'fy2026-27' });
  assert.equal(fyScope.scopeType, 'financial_year');
  assert.equal(fyScope.financialYear, 'FY2026-27');
  assert.equal(fyScope.includeSuperseded, true);
  assert.equal(fyScope.includeDraftsWithdrawn, false);

  const rangeScope = normalizeBackupScope({
    scopeType: 'date_range',
    dateFrom: '2026-07-01',
    dateTo: '2026-12-31',
    includeSuperseded: false,
    includeDraftsWithdrawn: true
  });
  assert.equal(rangeScope.scopeType, 'date_range');
  assert.equal(rangeScope.includeSuperseded, false);
  assert.equal(rangeScope.includeDraftsWithdrawn, true);

  assert.throws(
    () => normalizeBackupScope({ scopeType: 'financial_year', financialYear: 'FY2026-28' }),
    /inconsistent/
  );
  assert.throws(
    () =>
      normalizeBackupScope({
        scopeType: 'date_range',
        dateFrom: '2026-12-01',
        dateTo: '2026-07-01'
      }),
    /on or before/
  );

  const fakeHash = createHash('sha256').update('pdf').digest('hex');
  const manifest = buildManifestCsvBuffer([
    {
      claimNumber: 'EXP-FY2026-27-0001',
      financialYear: 'FY2026-27',
      incurredDate: '2026-08-15',
      portfolioName: 'MWAYG',
      supplierName: '=CMD() Vendor',
      claimStatus: 'reconciled',
      settlementModeLabel: 'Direct Supplier Invoice',
      claimTotalCents: 55000,
      claimGstCents: 5000,
      attachmentId: 'att_1',
      kind: 'receipt',
      attachmentStatus: 'active',
      zipPath: 'evidence/FY2026-27/EXP-FY2026-27-0001/att_1_receipt.pdf',
      originalFileName: '+evil.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      recordedSha256: fakeHash,
      actualSha256: fakeHash,
      integrityStatus: 'verified',
      retentionUntil: '2034-06-30',
      uploadedByEmail: 'vol@mwa.test',
      uploadedAt: '2026-08-15T01:00:00.000Z'
    }
  ]).toString('utf8');

  assert.ok(manifest.startsWith('\uFEFF'));
  assert.match(manifest, /'=CMD\(\) Vendor/);
  assert.match(manifest, /'\+evil\.pdf/);
  assert.doesNotMatch(manifest, /BSB|Account Number/i);

  const claimsCsv = buildClaimsIndexCsvBuffer([
    {
      claimNumber: 'EXP-FY2026-27-0001',
      financialYear: 'FY2026-27',
      incurredDate: '2026-08-15',
      portfolioName: 'MWAYG',
      supplierName: '@Supplier',
      supplierAbn: '51 824 753 556',
      invoiceNumber: 'INV-1',
      settlementModeLabel: 'Direct Supplier Invoice',
      status: 'reconciled',
      totalAmountCents: 55000,
      totalGstCents: 5000,
      paidAmountCents: 55000,
      reconciledAmountCents: 55000,
      archivedFileCount: 1,
      ecMinutesRef: 'EC-2026-08',
      retentionUntil: '2034-06-30'
    }
  ]).toString('utf8');
  assert.match(claimsCsv, /'@Supplier/);
  assert.match(claimsCsv, /500\.00,50\.00,550\.00/);
});

test('VS-18 HTTP RBAC: Treasurer & Super Admin can list/create backups; Auditor read-only (403 on create/download); PM & Volunteer blocked (403)', async () => {
  const principals = {
    'tok-super': { uid: 'u-super', email: 'admin@muhammadiwelfare.org.au' },
    'tok-aud': { uid: 'u-aud', email: 'auditor@mwa.test' },
    'tok-pm': { uid: 'u-pm', email: 'pm@mwa.test' },
    'tok-vol': { uid: 'u-vol', email: 'vol@mwa.test' }
  };

  const store = new Map([
    ['users/u-super', { uid: 'u-super', email: 'admin@muhammadiwelfare.org.au', role: 'admin' }],
    ['users/u-aud', { uid: 'u-aud', email: 'auditor@mwa.test', role: 'admin' }],
    ['users/u-pm', { uid: 'u-pm', email: 'pm@mwa.test', role: 'admin' }],
    ['adminAllowlist/auditor@mwa.test', { uid: 'u-aud', modules: ['expenses'] }],
    ['adminAllowlist/pm@mwa.test', { uid: 'u-pm', modules: ['expenses'] }],
    [
      '_expensesUat_access/auditor@mwa.test',
      { uid: 'u-aud', email: 'auditor@mwa.test', status: 'active', roles: ['auditor'] }
    ],
    [
      '_expensesUat_access/pm@mwa.test',
      {
        uid: 'u-pm',
        email: 'pm@mwa.test',
        status: 'active',
        roles: ['portfolio_manager'],
        portfolioIds: ['mwayg']
      }
    ],
    [
      '_expensesUat_access/vol@mwa.test',
      {
        uid: 'u-vol',
        email: 'vol@mwa.test',
        status: 'active',
        claimantEligible: true,
        roles: ['volunteer']
      }
    ]
  ]);

  function makeDocRef(docPath) {
    return {
      path: docPath,
      async get() {
        const d = store.get(docPath);
        return d
          ? { exists: true, data: () => ({ ...d }) }
          : { exists: false, data: () => undefined };
      }
    };
  }

  const mockDb = {
    doc: makeDocRef,
    collection(name) {
      return {
        doc(id) {
          return makeDocRef(`${name}/${id}`);
        },
        async get() {
          return { docs: [], forEach() {} };
        }
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data) {
          store.set(ref.path, { ...data });
        },
        create(ref, data) {
          store.set(ref.path, { ...data });
        },
        update(ref, patch) {
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...patch });
        }
      };
      return fn(tx);
    }
  };

  const getAuth = () => ({
    async verifyIdToken(tok) {
      const p = principals[tok];
      if (!p) throw new Error('bad token');
      return {
        uid: p.uid,
        email: p.email,
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      };
    }
  });
  const origins = new Set(['https://muhammadiwelfare.org.au']);

  function makeReqRes({ method, path, body = {}, token }) {
    const hdrs = {
      origin: 'https://muhammadiwelfare.org.au',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    };
    const req = {
      method,
      path,
      query: {},
      body,
      get(k) {
        return hdrs[String(k).toLowerCase()] || '';
      }
    };
    const out = { statusCode: 200, headers: {}, body: null };
    const res = {
      set(k, v) {
        out.headers[k] = v;
      },
      status(code) {
        out.statusCode = code;
        return this;
      },
      json(p) {
        out.body = p;
        return out;
      },
      send(p) {
        out.body = p;
        return out;
      },
      end() {
        return out;
      }
    };
    return { req, res, out };
  }

  const memStore = {
    objects: new Map(),
    async putObject({ key, body }) {
      this.objects.set(key, body);
    },
    async getObject({ key }) {
      if (!this.objects.has(key)) throw Object.assign(new Error('not found'), { status: 404 });
      return this.objects.get(key);
    },
    async deleteObject({ key }) {
      this.objects.delete(key);
    }
  };

  // Auditor can GET /api/expenses/backups (read-only history, canExport: false)
  const audList = makeReqRes({ method: 'GET', path: '/api/expenses/backups', token: 'tok-aud' });
  await handle(audList.req, audList.res, {
    db: mockDb,
    getAuth,
    origins,
    storeFactory: () => memStore,
    env: { MWA_EXPENSES_ENV: 'uat' }
  });
  assert.equal(audList.out.statusCode, 200);
  assert.equal(audList.out.body.canExport, false);

  // Auditor receives 403 on POST /api/expenses/backups and GET .../download
  for (const [method, p] of [
    ['POST', '/api/expenses/backups'],
    ['GET', '/api/expenses/backups/BKP-20261226-ABC123/download']
  ]) {
    const { req, res, out } = makeReqRes({
      method,
      path: p,
      body: { scopeType: 'all' },
      token: 'tok-aud'
    });
    await handle(req, res, {
      db: mockDb,
      getAuth,
      origins,
      storeFactory: () => memStore,
      env: { MWA_EXPENSES_ENV: 'uat' }
    });
    assert.equal(out.statusCode, 403, `Auditor must get 403 on ${method} ${p}`);
  }

  // Portfolio Manager & Volunteer receive 403 on GET /api/expenses/backups
  for (const tok of ['tok-pm', 'tok-vol']) {
    const { req, res, out } = makeReqRes({
      method: 'GET',
      path: '/api/expenses/backups',
      token: tok
    });
    await handle(req, res, {
      db: mockDb,
      getAuth,
      origins,
      storeFactory: () => memStore,
      env: { MWA_EXPENSES_ENV: 'uat' }
    });
    assert.equal(out.statusCode, 403, `${tok} must get 403 on GET /api/expenses/backups`);
  }

  // Super Admin can GET /api/expenses/backups (canExport: true)
  const supList = makeReqRes({ method: 'GET', path: '/api/expenses/backups', token: 'tok-super' });
  await handle(supList.req, supList.res, {
    db: mockDb,
    getAuth,
    origins,
    storeFactory: () => memStore,
    env: { MWA_EXPENSES_ENV: 'uat' }
  });
  assert.equal(supList.out.statusCode, 200);
  assert.equal(supList.out.body.canExport, true);
});
