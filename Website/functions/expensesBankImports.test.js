'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { OWNER_EMAIL } = require('./adminAccess');
const { handle } = require('./expenses-api');
const { buildPrincipal } = require('./expensesRbac');
const { getOverviewSummary } = require('./expensesClaims');
const {
  parseBankStatementPayload,
  upsertBankAccount,
  previewBankStatementImport,
  commitBankStatementImport,
  voidBankImport,
  listBankImportsWorkspace,
  listBankTransactions
} = require('./expensesBankImports');

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));
  let autoCounter = 0;
  let txQueue = Promise.resolve();

  function makeSnap(id, docPath, data) {
    return {
      id,
      ref: makeDocRef(docPath),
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
        return makeSnap(id, docPath, store.get(docPath));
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

  function makeQuery(colPath, filters = [], orders = [], max = null) {
    return {
      where(field, op, value) {
        return makeQuery(colPath, [...filters, { field, op, value }], orders, max);
      },
      orderBy(field, dir = 'asc') {
        return makeQuery(colPath, filters, [...orders, { field, dir }], max);
      },
      limit(n) {
        return makeQuery(colPath, filters, orders, n);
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
          if (f.op === 'in' && Array.isArray(f.value)) {
            rows = rows.filter((r) => f.value.includes(r.data[f.field]));
          }
        }
        if (orders.length > 0) {
          rows.sort((a, b) => {
            for (const ord of orders) {
              const av = a.data[ord.field];
              const bv = b.data[ord.field];
              if (typeof av === 'number' && typeof bv === 'number') {
                if (av !== bv) return ord.dir === 'desc' ? bv - av : av - bv;
              } else {
                const cmp = String(av ?? '').localeCompare(String(bv ?? ''));
                if (cmp !== 0) return ord.dir === 'desc' ? -cmp : cmp;
              }
            }
            return 0;
          });
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        const docs = rows.map((r) => makeSnap(r.id, r.path, r.data));
        return {
          docs,
          size: docs.length,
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
      return {
        ...makeQuery(colPath),
        doc(id) {
          const docId = id || `auto_${++autoCounter}`;
          return makeDocRef(`${colPath}/${docId}`);
        }
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, data) {
          ops.push(() => store.set(ref.path, { ...data }));
        },
        async commit() {
          for (const op of ops) op();
        }
      };
    },
    async runTransaction(fn) {
      // Serialize concurrent transactions just like Firestore's optimistic concurrency control.
      const run = async () => {
        const staged = new Map();
        const tx = {
          async get(refOrQuery) {
            if (typeof refOrQuery.path === 'string') {
              const val = staged.has(refOrQuery.path)
                ? staged.get(refOrQuery.path)
                : store.get(refOrQuery.path);
              return makeSnap(refOrQuery.id, refOrQuery.path, val);
            }
            return refOrQuery.get();
          },
          set(ref, data) {
            staged.set(ref.path, { ...data });
          },
          create(ref, data) {
            if (store.has(ref.path) || staged.has(ref.path)) {
              throw new Error(`Document already exists: ${ref.path}`);
            }
            staged.set(ref.path, { ...data });
          },
          update(ref, patch) {
            const cur = staged.has(ref.path) ? staged.get(ref.path) : store.get(ref.path) || {};
            staged.set(ref.path, { ...cur, ...patch });
          }
        };
        const result = await fn(tx);
        for (const [k, v] of staged.entries()) {
          store.set(k, v);
        }
        return result;
      };
      const next = txQueue.then(run, run);
      txQueue = next.catch(() => {});
      return next;
    }
  };
}

function b64(utf8Text) {
  return Buffer.from(utf8Text, 'utf8').toString('base64');
}

function makeActors() {
  return {
    treasurer: buildPrincipal({
      uid: 'tr-1',
      email: 'treasurer@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    }),
    president: buildPrincipal({
      uid: 'pr-1',
      email: 'president@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
    }),
    auditor: buildPrincipal({
      uid: 'aud-1',
      email: 'auditor@muhammadiwelfare.org.au',
      isAdmin: false,
      accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
    }),
    superOnly: buildPrincipal({
      uid: 'owner-1',
      email: OWNER_EMAIL,
      isAdmin: true,
      accessDoc: null
    }),
    volunteer: buildPrincipal({
      uid: 'vol-1',
      email: 'volunteer@muhammadiwelfare.org.au',
      isAdmin: false,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    })
  };
}

test('CBA NetBank 4-col headerless CSV preserves identical same-day rows while deduplicating overlapping re-uploads and intra-day exports', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();

  // CBA NetBank CSV is newest-first, headerless 4-col: Date, Signed Amount, Narrative, Running Balance.
  // Includes a Pending row + two legitimate identical -$50.00 COLES debits on 14/12/2026 + 1 incoming credit.
  const csv1 = [
    'Pending,-19.99,PENDING CARD AUTHORISATION,',
    '15/12/2026,+250.00,DIRECT CREDIT COMMUNITY DONATION,+5150.00',
    '14/12/2026,-50.00,COLES SUPERMARKETS AUSTRAL NSW,+4900.00',
    '14/12/2026,-50.00,COLES SUPERMARKETS AUSTRAL NSW,+4950.00'
  ].join('\r\n');

  const preview1 = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData-Dec15.csv',
    contentBase64: b64(csv1)
  });

  assert.equal(preview1.exactFileAlreadyImported, false);
  assert.equal(preview1.invalidRows.length, 0);
  assert.equal(preview1.skippedInfoRows.length, 1); // Pending row skipped cleanly
  assert.equal(preview1.summary.totalParsedCount, 3);
  assert.equal(preview1.summary.newCount, 3);
  assert.equal(preview1.summary.duplicateCount, 0);
  assert.equal(preview1.summary.newDebitCount, 2);
  assert.equal(preview1.summary.newDebitTotalCents, -10000);
  assert.equal(preview1.summary.newCreditCount, 1);
  assert.equal(preview1.summary.newCreditTotalCents, 25000);

  const commit1 = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData-Dec15.csv',
    contentBase64: b64(csv1),
    idempotencyKey: 'netbank-commit-1'
  });

  assert.equal(commit1.replayed, false);
  assert.equal(commit1.importRecord.rowCount, 3);
  assert.equal(commit1.importRecord.duplicateSkippedCount, 0);
  assert.match(commit1.importRecord.importNumber, /^BIMP-FY\d{4}-\d{2}-0001$/);

  // Idempotent replay returns exact same response without writing duplicate records
  const replay1 = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData-Dec15.csv',
    contentBase64: b64(csv1),
    idempotencyKey: 'netbank-commit-1'
  });
  assert.equal(replay1.replayed, true);
  assert.equal(replay1.importRecord.id, commit1.importRecord.id);

  // Exact same file with a new idempotency key is flagged in preview and rejected on commit (409)
  const exactDupPreview = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData-Dec15-copy.csv',
    contentBase64: b64(csv1)
  });
  assert.equal(exactDupPreview.exactFileAlreadyImported, true);
  assert.equal(exactDupPreview.summary.newCount, 0);
  assert.equal(exactDupPreview.summary.duplicateCount, 3);

  await assert.rejects(
    () =>
      commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'cba_netbank_csv',
        fileName: 'CSVData-Dec15-copy.csv',
        contentBase64: b64(csv1),
        idempotencyKey: 'netbank-commit-dup'
      }),
    (err) => err.status === 409 && err.code === 'duplicate-statement-file'
  );

  // Overlapping statement covering 14–18 Dec (row indices shifted + 1 new third -$50.00 COLES on 14/12 @ $4850
  // would be kept if genuinely new, while the two existing 14/12 rows + 15/12 credit are skipped!)
  const csvOverlap = [
    '18/12/2026,-143.50,Transfer to xx6789 CommBank app EXP-FY2026-27-0009,+5006.50',
    '15/12/2026,+250.00,DIRECT CREDIT COMMUNITY DONATION,+5150.00',
    '14/12/2026,-50.00,COLES SUPERMARKETS AUSTRAL NSW,+4900.00',
    '14/12/2026,-50.00,COLES SUPERMARKETS AUSTRAL NSW,+4950.00'
  ].join('\n');

  const previewOverlap = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData-Dec18.csv',
    contentBase64: b64(csvOverlap)
  });
  assert.equal(previewOverlap.summary.totalParsedCount, 4);
  assert.equal(previewOverlap.summary.duplicateCount, 3);
  assert.equal(previewOverlap.summary.newCount, 1);
  assert.equal(previewOverlap.summary.newDebitTotalCents, -14350);

  const commitOverlap = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData-Dec18.csv',
    contentBase64: b64(csvOverlap),
    idempotencyKey: 'netbank-commit-overlap'
  });
  assert.equal(commitOverlap.importRecord.rowCount, 1);
  assert.equal(commitOverlap.importRecord.duplicateSkippedCount, 3);

  const reg = await listBankTransactions(db, treasurer, { bankAccountId: 'cba-operating' });
  assert.equal(reg.items.length, 4);
  assert.deepEqual(
    reg.items.map((x) => [x.transactionDate, x.amountCents, x.runningBalanceCents]),
    [
      ['2026-12-18', -14350, 500650],
      ['2026-12-15', 25000, 515000],
      ['2026-12-14', -5000, 490000],
      ['2026-12-14', -5000, 495000]
    ]
  );

  // Overview KPI summary surfaces unmatched bank debits for Treasurer
  const overview = await getOverviewSummary(db, treasurer);
  assert.equal(overview.bankRegisterSummary.activeTransactionCount, 4);
  assert.equal(overview.bankRegisterSummary.unmatchedDebitCount, 3);
  assert.equal(overview.bankRegisterSummary.unmatchedDebitCents, -24350);
  assert.equal(overview.bankRegisterSummary.creditCount, 1);
});

