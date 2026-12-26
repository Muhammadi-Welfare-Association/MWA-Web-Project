'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const {
  listPurchaseRequests,
  savePurchaseRequest,
  reviewPurchaseRequest,
  convertPurchaseRequestToClaim
} = require('./expensesPurchaseRequests');
const { listBudgets, saveBudget } = require('./expensesBudgets');
const { saveClaim, getOverviewSummary } = require('./expensesClaims');
const { listApprovalQueue } = require('./expensesApprovals');

test(
  'Firestore Emulator: VS-16 Purchase Requests lifecycle, 1:1 Draft Claim conversion, 3-level Budgets rollups, Approvals indicators & Overview summary',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-pr-budgets-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const env = { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' };
    const fy = 'FY2026-27';
    const portfolioId = `mwayg_${runId}`;
    const eventId = `evt_${runId}`;

    const volunteer = buildPrincipal({
      uid: `vol-${runId}`,
      email: `vol-${runId}@muhammadiwelfare.org.au`,
      isAdmin: false,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    });
    const pm = buildPrincipal({
      uid: `pm-${runId}`,
      email: `pm-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: {
        status: 'active',
        claimantEligible: true,
        roles: ['portfolio_manager'],
        portfolioIds: [portfolioId]
      }
    });
    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `tr-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });

    try {
      // 1. Treasurer creates Portfolio + Event budgets
      const portBudget = await saveBudget(db, {
        actor: treasurer,
        scope: 'portfolio',
        financialYear: fy,
        portfolioId,
        allocatedAmountCents: 100000,
        notes: 'Youth operational budget',
        idempotencyKey: `emu-bdg-port-${runId}`,
        env
      });
      const evtBudget = await saveBudget(db, {
        actor: treasurer,
        scope: 'event',
        financialYear: fy,
        portfolioId,
        eventId,
        eventTitle: `Youth Night ${runId}`,
        allocatedAmountCents: 50000,
        idempotencyKey: `emu-bdg-evt-${runId}`,
        env
      });
      assert.equal(portBudget.budget.status, 'active');
      assert.equal(evtBudget.budget.status, 'active');

      // 2. Volunteer submits PR for $450 (90% of event budget)
      const prSaved = await savePurchaseRequest(db, {
        actor: volunteer,
        mode: 'submit',
        portfolioId,
        eventId,
        estimatedAmountCents: 45000,
        description: `Youth catering ${runId}`,
        requestedDate: '2026-12-26',
        idempotencyKey: `emu-pr-sub-${runId}`,
        env
      });
      const prId = prSaved.purchaseRequest.id;

      // 3. PM endorses -> Treasurer approves
      await reviewPurchaseRequest(db, {
        actor: pm,
        purchaseRequestId: prId,
        decision: 'endorse',
        note: 'Endorsed',
        expectedVersion: 1,
        idempotencyKey: `emu-pr-end-${runId}`,
        env
      });
      await reviewPurchaseRequest(db, {
        actor: treasurer,
        purchaseRequestId: prId,
        decision: 'approve',
        note: 'Approved',
        expectedVersion: 2,
        idempotencyKey: `emu-pr-app-${runId}`,
        env
      });

      // 4. Verify live rollup shows $450 in Committed PRs (90% warning on Event budget)
      const beforeConvert = await listBudgets(db, treasurer, { financialYear: fy, env });
      const evtBefore = beforeConvert.items.find((b) => b.id === evtBudget.budget.id);
      assert.equal(evtBefore.rollup.committedPrCents, 45000);
      assert.equal(evtBefore.rollup.alertLevel, 'warning');

      // 5. Volunteer converts PR 1:1 into Draft Claim, updates actual to $550 (over event budget!) and submits
      const converted = await convertPurchaseRequestToClaim(db, {
        actor: volunteer,
        purchaseRequestId: prId,
        expectedVersion: 3,
        idempotencyKey: `emu-pr-conv-${runId}`,
        env
      });
      assert.equal(converted.purchaseRequest.status, 'converted');
      assert.equal(converted.claim.purchaseRequestId, prId);

      // Seed active receipt attachment so the converted draft passes the VS-5 submission evidence gate
      await db.doc(`${expensesCollection('attachments', env)}/att_${runId}`).set({
        id: `att_${runId}`,
        expenseId: converted.claim.id,
        kind: 'receipt',
        status: 'active',
        originalFileName: 'catering-receipt.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048
      });

      // Submit converted claim at $550 (exceeds PR $450 estimate & $500 event budget -> advisory only!)
      const submitted = await saveClaim(db, {
        actor: volunteer,
        claimId: converted.claim.id,
        mode: 'submit',
        settlementMode: 'already_paid_acquittal',
        portfolioId,
        eventId,
        description: `Youth catering actual ${runId}`,
        incurredDate: '2026-12-26',
        paymentMethodNote: 'Petty cash',
        expectedVersion: 1,
        lineItems: [
          {
            category: 'Catering & Hospitality',
            description: 'Actual catering invoice',
            amountCents: 55000,
            gstCents: 5000,
            incurredDate: '2026-12-26'
          }
        ],
        env
      });
      assert.equal(submitted.claim.status, 'submitted');
      assert.equal(submitted.claim.purchaseRequestEstimatedCents, 45000);

      // 6. Verify rollup did NOT double-count converted PR (committedPrCents = 0, committedClaimCents = 55000, over budget!)
      const afterSubmit = await listBudgets(db, treasurer, { financialYear: fy, env });
      const evtAfter = afterSubmit.items.find((b) => b.id === evtBudget.budget.id);
      assert.equal(evtAfter.rollup.committedPrCents, 0);
      assert.equal(evtAfter.rollup.committedClaimCents, 55000);
      assert.equal(evtAfter.rollup.totalUtilisedCents, 55000);
      assert.equal(evtAfter.rollup.alertLevel, 'over');

      // 7. Verify Pending Approvals includes budgetIndicators for this claim
      const queue = await listApprovalQueue(db, treasurer, { view: 'needs_review', env });
      const entry = queue.items.find((e) => e.claim.id === converted.claim.id);
      assert.ok(entry, 'Converted claim should appear in approval queue');
      assert.ok(entry.budgetIndicators.length >= 2);
      const evtIndicator = entry.budgetIndicators.find((i) => i.budgetId === evtBudget.budget.id);
      assert.equal(evtIndicator.alertLevel, 'over');

      // 8. Verify Overview includes budgetSummary
      const overview = await getOverviewSummary(db, treasurer, { env });
      assert.ok(overview.budgetSummary);
      assert.ok(overview.budgetSummary.overBudgetCount >= 1);

      // 9. Verify audit trail recorded PR & Budget events
      const auditSnap = await db
        .collection(expensesCollection('financeAudit', env))
        .where('entityId', '==', prId)
        .get();
      assert.ok(auditSnap.size >= 4, 'Expected create, endorse, approve, convert audit entries');

      const prList = await listPurchaseRequests(db, pm, { portfolioId, env });
      assert.equal(prList.length, 1);
      assert.equal(prList[0].status, 'converted');
    } finally {
      await deleteApp(app);
    }
  }
);
