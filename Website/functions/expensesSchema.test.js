const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { OWNER_EMAIL } = require('./adminAccess');
const {
  COLLECTION_KEYS,
  PRODUCTION_COLLECTIONS,
  UAT_COLLECTIONS,
  ALL_EXPENSES_COLLECTION_NAMES,
  expensesCollection,
  expensesCollections
} = require('./expensesNamespace');
const {
  assertAudCents,
  parseAudToCents,
  formatAudCents,
  sumAudCents,
  assertBalancedCents
} = require('./expensesMoney');
const {
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  isUnderStatutoryRetention,
  validateLineItemRecord,
  validateExpenseRecord,
  validateAttachmentRecord,
  validateApprovalPolicyRecord,
  validateApprovalActionRecord,
  validatePurchaseRequestRecord,
  validateSupplierRecord,
  validatePayeeVaultEnvelope,
  validatePaymentRecord,
  validatePaymentAllocationRecord,
  validateBankImportRecord,
  validateBankTransactionRecord,
  validateReconciliationAllocationRecord,
  validateBudgetRecord,
  validateBudgetAllocationRecord,
  validateExpenseSettingsRecord,
  validateExportJobRecord,
  validateOutboxRecord
} = require('./expensesSchema');
const { buildPrincipal } = require('./expensesRbac');
const {
  hashIdempotencyPayload,
  sanitizeAuditSnapshot,
  buildFinanceAuditEntry,
  assertNonDestructiveDeleteAllowed,
  runFinancialMutation,
  deleteDraftRecord,
  canReadExpenseRecord
} = require('./expensesAudit');

const SAMPLE_SHA256 = 'a'.repeat(64);

function createInMemoryDb(initial = {}) {
  const records = { ...initial };
  let seq = 0;
  return {
    records,
    doc: (docPath) => ({
      path: docPath,
      id: docPath.split('/').pop(),
      get: async () => ({
        exists: Object.hasOwn(records, docPath),
        data: () => records[docPath]
      })
    }),
    collection: (colName) => ({
      doc: (id) => {
        const finalId = id || `auto-${++seq}`;
        const docPath = `${colName}/${finalId}`;
        return {
          path: docPath,
          id: finalId,
          get: async () => ({
            exists: Object.hasOwn(records, docPath),
            data: () => records[docPath]
          })
        };
      }
    }),
    runTransaction: async (fn) => {
      const staged = { ...records };
      const tx = {
        get: async (ref) => ({
          exists: Object.hasOwn(staged, ref.path),
          data: () => staged[ref.path]
        }),
        create: (ref, val) => {
          if (Object.hasOwn(staged, ref.path)) {
            throw new Error(`Document already exists: ${ref.path}`);
          }
          staged[ref.path] = val;
        },
        set: (ref, val) => {
          staged[ref.path] = val;
        },
        update: (ref, val) => {
          staged[ref.path] = { ...staged[ref.path], ...val };
        },
        delete: (ref) => {
          delete staged[ref.path];
        }
      };
      const result = await fn(tx);
      for (const k of Object.keys(records)) delete records[k];
      Object.assign(records, staged);
      return result;
    }
  };
}