test('CBA CommBiz XLSX parses preamble metadata, split Debit/Credit columns, cross-format deduplication, and rejects spreadsheet formulas', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();

  // First import 1 row via CBA NetBank CSV (with running balance)
  await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'netbank-seed.csv',
    contentBase64: b64('14/12/2026,-88.00,SYDNEY WATER CORP,+4200.00\n'),
    idempotencyKey: 'seed-netbank'
  });

  // Build an authentic CBA CommBiz XLSX with 3 preamble rows, split Debit/Credit columns, and no running balance on row 1
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('CommBiz Export');
  ws.addRow(['Commonwealth Bank of Australia — CommBiz Transaction History']);
  ws.addRow(['Organisation: Muhammadi Welfare Association', 'Exported: 18/12/2026']);
  ws.addRow([]);
  ws.addRow(['Process Date', 'Transaction Description', 'Reference', 'Debit', 'Credit', 'Balance']);
  // Duplicate of NetBank seed (no running balance here -> cross-format occurrence dedup!)
  ws.addRow(['14/12/2026', 'SYDNEY WATER CORP', '', 88.0, '', '']);
  // New CommBiz batch payout debit with Reference appended + DR/CR balance text
  ws.addRow([
    new Date(Date.UTC(2026, 11, 17)),
    'COMMBIZ EFT BATCH',
    'PAY-FY2026-27-0004',
    315.45,
    '',
    '3,884.55 CR'
  ]);
  // New credit deposit
  ws.addRow(['18 Dec 2026', 'HALL HIRE DEPOSIT', 'INV-204', '', '180.00', '4,064.55 CR']);

  const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

  const preview = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_commbiz',
    fileName: 'CommBiz-Dec2026.xlsx',
    contentBase64: xlsxBuf.toString('base64')
  });

  assert.equal(preview.fileKind, 'xlsx');
  assert.equal(preview.selectedWorksheet, 'CommBiz Export');
  assert.equal(preview.skippedInfoRows.length, 2); // 2 non-empty preamble rows skipped
  assert.equal(preview.summary.totalParsedCount, 3);
  assert.equal(preview.summary.duplicateCount, 1); // SYDNEY WATER cross-format deduped!
  assert.equal(preview.summary.newCount, 2);
  assert.equal(preview.summary.newDebitTotalCents, -31545);
  assert.equal(preview.summary.newCreditTotalCents, 18000);

  const committed = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_commbiz',
    fileName: 'CommBiz-Dec2026.xlsx',
    contentBase64: xlsxBuf.toString('base64'),
    idempotencyKey: 'commbiz-xlsx-1'
  });
  assert.equal(committed.importRecord.rowCount, 2);

  const debitsOnly = await listBankTransactions(db, treasurer, {
    bankAccountId: 'cba-operating',
    direction: 'debit'
  });
  assert.equal(debitsOnly.items.length, 2);
  assert.match(debitsOnly.items[0].narrative, /COMMBIZ EFT BATCH · PAY-FY2026-27-0004/);

  // Formula-bearing XLSX cell must fail closed with 400 formula-cell-prohibited
  const badWb = new ExcelJS.Workbook();
  const badWs = badWb.addWorksheet('Statements');
  badWs.addRow(['Date', 'Description', 'Amount']);
  badWs.addRow(['18/12/2026', 'FORMULA INJECTION', { formula: 'SUM(10,20)', result: 30 }]);
  const badBuf = Buffer.from(await badWb.xlsx.writeBuffer());

  await assert.rejects(
    () =>
      previewBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'cba_commbiz',
        fileName: 'Formula.xlsx',
        contentBase64: badBuf.toString('base64')
      }),
    (err) => err.status === 400 && err.code === 'formula-cell-prohibited'
  );

  // Legacy .xls magic bytes rejected with clear guidance
  const fakeOleXls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(
    () =>
      previewBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'cba_commbiz',
        fileName: 'Legacy.xls',
        contentBase64: fakeOleXls.toString('base64')
      }),
    (err) => err.status === 400 && err.code === 'unsupported-xls-format'
  );
});

