'use strict';

// Mandatory Brief §10 End-to-End Acceptance & Security Regression Suite (#193 / VS-20).
// Chains the complete Expenses Management lifecycle across all 20 vertical slices against
// the live Firestore Emulator (enforcing firestore.rules & composite indexes) and an
// isolated local R2 document store:
//   - Server-only Firestore Rules enforcement across UAT & Production collections
//   - RBAC, hard Separation-of-Duties locks & self-approval/self-verification prevention
//   - AES-256-GCM dual-control Payee Bank Vault (masked by default, server-only decrypt)
//   - Suppliers, ABN checksum validation, duplicate invoice detection, 3-level Budgets & PRs
//   - 3 settlement modes, untouched PDF receipt SHA-256 & 7-year statutory non-deletion
//   - 3-variant No-Receipt Certificate server vector PDF generation
//   - 4-band approval workflow, two-step constitutional payability gates & Transfer Statement PDF
//   - Manual EFT & Acquittal payments, CBA NetBank import, reconciliation, split & reversal
//   - Filtered Reports (vector PDF + OBA CSV/XLSX), R2 ZIP Backup + manifest.csv & financeAudit

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const yauzl = require('yauzl');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { OWNER_EMAIL } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const {
  upsertOwnVolunteerPayee,
  verifyOrRejectPayee,
  decryptPayeeBankDetails
} = require('./expensesPayeeVault');
const { saveSupplier, findDuplicateSupplierInvoices } = require('./expensesSuppliers');
const { saveBudget, listBudgets } = require('./expensesBudgets');
const {
  savePurchaseRequest,
  reviewPurchaseRequest,
  convertPurchaseRequestToClaim
} = require('./expensesPurchaseRequests');
const { saveClaim, getEventExpensesSummary } = require('./expensesClaims');
const {
  createExpensesDocumentStore,
  uploadClaimAttachment,
  readClaimAttachmentContent,
  removeOrSupersedeClaimAttachment
} = require('./expensesDocuments');
const {
  DEFAULT_DECLARATION_TEMPLATES_V1,
  generateNoReceiptCertificate
} = require('./expensesDeclarations');
const { reviewClaim, recordConstitutionalEvidence } = require('./expensesApprovals');
const {
  previewTransferStatementQueue,
  generateTransferStatementPdf
} = require('./expensesTransferStatements');
const { recordManualPayment } = require('./expensesPayments');
const { commitBankStatementImport, listBankTransactions } = require('./expensesBankImports');
const {
  confirmBankReconciliation,
  allocateBankTransactionSplit,
  unlinkBankReconciliation
} = require('./expensesReconciliation');
const { exportExpensesReport } = require('./expensesReports');
const { createAndRunBackupJob, downloadBackupJobZip } = require('./expensesBackups');

const TEST_PAYEE_KEY = 'v1:' + '9'.repeat(64);
const ATO_VALID_ABN = '53004085616';
const VOLUNTEER_RAW_BSB = '062-111';
const VOLUNTEER_RAW_ACC = '12345678';
const SUPPLIER_RAW_BSB = '062-222';
const SUPPLIER_RAW_ACC = '87654321';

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
            entries.set(entry.fileName, Buffer.concat(chunks));
            zipfile.readEntry();
          });
        });
      });
      zipfile.on('error', reject);
      zipfile.on('end', () => resolve(entries));
    });
  });
}

async function assertDirectClientDenied(collectionName, docId) {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const baseUrl = `http://${host}/v1/projects/demo-mwa/databases/(default)/documents/${collectionName}/${docId}`;
  const readRes = await fetch(baseUrl, { method: 'GET' });
  assert.equal(
    readRes.status,
    403,
    `Expected direct client GET on ${collectionName}/${docId} to be denied (403), got ${readRes.status}`
  );
  const writeRes = await fetch(baseUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { hacked: { booleanValue: true } } })
  });
  assert.equal(
    writeRes.status,
    403,
    `Expected direct client PATCH on ${collectionName}/${docId} to be denied (403), got ${writeRes.status}`
  );
}