test('UAT namespace router covers all 21 collections and matches firestore.rules & firestore.indexes.json 1:1', () => {
  assert.equal(COLLECTION_KEYS.length, 21);
  assert.equal(ALL_EXPENSES_COLLECTION_NAMES.length, 42);

  const uatMap = expensesCollections({});
  const prodMap = expensesCollections({ MWA_EXPENSES_ENV: 'production' });
  assert.equal(uatMap.lineItems, '_expensesUat_lineItems');
  assert.equal(prodMap.lineItems, 'expenseLineItems');
  assert.equal(expensesCollection('payeeVault', {}), '_expensesUat_payeeVault');
  assert.equal(
    expensesCollection('payeeVault', { MWA_EXPENSES_ENV: 'production' }),
    '_expensePayeeVault'
  );

  // Verify every single UAT & production collection is fail-closed in Centralised Calendar/firestore.rules.
  const rulesPath = path.resolve(__dirname, '../../Centralised Calendar/firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');
  for (const colName of ALL_EXPENSES_COLLECTION_NAMES) {
    const pattern = new RegExp(
      `match\\s+/${colName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\{path=\\*\\*\\}\\s*\\{\\s*allow\\s+read,\\s*write:\\s*if\\s+false;\\s*\\}`
    );
    assert.match(rulesText, pattern, `Missing server-only deny rule for ${colName}`);
  }

  // Verify symmetrical UAT <-> Production composite indexes & idempotency TTL overrides.
  const indexesPath = path.resolve(__dirname, '../../Centralised Calendar/firestore.indexes.json');
  const indexesDoc = JSON.parse(fs.readFileSync(indexesPath, 'utf8'));

  for (const key of COLLECTION_KEYS) {
    const uatCol = UAT_COLLECTIONS[key];
    const prodCol = PRODUCTION_COLLECTIONS[key];
    const uatIndexes = indexesDoc.indexes
      .filter((idx) => idx.collectionGroup === uatCol)
      .map((idx) => JSON.stringify(idx.fields));
    const prodIndexes = indexesDoc.indexes
      .filter((idx) => idx.collectionGroup === prodCol)
      .map((idx) => JSON.stringify(idx.fields));
    assert.deepEqual(
      uatIndexes,
      prodIndexes,
      `Composite index parity mismatch between ${uatCol} and ${prodCol}`
    );
  }

  for (const ttlCol of [UAT_COLLECTIONS.idempotency, PRODUCTION_COLLECTIONS.idempotency]) {
    const ttlEntry = indexesDoc.fieldOverrides.find(
      (fo) => fo.collectionGroup === ttlCol && fo.fieldPath === 'expiresAt'
    );
    assert.ok(ttlEntry, `Missing expiresAt TTL override for ${ttlCol}`);
    assert.equal(ttlEntry.ttl, true);
  }
});

test('expensesMoney enforces pure integer AUD cents without floating-point errors', () => {
  assert.equal(assertAudCents(0), 0);
  assert.equal(assertAudCents(1999), 1999);
  assert.equal(assertAudCents(-500, { allowNegative: true }), -500);

  assert.throws(() => assertAudCents(19.99), /safe integer/);
  assert.throws(() => assertAudCents('1999'), /safe integer/);
  assert.throws(() => assertAudCents(-1), /cannot be negative/);
  assert.throws(() => assertAudCents(0, { allowZero: false }), /non-zero/);

  // Classic IEEE-754 float trap values ("19.99" * 100 === 1998.9999999999998 in float math).
  assert.equal(parseAudToCents('19.99'), 1999);
  assert.equal(parseAudToCents('$1,234,567.89'), 123456789);
  assert.equal(parseAudToCents('42'), 4200);
  assert.equal(parseAudToCents('42.5'), 4250);
  assert.equal(parseAudToCents('-$5.05', { allowNegative: true }), -505);

  assert.throws(() => parseAudToCents(19.99), /AUD decimal string/);
  assert.throws(() => parseAudToCents('12.345'), /at most 2 decimal places/);
  assert.throws(() => parseAudToCents('1,23.00'), /thousands-separator/);

  assert.equal(formatAudCents(123456789), '$1,234,567.89');
  assert.equal(formatAudCents(-505), '-$5.05');
  assert.equal(formatAudCents(5, { symbol: false }), '0.05');

  assert.equal(
    sumAudCents([{ c: 1200 }, { c: 345 }], (x) => x.c),
    1545
  );
  assert.equal(assertBalancedCents(1545, [1200, 345]), 1545);
  assert.throws(() => assertBalancedCents(1500, [1200, 345]), /Unbalanced/);
});

test('Australian financial year & 7-year statutory retention follow ACNC/NSW 1 Jul - 30 Jun rules', () => {
  assert.deepEqual(computeAustralianFinancialYear('2026-06-30'), {
    label: 'FY2025-26',
    startDate: '2025-07-01',
    closeDate: '2026-06-30',
    endYear: 2026
  });
  assert.equal(computeStatutoryRetentionUntil('2026-06-30'), '2033-06-30');

  assert.deepEqual(computeAustralianFinancialYear('2026-07-01'), {
    label: 'FY2026-27',
    startDate: '2026-07-01',
    closeDate: '2027-06-30',
    endYear: 2027
  });
  assert.equal(computeStatutoryRetentionUntil('2026-12-15'), '2034-06-30');
  assert.equal(isUnderStatutoryRetention({ retentionUntil: '2034-06-30' }, '2034-06-30'), true);
  assert.equal(isUnderStatutoryRetention({ retentionUntil: '2034-06-30' }, '2034-07-01'), false);
});