test('Westpac, NAB, ANZ, St.George presets and saved per-account Custom Mapping work cleanly while blocking plaintext BSB/account digits', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();

  // Plaintext BSB or full account number in bank account label or maskedSuffix is blocked
  await assert.rejects(
    () =>
      upsertBankAccount(db, {
        actor: treasurer,
        label: 'MWA CBA 062-111 12345678',
        defaultPreset: 'cba_netbank_csv',
        idempotencyKey: 'bad-acct-1'
      }),
    (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden'
  );
  await assert.rejects(
    () =>
      upsertBankAccount(db, {
        actor: treasurer,
        label: 'MWA Building Fund',
        maskedSuffix: '12345678',
        defaultPreset: 'cba_netbank_csv',
        idempotencyKey: 'bad-acct-2'
      }),
    (err) => err.status === 400 && err.code === 'invalid-masked-suffix'
  );

  // Valid custom account with 4-digit suffix normalizes to ****4321
  const acctRes = await upsertBankAccount(db, {
    actor: treasurer,
    label: 'MWA Building Fund',
    institution: 'Westpac',
    maskedSuffix: '4321',
    defaultPreset: 'westpac',
    idempotencyKey: 'good-acct-1'
  });
  assert.equal(acctRes.account.id, 'mwa-building-fund');
  assert.equal(acctRes.account.maskedSuffix, '****4321');

  // Westpac CSV (includes a raw Bank Account column in CSV which must NEVER be stored)
  const westpacCsv = [
    'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories',
    '032000123456,16/12/2026,BUNNINGS GROUP LTD,124.90,,9875.10,MAINT'
  ].join('\n');
  const wpCommit = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'mwa-building-fund',
    preset: 'westpac',
    fileName: 'Westpac.csv',
    contentBase64: b64(westpacCsv),
    idempotencyKey: 'wp-1'
  });
  assert.equal(wpCommit.importRecord.rowCount, 1);
  // Ensure raw account number from Westpac CSV column 1 is nowhere in stored records
  for (const val of db.store.values()) {
    assert.doesNotMatch(JSON.stringify(val), /032000123456/);
  }

  // ANZ headerless 3-column CSV
  const anzPreview = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'anz',
    fileName: 'ANZ.csv',
    contentBase64: b64('16/12/2026,-42.15,OFFICEWORKS SYDNEY\n')
  });
  assert.equal(anzPreview.summary.newCount, 1);
  assert.equal(anzPreview.summary.newDebitTotalCents, -4215);

  // NAB headerless 7-column CSV
  const nabPreview = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'nab',
    fileName: 'NAB.csv',
    contentBase64: b64('16 Dec 26,-75.00,082123456,,EFTPOS,WOOLWORTHS AUSTRAL,2410.00\n')
  });
  assert.equal(nabPreview.summary.newCount, 1);
  assert.equal(nabPreview.rows[0].narrative, 'WOOLWORTHS AUSTRAL');

  // St.George CSV
  const stgPreview = await previewBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'stgeorge',
    fileName: 'StGeorge.csv',
    contentBase64: b64('Date,Description,Debit,Credit,Balance\n16/12/2026,AUSPOST,18.20,,510.80\n')
  });
  assert.equal(stgPreview.summary.newCount, 1);
  assert.equal(stgPreview.summary.newDebitTotalCents, -1820);

  // Custom Column Mapping with saveCustomMappingToAccount: true
  const customCsv = [
    'Export Header Line 1',
    'PostedOn,Memo,RefCode,Outflow,Inflow',
    '2026-12-17,ALDI AUSTRAL,REF-77,63.40,'
  ].join('\n');
  const customMapping = {
    hasHeaderRow: true,
    skipTopRows: 1,
    dateColumn: 'PostedOn',
    dateFormat: 'YYYY-MM-DD',
    amountMode: 'split',
    debitColumn: 'Outflow',
    creditColumn: 'Inflow',
    narrativeColumn: 'Memo',
    secondaryNarrativeColumn: 'RefCode',
    balanceColumn: ''
  };

  const customCommit = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'mwa-building-fund',
    preset: 'custom',
    customMapping,
    saveCustomMappingToAccount: true,
    fileName: 'CustomBank.csv',
    contentBase64: b64(customCsv),
    idempotencyKey: 'custom-commit-1'
  });
  assert.equal(customCommit.importRecord.rowCount, 1);

  // Subsequent preview on mwa-building-fund automatically reuses saved customMapping!
  const wsAfter = await listBankImportsWorkspace(db, treasurer);
  const savedAcct = wsAfter.accounts.find((a) => a.id === 'mwa-building-fund');
  assert.equal(savedAcct.defaultPreset, 'custom');
  assert.equal(savedAcct.customMapping.dateColumn, 'PostedOn');
});

