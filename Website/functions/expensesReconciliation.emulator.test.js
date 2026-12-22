'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const { upsertBankAccount, commitBankStatementImport } = require('./expensesBankImports');
const {
  listReconciliationQueue,
  confirmBankReconciliation,
  allocateBankTransactionSplit,
  unlinkBankReconciliation,
  excludeBankTransaction,
  unexcludeBankTransaction
} = require('./expensesReconciliation');

test(
  'Firestore Emulator: VS-12 auto-matching queue, atomic confirm/unlink, composite index queries, financeAudit timestamps & exclusion flow',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-reconciliation-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const accountId = `cba-recon-${runId}`;

    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `treasurer-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });

    try {
      await upsertBankAccount(db, {
        actor: treasurer,
        accountId,
        label: `MWA Recon Emu ${runId}`,
        institution: 'CBA',
        defaultPreset: 'cba_netbank_csv',
        idempotencyKey: `recon-acct-${runId}`
      });

      const claimId = `exp-recon-${runId}`;
      const claimNumber = `EXP-FY2026-27-${runId.toUpperCase()}`;
      const paymentId = `pay-recon-${runId}`;
      const paymentNumber = `PAY-FY2026-27-${runId.toUpperCase()}`;
      const eftRef = `EFT-${runId.toUpperCase()}`;

      await db.doc(`${expensesCollection('expenses')}/${claimId}`).set({
        schemaVersion: 1,
        id: claimId,
        claimNumber,
        claimantUid: `vol-${runId}`,
        claimantEmail: `ali-${runId}@example.org`,
        claimantDisplayName: 'Ali Raza',
        portfolioId: 'facilities',
        settlementMode: 'personal_reimbursement',
        status: 'payment_initiated',
        currency: 'AUD',
        totalAmountCents: 12500,
        totalGstCents: 1136,
        paidAmountCents: 12500,
        reconciledAmountCents: 0,
        attachmentCount: 1,
        description: 'Emulator reconciliation test claim',
        incurredDate: '2026-12-15',
        financialYear: 'FY2026-27',
        retentionUntil: '2034-06-30',
        version: 2
      });

      await db.doc(`${expensesCollection('payments')}/${paymentId}`).set({
        schemaVersion: 1,
        id: paymentId,
        paymentNumber,
        payeeVaultId: `vol_${runId}`,
        payeeDisplayLabel: 'Ali Raza',
        settlementKind: 'eft_payout',
        status: 'initiated',
        currency: 'AUD',
        totalAmountCents: 12500,
        allocatedAmountCents: 12500,
        paymentDate: '2026-12-16',
        paymentReference: eftRef,
        initiatedByUid: treasurer.uid,
        initiatedByEmail: treasurer.email,
        claimCount: 1,
        claimIds: [claimId],
        claimNumbers: [claimNumber],
        financialYear: 'FY2026-27',
        retentionUntil: '2034-06-30',
        reversalReason: null,
        version: 1
      });

      await db.doc(`${expensesCollection('paymentAllocations')}/${paymentId}_al_01`).set({
        schemaVersion: 1,
        id: `${paymentId}_al_01`,
        paymentId,
        paymentNumber,
        paymentReference: eftRef,
        expenseId: claimId,
        claimNumber,
        payeeDisplayLabel: 'Ali Raza',
        status: 'active',
        currency: 'AUD',
        amountCents: 12500,
        reversalReason: null,
        version: 1
      });

      const csv = [
        `17/12/2026,-125.00,Transfer to Ali Raza ${eftRef},+1875.00`,
        '16/12/2026,-12.00,COMMBIZ ACCOUNT FEE,+2000.00'
      ].join('\n');

      await commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: accountId,
        preset: 'cba_netbank_csv',
        fileName: 'recon-emu.csv',
        contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
        idempotencyKey: `recon-imp-${runId}`
      });

      const queueBefore = await listReconciliationQueue(db, treasurer, {
        bankAccountId: accountId
      });
      assert.equal(queueBefore.counts.suggested, 1);
      assert.equal(queueBefore.counts.unmatched, 1);

      const suggestedTx = queueBefore.queues.suggested[0];
      assert.equal(suggestedTx.suggestions[0].targetType, 'payment');
      assert.equal(suggestedTx.suggestions[0].targetId, paymentId);
      assert.equal(suggestedTx.suggestions[0].confidence, 'high');

      // Confirm match atomically
      const confirmed = await confirmBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: suggestedTx.id,
        targetType: 'payment',
        targetId: paymentId,
        expectedBankTxVersion: 1,
        expectedTargetVersion: 1,
        idempotencyKey: `recon-confirm-${runId}`
      });
      assert.equal(confirmed.bankTransaction.reconciliationStatus, 'reconciled');

      // Verify composite index query on reconciliationAllocations (bankTransactionId + status)
      const activeAllocSnap = await db
        .collection(expensesCollection('reconciliationAllocations'))
        .where('bankTransactionId', '==', suggestedTx.id)
        .where('status', '==', 'active')
        .get();
      assert.equal(activeAllocSnap.size, 1);

      // Verify financeAudit server timestamp
      const auditSnap = await db
        .collection(expensesCollection('financeAudit'))
        .where('entityType', '==', 'bankTransactions')
        .where('entityId', '==', suggestedTx.id)
        .get();
      assert.ok(auditSnap.size >= 1);
      assert.ok(auditSnap.docs[0].data().timestamp instanceof Timestamp);

      // Exclude & restore fee row
      const feeTx = queueBefore.queues.unmatched[0];
      await excludeBankTransaction(db, {
        actor: treasurer,
        bankTransactionId: feeTx.id,
        category: 'bank_fee',
        reason: 'CommBiz monthly fee',
        expectedBankTxVersion: 1,
        idempotencyKey: `recon-excl-${runId}`
      });
      await unexcludeBankTransaction(db, {
        actor: treasurer,
        bankTransactionId: feeTx.id,
        reason: 'Restore emulator check',
        expectedBankTxVersion: 2,
        idempotencyKey: `recon-unexcl-${runId}`
      });

      // Unlink reconciliation and verify claim & payment restored
      await unlinkBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: suggestedTx.id,
        reason: 'Emulator unlink verification',
        expectedBankTxVersion: 2,
        idempotencyKey: `recon-unlink-${runId}`
      });

      const restoredClaim = (
        await db.doc(`${expensesCollection('expenses')}/${claimId}`).get()
      ).data();
      assert.equal(restoredClaim.status, 'payment_initiated');
      assert.equal(restoredClaim.reconciledAmountCents, 0);

      // VS-13 split allocation on feeTx ($12 = $10 partial on claim + $2 bank fee) + per-line reversal
      const splitRes = await allocateBankTransactionSplit(db, {
        actor: treasurer,
        bankTransactionId: feeTx.id,
        allocations: [{ expenseId: claimId, amountCents: 1000 }],
        adjustments: [{ category: 'bank_fee', amountCents: 200, reason: 'Emulator fee split' }],
        expectedBankTxVersion: 3,
        idempotencyKey: `recon-split-${runId}`
      });
      assert.equal(splitRes.bankTransaction.reconciliationStatus, 'reconciled');
      assert.equal(splitRes.bankTransaction.allocatedAmountCents, 1200);

      const partialUnlink = await unlinkBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: feeTx.id,
        adjustmentId: splitRes.adjustments[0].id,
        reason: 'Reverse emulator fee line only',
        expectedBankTxVersion: 4,
        idempotencyKey: `recon-rev-adj-${runId}`
      });
      assert.equal(partialUnlink.bankTransaction.reconciliationStatus, 'partially_matched');
      assert.equal(partialUnlink.bankTransaction.allocatedAmountCents, 1000);
    } finally {
      await deleteApp(app);
    }
  }
);