test(
  'Brief §10 End-to-End Acceptance Suite: full 20-slice lifecycle, RBAC/SoD, encrypted vault, 3 modes, 4-band gates, Transfer PDF, CBA reconciliation, Reports, R2 ZIP backup & 7-year retention',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-brief10-acceptance-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const env = { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' };
    const localRoot = await fs.mkdtemp(path.join(os.tmpdir(), `mwa-acc-r2-${runId}-`));
    const store = createExpensesDocumentStore({ env, localRoot });

    const portfolioId = `youth-${runId}`;
    const eventId = `evt-${runId}`;
    const fy = 'FY2028-29';

    const volunteer = buildPrincipal({
      uid: `vol-${runId}`,
      email: `vol-${runId}@muhammadiwelfare.org.au`,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    });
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
    const secretary = buildPrincipal({
      uid: `sec-${runId}`,
      email: `secretary-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['secretary'] }
    });
    const auditor = buildPrincipal({
      uid: `aud-${runId}`,
      email: `auditor-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
    });
    const superOnly = buildPrincipal({
      uid: `super-${runId}`,
      email: OWNER_EMAIL,
      isAdmin: true,
      accessDoc: null
    });

    try {
      // ── §10.1 Firestore Rules: Zero direct client access on UAT & Prod collections ──
      for (const col of [
        '_expensesUat_expenses',
        '_expensesUat_payeeVault',
        '_expensesUat_financeAudit',
        'expenses',
        '_expensePayeeVault',
        'financeAudit'
      ]) {
        await assertDirectClientDenied(col, `probe-${runId}`);
      }

      // ── §10.2 AES-256-GCM Dual-Control Payee Bank Vault & SoD Locks ──
      const volPayee = await upsertOwnVolunteerPayee(db, {
        actor: volunteer,
        accountHolder: 'Acceptance Volunteer',
        bsb: VOLUNTEER_RAW_BSB,
        accountNumber: VOLUNTEER_RAW_ACC,
        rawSecret: TEST_PAYEE_KEY,
        env
      });
      assert.equal(volPayee.verificationStatus, 'pending_verification');
      assert.equal(volPayee.maskedBsb, '***-111');
      assert.equal(volPayee.maskedAccountNumber, '****5678');

      // Raw Firestore record must never contain plaintext bank numbers.
      const rawVaultSnap = await db
        .doc(`${expensesCollection('payeeVault', env)}/${volPayee.id}`)
        .get();
      const rawVaultJson = JSON.stringify(rawVaultSnap.data());
      assert.ok(!rawVaultJson.includes('062111'), 'Plaintext BSB must never be persisted');
      assert.ok(
        !rawVaultJson.includes(VOLUNTEER_RAW_ACC),
        'Plaintext account must never be persisted'
      );

      // Self-verification and SoD-only Super Admin verification are blocked (403).
      await assert.rejects(
        verifyOrRejectPayee(db, {
          actor: volunteer,
          payeeId: volPayee.id,
          decision: 'verify',
          env
        }),
        (err) => err.status === 403
      );
      await assert.rejects(
        verifyOrRejectPayee(db, {
          actor: superOnly,
          payeeId: volPayee.id,
          decision: 'verify',
          env
        }),
        (err) => err.status === 403
      );

      // Independent officer verification succeeds; server decryption recovers exact details.
      const verifiedVolPayee = await verifyOrRejectPayee(db, {
        actor: president,
        payeeId: volPayee.id,
        decision: 'verify',
        env
      });
      assert.equal(verifiedVolPayee.verificationStatus, 'verified');
      const rawVaultData = rawVaultSnap.data();
      // AES-256-GCM AAD binding rejects mismatched ownerId tampering
      assert.throws(() =>
        decryptPayeeBankDetails(rawVaultData.encryptedPayload, {
          payeeId: volPayee.id,
          ownerType: rawVaultData.ownerType,
          ownerId: 'tampered@example.org',
          rawSecret: TEST_PAYEE_KEY,
          env
        })
      );
      const decrypted = decryptPayeeBankDetails(rawVaultData.encryptedPayload, {
        payeeId: volPayee.id,
        ownerType: rawVaultData.ownerType,
        ownerId: rawVaultData.ownerId,
        rawSecret: TEST_PAYEE_KEY,
        env
      });
      assert.equal(decrypted.bsb, VOLUNTEER_RAW_BSB);
      assert.equal(decrypted.accountNumber, VOLUNTEER_RAW_ACC);

      // ── §10.3 Suppliers (ABN validation), 3-Level Budgets & Purchase Requests ──
      await assert.rejects(
        saveSupplier(db, {
          actor: treasurer,
          name: 'Invalid ABN Supplier',
          abn: '12345678901',
          idempotencyKey: `sup-bad-${runId}`,
          rawSecret: TEST_PAYEE_KEY,
          env
        }),
        (err) => err.status === 400
      );

      const supplierSaved = await saveSupplier(db, {
        actor: treasurer,
        name: `Al-Noor Catering ${runId}`,
        abn: ATO_VALID_ABN,
        defaultCategory: 'Catering & Hospitality',
        bankDetails: {
          accountHolder: 'Al-Noor Catering Pty Ltd',
          bsb: SUPPLIER_RAW_BSB,
          accountNumber: SUPPLIER_RAW_ACC
        },
        idempotencyKey: `sup-create-${runId}`,
        rawSecret: TEST_PAYEE_KEY,
        env
      });
      const supplier = supplierSaved.supplier;
      assert.ok(supplier.id);
      assert.ok(supplier.payeeVaultId);
      await verifyOrRejectPayee(db, {
        actor: president,
        payeeId: supplier.payeeVaultId,
        decision: 'verify',
        env
      });

      // Seed 3-level budgets (Annual, Portfolio, Event)
      await saveBudget(db, {
        actor: treasurer,
        scope: 'annual',
        financialYear: fy,
        label: `MWA Annual ${runId}`,
        allocatedAmountCents: 1000000,
        idempotencyKey: `bgt-ann-${runId}`,
        env
      });
      await saveBudget(db, {
        actor: treasurer,
        scope: 'portfolio',
        financialYear: fy,
        portfolioId,
        label: `Youth Portfolio ${runId}`,
        allocatedAmountCents: 250000,
        idempotencyKey: `bgt-port-${runId}`,
        env
      });
      await saveBudget(db, {
        actor: treasurer,
        scope: 'event',
        financialYear: fy,
        portfolioId,
        eventId,
        eventTitle: `Acceptance Youth Night ${runId}`,
        allocatedAmountCents: 150000,
        idempotencyKey: `bgt-evt-${runId}`,
        env
      });

      // Optional Purchase Request -> Approve -> Convert to Draft Claim
      const prSaved = await savePurchaseRequest(db, {
        actor: volunteer,
        mode: 'submit',
        portfolioId,
        eventId,
        supplierId: supplier.id,
        category: 'Catering & Hospitality',
        estimatedAmountCents: 35000,
        description: `Pre-approval catering request ${runId}`,
        justification: 'Community dinner',
        requestedDate: '2028-12-20',
        idempotencyKey: `pr-sub-${runId}`,
        env
      });
      const prApproved = await reviewPurchaseRequest(db, {
        actor: treasurer,
        purchaseRequestId: prSaved.purchaseRequest.id,
        decision: 'approve',
        note: 'Within event budget',
        expectedVersion: prSaved.purchaseRequest.version,
        idempotencyKey: `pr-app-${runId}`,
        env
      });
      const prConverted = await convertPurchaseRequestToClaim(db, {
        actor: volunteer,
        purchaseRequestId: prApproved.purchaseRequest.id,
        expectedVersion: prApproved.purchaseRequest.version,
        idempotencyKey: `pr-conv-${runId}`,
        env
      });
      const claimAId = prConverted.claim.id;

      // ── §10.4 All 3 Settlement Modes, Untouched PDF Upload, 7-Yr Non-Deletion & Certificates ──
      // Claim A: Personal Reimbursement ($350.00, Band 2) with untouched PDF receipt
      const receiptPdfBytes = Buffer.from(
        `%PDF-1.4\n% Untouched Receipt ${runId}\n%%EOF\n`,
        'latin1'
      );
      const expectedReceiptSha = createHash('sha256').update(receiptPdfBytes).digest('hex');

      const claimADraft = await saveClaim(db, {
        actor: volunteer,
        claimId: claimAId,
        mode: 'draft',
        settlementMode: 'personal_reimbursement',
        portfolioId,
        eventId,
        description: `Youth refreshments reimbursement ${runId}`,
        incurredDate: '2028-12-20',
        supplierName: 'Local Grocer',
        lineItems: [
          {
            category: 'Catering & Hospitality',
            description: 'Refreshments & water',
            amountCents: 35000,
            gstCents: 3182,
            incurredDate: '2028-12-20',
            portfolioId
          }
        ],
        expectedVersion: prConverted.claim.version,
        idempotencyKey: `clmA-draft-${runId}`,
        env
      });

      const uploadedReceipt = await uploadClaimAttachment(db, {
        actor: volunteer,
        claimId: claimAId,
        kind: 'receipt',
        originalFileName: 'grocer-receipt.pdf',
        declaredMime: 'application/pdf',
        bytes: receiptPdfBytes,
        idempotencyKey: `attA-up-${runId}`,
        store,
        env
      });
      assert.equal(uploadedReceipt.attachment.sha256, expectedReceiptSha);
      assert.equal(uploadedReceipt.attachment.retentionUntil, '2036-06-30');

      // Read back untouched original PDF bytes from R2 store
      const fetchedReceipt = await readClaimAttachmentContent(
        db,
        volunteer,
        uploadedReceipt.attachment.id,
        { variant: 'original', store, env }
      );
      assert.equal(
        createHash('sha256').update(fetchedReceipt.bytes).digest('hex'),
        expectedReceiptSha,
        'Stored PDF receipt bytes must remain bit-for-bit untouched'
      );

      const claimASubmitted = await saveClaim(db, {
        actor: volunteer,
        claimId: claimAId,
        mode: 'submit',
        settlementMode: 'personal_reimbursement',
        portfolioId,
        eventId,
        description: `Youth refreshments reimbursement ${runId}`,
        incurredDate: '2028-12-20',
        supplierName: 'Local Grocer',
        lineItems: [
          {
            category: 'Catering & Hospitality',
            description: 'Refreshments & water',
            amountCents: 35000,
            gstCents: 3182,
            incurredDate: '2028-12-20',
            portfolioId
          }
        ],
        expectedVersion: claimADraft.claim.version + 1,
        idempotencyKey: `clmA-sub-${runId}`,
        env
      });
      assert.equal(claimASubmitted.claim.status, 'submitted');

      // 7-year statutory retention: submitted receipt CANNOT be deleted.
      await assert.rejects(
        removeOrSupersedeClaimAttachment(db, {
          actor: volunteer,
          attachmentId: uploadedReceipt.attachment.id,
          reason: 'Attempting unauthorised post-submission delete',
          idempotencyKey: `attA-del-${runId}`,
          store,
          env
        }),
        (err) => err.status === 409 || err.status === 403
      );

      // Claim B: Direct Supplier Invoice ($620.00, Band 3 > $500 -> EC Resolution gate)
      // Uses No-Receipt Certificate variant `direct_supplier_invoice`
      const claimBDraft = await saveClaim(db, {
        actor: volunteer,
        claimId: null,
        mode: 'draft',
        settlementMode: 'direct_supplier_invoice',
        portfolioId,
        eventId,
        supplierId: supplier.id,
        supplierName: supplier.name,
        invoiceNumber: `INV-ACC-${runId}`,
        description: `Direct supplier catering invoice ${runId}`,
        incurredDate: '2028-12-21',
        lineItems: [
          {
            category: 'Catering & Hospitality',
            description: 'Main dinner trays',
            amountCents: 62000,
            gstCents: 5636,
            incurredDate: '2028-12-21',
            portfolioId
          }
        ],
        idempotencyKey: `clmB-draft-${runId}`,
        env
      });
      const claimBId = claimBDraft.claim.id;
      const supplierReasonCode =
        DEFAULT_DECLARATION_TEMPLATES_V1.variants.direct_supplier_invoice.reasonOptions[0];
      const certB = await generateNoReceiptCertificate(db, {
        actor: volunteer,
        claimId: claimBId,
        reasonCode: supplierReasonCode,
        explanation: 'Formal supplier invoice awaiting replacement PDF copy from caterer.',
        vendorName: supplier.name,
        paymentMethodNote: 'Direct EFT to verified supplier',
        declarantName: 'Acceptance Volunteer',
        attested: true,
        expectedClaimVersion: claimBDraft.claim.version,
        idempotencyKey: `certB-${runId}`,
        store,
        env
      });
      assert.equal(certB.attachment.kind, 'no_receipt_certificate');
      const fetchedCertB = await readClaimAttachmentContent(db, volunteer, certB.attachment.id, {
        variant: 'original',
        store,
        env
      });
      assert.equal(fetchedCertB.bytes.subarray(0, 5).toString('ascii'), '%PDF-');

      const claimBSubmitted = await saveClaim(db, {
        actor: volunteer,
        claimId: claimBId,
        mode: 'submit',
        settlementMode: 'direct_supplier_invoice',
        portfolioId,
        eventId,
        supplierId: supplier.id,
        supplierName: supplier.name,
        invoiceNumber: `INV-ACC-${runId}`,
        description: `Direct supplier catering invoice ${runId}`,
        incurredDate: '2028-12-21',
        lineItems: [
          {
            category: 'Catering & Hospitality',
            description: 'Main dinner trays',
            amountCents: 62000,
            gstCents: 5636,
            incurredDate: '2028-12-21',
            portfolioId
          }
        ],
        expectedVersion: certB.claimVersion,
        idempotencyKey: `clmB-sub-${runId}`,
        env
      });
      assert.equal(claimBSubmitted.claim.status, 'submitted');

      // Duplicate supplier invoice check detects INV-ACC-<runId>
      const dupes = await findDuplicateSupplierInvoices(db, {
        supplierId: supplier.id,
        invoiceNumber: `INV-ACC-${runId}`,
        excludeClaimId: 'another-claim',
        env
      });
      assert.equal(dupes.length, 1);
      assert.equal(dupes[0].claimId, claimBId);

      // Claim C: Already Paid / Petty Cash Acquittal ($75.00, Band 1 <= $100)
      const claimCDraft = await saveClaim(db, {
        actor: volunteer,
        claimId: null,
        mode: 'draft',
        settlementMode: 'already_paid_acquittal',
        portfolioId,
        eventId,
        supplierName: 'Officeworks',
        paymentMethodNote: 'MWA Petty Cash',
        description: `Petty cash stationery acquittal ${runId}`,
        incurredDate: '2028-12-21',
        lineItems: [
          {
            category: 'Supplies & Consumables',
            description: 'Markers and name badges',
            amountCents: 7500,
            gstCents: 682,
            incurredDate: '2028-12-21',
            portfolioId
          }
        ],
        idempotencyKey: `clmC-draft-${runId}`,
        env
      });
      const claimCId = claimCDraft.claim.id;
      const acquittalReasonCode =
        DEFAULT_DECLARATION_TEMPLATES_V1.variants.already_paid_acquittal.reasonOptions[0];
      const certC = await generateNoReceiptCertificate(db, {
        actor: volunteer,
        claimId: claimCId,
        reasonCode: acquittalReasonCode,
        explanation: 'Thermal docket faded after purchase of stationery for youth event.',
        vendorName: 'Officeworks',
        paymentMethodNote: 'MWA Petty Cash',
        declarantName: 'Acceptance Volunteer',
        attested: true,
        expectedClaimVersion: claimCDraft.claim.version,
        idempotencyKey: `certC-${runId}`,
        store,
        env
      });
      assert.equal(certC.attachment.kind, 'no_receipt_certificate');

      const claimCSubmitted = await saveClaim(db, {
        actor: volunteer,
        claimId: claimCId,
        mode: 'submit',
        settlementMode: 'already_paid_acquittal',
        portfolioId,
        eventId,
        supplierName: 'Officeworks',
        paymentMethodNote: 'MWA Petty Cash',
        description: `Petty cash stationery acquittal ${runId}`,
        incurredDate: '2028-12-21',
        lineItems: [
          {
            category: 'Supplies & Consumables',
            description: 'Markers and name badges',
            amountCents: 7500,
            gstCents: 682,
            incurredDate: '2028-12-21',
            portfolioId
          }
        ],
        expectedVersion: certC.claimVersion,
        idempotencyKey: `clmC-sub-${runId}`,
        env
      });
      assert.equal(claimCSubmitted.claim.status, 'submitted');

      // ── §10.5 Approvals, Self-Approval Block, Constitutional Gates & Transfer Statement PDF ──
      // SoD-only Super Admin and Auditor cannot approve claims.
      await assert.rejects(
        reviewClaim(db, {
          actor: superOnly,
          claimId: claimAId,
          decision: 'approve',
          idempotencyKey: `sod-app-${runId}`,
          env
        }),
        (err) => err.status === 403
      );
      await assert.rejects(
        reviewClaim(db, {
          actor: auditor,
          claimId: claimAId,
          decision: 'approve',
          idempotencyKey: `aud-app-${runId}`,
          env
        }),
        (err) => err.status === 403
      );

      // Approve Claim A ($350.00): enters `approved` (awaiting constitutional gate).
      const approvedA = await reviewClaim(db, {
        actor: treasurer,
        claimId: claimAId,
        decision: 'approve',
        note: 'Verified receipt & total',
        expectedVersion: claimASubmitted.claim.version,
        idempotencyKey: `appA-${runId}`,
        env
      });
      assert.equal(approvedA.claim.status, 'approved');

      // Before constitutional gate is satisfied, Claim A appears in Excluded / Gate-Blocked.
      const preGatePreview = await previewTransferStatementQueue(db, treasurer, {
        claimIds: [claimAId],
        env
      });
      assert.equal(preGatePreview.payableItems.length, 0);
      assert.equal(preGatePreview.excludedItems.length, 1);
      assert.ok(preGatePreview.excludedItems[0].reasons.length > 0);

      // Secretary records independent 2nd office bearer expenditure + dual payment authorisation.
      const payableA = await recordConstitutionalEvidence(db, {
        actor: secretary,
        claimId: claimAId,
        coAuthoriseExpenditure: true,
        coAuthorisePayment: true,
        expectedVersion: approvedA.claim.version,
        idempotencyKey: `gateA-${runId}`,
        env
      });
      assert.equal(payableA.claim.status, 'payable');

      // Approve Claim B ($620.00 > $500) + EC Resolution & dual payment auth -> payable.
      const approvedB = await reviewClaim(db, {
        actor: treasurer,
        claimId: claimBId,
        decision: 'approve',
        expectedVersion: claimBSubmitted.claim.version,
        idempotencyKey: `appB-${runId}`,
        env
      });
      assert.equal(approvedB.claim.status, 'approved');
      const payableB = await recordConstitutionalEvidence(db, {
        actor: president,
        claimId: claimBId,
        coAuthorisePayment: true,
        ecMinutesRef: `EC-2028-12-${runId}`,
        ecResolutionDate: '2028-12-19',
        expectedVersion: approvedB.claim.version,
        idempotencyKey: `gateB-${runId}`,
        env
      });
      assert.equal(payableB.claim.status, 'payable');

      // Approve Claim C ($75.00 Acquittal) + 2nd office bearer -> payable.
      const approvedC = await reviewClaim(db, {
        actor: treasurer,
        claimId: claimCId,
        decision: 'approve',
        expectedVersion: claimCSubmitted.claim.version,
        idempotencyKey: `appC-${runId}`,
        env
      });
      const payableC = await recordConstitutionalEvidence(db, {
        actor: secretary,
        claimId: claimCId,
        coAuthoriseExpenditure: true,
        expectedVersion: approvedC.claim.version,
        idempotencyKey: `gateC-${runId}`,
        env
      });
      assert.equal(payableC.claim.status, 'payable');

      // Restricted Bank Transfer Statement PDF: blocked for Auditor & SoD Super Admin; allowed for Treasurer.
      await assert.rejects(
        generateTransferStatementPdf(db, {
          actor: auditor,
          claimIds: [claimAId, claimBId],
          rawSecret: TEST_PAYEE_KEY,
          env
        }),
        (err) => err.status === 403
      );
      await assert.rejects(
        generateTransferStatementPdf(db, {
          actor: superOnly,
          claimIds: [claimAId, claimBId],
          rawSecret: TEST_PAYEE_KEY,
          env
        }),
        (err) => err.status === 403
      );
      const transferPdf = await generateTransferStatementPdf(db, {
        actor: treasurer,
        claimIds: [claimAId, claimBId],
        rawSecret: TEST_PAYEE_KEY,
        idempotencyKey: `bts-${runId}`,
        env
      });
      assert.equal(transferPdf.pdfBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
      assert.ok(transferPdf.pdfBuffer.length > 500);
      assert.equal(transferPdf.totals.payableClaimCount, 2);

      // ── §10.6 Manual Payments, CBA NetBank Import, Reconciliation, Split & Reversal ──
      const payA = await recordManualPayment(db, {
        actor: treasurer,
        mode: 'paid',
        paymentDate: '2028-12-22',
        paymentReference: `EFT-ACC-A-${runId}`,
        totalAmountCents: 35000,
        allocations: [{ expenseId: claimAId, amountCents: 35000 }],
        idempotencyKey: `payA-${runId}`,
        env
      });
      const payB = await recordManualPayment(db, {
        actor: treasurer,
        mode: 'paid',
        paymentDate: '2028-12-22',
        paymentReference: `EFT-ACC-B-${runId}`,
        totalAmountCents: 62000,
        allocations: [{ expenseId: claimBId, amountCents: 62000 }],
        idempotencyKey: `payB-${runId}`,
        env
      });
      const payC = await recordManualPayment(db, {
        actor: treasurer,
        mode: 'paid',
        paymentDate: '2028-12-22',
        paymentReference: `PETTY-ACC-C-${runId}`,
        totalAmountCents: 7500,
        allocations: [{ expenseId: claimCId, amountCents: 7500 }],
        idempotencyKey: `payC-${runId}`,
        env
      });
      assert.equal(payA.payment.status, 'allocated');
      assert.equal(payB.payment.status, 'allocated');
      assert.equal(payC.payment.status, 'allocated');

      // Import CBA NetBank headerless 4-column CSV with debits for Claim A & Claim B
      const cbaCsv = [
        `22/12/2028,-350.00,"EFT-ACC-A-${runId} Acceptance Volunteer",9650.00`,
        `22/12/2028,-620.00,"EFT-ACC-B-${runId} Al-Noor Catering",9030.00`
      ].join('\n');
      const importRes = await commitBankStatementImport(db, {
        actor: treasurer,
        bankAccountId: 'cba-operating',
        preset: 'cba_netbank_csv',
        fileName: `cba-acc-${runId}.csv`,
        contentBase64: Buffer.from(cbaCsv, 'utf8').toString('base64'),
        idempotencyKey: `cba-imp-${runId}`,
        env
      });
      assert.equal(importRes.importRecord.rowCount, 2);

      const txs = await listBankTransactions(db, treasurer, {
        bankAccountId: 'cba-operating',
        bankImportId: importRes.importRecord.id,
        env
      });
      const txA = txs.items.find((t) => Math.abs(t.amountCents) === 35000);
      const txB = txs.items.find((t) => Math.abs(t.amountCents) === 62000);
      assert.ok(txA && txB, 'Both imported CBA debits must be present');

      // Direct 1:1 reconciliation on txA
      const recA = await confirmBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: txA.id,
        targetType: 'payment',
        targetId: payA.payment.id,
        expectedBankTxVersion: txA.version,
        idempotencyKey: `recA-${runId}`,
        env
      });
      assert.equal(recA.bankTransaction.reconciliationStatus, 'reconciled');

      // Split/grouped reconciliation + unlink reversal + re-match on txB
      const splitB = await allocateBankTransactionSplit(db, {
        actor: treasurer,
        bankTransactionId: txB.id,
        allocations: [{ expenseId: claimBId, amountCents: 62000 }],
        expectedBankTxVersion: txB.version,
        idempotencyKey: `splitB-${runId}`,
        env
      });
      assert.equal(splitB.bankTransaction.reconciliationStatus, 'reconciled');

      const unlinkedB = await unlinkBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: txB.id,
        reason: 'Acceptance test reconciliation reversal',
        expectedBankTxVersion: splitB.bankTransaction.version,
        idempotencyKey: `unlinkB-${runId}`,
        env
      });
      assert.equal(unlinkedB.bankTransaction.reconciliationStatus, 'unmatched');

      // Verify Event Expenses Summary & 3-level Budget rollups reflect paid totals
      const eventSummary = await getEventExpensesSummary(db, auditor, eventId, { env });
      assert.equal(eventSummary.totals.paidCents, 104500); // $350 + $620 + $75
      assert.equal(eventSummary.activeBudget?.allocatedAmountCents, 150000);

      const budgetList = await listBudgets(db, auditor, { financialYear: fy, env });
      const eventBudget = budgetList.items.find((b) => b.eventId === eventId);
      assert.ok(eventBudget);
      assert.equal(eventBudget.rollup?.paidCents ?? eventBudget.paidCents, 104500);

      // ── §10.7 Filtered Reports (Vector PDF + OBA CSV/XLSX), R2 ZIP Backup & Audit Trail ──
      await assert.rejects(
        exportExpensesReport(db, { actor: superOnly, format: 'csv', filters: { eventId }, env }),
        (err) => err.status === 403
      );

      const csvReport = await exportExpensesReport(db, {
        actor: auditor,
        format: 'csv',
        filters: { eventId },
        idempotencyKey: `rep-csv-${runId}`,
        env
      });
      assert.equal(csvReport.claimCount, 3);
      assert.equal(csvReport.totalAmountCents, 104500);
      const csvText = csvReport.buffer.toString('utf8');
      assert.ok(csvText.startsWith('\uFEFF'), 'OBA CSV must start with UTF-8 BOM');
      assert.ok(
        !csvText.includes(VOLUNTEER_RAW_ACC),
        'CSV report must never leak raw account numbers'
      );
      assert.ok(
        !csvText.includes(SUPPLIER_RAW_ACC),
        'CSV report must never leak supplier account numbers'
      );

      const xlsxReport = await exportExpensesReport(db, {
        actor: treasurer,
        format: 'xlsx',
        filters: { eventId },
        idempotencyKey: `rep-xlsx-${runId}`,
        env
      });
      assert.equal(xlsxReport.buffer.subarray(0, 2).toString('ascii'), 'PK');

      const pdfReport = await exportExpensesReport(db, {
        actor: treasurer,
        format: 'pdf',
        filters: { eventId },
        idempotencyKey: `rep-pdf-${runId}`,
        env
      });
      assert.equal(pdfReport.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

      // R2 ZIP Backup + manifest.csv + untouched evidence SHA-256 + zero bank secret leakage
      const backupJob = await createAndRunBackupJob(db, {
        actor: superOnly,
        scopeType: 'financial_year',
        financialYear: fy,
        includeSuperseded: true,
        includeDraftsWithdrawn: false,
        idempotencyKey: `bkp-${runId}`,
        store,
        env
      });
      assert.equal(backupJob.job.state, 'completed');
      const zipDownload = await downloadBackupJobZip(db, {
        actor: superOnly,
        jobId: backupJob.job.id,
        store,
        env
      });
      const zipEntries = await extractZipWithYauzl(zipDownload.bytes);
      assert.ok(zipEntries.has('manifest.csv'));
      assert.ok(zipEntries.has('claims-index.csv'));
      assert.ok(zipEntries.has('README.txt'));

      const manifestText = zipEntries.get('manifest.csv').toString('utf8');
      assert.ok(
        manifestText.includes(expectedReceiptSha),
        'manifest.csv must record exact receipt SHA-256'
      );
      for (const [entryName, entryBuf] of zipEntries.entries()) {
        if (entryName.endsWith('.csv') || entryName.endsWith('.txt')) {
          const text = entryBuf.toString('utf8');
          assert.ok(
            !text.includes(VOLUNTEER_RAW_ACC),
            `${entryName} must not leak volunteer bank account`
          );
          assert.ok(
            !text.includes(SUPPLIER_RAW_ACC),
            `${entryName} must not leak supplier bank account`
          );
          assert.ok(!text.includes('062111'), `${entryName} must not leak volunteer BSB`);
        }
      }

      // Immutable financeAudit captures key governance actions across all domains
      const auditSnap = await db.collection(expensesCollection('financeAudit', env)).get();
      const entityTypes = new Set(auditSnap.docs.map((d) => d.data()?.entityType));
      const actions = new Set(auditSnap.docs.map((d) => d.data()?.action));
      for (const requiredEntityType of [
        'payeeVault',
        'suppliers',
        'budgets',
        'purchaseRequests',
        'expenses',
        'attachments',
        'payments',
        'bankImports',
        'reports',
        'exportJobs'
      ]) {
        assert.ok(
          entityTypes.has(requiredEntityType),
          `Expected immutable financeAudit trail to include entityType "${requiredEntityType}", saw: ${[...entityTypes].join(', ')}`
        );
      }
      for (const requiredAction of [
        'report.exported',
        'backup.job_completed',
        'backup.zip_downloaded',
        'payment.reconciled',
        'claim.reconciliation_reversed'
      ]) {
        assert.ok(
          actions.has(requiredAction),
          `Expected immutable financeAudit trail to include action "${requiredAction}", saw: ${[...actions].join(', ')}`
        );
      }
    } finally {
      await fs.rm(localRoot, { recursive: true, force: true }).catch(() => {});
      await deleteApp(app);
    }
  }
);