test('Void Import non-destructively marks import voided, unblocks clean re-import, and blocks voiding (409) if any row is reconciled', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();
  const csv = '14/12/2026,-99.00,WRONG ACCOUNT UPLOAD,+1500.00\n';

  const committed = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'Mistake.csv',
    contentBase64: b64(csv),
    idempotencyKey: 'void-flow-1'
  });
  const importId = committed.importRecord.id;

  const voided = await voidBankImport(db, {
    actor: treasurer,
    importId,
    voidReason: 'Uploaded under wrong account during UAT check',
    expectedVersion: 1,
    idempotencyKey: 'void-op-1'
  });
  assert.equal(voided.importRecord.status, 'voided');
  assert.equal(voided.voidedTransactionCount, 1);

  // Active register now has 0 active rows on cba-operating, and re-uploading the exact file succeeds cleanly!
  const activeTx = await listBankTransactions(db, treasurer, { bankAccountId: 'cba-operating' });
  assert.equal(activeTx.items.length, 0);

  const reimported = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'Mistake.csv',
    contentBase64: b64(csv),
    idempotencyKey: 'void-flow-reimport'
  });
  assert.equal(reimported.importRecord.rowCount, 1);

  // Simulate one transaction reconciled in VS-12 -> voiding must fail 409 import-has-reconciled-transactions
  const newTxId = `${reimported.importRecord.id}_0000`;
  const txDocPath = `_expensesUat_bankTransactions/${newTxId}`;
  db.store.set(txDocPath, {
    ...db.store.get(txDocPath),
    reconciliationStatus: 'reconciled',
    allocatedAmountCents: 9900
  });

  await assert.rejects(
    () =>
      voidBankImport(db, {
        actor: treasurer,
        importId: reimported.importRecord.id,
        voidReason: 'Attempt after reconciliation',
        idempotencyKey: 'void-blocked-reconciled'
      }),
    (err) => err.status === 409 && err.code === 'import-has-reconciled-transactions'
  );
});

test('HTTP /api/expenses/bank-imports & /bank-transactions enforce Treasurer write RBAC, Office-Bearer/Auditor read-only, and Super-Admin SoD 403', async () => {
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'users/tr-1': {
      role: 'admin',
      email: 'treasurer@muhammadiwelfare.org.au',
      modules: ['expenses']
    },
    'users/aud-1': {
      role: 'admin',
      email: 'auditor@muhammadiwelfare.org.au',
      modules: ['expenses']
    },
    'users/owner-1': { role: 'admin', email: OWNER_EMAIL },
    '_expensesUat_access/treasurer@muhammadiwelfare.org.au': {
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      revision: 1
    },
    '_expensesUat_access/auditor@muhammadiwelfare.org.au': {
      email: 'auditor@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: false,
      roles: ['auditor'],
      revision: 1
    },
    '_expensesUat_access/volunteer@muhammadiwelfare.org.au': {
      email: 'volunteer@muhammadiwelfare.org.au',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      revision: 1
    }
  });

  const tokens = {
    treasurer: {
      uid: 'tr-1',
      email: 'treasurer@muhammadiwelfare.org.au',
      email_verified: true,
      admin: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    auditor: {
      uid: 'aud-1',
      email: 'auditor@muhammadiwelfare.org.au',
      email_verified: true,
      admin: false,
      firebase: { sign_in_provider: 'google.com' }
    },
    superOnly: {
      uid: 'owner-1',
      email: OWNER_EMAIL,
      email_verified: true,
      admin: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    volunteer: {
      uid: 'vol-1',
      email: 'volunteer@muhammadiwelfare.org.au',
      email_verified: true,
      admin: false,
      firebase: { sign_in_provider: 'google.com' }
    }
  };

  const getAuth = () => ({
    verifyIdToken: async (tok) => {
      if (!tokens[tok]) throw new Error('Invalid token');
      return tokens[tok];
    }
  });

  async function callApi(method, path, tokenKey, body = null) {
    const headers = {
      authorization: `Bearer ${tokenKey}`,
      origin: 'https://refreshed.muhammadiwelfare.org.au',
      ...(body ? { 'content-type': 'application/json' } : {})
    };
    const req = {
      method,
      path,
      query: {},
      body,
      get: (h) => headers[String(h).toLowerCase()] || '',
      is: (t) => t === 'application/json' && Boolean(body)
    };
    let statusCode = 200;
    let payload = null;
    const res = {
      set: () => {},
      status(code) {
        statusCode = code;
        return this;
      },
      json(obj) {
        payload = obj;
        return this;
      },
      end() {
        return this;
      }
    };
    await handle(req, res, { db, getAuth, origins: ORIGINS, env: {} });
    return { status: statusCode, body: payload };
  }

  const samplePayload = {
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'CSVData.csv',
    contentBase64: b64('14/12/2026,-64.00,CBA NETBANK TEST,+900.00\n'),
    idempotencyKey: 'http-bimp-1'
  };

  // Super Admin without Treasurer/Office-Bearer/Auditor role is hard SoD-blocked (403)
  const superPost = await callApi('POST', '/api/expenses/bank-imports', 'superOnly', samplePayload);
  assert.equal(superPost.status, 403);
  assert.equal(superPost.body.code, 'super-admin-sod-blocked');

  const superGet = await callApi('GET', '/api/expenses/bank-transactions', 'superOnly');
  assert.equal(superGet.status, 403);
  assert.equal(superGet.body.code, 'super-admin-sod-blocked');

  // Volunteer is blocked (403 missing-capability)
  const volGet = await callApi('GET', '/api/expenses/bank-imports', 'volunteer');
  assert.equal(volGet.status, 403);
  assert.equal(volGet.body.code, 'missing-capability');

  // Auditor cannot upload (403 missing-capability), but CAN read imports & register (200)
  const audPost = await callApi('POST', '/api/expenses/bank-imports', 'auditor', samplePayload);
  assert.equal(audPost.status, 403);
  assert.equal(audPost.body.code, 'missing-capability');

  // Treasurer commits cleanly (200)
  const trPost = await callApi('POST', '/api/expenses/bank-imports', 'treasurer', samplePayload);
  assert.equal(trPost.status, 200);
  assert.equal(trPost.body.importRecord.rowCount, 1);

  const audGet = await callApi('GET', '/api/expenses/bank-transactions', 'auditor');
  assert.equal(audGet.status, 200);
  assert.equal(audGet.body.canManage, false);
  assert.equal(audGet.body.items.length, 1);
});

