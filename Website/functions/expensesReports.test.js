'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { PDFDocument } = require('pdf-lib');
const { buildPrincipal } = require('./expensesRbac');
const { handle } = require('./expenses-api');
const {
  BUILTIN_OBA_PRESETS,
  neutralizeSpreadsheetText,
  deriveClaimReconciliationState,
  normalizeReportFilters,
  validatePresetColumns,
  buildFilteredReportRows,
  buildObaCsvBuffer,
  buildObaXlsxBuffer,
  buildOperationalReportPdf
} = require('./expensesReports');

function buildFixtureDataset() {
  const claims = [
    {
      id: 'exp_1',
      claimNumber: 'EXP-FY2026-27-0001',
      claimantUid: 'u1',
      claimantEmail: 'vol@mwa.test',
      claimantDisplayName: 'Amina Volunteer',
      portfolioId: 'mwayg',
      eventId: 'evt_youth',
      supplierId: 'sup_1',
      supplierName: 'Al-Noor Catering',
      invoiceNumber: 'INV-9001',
      payeeVaultId: 'sup_sup_1',
      settlementMode: 'direct_supplier_invoice',
      status: 'reconciled',
      totalAmountCents: 55000,
      totalGstCents: 5000,
      paidAmountCents: 55000,
      reconciledAmountCents: 55000,
      lineItemCount: 2,
      attachmentCount: 1,
      description: 'Youth dinner catering',
      incurredDate: '2026-08-15',
      financialYear: 'FY2026-27',
      approvedByEmail: 'treasurer@mwa.test',
      approvedAt: '2026-08-16T01:00:00.000Z',
      paidAt: '2026-08-17T01:00:00.000Z',
      constitutionalGate: { ecMinutesRef: 'EC-2026-08-14' }
    },
    {
      id: 'exp_2',
      claimNumber: 'EXP-FY2026-27-0002',
      claimantUid: 'u2',
      claimantEmail: 'lead@mwa.test',
      claimantDisplayName: 'Bilal Coordinator',
      portfolioId: 'education',
      eventId: null,
      supplierId: null,
      supplierName: '=SUM(1+1) Evil Vendor',
      invoiceNumber: 'RCP-42',
      payeeVaultId: 'vol_u2',
      settlementMode: 'personal_reimbursement',
      status: 'paid',
      totalAmountCents: 22000,
      totalGstCents: 2000,
      paidAmountCents: 22000,
      reconciledAmountCents: 0,
      lineItemCount: 1,
      attachmentCount: 1,
      description: '+HYPERLINK("http://bad","Books") for Saturday School',
      incurredDate: '2026-09-10',
      financialYear: 'FY2026-27',
      approvedByEmail: 'president@mwa.test',
      approvedAt: '2026-09-11T01:00:00.000Z',
      paidAt: '2026-09-12T01:00:00.000Z'
    },
    {
      id: 'exp_3',
      claimNumber: 'EXP-FY2026-27-0003',
      claimantUid: 'u1',
      claimantEmail: 'vol@mwa.test',
      claimantDisplayName: 'Amina Volunteer',
      portfolioId: 'mwayg',
      eventId: null,
      supplierId: null,
      supplierName: 'Draft Vendor',
      settlementMode: 'already_paid_acquittal',
      status: 'draft',
      totalAmountCents: 10000,
      totalGstCents: 909,
      paidAmountCents: 0,
      reconciledAmountCents: 0,
      lineItemCount: 1,
      description: 'Draft stationery acquittal',
      incurredDate: '2026-09-20',
      financialYear: 'FY2026-27'
    },
    {
      id: 'exp_4',
      claimNumber: 'EXP-FY2025-26-0099',
      claimantUid: 'u2',
      claimantEmail: 'lead@mwa.test',
      claimantDisplayName: 'Bilal Coordinator',
      portfolioId: 'mwayg',
      eventId: null,
      supplierId: 'sup_1',
      supplierName: 'Al-Noor Catering',
      settlementMode: 'direct_supplier_invoice',
      status: 'partially_paid',
      totalAmountCents: 40000,
      totalGstCents: 3636,
      paidAmountCents: 20000,
      reconciledAmountCents: 20000,
      lineItemCount: 1,
      description: 'Prior FY partial catering',
      incurredDate: '2026-06-10',
      financialYear: 'FY2025-26'
    }
  ];

  const lineItemsByClaimId = new Map([
    [
      'exp_1',
      [
        {
          id: 'li_1a',
          expenseId: 'exp_1',
          sortOrder: 0,
          category: 'Catering & Hospitality',
          description: 'Main dinner trays',
          amountCents: 44000,
          gstCents: 4000
        },
        {
          id: 'li_1b',
          expenseId: 'exp_1',
          sortOrder: 1,
          category: 'Supplies & Consumables',
          description: 'Plates and cups',
          amountCents: 11000,
          gstCents: 1000
        }
      ]
    ],
    [
      'exp_2',
      [
        {
          id: 'li_2a',
          expenseId: 'exp_2',
          sortOrder: 0,
          category: 'Youth & Education Materials',
          description: 'Textbooks',
          amountCents: 22000,
          gstCents: 2000
        }
      ]
    ],
    [
      'exp_3',
      [
        {
          id: 'li_3a',
          expenseId: 'exp_3',
          sortOrder: 0,
          category: 'Printing & Stationery',
          description: 'Draft paper',
          amountCents: 10000,
          gstCents: 909
        }
      ]
    ],
    [
      'exp_4',
      [
        {
          id: 'li_4a',
          expenseId: 'exp_4',
          sortOrder: 0,
          category: 'Catering & Hospitality',
          description: 'Prior FY catering',
          amountCents: 40000,
          gstCents: 3636
        }
      ]
    ]
  ]);

  const portfolioMap = new Map([
    ['mwayg', 'MWAYG Youth'],
    ['education', 'Saturday School']
  ]);
  const eventMap = new Map([['evt_youth', 'Youth Night 2026']]);
  const supplierMap = new Map([
    ['sup_1', { id: 'sup_1', name: 'Al-Noor Catering', abn: '51 824 753 556' }]
  ]);
  const payeeMap = new Map([
    [
      'sup_sup_1',
      { maskedBsb: '***-456', maskedAccount: '****7890', verificationStatus: 'verified' }
    ],
    [
      'vol_u2',
      {
        maskedBsb: '***-111',
        maskedAccount: '****2222',
        verificationStatus: 'pending_verification'
      }
    ]
  ]);

  return { claims, lineItemsByClaimId, portfolioMap, eventMap, supplierMap, payeeMap };
}

