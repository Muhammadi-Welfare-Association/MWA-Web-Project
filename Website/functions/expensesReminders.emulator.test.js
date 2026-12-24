'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const {
  saveReminderSettings,
  evaluateReconciliationHealth,
  runExpensesMonthlyReminder
} = require('./expensesReminders');

test(
  'Firestore Emulator: VS-14 reminder settings persistence, live 3-signal health evaluation & idempotent 1st-business-day outbox digests',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-reminders-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const env = { MWA_EXPENSES_ENV: 'uat' };

    const treasurerEmail = `treasurer-${runId}@muhammadiwelfare.org.au`;
    const pmEmail = `pm-${runId}@muhammadiwelfare.org.au`;
    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: treasurerEmail,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });

    try {
      // Seed access records, a prior-month unmatched bank debit, and an overdue submitted claim
      await Promise.all([
        db.doc(`${expensesCollection('access', env)}/${treasurerEmail}`).set({
          email: treasurerEmail,
          status: 'active',
          roles: ['treasurer'],
          portfolioIds: []
        }),
        db.doc(`${expensesCollection('access', env)}/${pmEmail}`).set({
          email: pmEmail,
          status: 'active',
          roles: ['portfolio_manager'],
          portfolioIds: [`port-${runId}`]
        }),
        db.doc(`${expensesCollection('bankTransactions', env)}/tx-${runId}`).set({
          id: `tx-${runId}`,
          direction: 'debit',
          reconciliationStatus: 'unmatched',
          amountCents: -19500,
          allocatedAmountCents: 0,
          transactionDate: '2026-11-12',
          narrative: `EFT EMULATOR ${runId}`
        }),
        db.doc(`${expensesCollection('expenses', env)}/exp-${runId}`).set({
          id: `exp-${runId}`,
          claimNumber: `EXP-EMU-${runId.toUpperCase()}`,
          status: 'submitted',
          portfolioId: `port-${runId}`,
          totalAmountCents: 14000,
          submittedAt: '2026-11-05T00:00:00Z'
        })
      ]);

      // Save reminder thresholds and confirm optimistic version conflict check
      const saved = await saveReminderSettings(db, {
        actor: treasurer,
        enabled: true,
        overdueApprovalDays: 5,
        paidUnreconciledGraceDays: 10,
        sendHealthyDigest: false,
        note: `Emulator test ${runId}`,
        env
      });
      assert.equal(saved.overdueApprovalDays, 5);
      assert.equal(saved.paidUnreconciledGraceDays, 10);

      await assert.rejects(
        () =>
          saveReminderSettings(db, {
            actor: treasurer,
            enabled: true,
            overdueApprovalDays: 7,
            paidUnreconciledGraceDays: 14,
            sendHealthyDigest: false,
            expectedVersion: saved.version - 1,
            env
          }),
        (err) => err.status === 409 && err.code === 'version-conflict'
      );

      // Evaluate live health on Tue Dec 1, 2026 09:00 AEDT (2026-11-30T22:00:00Z)
      const firstBizDec = new Date('2026-11-30T22:00:00Z');
      const health = await evaluateReconciliationHealth(db, {
        principal: treasurer,
        now: firstBizDec,
        env
      });
      assert.equal(health.visible, true);
      assert.equal(health.status, 'attention_required');
      assert.ok(health.priorMonthUnmatchedDebits.count >= 1);
      assert.ok(health.overdueApprovals.count >= 1);

      // Execute scheduled monthly reminder worker on 1st business day -> enqueues outbox digests
      const firstRun = await runExpensesMonthlyReminder(db, { now: firstBizDec, env });
      assert.equal(firstRun.skipped, false);
      assert.equal(firstRun.reason, 'enqueued');
      assert.ok(firstRun.enqueuedCount >= 2);
      assert.ok(
        Array.isArray(firstRun.outboxIds) && firstRun.outboxIds.length === firstRun.enqueuedCount
      );

      // Verify outbox docs exist in Firestore
      const firstOutboxSnap = await db
        .doc(`${expensesCollection('outbox', env)}/${firstRun.outboxIds[0]}`)
        .get();
      assert.equal(firstOutboxSnap.exists, true);
      assert.equal(firstOutboxSnap.data().entityType, 'monthly_reminder');
      assert.equal(firstOutboxSnap.data().entityId, '2026-11');

      // Re-run for same period -> idempotently skipped
      const secondRun = await runExpensesMonthlyReminder(db, { now: firstBizDec, env });
      assert.equal(secondRun.skipped, true);
      assert.equal(secondRun.reason, 'already_evaluated');
      assert.equal(secondRun.enqueuedCount, 0);
    } finally {
      await deleteApp(app);
    }
  }
);