function buildLargeNetbankCsv(rowCount = 500) {
  const lines = [];
  for (let i = 0; i < rowCount; i += 1) {
    const day = String((i % 28) + 1).padStart(2, '0');
    const cents = 1000 + i;
    const dollars = (cents / 100).toFixed(2);
    lines.push(`${day}/11/2026,-${dollars},LARGE IMPORT ROW ${i + 1},+50000.00`);
  }
  return lines.join('\n') + '\n';
}

test('#291.1: concurrent large (>450-row) imports serialize via account lock and store each transaction once', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();
  const csv = buildLargeNetbankCsv(500);
  const contentBase64 = b64(csv);

  const results = await Promise.allSettled([
    commitBankStatementImport(db, {
      actor: treasurer,
      bankAccountId: 'cba-operating',
      preset: 'cba_netbank_csv',
      fileName: 'large-500.csv',
      contentBase64,
      idempotencyKey: 'large-conc-1'
    }),
    commitBankStatementImport(db, {
      actor: treasurer,
      bankAccountId: 'cba-operating',
      preset: 'cba_netbank_csv',
      fileName: 'large-500.csv',
      contentBase64,
      idempotencyKey: 'large-conc-2'
    })
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'Exactly one concurrent large import should succeed');
  assert.equal(rejected.length, 1, 'The second concurrent large import must be rejected');
  assert.equal(rejected[0].reason.status, 409);
  assert.ok(
    ['bank-account-import-in-progress', 'duplicate-statement-file'].includes(
      rejected[0].reason.code
    )
  );

  const register = await listBankTransactions(db, treasurer, {
    bankAccountId: 'cba-operating',
    limit: 500
  });
  assert.equal(register.totalMatchedCount, 500);
  assert.equal(register.items.length, 500);
});

test('#291.2: failed large (>450-row) import rolls back cleanly, hides orphaned staged rows from register/KPIs, and allows full retry', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();
  const csv = buildLargeNetbankCsv(500);
  const contentBase64 = b64(csv);

  // Inject failure on the 2nd batch.commit() call (after first 400 rows write).
  const origBatch = db.batch.bind(db);
  let batchCommits = 0;
  db.batch = () => {
    const b = origBatch();
    const origCommit = b.commit.bind(b);
    b.commit = async () => {
      batchCommits += 1;
      if (batchCommits === 2) {
        throw new Error('Simulated Firestore write failure on batch 2');
      }
      return origCommit();
    };
    return b;
  };

  await assert.rejects(
    () =>
      commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'cba_netbank_csv',
        fileName: 'large-fail.csv',
        contentBase64,
        idempotencyKey: 'large-fail-1'
      }),
    /Simulated Firestore write failure/
  );

  // Restore batch so retry & verification proceed normally.
  db.batch = origBatch;

  // Auto-rollback must leave 0 active rows in register and KPIs.
  const wsAfterFail = await listBankImportsWorkspace(db, treasurer);
  assert.equal(wsAfterFail.kpis.activeTransactionCount, 0);
  assert.equal(wsAfterFail.kpis.unmatchedDebitCount, 0);
  const regAfterFail = await listBankTransactions(db, treasurer, { limit: 500 });
  assert.equal(regAfterFail.totalMatchedCount, 0);

  // Clean retry imports all 500 rows (not just the remaining 100).
  const retry = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'large-fail.csv',
    contentBase64,
    idempotencyKey: 'large-fail-retry-2'
  });
  assert.equal(retry.importRecord.status, 'completed');
  assert.equal(retry.importRecord.rowCount, 500);

  // Simulate a hard crash leaving an orphaned `staged` import with unmatched rows.
  await db.doc('_expensesUat_bankImports/bimp_orphaned').set({
    id: 'bimp_orphaned',
    importNumber: 'BIMP-FY2026-27-9999',
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    status: 'staged',
    originalFileName: 'orphan.csv',
    fileSha256: 'a'.repeat(64),
    rowCount: 1,
    importedByUid: treasurer.uid,
    importedByEmail: treasurer.email,
    importedDate: '2026-12-10',
    version: 1
  });
  await db.doc('_expensesUat_bankTransactions/bimp_orphaned_0000').set({
    id: 'bimp_orphaned_0000',
    bankImportId: 'bimp_orphaned',
    bankAccountId: 'cba-operating',
    transactionDate: '2026-12-10',
    statementSequence: 9999,
    fingerprint: 'b'.repeat(64),
    direction: 'debit',
    currency: 'AUD',
    amountCents: -9999,
    allocatedAmountCents: 0,
    runningBalanceCents: null,
    narrative: 'ORPHANED STAGED ROW',
    reconciliationStatus: 'unmatched',
    version: 1
  });

  // Orphaned staged row must NOT count in register, KPIs, or Overview summary.
  const wsWithOrphan = await listBankImportsWorkspace(db, treasurer);
  assert.equal(wsWithOrphan.kpis.activeTransactionCount, 500);
  const regWithOrphan = await listBankTransactions(db, treasurer, { limit: 500 });
  assert.equal(regWithOrphan.totalMatchedCount, 500);
  const overview = await getOverviewSummary(db, treasurer);
  assert.equal(overview.bankRegisterSummary.activeTransactionCount, 500);

  // Treasurer can cleanly Void / Clean Up the orphaned staged import.
  const cleaned = await voidBankImport(db, {
    actor: treasurer,
    importId: 'bimp_orphaned',
    voidReason: 'Cleaning up orphaned staged import after crash',
    expectedVersion: 1,
    idempotencyKey: 'void-orphan-1'
  });
  assert.equal(cleaned.importRecord.status, 'voided');
  assert.equal(cleaned.voidedTransactionCount, 1);
});