test('canonical schema validators enforce balanced integer cents, dual-control vault rules, and zero plaintext bank secrets', () => {
  const line1 = validateLineItemRecord({
    id: 'exp-1_0',
    expenseId: 'exp-1',
    lineIndex: 0,
    category: 'Catering',
    description: 'Community Iftar groceries',
    amountCents: 11000,
    gstCents: 1000,
    incurredDate: '2026-12-10',
    portfolioId: 'community-events'
  });
  const line2 = validateLineItemRecord({
    id: 'exp-1_1',
    expenseId: 'exp-1',
    lineIndex: 1,
    category: 'Supplies',
    description: 'Paper plates and cups',
    amountCents: 3300,
    gstCents: 300,
    incurredDate: '2026-12-10',
    portfolioId: 'community-events'
  });

  const expense = validateExpenseRecord(
    {
      id: 'exp-1',
      claimNumber: 'EXP-2026-0001',
      claimantUid: 'vol-1',
      claimantEmail: 'vol@example.org',
      portfolioId: 'community-events',
      settlementMode: 'personal_reimbursement',
      status: 'submitted',
      totalAmountCents: 14300,
      totalGstCents: 1300,
      description: 'December programme supplies',
      incurredDate: '2026-12-10'
    },
    { lineItems: [line1, line2] }
  );
  assert.equal(expense.financialYear, 'FY2026-27');
  assert.equal(expense.retentionUntil, '2034-06-30');
  assert.equal(expense.lineItemCount, 2);

  // Unbalanced line items fail validation.
  assert.throws(
    () =>
      validateExpenseRecord({ ...expense, totalAmountCents: 14000 }, { lineItems: [line1, line2] }),
    /Unbalanced/
  );

  // Plaintext bank details are rejected anywhere on non-vault or vault records.
  assert.throws(
    () =>
      validateSupplierRecord({
        id: 'sup-1',
        name: 'Sydney Catering Pty Ltd',
        abn: '51 824 753 556',
        bsb: '062-000'
      }),
    /Plaintext bank field/
  );

  // Dual-control payee vault validation: editor cannot self-verify.
  assert.throws(
    () =>
      validatePayeeVaultEnvelope({
        id: 'vault-1',
        ownerType: 'volunteer',
        ownerId: 'vol@example.org',
        verificationStatus: 'verified',
        maskedBsb: '***-123',
        maskedAccountNumber: '****6789',
        encryptedPayload: {
          algorithm: 'aes-256-gcm',
          keyVersion: 1,
          iv: 'iv-b64',
          authTag: 'tag-b64',
          ciphertext: 'cipher-b64'
        },
        editedByUid: 'tr-1',
        editedByEmail: 'treasurer@example.org',
        verifiedByUid: 'tr-1',
        verifiedByEmail: 'treasurer@example.org'
      }),
    /Dual-control violation/
  );

  const validVault = validatePayeeVaultEnvelope({
    id: 'vault-1',
    ownerType: 'volunteer',
    ownerId: 'vol@example.org',
    verificationStatus: 'verified',
    maskedBsb: '***-123',
    maskedAccountNumber: '****6789',
    encryptedPayload: {
      algorithm: 'aes-256-gcm',
      keyVersion: 1,
      iv: 'iv-b64',
      authTag: 'tag-b64',
      ciphertext: 'cipher-b64'
    },
    editedByUid: 'tr-1',
    editedByEmail: 'treasurer@example.org',
    verifiedByUid: 'pres-1',
    verifiedByEmail: 'president@example.org'
  });
  assert.equal(validVault.verificationStatus, 'verified');

  // Verify remaining #68 collection validators accept canonical payloads.
  assert.equal(
    validateAttachmentRecord({
      id: 'att-1',
      expenseId: 'exp-1',
      kind: 'receipt',
      r2BucketEnv: 'uat',
      r2Key: 'claims/exp-1/receipt.pdf',
      originalFileName: 'receipt.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 42000,
      sha256: SAMPLE_SHA256,
      uploadedByUid: 'vol-1',
      uploadedByEmail: 'vol@example.org',
      incurredDate: '2026-12-10'
    }).retentionUntil,
    '2034-06-30'
  );
  assert.equal(
    validateApprovalPolicyRecord({
      id: 'default-v1',
      policyVersion: 1,
      active: true,
      bands: [{ id: 'band-1', minCents: 0, maxCents: 10000, initialApproversRequired: 1 }]
    }).policyVersion,
    1
  );
  assert.equal(
    validateApprovalActionRecord({
      id: 'act-1',
      expenseId: 'exp-1',
      expenseVersion: 1,
      decision: 'approved',
      actorUid: 'tr-1',
      actorEmail: 'treasurer@example.org',
      actorRole: 'treasurer',
      amountCentsSnapshot: 14300
    }).decision,
    'approved'
  );
  assert.equal(
    validatePurchaseRequestRecord({
      id: 'pr-1',
      requesterUid: 'vol-1',
      requesterEmail: 'vol@example.org',
      portfolioId: 'community-events',
      status: 'submitted',
      estimatedAmountCents: 25000,
      description: 'Hall PA microphone hire',
      requestedDate: '2026-12-11'
    }).financialYear,
    'FY2026-27'
  );
  assert.equal(
    validatePaymentRecord({
      id: 'pay-1',
      payeeVaultId: 'vault-1',
      status: 'initiated',
      totalAmountCents: 14300,
      allocatedAmountCents: 14300,
      paymentDate: '2026-12-14',
      paymentReference: 'MWA-EFT-001',
      initiatedByUid: 'tr-1',
      initiatedByEmail: 'treasurer@example.org'
    }).totalAmountCents,
    14300
  );
  assert.equal(
    validatePaymentAllocationRecord({
      id: 'palloc-1',
      paymentId: 'pay-1',
      expenseId: 'exp-1',
      amountCents: 14300
    }).status,
    'active'
  );
  assert.equal(
    validateBankImportRecord({
      id: 'bimp-1',
      bankAccountId: 'cba-operating',
      preset: 'cba_netbank_csv',
      status: 'completed',
      originalFileName: 'CSVData.csv',
      fileSha256: SAMPLE_SHA256,
      rowCount: 15,
      importedByUid: 'tr-1',
      importedByEmail: 'treasurer@example.org',
      importedDate: '2026-12-15'
    }).preset,
    'cba_netbank_csv'
  );
  assert.equal(
    validateBankTransactionRecord({
      id: 'btx-1',
      bankImportId: 'bimp-1',
      bankAccountId: 'cba-operating',
      transactionDate: '2026-12-14',
      statementSequence: 0,
      fingerprint: SAMPLE_SHA256,
      direction: 'debit',
      amountCents: -14300,
      allocatedAmountCents: 14300,
      runningBalanceCents: 525000,
      narrative: 'DIRECT DEBIT MWA-EFT-001',
      reconciliationStatus: 'reconciled'
    }).amountCents,
    -14300
  );
  assert.equal(
    validateReconciliationAllocationRecord({
      id: 'ralloc-1',
      bankTransactionId: 'btx-1',
      expenseId: 'exp-1',
      paymentId: 'pay-1',
      amountCents: 14300,
      matchedByUid: 'tr-1',
      matchedByEmail: 'treasurer@example.org'
    }).amountCents,
    14300
  );
  assert.equal(
    validateBudgetRecord({
      id: 'bud-1',
      scope: 'portfolio',
      financialYear: 'FY2026-27',
      portfolioId: 'community-events',
      allocatedAmountCents: 500000
    }).scope,
    'portfolio'
  );
  assert.equal(
    validateBudgetAllocationRecord({
      id: 'balloc-1',
      budgetId: 'bud-1',
      expenseId: 'exp-1',
      amountCents: 14300
    }).status,
    'active'
  );
  assert.equal(validateExpenseSettingsRecord({}).externalAiOcrEnabled, false);
  assert.equal(
    validateExportJobRecord({
      id: 'job-1',
      kind: 'r2_zip_backup',
      requestedByUid: 'tr-1',
      requestedByEmail: 'treasurer@example.org'
    }).state,
    'queued'
  );
  assert.equal(
    validateOutboxRecord({
      id: 'out-1',
      template: 'claim_submitted',
      entityType: 'expenses',
      entityId: 'exp-1',
      recipientEmail: 'vol@example.org',
      nextAttempt: '2026-12-15T00:00:00.000Z'
    }).state,
    'pending'
  );
});