test('VS-17 deriveClaimReconciliationState & neutralizeSpreadsheetText', () => {
  assert.equal(
    deriveClaimReconciliationState({
      status: 'reconciled',
      totalAmountCents: 1000,
      reconciledAmountCents: 1000
    }),
    'reconciled'
  );
  assert.equal(
    deriveClaimReconciliationState({
      status: 'partially_paid',
      totalAmountCents: 1000,
      paidAmountCents: 500,
      reconciledAmountCents: 500
    }),
    'partially_reconciled'
  );
  assert.equal(
    deriveClaimReconciliationState({
      status: 'paid',
      totalAmountCents: 1000,
      paidAmountCents: 1000,
      reconciledAmountCents: 0
    }),
    'paid_unreconciled'
  );
  assert.equal(
    deriveClaimReconciliationState({
      status: 'approved',
      totalAmountCents: 1000,
      paidAmountCents: 0,
      reconciledAmountCents: 0
    }),
    'unreconciled'
  );

  assert.equal(neutralizeSpreadsheetText('=CMD()'), "'=CMD()");
  assert.equal(neutralizeSpreadsheetText('+1+2'), "'+1+2");
  assert.equal(neutralizeSpreadsheetText('-100'), "'-100");
  assert.equal(neutralizeSpreadsheetText('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(neutralizeSpreadsheetText('Al-Noor Catering'), 'Al-Noor Catering');
});

test('VS-17 multi-dimensional filtering, default draft exclusion, and Claim vs Line-Item granularity', () => {
  const ctx = buildFixtureDataset();

  // Default excludes draft/withdrawn
  const defaultRes = buildFilteredReportRows({ ...ctx, filters: {} });
  assert.equal(defaultRes.summary.claimCount, 3);
  assert.equal(defaultRes.summary.lineItemCount, 4);
  assert.equal(defaultRes.summary.totalAmountCents, 117000);
  assert.ok(!defaultRes.rows.some((r) => r.status === 'draft'));

  // Opt-in includes draft
  const withDraft = buildFilteredReportRows({
    ...ctx,
    filters: { includeDraftsWithdrawn: true }
  });
  assert.equal(withDraft.summary.claimCount, 4);

  // Explicit status=draft overrides default exclusion
  const onlyDraft = buildFilteredReportRows({ ...ctx, filters: { status: 'draft' } });
  assert.equal(onlyDraft.summary.claimCount, 1);
  assert.equal(onlyDraft.rows[0].claimNumber, 'EXP-FY2026-27-0003');

  // FY + Line-Item + Category filter computes exact line-item subtotal
  const lineCat = buildFilteredReportRows({
    ...ctx,
    filters: {
      financialYear: 'FY2026-27',
      category: 'Catering & Hospitality',
      granularity: 'line_items'
    }
  });
  assert.equal(lineCat.summary.claimCount, 1);
  assert.equal(lineCat.summary.lineItemCount, 1);
  assert.equal(lineCat.summary.totalAmountCents, 44000);
  assert.equal(lineCat.summary.totalGstCents, 4000);
  assert.equal(lineCat.summary.totalNetExGstCents, 40000);

  // Reconciliation filter: paid_unreconciled matches only exp_2
  const paidUnrec = buildFilteredReportRows({
    ...ctx,
    filters: { reconciliationState: 'paid_unreconciled' }
  });
  assert.equal(paidUnrec.summary.claimCount, 1);
  assert.equal(paidUnrec.rows[0].id, 'exp_2');

  // Non-event filter
  const nonEvent = buildFilteredReportRows({
    ...ctx,
    filters: { financialYear: 'FY2026-27', eventId: '__none__' }
  });
  assert.equal(nonEvent.summary.claimCount, 1);
  assert.equal(nonEvent.rows[0].id, 'exp_2');

  // Invalid date range rejected
  assert.throws(
    () => normalizeReportFilters({ dateFrom: '2026-10-01', dateTo: '2026-09-01' }),
    /dateFrom must be on or before dateTo/
  );
  // Incompatible column for claims granularity rejected
  assert.throws(
    () => validatePresetColumns([{ key: 'lineItemIndex', header: 'Line #' }], 'claims'),
    /only available for "line_items"/
  );
});

test('VS-17 CSV, XLSX (ExcelJS), and A4 Landscape Vector PDF (pdf-lib) generation & formula safety', async () => {
  const ctx = buildFixtureDataset();
  const report = buildFilteredReportRows({
    ...ctx,
    filters: { financialYear: 'FY2026-27', granularity: 'claims' }
  });
  const preset = BUILTIN_OBA_PRESETS[0];

  // 1. CSV verification
  const csvBuf = buildObaCsvBuffer({ rows: report.rows, columns: preset.columns });
  const csvText = csvBuf.toString('utf8');
  assert.ok(csvText.startsWith('\uFEFF'), 'CSV should include UTF-8 BOM for Excel');
  assert.match(csvText, /EXP-FY2026-27-0001/);
  assert.match(csvText, /'=SUM\(1\+1\) Evil Vendor/, 'Formula injection must be neutralised');
  assert.match(csvText, /'\+HYPERLINK/, 'Leading + formula must be neutralised');
  assert.match(csvText, /\*\*\*-456 \/ \*\*\*\*7890 \(Verified\)/, 'Masked bank only');

  // 2. XLSX verification
  const xlsxBuf = await buildObaXlsxBuffer({
    rows: report.rows,
    columns: preset.columns,
    summary: report.summary,
    presetName: preset.name,
    reportId: 'RPT-20261226-ABCD',
    environment: 'uat',
    generatedByEmail: 'treasurer@mwa.test',
    generatedAtText: '26 Dec 2026, 10:00 am (Australia/Sydney)',
    filterSummaryText: 'FY: FY2026-27 | Granularity: Claims'
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsxBuf);
  assert.equal(wb.worksheets.length, 2);
  const dataSheet = wb.getWorksheet('OBA Export');
  const summarySheet = wb.getWorksheet('Summary & Filters');
  assert.ok(dataSheet);
  assert.ok(summarySheet);
  // Header + 2 data rows + 1 totals row = 4 rows
  assert.equal(dataSheet.rowCount, 4);
  const totalCellCol = preset.columns.findIndex((c) => c.key === 'amountAud') + 1;
  assert.equal(dataSheet.getRow(4).getCell(totalCellCol).value, 770);

  // 3. Vector PDF verification (including multi-page continuation)
  const manyRows = Array.from({ length: 45 }, (_, idx) => ({
    ...report.rows[idx % report.rows.length],
    id: `row_${idx}`,
    claimNumber: `EXP-FY2026-27-${String(idx + 1).padStart(4, '0')}`
  }));
  const pdfBuf = await buildOperationalReportPdf({
    rows: manyRows,
    summary: report.summary,
    filters: report.filters,
    reportId: 'RPT-20261226-PDF1',
    environment: 'uat',
    generatedByEmail: 'treasurer@mwa.test',
    generatedByRoles: ['treasurer'],
    generatedAtText: '26 Dec 2026, 10:00 am (Australia/Sydney)',
    filterSummaryText: 'FY: FY2026-27 | Granularity: Claims'
  });
  assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  const loadedPdf = await PDFDocument.load(pdfBuf);
  assert.ok(
    loadedPdf.getPageCount() >= 2,
    '45 rows should paginate across multiple A4 Landscape pages'
  );
  const firstPageSize = loadedPdf.getPage(0).getSize();
  assert.ok(firstPageSize.width > firstPageSize.height, 'Report PDF must be A4 Landscape');
  assert.ok(Math.abs(firstPageSize.width - 841.89) < 1);
});

test('VS-17 HTTP RBAC guards block SoD-only Super Admin, Portfolio Manager, Volunteer from Reports and Auditor from saving OBA presets', async () => {
  function makeMockReqRes({ method, path, body = {}, token }) {
    const headers = {
      origin: 'https://muhammadiwelfare.org.au',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    };
    const req = {
      method,
      path,
      query: {},
      body,
      get(name) {
        return headers[String(name).toLowerCase()] || '';
      },
      is(type) {
        return String(type).includes('json');
      }
    };
    const state = { statusCode: 200, headers: {}, body: null };
    const res = {
      set(k, v) {
        state.headers[k] = v;
      },
      status(code) {
        state.statusCode = code;
        return this;
      },
      json(payload) {
        state.body = payload;
        return state;
      },
      send(payload) {
        state.body = payload;
        return state;
      },
      end() {
        return state;
      }
    };
    return { req, res, state };
  }

  const principals = {
    'tok-super': {
      uid: 'u-super',
      email: 'admin@muhammadiwelfare.org.au',
      isAdmin: true,
      access: null
    },
    'tok-auditor': {
      uid: 'u-aud',
      email: 'auditor@mwa.test',
      isAdmin: true,
      access: { status: 'active', roles: ['auditor'] }
    },
    'tok-pm': {
      uid: 'u-pm',
      email: 'pm@mwa.test',
      isAdmin: true,
      access: { status: 'active', roles: ['portfolio_manager'], portfolioIds: ['mwayg'] }
    },
    'tok-vol': {
      uid: 'u-vol',
      email: 'vol@mwa.test',
      isAdmin: false,
      access: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    }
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
        const data = store.get(docPath);
        return data
          ? { exists: true, data: () => ({ ...data }) }
          : { exists: false, data: () => undefined };
      }
    };
  }

  const mockDb = {
    doc(docPath) {
      return makeDocRef(docPath);
    },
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

  // SoD-only Super Admin -> 403 on GET /reports & POST /reports/export
  for (const [method, p] of [
    ['GET', '/api/expenses/reports'],
    ['POST', '/api/expenses/reports/export']
  ]) {
    const { req, res, state } = makeMockReqRes({
      method,
      path: p,
      body: { format: 'pdf' },
      token: 'tok-super'
    });
    await handle(req, res, { db: mockDb, getAuth, origins, env: { MWA_EXPENSES_ENV: 'uat' } });
    assert.equal(state.statusCode, 403, `SoD-only Super Admin must receive 403 on ${method} ${p}`);
  }

  // Portfolio Manager & Volunteer -> 403 on GET /reports
  for (const tok of ['tok-pm', 'tok-vol']) {
    const { req, res, state } = makeMockReqRes({
      method: 'GET',
      path: '/api/expenses/reports',
      token: tok
    });
    await handle(req, res, { db: mockDb, getAuth, origins, env: { MWA_EXPENSES_ENV: 'uat' } });
    assert.equal(state.statusCode, 403, `${tok} must receive 403 on GET /reports`);
  }

  // Auditor -> 403 on POST /reports/presets (read-only)
  const audSave = makeMockReqRes({
    method: 'POST',
    path: '/api/expenses/reports/presets',
    body: { name: 'Attempt', granularity: 'claims', columns: [{ key: 'claimNumber' }] },
    token: 'tok-auditor'
  });
  await handle(audSave.req, audSave.res, {
    db: mockDb,
    getAuth,
    origins,
    env: { MWA_EXPENSES_ENV: 'uat' }
  });
  assert.equal(audSave.state.statusCode, 403, 'Auditor must receive 403 when saving OBA presets');

  // Verify buildPrincipal roles sanity
  const tr = buildPrincipal({
    uid: 't1',
    email: 'treasurer@mwa.test',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['treasurer'] }
  });
  assert.ok(tr.capabilities.includes('reports.read_filtered'));
});