test('#291.3: voiding a large (>450-row) import enforces expectedVersion, idempotency, already-voided, and per-chunk reconciled checks', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();
  const csv = buildLargeNetbankCsv(500);

  const imported = await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'large-void.csv',
    contentBase64: b64(csv),
    idempotencyKey: 'large-void-imp-1'
  });
  const impId = imported.importRecord.id;
  assert.equal(imported.importRecord.version, 2);

  // 1. Wrong expectedVersion must fail 409 version-conflict (no rows reversed).
  await assert.rejects(
    () =>
      voidBankImport(db, {
        actor: treasurer,
        importId: impId,
        voidReason: 'Wrong version test',
        expectedVersion: 99,
        idempotencyKey: 'large-void-badver'
      }),
    (err) => err.status === 409 && err.code === 'version-conflict'
  );

  // 2. Simulate a row in chunk 2 becoming reconciled concurrently between pre-check and chunk 2 tx.
  const targetTxPath = `_expensesUat_bankTransactions/${impId}_0250`;
  const origRunTx = db.runTransaction.bind(db);
  let txCount = 0;
  db.runTransaction = async (fn) => {
    txCount += 1;
    // txCount 1 = initState, txCount 2 = chunk 1 (0..199), txCount 3 = chunk 2 (200..399)
    if (txCount === 3) {
      const existing = db.store.get(targetTxPath);
      db.store.set(targetTxPath, {
        ...existing,
        reconciliationStatus: 'reconciled',
        allocatedAmountCents: Math.abs(existing.amountCents)
      });
    }
    return origRunTx(fn);
  };

  await assert.rejects(
    () =>
      voidBankImport(db, {
        actor: treasurer,
        importId: impId,
        voidReason: 'Concurrent reconcile during large void',
        expectedVersion: 2,
        idempotencyKey: 'large-void-reconcile-race'
      }),
    (err) => err.status === 409 && err.code === 'import-has-reconciled-transactions'
  );
  db.runTransaction = origRunTx;

  // Earlier chunk row 0 must have been restored to unmatched and import must still be completed!
  assert.equal(
    db.store.get(`_expensesUat_bankTransactions/${impId}_0000`).reconciliationStatus,
    'unmatched'
  );
  assert.equal(db.store.get(`_expensesUat_bankImports/${impId}`).status, 'completed');

  // Clear simulated reconciliation and void cleanly.
  const recRow = db.store.get(targetTxPath);
  db.store.set(targetTxPath, {
    ...recRow,
    reconciliationStatus: 'unmatched',
    allocatedAmountCents: 0
  });

  const voided = await voidBankImport(db, {
    actor: treasurer,
    importId: impId,
    voidReason: 'Duplicate quarterly statement upload',
    expectedVersion: 2,
    idempotencyKey: 'large-void-ok-1'
  });
  assert.equal(voided.replayed, false);
  assert.equal(voided.importRecord.status, 'voided');
  assert.equal(voided.importRecord.version, 3);
  assert.equal(voided.voidedTransactionCount, 500);

  // 3. Idempotent replay returns replayed: true.
  const replayed = await voidBankImport(db, {
    actor: treasurer,
    importId: impId,
    voidReason: 'Duplicate quarterly statement upload',
    expectedVersion: 2,
    idempotencyKey: 'large-void-ok-1'
  });
  assert.equal(replayed.replayed, true);

  // 4. Second void with a new key fails 409 import-already-voided.
  await assert.rejects(
    () =>
      voidBankImport(db, {
        actor: treasurer,
        importId: impId,
        voidReason: 'Second void attempt',
        expectedVersion: 3,
        idempotencyKey: 'large-void-ok-2'
      }),
    (err) => err.status === 409 && err.code === 'import-already-voided'
  );
});