test('runFinancialMutation enforces optimistic concurrency (409), idempotency replay/mismatch, secret redaction, and non-destructive deletes', async () => {
  const db = createInMemoryDb();
  const volunteer = buildPrincipal({
    uid: 'vol-1',
    email: 'vol@example.org',
    isAdmin: false,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
  });

  // 1. Verify audit snapshot scrubs encrypted/plaintext bank fields.
  const scrubbed = sanitizeAuditSnapshot({
    maskedBsb: '***-123',
    encryptedPayload: { ciphertext: 'secret' },
    bsb: '062-000'
  });
  assert.equal(scrubbed.maskedBsb, '***-123');
  assert.equal(scrubbed.encryptedPayload, '[REDACTED]');
  assert.equal(scrubbed.bsb, '[REDACTED]');
  assert.equal(hashIdempotencyPayload({ b: 2, a: 1 }), hashIdempotencyPayload({ a: 1, b: 2 }));
  assert.ok(
    buildFinanceAuditEntry({
      entityType: 'expenses',
      entityId: 'exp-1',
      action: 'claim.created',
      actor: volunteer
    })
  );

  // 2. Create draft claim (expectedVersion: 0 -> version: 1).
  const created = await runFinancialMutation(db, {
    actor: volunteer,
    collectionKey: 'expenses',
    docId: 'exp-1',
    expectedVersion: 0,
    idempotencyKey: 'idem-create-1',
    payloadForHash: { id: 'exp-1', status: 'draft', totalAmountCents: 5000 },
    action: 'claim.draft_created',
    mutate: () => ({
      record: validateExpenseRecord({
        id: 'exp-1',
        claimNumber: 'EXP-2026-0001',
        claimantUid: 'vol-1',
        claimantEmail: 'vol@example.org',
        portfolioId: 'youth',
        settlementMode: 'personal_reimbursement',
        status: 'draft',
        totalAmountCents: 5000,
        totalGstCents: 0,
        description: 'Draft claim',
        incurredDate: '2026-12-14'
      })
    })
  });
  assert.equal(created.replayed, false);
  assert.equal(created.version, 1);

  // 3. Exact idempotency replay returns cached version without extra audit write.
  const replayed = await runFinancialMutation(db, {
    actor: volunteer,
    collectionKey: 'expenses',
    docId: 'exp-1',
    expectedVersion: 0,
    idempotencyKey: 'idem-create-1',
    payloadForHash: { totalAmountCents: 5000, status: 'draft', id: 'exp-1' },
    action: 'claim.draft_created',
    mutate: () => {
      throw new Error('Should not execute mutate on idempotent replay');
    }
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.version, 1);
  assert.equal(replayed.auditId, created.auditId);

  // 4. Same idempotencyKey with different payload fails 409 idempotency-payload-mismatch.
  await assert.rejects(
    () =>
      runFinancialMutation(db, {
        actor: volunteer,
        collectionKey: 'expenses',
        docId: 'exp-1',
        expectedVersion: 0,
        idempotencyKey: 'idem-create-1',
        payloadForHash: { id: 'exp-1', status: 'draft', totalAmountCents: 9999 },
        action: 'claim.draft_created',
        mutate: () => ({ record: created.record })
      }),
    (err) => err.status === 409 && err.code === 'idempotency-payload-mismatch'
  );

  // 5. Submit claim (expectedVersion: 1 -> version: 2).
  const submitted = await runFinancialMutation(db, {
    actor: volunteer,
    collectionKey: 'expenses',
    docId: 'exp-1',
    expectedVersion: 1,
    idempotencyKey: 'idem-submit-1',
    payloadForHash: { id: 'exp-1', status: 'submitted' },
    action: 'claim.submitted',
    mutate: ({ before, nextVersion }) => ({
      record: validateExpenseRecord({
        ...before,
        status: 'submitted',
        version: nextVersion
      })
    })
  });
  assert.equal(submitted.version, 2);

  // 6. Stale expectedVersion: 1 fails cleanly with 409 version-conflict.
  await assert.rejects(
    () =>
      runFinancialMutation(db, {
        actor: volunteer,
        collectionKey: 'expenses',
        docId: 'exp-1',
        expectedVersion: 1,
        idempotencyKey: 'idem-stale-update',
        payloadForHash: { id: 'exp-1', note: 'stale' },
        action: 'claim.updated',
        mutate: ({ before }) => ({ record: before })
      }),
    (err) => err.status === 409 && err.code === 'version-conflict'
  );

  // 7. Destructive deletion of submitted financial records and financeAudit is strictly prohibited.
  assert.throws(
    () => assertNonDestructiveDeleteAllowed('financeAudit', { id: 'a1' }),
    (err) => err.status === 409 && err.code === 'destructive-delete-prohibited'
  );
  await assert.rejects(
    () =>
      deleteDraftRecord(db, {
        actor: volunteer,
        collectionKey: 'expenses',
        docId: 'exp-1',
        expectedVersion: 2,
        idempotencyKey: 'idem-illegal-delete'
      }),
    (err) => err.status === 409 && err.code === 'destructive-delete-prohibited'
  );
});

test('canReadExpenseRecord enforces own-claim, portfolio, office-bearer/auditor, and Super Admin SoD boundaries', () => {
  const claimYouthVol1 = {
    id: 'exp-1',
    claimantUid: 'vol-1',
    claimantEmail: 'vol1@example.org',
    portfolioId: 'youth'
  };
  const claimWelfareVol2 = {
    id: 'exp-2',
    claimantUid: 'vol-2',
    claimantEmail: 'vol2@example.org',
    portfolioId: 'welfare'
  };

  // Unauthenticated denied.
  assert.equal(canReadExpenseRecord(null, claimYouthVol1).status, 403);

  // Volunteer reads own claim only; cross-claimant rejected 403.
  const vol1 = buildPrincipal({
    uid: 'vol-1',
    email: 'vol1@example.org',
    accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
  });
  assert.equal(canReadExpenseRecord(vol1, claimYouthVol1).allowed, true);
  const crossClaim = canReadExpenseRecord(vol1, claimWelfareVol2);
  assert.equal(crossClaim.allowed, false);
  assert.equal(crossClaim.status, 403);
  assert.equal(crossClaim.reason, 'other-claimant-record');

  // Portfolio Manager reads assigned portfolio + own claims; cross-portfolio rejected 403.
  const pmYouth = buildPrincipal({
    uid: 'pm-1',
    email: 'pm@example.org',
    accessDoc: {
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['youth']
    }
  });
  assert.equal(canReadExpenseRecord(pmYouth, claimYouthVol1).allowed, true);
  const crossPortfolio = canReadExpenseRecord(pmYouth, claimWelfareVol2);
  assert.equal(crossPortfolio.allowed, false);
  assert.equal(crossPortfolio.status, 403);
  assert.equal(crossPortfolio.reason, 'portfolio-out-of-scope');

  // Treasurer and Auditor read all claims.
  const treasurer = buildPrincipal({
    uid: 'tr-1',
    email: 'treasurer@example.org',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
  });
  const auditor = buildPrincipal({
    uid: 'aud-1',
    email: 'auditor@example.org',
    accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
  });
  assert.equal(canReadExpenseRecord(treasurer, claimWelfareVol2).allowed, true);
  assert.equal(canReadExpenseRecord(auditor, claimWelfareVol2).allowed, true);

  // Super Admin WITHOUT an explicit office-bearer or auditor role is barred from raw claim reads (SoD).
  const superOnly = buildPrincipal({
    uid: 'owner-uid',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null
  });
  const superCheck = canReadExpenseRecord(superOnly, claimYouthVol1);
  assert.equal(superCheck.allowed, false);
  assert.equal(superCheck.status, 403);
});
