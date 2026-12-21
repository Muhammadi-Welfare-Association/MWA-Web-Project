'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const {
  upsertBankAccount,
  commitBankStatementImport,
  voidBankImport,
  listBankImportsWorkspace,
  listBankTransactions
} = require('./expensesBankImports');

test(
  'Firestore Emulator: bankImports + bankTransactions atomic commit, composite index queries, overlapping dedup, financeAudit, and void/re-import execute cleanly',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-bank-imports-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const accountId = `cba-emu-${runId}`;

    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `treasurer-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });
    const auditor = buildPrincipal({
      uid: `aud-${runId}`,
      email: `auditor-${runId}@muhammadiwelfare.org.au`,
      isAdmin: false,
      accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
    });

    try {
      await upsertBankAccount(db, {
        actor: treasurer,
        accountId,
        label: `MWA Emulator Account run${runId}`,
        institution: 'CBA',
        maskedSuffix: '7890',
        defaultPreset: 'cba_netbank_csv',
        idempotencyKey: `acct-${runId}`
      });

      const csv1 = [
        '15/12/2026,-40.00,COLES AUSTRAL,+1960.00',
        '15/12/2026,-40.00,COLES AUSTRAL,+2000.00',
        '14/12/2026,+500.00,DONATION DEPOSIT,+2040.00'
      ].join('\n');

      const first = await commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: accountId,
        preset: 'cba_netbank_csv',
        fileName: 'CSVData-1.csv',
        contentBase64: Buffer.from(csv1, 'utf8').toString('base64'),
        idempotencyKey: `imp1-${runId}`
      });
      assert.equal(first.importRecord.rowCount, 3);

      // Overlapping statement: 2 existing 15/12 identical rows deduped, 1 new 16/12 debit added
      const csv2 = [
        '16/12/2026,-125.00,MWA EFT PAYOUT,+1835.00',
        '15/12/2026,-40.00,COLES AUSTRAL,+1960.00',
        '15/12/2026,-40.00,COLES AUSTRAL,+2000.00'
      ].join('\n');

      const second = await commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: accountId,
        preset: 'cba_netbank_csv',
        fileName: 'CSVData-2.csv',
        contentBase64: Buffer.from(csv2, 'utf8').toString('base64'),
        idempotencyKey: `imp2-${runId}`
      });
      assert.equal(second.importRecord.rowCount, 1);
      assert.equal(second.importRecord.duplicateSkippedCount, 2);

      // Verify composite index query (bankAccountId ASC, transactionDate DESC, statementSequence DESC)
      const audRegister = await listBankTransactions(db, auditor, {
        bankAccountId: accountId
      });
      assert.equal(audRegister.canManage, false);
      assert.equal(audRegister.items.length, 4);
      assert.deepEqual(
        audRegister.items.map((x) => [x.transactionDate, x.amountCents]),
        [
          ['2026-12-16', -12500],
          ['2026-12-15', -4000],
          ['2026-12-15', -4000],
          ['2026-12-14', 50000]
        ]
      );

      // Verify composite index query (reconciliationStatus ASC, transactionDate DESC)
      const unmatchedAcrossAll = await listBankTransactions(db, auditor, {
        reconciliationStatus: 'unmatched'
      });
      assert.ok(unmatchedAcrossAll.items.some((x) => x.bankAccountId === accountId));

      // Verify server timestamps & financeAudit entries
      const auditSnap = await db
        .collection(expensesCollection('financeAudit'))
        .where('entityType', '==', 'bankImports')
        .where('entityId', '==', first.importRecord.id)
        .get();
      assert.equal(auditSnap.size, 1);
      assert.ok(auditSnap.docs[0].data().timestamp instanceof Timestamp);

      // Void second import and confirm register returns to 3 active rows
      const voidRes = await voidBankImport(db, {
        actor: treasurer,
        importId: second.importRecord.id,
        voidReason: 'Emulator void verification',
        expectedVersion: 1,
        idempotencyKey: `void2-${runId}`
      });
      assert.equal(voidRes.voidedTransactionCount, 1);

      const wsAfter = await listBankImportsWorkspace(db, treasurer, {
        bankAccountId: accountId
      });
      assert.equal(wsAfter.kpis.activeTransactionCount, 3);
      assert.equal(wsAfter.kpis.completedImportCount, 1);
      assert.equal(wsAfter.kpis.voidedImportCount, 1);
    } finally {
      await deleteApp(app);
    }
  }
);