test('#291.4: custom mapping blocks full account numbers in narratives and masks incidental BSB+account patterns', async () => {
  const db = createMockDb();
  const { treasurer, auditor } = makeActors();

  // 1. Custom mapping pointing narrativeColumn to an "Account Number" header is rejected (400).
  const headerCsv = [
    'Date,Account Number,Description,Amount',
    '14/12/2026,062-000 12345678,BUNNINGS WAREHOUSE,-45.00'
  ].join('\n');

  await assert.rejects(
    () =>
      previewBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'custom',
        customMapping: {
          hasHeaderRow: true,
          dateColumn: 'Date',
          amountMode: 'signed',
          amountColumn: 'Amount',
          narrativeColumn: 'Account Number'
        },
        fileName: 'custom-acct-header.csv',
        contentBase64: b64(headerCsv)
      }),
    (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden'
  );

  // 2. Headerless custom mapping pointing narrativeColumn to raw account-number cells is rejected (400).
  const headerlessCsv = '14/12/2026,-45.00,062-000 12345678,+500.00\n';
  await assert.rejects(
    () =>
      commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'custom',
        customMapping: {
          hasHeaderRow: false,
          dateColumn: '1',
          amountMode: 'signed',
          amountColumn: '2',
          narrativeColumn: '3'
        },
        fileName: 'custom-headerless-acct.csv',
        contentBase64: b64(headerlessCsv),
        idempotencyKey: 'custom-acct-block-1'
      }),
    (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden'
  );

  // 3. Incidental BSB + account number inside a legitimate transfer narrative is masked before storage & read.
  const embeddedCsv = '14/12/2026,-120.00,EFT TO SUPPLIER 062-000 12345678 INV-99,+880.00\n';
  await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'embedded-bsb.csv',
    contentBase64: b64(embeddedCsv),
    idempotencyKey: 'embedded-bsb-1'
  });

  const audReg = await listBankTransactions(db, auditor, { bankAccountId: 'cba-operating' });
  assert.equal(audReg.items.length, 1);
  assert.doesNotMatch(audReg.items[0].narrative, /062-000/);
  assert.doesNotMatch(audReg.items[0].narrative, /12345678/);
  assert.match(audReg.items[0].narrative, /\*\*\*-\*\*\* \*\*\*\*5678/);
  assert.match(audReg.items[0].narrative, /INV-99/);

  // 4. Sensitive AU headers ("Payee Account", "A/C Number", "BSBNumber") are rejected (400).
  for (const sensitiveHeader of ['Payee Account', 'A/C Number', 'BSBNumber']) {
    const csv = `Date,${sensitiveHeader},Amount\n14/12/2026,BUNNINGS,-25.00\n`;
    await assert.rejects(
      () =>
        previewBankStatementImport(db, {
          actor: treasurer,
          bankAccountId: 'cba-operating',
          preset: 'custom',
          customMapping: {
            hasHeaderRow: true,
            dateColumn: 'Date',
            amountMode: 'signed',
            amountColumn: 'Amount',
            narrativeColumn: sensitiveHeader
          },
          fileName: 'sens-header.csv',
          contentBase64: b64(csv)
        }),
      (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden',
      `Header "${sensitiveHeader}" must be rejected`
    );
  }

  // 5. Space/hyphen-grouped account numbers & untagged 6-digit BSB pairs are blocked or masked.
  for (const rawAcct of ['062-000 1234 5678', '12-3456-78', '062000 12345678']) {
    const csv = `14/12/2026,-45.00,${rawAcct},+500.00\n`;
    await assert.rejects(
      () =>
        previewBankStatementImport(db, {
          actor: treasurer,
          bankAccountId: 'cba-operating',
          preset: 'custom',
          customMapping: {
            hasHeaderRow: false,
            dateColumn: '1',
            amountMode: 'signed',
            amountColumn: '2',
            narrativeColumn: '3'
          },
          fileName: 'grouped-acct.csv',
          contentBase64: b64(csv)
        }),
      (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden',
      `Standalone account "${rawAcct}" must be rejected`
    );
  }

  const groupedEmbeddedCsv = [
    '15/12/2026,-88.00,EFT BSB 062-000 Acc 1234 5678 INV-100,+792.00',
    '16/12/2026,-77.00,OSKO 062000 98765432 RENT,+715.00'
  ].join('\n');
  await commitBankStatementImport(db, {
    actor: treasurer,
    bankAccountId: 'cba-operating',
    preset: 'cba_netbank_csv',
    fileName: 'grouped-embedded.csv',
    contentBase64: b64(groupedEmbeddedCsv),
    idempotencyKey: 'grouped-embedded-1'
  });
  const audReg2 = await listBankTransactions(db, auditor, { bankAccountId: 'cba-operating' });
  const row100 = audReg2.items.find((r) => r.narrative.includes('INV-100'));
  const rowRent = audReg2.items.find((r) => r.narrative.includes('RENT'));
  assert.ok(row100, 'Expected INV-100 transaction');
  assert.doesNotMatch(row100.narrative, /1234\s*5678/);
  assert.match(row100.narrative, /\*\*\*-\*\*\* \*\*\*\*5678/);
  assert.ok(rowRent, 'Expected RENT transaction');
  assert.doesNotMatch(rowRent.narrative, /062000/);
  assert.doesNotMatch(rowRent.narrative, /98765432/);
  assert.match(rowRent.narrative, /\*\*\*-\*\*\* \*\*\*\*5432/);
});

test('#319 review: Path B completion aborts on superseded lock or voided staged import, and staged rows stay hidden even when includeVoided=true', async () => {
  const db = createMockDb();
  const { treasurer } = makeActors();
  const csv = buildLargeNetbankCsv(500);
  const contentBase64 = b64(csv);

  // Intercept the closing completion tx (3rd runTransaction: 1=stage, 2=renewLock, 3=complete)
  // to simulate another worker superseding the lock lease mid-import.
  const origRunTx = db.runTransaction.bind(db);
  let txCount = 0;
  db.runTransaction = async (fn) => {
    txCount += 1;
    if (txCount === 3) {
      const lockPath = '_expensesUat_settings/bankImportLock_cba-operating';
      const curLock = db.store.get(lockPath);
      db.store.set(lockPath, {
        ...curLock,
        lockToken: 'other_worker_token',
        expiresAtMs: Date.now() + 60_000
      });
    }
    return origRunTx(fn);
  };

  await assert.rejects(
    () =>
      commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'cba_netbank_csv',
        fileName: 'large-lock-lost.csv',
        contentBase64,
        idempotencyKey: 'large-lock-lost-1'
      }),
    (err) => err.status === 409 && err.code === 'bank-account-import-lock-lost'
  );
  db.runTransaction = origRunTx;

  // Auto-rollback must leave 0 active rows in register.
  const regActive = await listBankTransactions(db, treasurer, { bankAccountId: 'cba-operating' });
  assert.equal(regActive.totalMatchedCount, 0);

  // Voided-import rows MUST be reachable via direct reconciliationStatus: 'reversed' query.
  const regReversed = await listBankTransactions(db, treasurer, {
    bankAccountId: 'cba-operating',
    reconciliationStatus: 'reversed',
    limit: 500
  });
  assert.equal(regReversed.totalMatchedCount, 500);

  // Seed a lingering staged import and assert includeVoided: true STILL hides staged rows!
  await db.doc('_expensesUat_bankImports/bimp_staged_hidden').set({
    id: 'bimp_staged_hidden',
    bankAccountId: 'cba-operating',
    status: 'staged',
    version: 1
  });
  await db.doc('_expensesUat_bankTransactions/bimp_staged_hidden_0000').set({
    id: 'bimp_staged_hidden_0000',
    bankImportId: 'bimp_staged_hidden',
    bankAccountId: 'cba-operating',
    transactionDate: '2026-12-18',
    statementSequence: 99999,
    direction: 'debit',
    amountCents: -1234,
    narrative: 'STAGED SHOULD STAY HIDDEN',
    reconciliationStatus: 'unmatched',
    version: 1
  });
  const regIncludeVoided = await listBankTransactions(db, treasurer, {
    bankAccountId: 'cba-operating',
    includeVoided: true,
    limit: 500
  });
  assert.ok(
    !regIncludeVoided.items.some((r) => r.bankImportId === 'bimp_staged_hidden'),
    'includeVoided=true must never leak staged import rows'
  );
});

