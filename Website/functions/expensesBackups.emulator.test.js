'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const yauzl = require('yauzl');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const { createExpensesDocumentStore } = require('./expensesDocuments');
const {
  listBackupJobs,
  createAndRunBackupJob,
  downloadBackupJobZip,
  expireStaleBackupJobs
} = require('./expensesBackups');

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

test(
  'Firestore Emulator: VS-18 R2 ZIP backup build, yauzl SHA-256 verification, zero bank secret leakage, 7-day expiry cleanup (source evidence untouched) & financeAudit',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-backups-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const env = { MWA_EXPENSES_ENV: 'uat', FUNCTIONS_EMULATOR: 'true' };
    const localRoot = await fs.mkdtemp(path.join(os.tmpdir(), `mwa-bkp-emu-${runId}-`));
    const store = createExpensesDocumentStore({ env, localRoot });

    const fy = 'FY2026-27';
    const claimId = `exp_bkp_${runId}`;
    const draftClaimId = `exp_bkp_draft_${runId}`;
    const activeAttId = `att_active_${runId}`;
    const supAttId = `att_sup_${runId}`;
    const activeKey = `claims/${claimId}/${activeAttId}/original.pdf`;
    const supKey = `claims/${claimId}/${supAttId}/original.pdf`;

    const activePdfBytes = Buffer.from(`%PDF-1.4\n% Active Receipt ${runId}\n%%EOF\n`, 'latin1');
    const supPdfBytes = Buffer.from(`%PDF-1.4\n% Superseded Receipt ${runId}\n%%EOF\n`, 'latin1');
    const activeSha = createHash('sha256').update(activePdfBytes).digest('hex');
    const supSha = createHash('sha256').update(supPdfBytes).digest('hex');

    const superAdmin = buildPrincipal({
      uid: `super-${runId}`,
      email: 'admin@muhammadiwelfare.org.au',
      isAdmin: true,
      accessDoc: null
    });
    const auditor = buildPrincipal({
      uid: `aud-${runId}`,
      email: `aud-${runId}@muhammadiwelfare.org.au`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
    });

    try {
      // Seed R2 objects
      await store.putObject({
        key: activeKey,
        body: activePdfBytes,
        contentType: 'application/pdf'
      });
      await store.putObject({ key: supKey, body: supPdfBytes, contentType: 'application/pdf' });

      // Seed payeeVault with secret ciphertext that MUST NEVER appear in any backup file
      await db
        .collection(expensesCollection('payeeVault', env))
        .doc(`vol_${runId}`)
        .set({
          id: `vol_${runId}`,
          ownerType: 'volunteer',
          maskedBsb: '***-321',
          maskedAccount: '****6543',
          verificationStatus: 'verified',
          ciphertext: `ULTRA_SECRET_BANK_${runId}`
        });

      // Seed 1 reconciled claim + 1 draft claim
      await db
        .collection(expensesCollection('expenses', env))
        .doc(claimId)
        .set({
          id: claimId,
          claimNumber: `EXP-${fy}-${runId.toUpperCase()}`,
          claimantUid: `vol-${runId}`,
          claimantEmail: `vol-${runId}@mwa.test`,
          claimantDisplayName: 'Backup Volunteer',
          portfolioId: 'mwayg',
          supplierName: 'Al-Noor Catering',
          invoiceNumber: `INV-${runId}`,
          payeeVaultId: `vol_${runId}`,
          settlementMode: 'personal_reimbursement',
          status: 'reconciled',
          totalAmountCents: 44000,
          totalGstCents: 4000,
          paidAmountCents: 44000,
          reconciledAmountCents: 44000,
          lineItemCount: 1,
          attachmentCount: 1,
          description: `Backup test claim ${runId}`,
          incurredDate: '2026-08-18',
          financialYear: fy,
          retentionUntil: '2034-06-30'
        });

      await db
        .collection(expensesCollection('expenses', env))
        .doc(draftClaimId)
        .set({
          id: draftClaimId,
          claimNumber: `EXP-${fy}-DRAFT-${runId}`,
          claimantUid: `vol-${runId}`,
          claimantEmail: `vol-${runId}@mwa.test`,
          portfolioId: 'mwayg',
          settlementMode: 'personal_reimbursement',
          status: 'draft',
          totalAmountCents: 9900,
          totalGstCents: 900,
          incurredDate: '2026-08-19',
          financialYear: fy
        });

      await db
        .collection(expensesCollection('attachments', env))
        .doc(activeAttId)
        .set({
          id: activeAttId,
          expenseId: claimId,
          kind: 'receipt',
          status: 'active',
          r2Key: activeKey,
          originalFileName: 'catering-receipt.pdf',
          mimeType: 'application/pdf',
          sizeBytes: activePdfBytes.length,
          sha256: activeSha,
          financialYear: fy,
          retentionUntil: '2034-06-30',
          uploadedByEmail: `vol-${runId}@mwa.test`
        });

      await db
        .collection(expensesCollection('attachments', env))
        .doc(supAttId)
        .set({
          id: supAttId,
          expenseId: claimId,
          kind: 'no_receipt_certificate',
          status: 'superseded',
          r2Key: supKey,
          originalFileName: 'old-certificate.pdf',
          mimeType: 'application/pdf',
          sizeBytes: supPdfBytes.length,
          sha256: supSha,
          financialYear: fy,
          retentionUntil: '2034-06-30',
          uploadedByEmail: `vol-${runId}@mwa.test`
        });

      // 1. SoD-locked Super Admin CAN run technical R2 ZIP backup (backups.export capability)
      const created = await createAndRunBackupJob(db, {
        actor: superAdmin,
        scopeType: 'date_range',
        dateFrom: '2026-08-18',
        dateTo: '2026-08-19',
        includeSuperseded: true,
        includeDraftsWithdrawn: false,
        idempotencyKey: `emu-bkp-${runId}`,
        store,
        env
      });
      const job = created.job;
      assert.equal(job.state, 'completed');
      assert.equal(job.claimCount, 1, 'Draft claim must be excluded by default');
      assert.equal(job.fileCount, 2, 'Active + superseded files must both be archived');
      assert.equal(job.verifiedCount, 2);
      assert.equal(job.mismatchCount, 0);
      assert.equal(job.missingCount, 0);
      assert.equal(job.downloadable, true);

      // Idempotency replay returns identical job without re-running
      const replayed = await createAndRunBackupJob(db, {
        actor: superAdmin,
        scopeType: 'date_range',
        dateFrom: '2026-08-18',
        dateTo: '2026-08-19',
        includeSuperseded: true,
        includeDraftsWithdrawn: false,
        idempotencyKey: `emu-bkp-${runId}`,
        store,
        env
      });
      assert.equal(replayed.job.id, job.id);

      // 2. Auditor can list backup history (read-only) but gets 403 on download
      const audList = await listBackupJobs(db, auditor, { env });
      assert.equal(audList.canExport, false);
      assert.ok(audList.items.some((j) => j.id === job.id));
      await assert.rejects(
        () => downloadBackupJobZip(db, { actor: auditor, jobId: job.id, store, env }),
        (err) => err?.status === 403
      );

      // 3. Super Admin downloads ZIP -> extract with yauzl and verify every byte & zero bank secrets
      const dl = await downloadBackupJobZip(db, { actor: superAdmin, jobId: job.id, store, env });
      assert.equal(dl.zipSha256, job.zipSha256);

      const entries = await extractZipWithYauzl(dl.bytes);
      assert.ok(entries.has('README.txt'));
      assert.ok(entries.has('manifest.csv'));
      assert.ok(entries.has('claims-index.csv'));

      const manifestStr = entries.get('manifest.csv').toString('utf8');
      const claimsIndexStr = entries.get('claims-index.csv').toString('utf8');
      const readmeStr = entries.get('README.txt').toString('utf8');

      assert.match(manifestStr, new RegExp(activeSha));
      assert.match(manifestStr, new RegExp(supSha));
      assert.doesNotMatch(manifestStr, new RegExp(`ULTRA_SECRET_BANK_${runId}`));
      assert.doesNotMatch(claimsIndexStr, new RegExp(`ULTRA_SECRET_BANK_${runId}`));
      assert.doesNotMatch(readmeStr, new RegExp(`ULTRA_SECRET_BANK_${runId}`));

      const expectedActivePath = `evidence/${fy}/EXP-${fy}-${runId.toUpperCase()}/${activeAttId}_catering-receipt.pdf`;
      const expectedSupPath = `evidence/${fy}/EXP-${fy}-${runId.toUpperCase()}/${supAttId}_old-certificate.pdf`;
      assert.deepEqual(entries.get(expectedActivePath), activePdfBytes);
      assert.deepEqual(entries.get(expectedSupPath), supPdfBytes);

      // 4. Simulate 7-day expiry -> download returns 410, purges temp backup ZIP, leaves source R2 evidence untouched
      await db
        .collection(expensesCollection('exportJobs', env))
        .doc(job.id)
        .update({ expiresAt: Timestamp.fromMillis(Date.now() - 60_000) });

      await assert.rejects(
        () => downloadBackupJobZip(db, { actor: superAdmin, jobId: job.id, store, env }),
        (err) => err?.status === 410 && err?.code === 'backup-expired'
      );

      // Source evidence in R2 must STILL exist untouched!
      const stillThere = await store.getObject({ key: activeKey });
      assert.deepEqual(stillThere, activePdfBytes);

      // Purging again finds 0 remaining expired jobs
      const purgeRes = await expireStaleBackupJobs(db, { actor: superAdmin, store, env });
      assert.equal(purgeRes.purgedIds.includes(job.id), false);

      // 5. Verify financeAudit captured full lifecycle under entityType: 'exportJobs'
      const auditSnap = await db
        .collection(expensesCollection('financeAudit', env))
        .where('entityType', '==', 'exportJobs')
        .where('entityId', '==', job.id)
        .get();
      const actions = new Set(auditSnap.docs.map((d) => d.data().action));
      assert.ok(actions.has('backup.job_started'));
      assert.ok(actions.has('backup.job_completed'));
      assert.ok(actions.has('backup.zip_downloaded'));
      assert.ok(actions.has('backup.job_expired'));
    } finally {
      await fs.rm(localRoot, { recursive: true, force: true }).catch(() => {});
      await deleteApp(app);
    }
  }
);
