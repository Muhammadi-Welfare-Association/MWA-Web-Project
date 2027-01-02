'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ExcelJS = require('exceljs');
const { PDFDocument } = require('pdf-lib');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const {
  queryExpensesReport,
  saveObaExportPreset,
  archiveObaExportPreset,
  exportExpensesReport
} = require('./expensesReports');

test(
  'Firestore Emulator: VS-17 Filtered Reports query, custom OBA presets CRUD/concurrency, and audited PDF/CSV/XLSX exports with masked bank only',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-reports-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const env = { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' };
    const fy = 'FY2026-27';
    const portfolioId = `mwayg_${runId}`;
    const supplierId = `sup_${runId}`;
    const payeeId = `sup_${supplierId}`;
    const claimId = `exp_${runId}_1`;
    const draftId = `exp_${runId}_draft`;

    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `tr-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });
    const auditor = buildPrincipal({
      uid: `aud-${runId}`,
      email: `aud-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
    });
    const superOnly = buildPrincipal({
      uid: `sup-adm-${runId}`,
      email: 'admin@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: null
    });

    try {
      // Seed supplier, masked payee vault (with simulated ciphertext), 1 operational claim + 1 draft
      await db
        .collection(expensesCollection('suppliers', env))
        .doc(supplierId)
        .set({
          id: supplierId,
          name: `Al-Noor Catering ${runId}`,
          abn: '51 824 753 556',
          status: 'active'
        });

      await db.collection(expensesCollection('payeeVault', env)).doc(payeeId).set({
        id: payeeId,
        ownerType: 'supplier',
        maskedBsb: '***-654',
        maskedAccount: '****9988',
        verificationStatus: 'verified',
        ciphertext: 'SECRET_CIPHERTEXT_MUST_NEVER_LEAK',
        iv: 'SECRET_IV',
        authTag: 'SECRET_TAG'
      });

      await db
        .collection(expensesCollection('expenses', env))
        .doc(claimId)
        .set({
          id: claimId,
          claimNumber: `EXP-${fy}-${runId.toUpperCase()}`,
          claimantUid: treasurer.uid,
          claimantEmail: treasurer.email,
          claimantDisplayName: 'Treasurer Test',
          portfolioId,
          supplierId,
          supplierName: `Al-Noor Catering ${runId}`,
          invoiceNumber: `INV-${runId}`,
          payeeVaultId: payeeId,
          settlementMode: 'direct_supplier_invoice',
          status: 'reconciled',
          totalAmountCents: 33000,
          totalGstCents: 3000,
          paidAmountCents: 33000,
          reconciledAmountCents: 33000,
          lineItemCount: 2,
          attachmentCount: 1,
          description: `Community iftar catering ${runId}`,
          incurredDate: '2026-08-20',
          financialYear: fy,
          approvedByEmail: treasurer.email,
          constitutionalGate: { ecMinutesRef: 'EC-2026-08' }
        });

      await db
        .collection(expensesCollection('lineItems', env))
        .doc(`${claimId}_li1`)
        .set({
          id: `${claimId}_li1`,
          expenseId: claimId,
          sortOrder: 0,
          category: 'Catering & Hospitality',
          description: 'Main meals',
          amountCents: 22000,
          gstCents: 2000
        });
      await db
        .collection(expensesCollection('lineItems', env))
        .doc(`${claimId}_li2`)
        .set({
          id: `${claimId}_li2`,
          expenseId: claimId,
          sortOrder: 1,
          category: 'Supplies & Consumables',
          description: 'Napkins & trays',
          amountCents: 11000,
          gstCents: 1000
        });

      await db
        .collection(expensesCollection('expenses', env))
        .doc(draftId)
        .set({
          id: draftId,
          claimNumber: `EXP-${fy}-DRAFT-${runId}`,
          claimantUid: treasurer.uid,
          claimantEmail: treasurer.email,
          claimantDisplayName: 'Treasurer Test',
          portfolioId,
          settlementMode: 'personal_reimbursement',
          status: 'draft',
          totalAmountCents: 5000,
          totalGstCents: 455,
          paidAmountCents: 0,
          reconciledAmountCents: 0,
          lineItemCount: 1,
          description: `Draft ignored by default ${runId}`,
          incurredDate: '2026-08-21',
          financialYear: fy
        });

      // 1. Auditor queries filtered report (claim-level excludes draft by default)
      const claimReport = await queryExpensesReport(
        db,
        auditor,
        { financialYear: fy, portfolioId, granularity: 'claims' },
        { env }
      );
      assert.equal(claimReport.summary.claimCount, 1);
      assert.equal(claimReport.summary.lineItemCount, 2);
      assert.equal(claimReport.summary.totalAmountCents, 33000);
      assert.equal(claimReport.rows[0].payeeBankMasked, '***-654 / ****9988 (Verified)');

      // Line-item query with category filter
      const lineReport = await queryExpensesReport(
        db,
        auditor,
        {
          financialYear: fy,
          portfolioId,
          category: 'Catering & Hospitality',
          granularity: 'line_items'
        },
        { env }
      );
      assert.equal(lineReport.summary.lineItemCount, 1);
      assert.equal(lineReport.summary.totalAmountCents, 22000);

      // SoD-only Super Admin blocked from querying reports
      await assert.rejects(
        () => queryExpensesReport(db, superOnly, { financialYear: fy }, { env }),
        (err) => err?.status === 403
      );

      // 2. Treasurer saves a custom OBA preset with optimistic concurrency & idempotency
      const savedPreset = await saveObaExportPreset(db, {
        actor: treasurer,
        name: `OBA Monthly ${runId}`,
        description: 'Custom OBA column mapping',
        granularity: 'line_items',
        columns: [
          { key: 'incurredDate', header: 'Date' },
          { key: 'claimNumber', header: 'Ref' },
          { key: 'category', header: 'OBA Account' },
          { key: 'amountAud', header: 'Gross AUD' },
          { key: 'payeeBankMasked', header: 'Bank Masked' }
        ],
        expectedVersion: claimReport.presetsVersion,
        idempotencyKey: `emu-preset-${runId}`,
        env
      });
      assert.ok(savedPreset.preset.id.startsWith('custom_'));

      // Stale version conflict -> 409
      await assert.rejects(
        () =>
          saveObaExportPreset(db, {
            actor: treasurer,
            presetId: savedPreset.preset.id,
            name: 'Stale write',
            granularity: 'line_items',
            columns: [{ key: 'claimNumber', header: 'Ref' }],
            expectedVersion: 0,
            env
          }),
        (err) => err?.status === 409
      );

      // 3. Auditor exports CSV, XLSX (using custom preset), and Vector PDF -> audited in financeAudit
      const csvOut = await exportExpensesReport(db, {
        actor: auditor,
        format: 'csv',
        filters: { financialYear: fy, portfolioId, granularity: 'line_items' },
        presetId: savedPreset.preset.id,
        env
      });
      const csvStr = csvOut.buffer.toString('utf8');
      assert.match(csvStr, /OBA Account/);
      assert.match(csvStr, /220\.00/);
      assert.doesNotMatch(csvStr, /SECRET_CIPHERTEXT/);

      const xlsxOut = await exportExpensesReport(db, {
        actor: auditor,
        format: 'xlsx',
        filters: { financialYear: fy, portfolioId, granularity: 'line_items' },
        presetId: savedPreset.preset.id,
        env
      });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxOut.buffer);
      assert.ok(wb.getWorksheet('OBA Export'));
      assert.ok(wb.getWorksheet('Summary & Filters'));
      assert.equal(xlsxOut.rowCount, 2);

      const pdfOut = await exportExpensesReport(db, {
        actor: auditor,
        format: 'pdf',
        filters: { financialYear: fy, portfolioId, granularity: 'claims' },
        env
      });
      const pdfDoc = await PDFDocument.load(pdfOut.buffer);
      assert.equal(pdfDoc.getPageCount(), 1);
      assert.equal(pdfOut.rowCount, 1);

      // Verify financeAudit recorded all 3 report exports with SHA-256
      const auditSnap = await db
        .collection(expensesCollection('financeAudit', env))
        .where('entityType', '==', 'reports')
        .get();
      const auditEntries = auditSnap.docs.map((d) => d.data());
      const exportedEntries = auditEntries.filter((e) => e.action === 'report.exported');
      const byId = new Map(exportedEntries.map((e) => [e.entityId, e]));
      assert.equal(byId.get(csvOut.reportId)?.after?.sha256, csvOut.sha256);
      assert.equal(byId.get(xlsxOut.reportId)?.after?.sha256, xlsxOut.sha256);
      assert.equal(byId.get(pdfOut.reportId)?.after?.sha256, pdfOut.sha256);
      assert.equal(byId.get(pdfOut.reportId)?.after?.rowCount, 1);

      // 4. Archive custom preset cleanly
      const archived = await archiveObaExportPreset(db, {
        actor: treasurer,
        presetId: savedPreset.preset.id,
        expectedVersion: savedPreset.version,
        env
      });
      assert.equal(archived.archivedPresetId, savedPreset.preset.id);
      assert.ok(!archived.presets.some((p) => p.id === savedPreset.preset.id));
    } finally {
      await deleteApp(app);
    }
  }
);