test('PR #319 review fixes: benign headers, dates, numeric refs, ALL-CAPS narratives & space-separated BSBs', async () => {
  // 1. Benign Card Type / Card Holder / Card Reference headers + DD-MM-YYYY dates + numeric
  //    secondaryNarrativeColumn references must NOT be rejected or masked as bank secrets.
  const benignCsv = [
    'Txn Date,Card Type,Card Reference,Description,Amount',
    '14-12-2026,Debit Mastercard,000123,WOOLWORTHS 1122 AUSTRAL CARD XX1234 VALUE DATE: 14/12/2026,-55.00',
    '15-12-2026,Visa Business,1049281,FY26 SATURDAY SCHOOL SUPPLIES,-120.00',
    '16-12-2026,Visa Business,998877,INV NO1234 HALL HIRE CATERING,-300.00',
    '17-12-2026,EFTPOS,223344,EFTPOS 201226 143522,-18.50',
    '18-12-2026,BPAY,556677,BPAY 123456 9876543210,-89.00',
    '19-12-2026,Invoice,889900,INV 202612-00145,-45.00'
  ].join('\n');

  const parsedBenign = await parseBankStatementPayload({
    fileName: 'benign-custom.csv',
    contentBase64: Buffer.from(benignCsv, 'utf8').toString('base64'),
    preset: 'custom',
    customMapping: {
      hasHeaderRow: true,
      dateColumn: 'Txn Date',
      amountMode: 'signed',
      amountColumn: 'Amount',
      narrativeColumn: 'Description',
      secondaryNarrativeColumn: 'Card Reference',
      dateFormat: 'auto'
    }
  });
  assert.equal(parsedBenign.parsedRows.length, 6);
  assert.equal(
    parsedBenign.parsedRows[0].narrative,
    'WOOLWORTHS 1122 AUSTRAL CARD XX1234 VALUE DATE: 14/12/2026 · 000123'
  );
  assert.equal(parsedBenign.parsedRows[1].narrative, 'FY26 SATURDAY SCHOOL SUPPLIES · 1049281');
  assert.equal(parsedBenign.parsedRows[2].narrative, 'INV NO1234 HALL HIRE CATERING · 998877');
  assert.equal(parsedBenign.parsedRows[3].narrative, 'EFTPOS 201226 143522 · 223344');
  assert.equal(parsedBenign.parsedRows[4].narrative, 'BPAY 123456 9876543210 · 556677');
  assert.equal(parsedBenign.parsedRows[5].narrative, 'INV 202612-00145 · 889900');
  // DD-MM-YYYY cell in sampleRawRows must remain an unmasked date, not "****2026".
  assert.equal(parsedBenign.sampleRawRows[1].cells[0], '14-12-2026');

  // 2. Explicit "Card Number" / "Card #" headers and explicit BSB+ACC in secondaryNarrativeColumn
  //    MUST still be hard-rejected with 400 plaintext-bank-secret-forbidden.
  await assert.rejects(
    () =>
      parseBankStatementPayload({
        fileName: 'bad-card-header.csv',
        contentBase64: Buffer.from('Date,Card #,Amount\n14/12/2026,test,-10.00', 'utf8').toString(
          'base64'
        ),
        preset: 'custom',
        customMapping: {
          hasHeaderRow: true,
          dateColumn: 'Date',
          amountMode: 'signed',
          amountColumn: 'Amount',
          narrativeColumn: 'Card #',
          dateFormat: 'DD/MM/YYYY'
        }
      }),
    (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden'
  );

  await assert.rejects(
    () =>
      parseBankStatementPayload({
        fileName: 'bad-secondary-bsb.csv',
        contentBase64: Buffer.from(
          'Date,Desc,Ref,Amount\n14/12/2026,Hall Hire,BSB 062-000 ACC 12345678,-10.00',
          'utf8'
        ).toString('base64'),
        preset: 'custom',
        customMapping: {
          hasHeaderRow: true,
          dateColumn: 'Date',
          amountMode: 'signed',
          amountColumn: 'Amount',
          narrativeColumn: 'Desc',
          secondaryNarrativeColumn: 'Ref',
          dateFormat: 'DD/MM/YYYY'
        }
      }),
    (err) => err.status === 400 && err.code === 'plaintext-bank-secret-forbidden'
  );

  // 3. Space-separated BSBs ("062 000 12345678"), untagged 6-digit BSBs, and genuine IBANs
  //    (both contiguous and 4-char blocks) MUST still be redacted.
  const secretCsv = [
    '14/12/2026,-50.00,"EFT 062 000 12345678 SUPPLIER",950.00',
    '15/12/2026,-60.00,"TRANSFER 062000 87654321 SUPPLIER",890.00',
    '16/12/2026,-70.00,"WIRE AU12 3456 7890 1234 5678 INTL",820.00',
    '17/12/2026,-80.00,"WIRE GB82WEST12345698765432 INTL",740.00'
  ].join('\n');
  const parsedSecret = await parseBankStatementPayload({
    fileName: 'secrets.csv',
    contentBase64: Buffer.from(secretCsv, 'utf8').toString('base64'),
    preset: 'cba_netbank_csv'
  });
  assert.equal(parsedSecret.parsedRows[0].narrative, 'EFT ***-*** ****5678 SUPPLIER');
  assert.equal(parsedSecret.parsedRows[1].narrative, 'TRANSFER ***-*** ****4321 SUPPLIER');
  assert.equal(parsedSecret.parsedRows[2].narrative, 'WIRE IBAN ****5678 INTL');
  assert.equal(parsedSecret.parsedRows[3].narrative, 'WIRE IBAN ****5432 INTL');
});
