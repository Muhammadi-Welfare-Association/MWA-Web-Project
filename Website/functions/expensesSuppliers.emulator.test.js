'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const {
  listSuppliers,
  saveSupplier,
  updateSupplierStatus,
  findDuplicateSupplierInvoices
} = require('./expensesSuppliers');
const { verifyOrRejectPayee } = require('./expensesPayeeVault');
const { saveClaim } = require('./expensesClaims');
const { listApprovalQueue } = require('./expensesApprovals');

test(
  'Firestore Emulator: VS-15 suppliers CRUD, ATO ABN checksum & uniqueness, encrypted payee dual-control, and composite-indexed duplicate invoice detection',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-suppliers-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const env = { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' };

    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `treasurer-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });
    const president = buildPrincipal({
      uid: `pr-${runId}`,
      email: `president-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
    });
    const volunteer = buildPrincipal({
      uid: `vol-${runId}`,
      email: `volunteer-${runId}@muhammadiwelfare.org.au`,
      isAdmin: false,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    });

    try {
      // 1. Create supplier with valid ATO ABN + encrypted bank details
      const created = await saveSupplier(db, {
        actor: treasurer,
        name: `Emulator Catering ${runId}`,
        abn: '51 824 753 556',
        defaultCategory: 'Catering & Hospitality',
        contactEmail: `billing-${runId}@catering.test`,
        bankDetails: {
          accountHolder: `Emulator Catering ${runId}`,
          bsb: '062-000',
          accountNumber: '11223344'
        },
        idempotencyKey: `emu-sup-${runId}`,
        env
      });

      const sup = created.supplier;
      assert.equal(sup.abn, '51824753556');
      assert.ok(sup.payeeVaultId);
      assert.equal(sup.payeeSummary.verificationStatus, 'pending_verification');

      // 2. Independent Office Bearer verifies supplier payee vault record
      const verified = await verifyOrRejectPayee(db, {
        actor: president,
        payeeId: sup.payeeVaultId,
        decision: 'verify',
        note: 'Verified in emulator',
        expectedVersion: 1,
        env
      });
      assert.equal(verified.verificationStatus, 'verified');

      // 3. Submit two claims referencing the same (supplierId, invoiceNumber) using composite index
      const invNo = `INV-EMU-${runId.toUpperCase()}`;
      const d1 = await saveClaim(db, {
        actor: volunteer,
        mode: 'draft',
        settlementMode: 'direct_supplier_invoice',
        portfolioId: `port-${runId}`,
        description: `First invoice ${runId}`,
        incurredDate: '2026-12-10',
        supplierId: sup.id,
        invoiceNumber: invNo,
        lineItems: [
          { category: 'Catering & Hospitality', description: 'Dinner', amountCents: 25000 }
        ],
        env
      });
      assert.equal(d1.claim.constitutionalGate.payeeVerified, true);

      await db.doc(`${expensesCollection('attachments', env)}/att1-${runId}`).set({
        id: `att1-${runId}`,
        expenseId: d1.claim.id,
        kind: 'tax_invoice',
        status: 'active',
        sizeBytes: 2048
      });
      const s1 = await saveClaim(db, {
        actor: volunteer,
        claimId: d1.claim.id,
        mode: 'submit',
        settlementMode: 'direct_supplier_invoice',
        portfolioId: `port-${runId}`,
        description: `First invoice ${runId}`,
        incurredDate: '2026-12-10',
        supplierId: sup.id,
        invoiceNumber: invNo,
        lineItems: [
          { category: 'Catering & Hospitality', description: 'Dinner', amountCents: 25000 }
        ],
        expectedVersion: d1.claim.version,
        env
      });
      assert.equal(s1.claim.status, 'submitted');

      const d2 = await saveClaim(db, {
        actor: volunteer,
        mode: 'draft',
        settlementMode: 'direct_supplier_invoice',
        portfolioId: `port-${runId}`,
        description: `Duplicate invoice ${runId}`,
        incurredDate: '2026-12-11',
        supplierId: sup.id,
        invoiceNumber: `  ${invNo.toLowerCase()} `,
        lineItems: [
          { category: 'Catering & Hospitality', description: 'Extra', amountCents: 12000 }
        ],
        env
      });
      await db.doc(`${expensesCollection('attachments', env)}/att2-${runId}`).set({
        id: `att2-${runId}`,
        expenseId: d2.claim.id,
        kind: 'tax_invoice',
        status: 'active',
        sizeBytes: 2048
      });

      // Live composite-index duplicate query finds claim 1
      const dupMatches = await findDuplicateSupplierInvoices(db, {
        supplierId: sup.id,
        invoiceNumber: invNo.toLowerCase(),
        excludeClaimId: d2.claim.id,
        includeReviewerDetails: true,
        env
      });
      assert.equal(dupMatches.length, 1);
      assert.equal(dupMatches[0].claimId, s1.claim.id);

      // Submitting claim 2 without acknowledgement fails with 409; with acknowledgement succeeds
      await assert.rejects(
        () =>
          saveClaim(db, {
            actor: volunteer,
            claimId: d2.claim.id,
            mode: 'submit',
            settlementMode: 'direct_supplier_invoice',
            portfolioId: `port-${runId}`,
            description: `Duplicate invoice ${runId}`,
            incurredDate: '2026-12-11',
            supplierId: sup.id,
            invoiceNumber: invNo.toLowerCase(),
            lineItems: [
              { category: 'Catering & Hospitality', description: 'Extra', amountCents: 12000 }
            ],
            expectedVersion: d2.claim.version,
            duplicateInvoiceAcknowledged: false,
            env
          }),
        (err) => err.status === 409 && err.code === 'duplicate-invoice-acknowledgement-required'
      );

      const s2 = await saveClaim(db, {
        actor: volunteer,
        claimId: d2.claim.id,
        mode: 'submit',
        settlementMode: 'direct_supplier_invoice',
        portfolioId: `port-${runId}`,
        description: `Duplicate invoice ${runId}`,
        incurredDate: '2026-12-11',
        supplierId: sup.id,
        invoiceNumber: invNo.toLowerCase(),
        lineItems: [
          { category: 'Catering & Hospitality', description: 'Extra', amountCents: 12000 }
        ],
        expectedVersion: d2.claim.version,
        duplicateInvoiceAcknowledged: true,
        env
      });
      assert.equal(s2.claim.duplicateInvoiceAcknowledged, true);

      // Pending Approvals queue surfaces duplicateInvoices on claim 2
      const queue = await listApprovalQueue(db, treasurer, { view: 'needs_review', env });
      const qEntry = queue.items.find((x) => x.claim.id === s2.claim.id);
      assert.ok(qEntry);
      assert.equal(qEntry.duplicateInvoices.length, 1);

      // Archive supplier and verify volunteer list excludes it
      await updateSupplierStatus(db, {
        actor: treasurer,
        supplierId: sup.id,
        status: 'archived',
        reason: 'Done with emulator test',
        expectedVersion: sup.version,
        env
      });
      const volAfter = await listSuppliers(db, volunteer, { env });
      assert.ok(!volAfter.items.some((x) => x.id === sup.id));
    } finally {
      await deleteApp(app);
    }
  }
);
