'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const { saveClaim } = require('./expensesClaims');
const { reviewClaim, recordConstitutionalEvidence } = require('./expensesApprovals');
const { upsertOwnVolunteerPayee, verifyOrRejectPayee } = require('./expensesPayeeVault');
const {
  listPaymentsWorkspace,
  recordManualPayment,
  reversePayment
} = require('./expensesPayments');

const TEST_PAYEE_KEY = 'v1:' + 'd'.repeat(64);

test(
  'Firestore Emulator: concurrent payment initiations prevent double-payout and composite paymentAllocation indexes execute cleanly',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-payments-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);

    const vol = buildPrincipal({
      uid: `vol-${runId}`,
      email: `vol-${runId}@muhammadiwelfare.org.au`,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    });
    const president = buildPrincipal({
      uid: `pr-${runId}`,
      email: `president-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
    });
    const secretary = buildPrincipal({
      uid: `sec-${runId}`,
      email: `secretary-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['secretary'] }
    });
    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `treasurer-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });

    try {
      const payee = await upsertOwnVolunteerPayee(db, {
        actor: vol,
        accountHolder: 'Emulator Volunteer',
        bsb: '062-999',
        accountNumber: '98765432',
        rawSecret: TEST_PAYEE_KEY
      });
      await verifyOrRejectPayee(db, {
        actor: president,
        payeeId: payee.id,
        decision: 'verify'
      });

      const lineItems = [
        {
          category: 'Supplies & Consumables',
          description: 'Event supplies',
          amountCents: 11000,
          gstCents: 1000,
          incurredDate: '2026-12-18',
          portfolioId: `events-${runId}`
        }
      ];

      const draft = await saveClaim(db, {
        actor: vol,
        claimId: null,
        mode: 'draft',
        settlementMode: 'personal_reimbursement',
        portfolioId: `events-${runId}`,
        description: 'Emulator payout concurrency verification',
        incurredDate: '2026-12-18',
        lineItems
      });
      const claimId = draft.claim.id;

      await db.doc(`${expensesCollection('attachments')}/att_${claimId}`).set({
        id: `att_${claimId}`,
        expenseId: claimId,
        kind: 'receipt',
        status: 'active',
        r2BucketEnv: 'uat',
        r2Key: `uat/${claimId}/receipt.pdf`,
        originalFileName: 'receipt.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 9800,
        sha256: 'e'.repeat(64),
        uploadedByUid: vol.uid,
        uploadedByEmail: vol.email,
        financialYear: 'FY2026-27',
        retentionUntil: '2034-06-30',
        version: 1
      });

      await saveClaim(db, {
        actor: vol,
        claimId,
        mode: 'submit',
        settlementMode: 'personal_reimbursement',
        portfolioId: `events-${runId}`,
        description: 'Emulator payout concurrency verification',
        incurredDate: '2026-12-18',
        lineItems
      });

      await reviewClaim(db, {
        actor: president,
        claimId,
        decision: 'approved'
      });
      const promoted = await recordConstitutionalEvidence(db, {
        actor: secretary,
        claimId,
        coAuthoriseExpenditure: true,
        coAuthorisePayment: true
      });
      assert.equal(promoted.claim.status, 'payable');

      // Race two simultaneous full-balance payouts against the same payable claim.
      const raced = await Promise.allSettled([
        recordManualPayment(db, {
          actor: treasurer,
          mode: 'paid',
          paymentDate: '2026-12-18',
          paymentReference: `EMU-RACE-A-${runId}`,
          allocations: [{ claimId, amountCents: 11000, expectedVersion: promoted.claim.version }],
          idempotencyKey: `race-a-${runId}`
        }),
        recordManualPayment(db, {
          actor: treasurer,
          mode: 'paid',
          paymentDate: '2026-12-18',
          paymentReference: `EMU-RACE-B-${runId}`,
          allocations: [{ claimId, amountCents: 11000, expectedVersion: promoted.claim.version }],
          idempotencyKey: `race-b-${runId}`
        })
      ]);

      const winners = raced.filter((r) => r.status === 'fulfilled');
      const losers = raced.filter((r) => r.status === 'rejected');
      assert.equal(winners.length, 1, 'Exactly one concurrent payment must succeed');
      assert.equal(losers.length, 1, 'Concurrent duplicate payout must be rejected');
      assert.equal(losers[0].reason.status, 409);

      const winnerPayment = winners[0].value.payment;
      const claimAfterWin = await db.doc(`${expensesCollection('expenses')}/${claimId}`).get();
      assert.equal(claimAfterWin.data().status, 'paid');
      assert.equal(claimAfterWin.data().paidAmountCents, 11000);

      // Workspace read & non-destructive reversal against real Firestore Emulator.
      const ws = await listPaymentsWorkspace(db, treasurer, {
        portfolioId: `events-${runId}`
      });
      assert.equal(ws.payments.length, 1);

      const reversed = await reversePayment(db, {
        actor: treasurer,
        paymentId: winnerPayment.id,
        reversalReason: 'Emulator reversal verification',
        expectedVersion: 1
      });
      assert.equal(reversed.payment.status, 'reversed');
      assert.equal(reversed.claims[0].status, 'payable');
      assert.equal(reversed.claims[0].paidAmountCents, 0);
    } finally {
      await deleteApp(app);
    }
  }
);
