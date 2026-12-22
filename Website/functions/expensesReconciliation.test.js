'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handle } = require('./expenses-api');
const { OWNER_EMAIL } = require('./adminAccess');
const { buildPrincipal } = require('./expensesRbac');
const { expensesCollection } = require('./expensesNamespace');
const {
  scoreCandidateForBankTx,
  listReconciliationQueue,
  confirmBankReconciliation,
  allocateBankTransactionSplit,
  unlinkBankReconciliation,
  excludeBankTransaction,
  unexcludeBankTransaction
} = require('./expensesReconciliation');

function createMockDb(seed = {}) {
  const store = new Map();
  for (const [path, data] of Object.entries(seed)) {
    store.set(path, structuredClone(data));
  }

  function makeSnap(path) {
    const data = store.get(path);
    const id = path.split('/').pop();
    return {
      id,
      exists: data !== undefined,
      ref: makeDocRef(path),
      data: () => (data === undefined ? undefined : structuredClone(data))
    };
  }

  function makeDocRef(path) {
    return {
      path,
      id: path.split('/').pop(),
      async get() {
        return makeSnap(path);
      },
      async set(val) {
        store.set(path, structuredClone(val));
      }
    };
  }

  let autoSeq = 0;

  function makeQuery(colPath, filters = []) {
    return {
      doc(docId) {
        const id = docId || `auto_${++autoSeq}`;
        return makeDocRef(`${colPath}/${id}`);
      },
      where(field, op, value) {
        return makeQuery(colPath, [...filters, { field, op, value }]);
      },
      orderBy() {
        return makeQuery(colPath, filters);
      },
      limit() {
        return makeQuery(colPath, filters);
      },
      async get() {
        const prefix = `${colPath}/`;
        const docs = [];
        for (const [p, v] of store.entries()) {
          if (!p.startsWith(prefix)) continue;
          const rest = p.slice(prefix.length);
          if (rest.includes('/')) continue;
          let matched = true;
          for (const f of filters) {
            if (f.op === '==' && v?.[f.field] !== f.value) matched = false;
          }
          if (matched) docs.push(makeSnap(p));
        }
        return {
          size: docs.length,
          empty: docs.length === 0,
          docs,
          forEach(fn) {
            docs.forEach(fn);
          }
        };
      }
    };
  }

  return {
    _store: store,
    doc: makeDocRef,
    collection: (colPath) => makeQuery(colPath),
    async runTransaction(fn) {
      const pending = [];
      const tx = {
        async get(refOrQuery) {
          return refOrQuery.get();
        },
        set(ref, val) {
          pending.push({ path: ref.path, val: structuredClone(val) });
        },
        update(ref, patch) {
          const cur = store.get(ref.path) || {};
          pending.push({ path: ref.path, val: structuredClone({ ...cur, ...patch }) });
        }
      };
      const result = await fn(tx);
      for (const w of pending) {
        store.set(w.path, w.val);
      }
      return result;
    }
  };
}

function makeTreasurer() {
  return buildPrincipal({
    uid: 'tr-1',
    email: 'treasurer@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
  });
}

function makeAuditor() {
  return buildPrincipal({
    uid: 'aud-1',
    email: 'auditor@muhammadiwelfare.org.au',
    isAdmin: false,
    accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
  });
}

function makeSuperOnly() {
  return buildPrincipal({
    uid: 'sa-1',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null
  });
}

function buildSampleSeed() {
  const bankImportsCol = expensesCollection('bankImports');
  const bankTxCol = expensesCollection('bankTransactions');
  const paymentsCol = expensesCollection('payments');
  const payAllocsCol = expensesCollection('paymentAllocations');
  const expensesCol = expensesCollection('expenses');

  return {
    [`${bankImportsCol}/imp-1`]: {
      id: 'imp-1',
      bankAccountId: 'cba-operating',
      preset: 'cba_netbank_csv',
      status: 'completed',
      originalFileName: 'CSVData.csv',
      fileSha256: 'a'.repeat(64),
      rowCount: 3,
      importedByUid: 'tr-1',
      importedByEmail: 'treasurer@muhammadiwelfare.org.au',
      importedDate: '2026-12-20',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      version: 1
    },
    [`${bankTxCol}/btx-pay`]: {
      id: 'btx-pay',
      bankImportId: 'imp-1',
      bankAccountId: 'cba-operating',
      transactionDate: '2026-12-19',
      statementSequence: 2,
      fingerprint: 'b'.repeat(64),
      direction: 'debit',
      currency: 'AUD',
      amountCents: -14500,
      allocatedAmountCents: 0,
      runningBalanceCents: 485500,
      narrative: 'Transfer to Ali Raza CommBank app EFT-2026-009 EXP-FY2026-27-0001',
      reconciliationStatus: 'unmatched',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      version: 1
    },
    [`${bankTxCol}/btx-direct`]: {
      id: 'btx-direct',
      bankImportId: 'imp-1',
      bankAccountId: 'cba-operating',
      transactionDate: '2026-12-18',
      statementSequence: 1,
      fingerprint: 'c'.repeat(64),
      direction: 'debit',
      currency: 'AUD',
      amountCents: -8900,
      allocatedAmountCents: 0,
      runningBalanceCents: 500000,
      narrative: 'BUNNINGS WAREHOUSE AUSTRAL CARD XX1234',
      reconciliationStatus: 'unmatched',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      version: 1
    },
    [`${bankTxCol}/btx-fee`]: {
      id: 'btx-fee',
      bankImportId: 'imp-1',
      bankAccountId: 'cba-operating',
      transactionDate: '2026-12-17',
      statementSequence: 0,
      fingerprint: 'd'.repeat(64),
      direction: 'debit',
      currency: 'AUD',
      amountCents: -1500,
      allocatedAmountCents: 0,
      runningBalanceCents: 508900,
      narrative: 'COMMBIZ MONTHLY SERVICE FEE',
      reconciliationStatus: 'unmatched',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      version: 1
    },
    [`${paymentsCol}/pay-1`]: {
      id: 'pay-1',
      paymentNumber: 'PAY-FY2026-27-0001',
      payeeVaultId: 'vol_ali',
      payeeDisplayLabel: 'Ali Raza',
      settlementKind: 'eft_payout',
      status: 'initiated',
      currency: 'AUD',
      totalAmountCents: 14500,
      allocatedAmountCents: 14500,
      paymentDate: '2026-12-18',
      paymentReference: 'EFT-2026-009',
      initiatedByUid: 'tr-1',
      initiatedByEmail: 'treasurer@muhammadiwelfare.org.au',
      claimCount: 1,
      claimIds: ['exp-1'],
      claimNumbers: ['EXP-FY2026-27-0001'],
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      reversalReason: null,
      version: 1
    },
    [`${payAllocsCol}/pay-1_al_01`]: {
      id: 'pay-1_al_01',
      paymentId: 'pay-1',
      paymentNumber: 'PAY-FY2026-27-0001',
      paymentReference: 'EFT-2026-009',
      expenseId: 'exp-1',
      claimNumber: 'EXP-FY2026-27-0001',
      payeeDisplayLabel: 'Ali Raza',
      status: 'active',
      currency: 'AUD',
      amountCents: 14500,
      reversalReason: null,
      version: 1
    },
    [`${expensesCol}/exp-1`]: {
      id: 'exp-1',
      claimNumber: 'EXP-FY2026-27-0001',
      claimantUid: 'vol-1',
      claimantEmail: 'ali.raza@example.org',
      claimantDisplayName: 'Ali Raza',
      portfolioId: 'facilities',
      settlementMode: 'personal_reimbursement',
      status: 'payment_initiated',
      currency: 'AUD',
      totalAmountCents: 14500,
      totalGstCents: 1318,
      paidAmountCents: 14500,
      reconciledAmountCents: 0,
      attachmentCount: 1,
      description: 'Hall microphone cables',
      incurredDate: '2026-12-15',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      version: 3
    },
    [`${expensesCol}/exp-2`]: {
      id: 'exp-2',
      claimNumber: 'EXP-FY2026-27-0002',
      claimantUid: 'vol-2',
      claimantEmail: 'sara@example.org',
      claimantDisplayName: 'Sara Khan',
      supplierName: 'Bunnings Warehouse',
      portfolioId: 'facilities',
      settlementMode: 'already_paid_acquittal',
      status: 'payable',
      currency: 'AUD',
      totalAmountCents: 8900,
      totalGstCents: 809,
      paidAmountCents: 0,
      reconciledAmountCents: 0,
      attachmentCount: 1,
      description: 'Bunnings maintenance hardware',
      incurredDate: '2026-12-18',
      financialYear: 'FY2026-27',
      retentionUntil: '2034-06-30',
      version: 2
    }
  };
}

test('VS-12 scoring: deterministic integer score across amount, ref, payee, and date proximity', () => {
  const bankTx = {
    amountCents: -14500,
    allocatedAmountCents: 0,
    transactionDate: '2026-12-19',
    narrative: 'Transfer to Ali Raza CommBank app EFT-2026-009'
  };
  const candidate = {
    amountCents: 14500,
    paymentReference: 'EFT-2026-009',
    paymentNumber: 'PAY-FY2026-27-0001',
    claimNumbers: ['EXP-FY2026-27-0001'],
    referenceDate: '2026-12-18',
    payeeNameParts: ['Ali Raza']
  };
  const scored = scoreCandidateForBankTx(bankTx, candidate);
  assert.equal(scored.score, 100);
  assert.equal(scored.confidence, 'high');
  assert.equal(scored.exactAmount, true);
  assert.equal(scored.dayDiff, 1);
  assert.ok(scored.factors.some((f) => f.key === 'exact_amount'));
  assert.ok(scored.factors.some((f) => f.key === 'reference_match'));
  assert.ok(scored.factors.some((f) => f.key === 'payee_match'));
  assert.ok(scored.factors.some((f) => f.key === 'date_proximity'));

  // Non-matching fee gets 0
  const feeScore = scoreCandidateForBankTx(
    {
      amountCents: -1500,
      allocatedAmountCents: 0,
      transactionDate: '2026-10-01',
      narrative: 'COMMBIZ MONTHLY FEE'
    },
    candidate
  );
  assert.equal(feeScore.score, 0);
  assert.equal(feeScore.confidence, 'low');
});

test('VS-12 queue, confirm payment, confirm direct claim, unlink, and exclude/unexclude lifecycle', async () => {
  const db = createMockDb(buildSampleSeed());
  const treasurer = makeTreasurer();
  const auditor = makeAuditor();

  // 1. Live queue surfaces 2 suggested (payment + direct claim) and 1 unmatched (bank fee)
  const queue = await listReconciliationQueue(db, auditor);
  assert.equal(queue.canManage, false);
  assert.equal(queue.counts.suggested, 2);
  assert.equal(queue.counts.unmatched, 1);
  assert.equal(queue.counts.reconciled, 0);
  assert.equal(queue.counts.excluded, 0);

  const payTx = queue.queues.suggested.find((t) => t.id === 'btx-pay');
  assert.ok(payTx);
  assert.equal(payTx.suggestions[0].targetType, 'payment');
  assert.equal(payTx.suggestions[0].targetId, 'pay-1');
  assert.equal(payTx.suggestions[0].confidence, 'high');

  const directTx = queue.queues.suggested.find((t) => t.id === 'btx-direct');
  assert.ok(directTx);
  assert.equal(directTx.suggestions[0].targetType, 'claim');
  assert.equal(directTx.suggestions[0].targetId, 'exp-2');

  // 2. Confirm payment match -> advances initiated payment & claim to reconciled + queues CLAIM_PAID
  const confirmPay = await confirmBankReconciliation(db, {
    actor: treasurer,
    bankTransactionId: 'btx-pay',
    targetType: 'payment',
    targetId: 'pay-1',
    expectedBankTxVersion: 1,
    expectedTargetVersion: 1,
    idempotencyKey: 'confirm-pay-1'
  });
  assert.equal(confirmPay.bankTransaction.reconciliationStatus, 'reconciled');
  assert.equal(confirmPay.reconciledPaymentId, 'pay-1');
  assert.deepEqual(confirmPay.reconciledClaimIds, ['exp-1']);
  assert.equal(confirmPay.notificationsQueued, 1);

  const claim1After = db._store.get(`${expensesCollection('expenses')}/exp-1`);
  assert.equal(claim1After.status, 'reconciled');
  assert.equal(claim1After.reconciledAmountCents, 14500);
  const pay1After = db._store.get(`${expensesCollection('payments')}/pay-1`);
  assert.equal(pay1After.status, 'reconciled');

  // Idempotent replay succeeds without duplicate writes
  const replay = await confirmBankReconciliation(db, {
    actor: treasurer,
    bankTransactionId: 'btx-pay',
    targetType: 'payment',
    targetId: 'pay-1',
    idempotencyKey: 'confirm-pay-1'
  });
  assert.equal(replay.idempotentReplay, true);

  // 3. Confirm direct claim match (acquittal)
  const confirmDirect = await confirmBankReconciliation(db, {
    actor: treasurer,
    bankTransactionId: 'btx-direct',
    targetType: 'claim',
    targetId: 'exp-2',
    expectedBankTxVersion: 1,
    expectedTargetVersion: 2,
    idempotencyKey: 'confirm-direct-1'
  });
  assert.equal(confirmDirect.bankTransaction.reconciliationStatus, 'reconciled');
  assert.equal(db._store.get(`${expensesCollection('expenses')}/exp-2`).status, 'reconciled');

  // 4. Exclude bank fee, then restore it
  const excluded = await excludeBankTransaction(db, {
    actor: treasurer,
    bankTransactionId: 'btx-fee',
    category: 'bank_fee',
    reason: 'Monthly CommBiz service charge',
    expectedBankTxVersion: 1,
    idempotencyKey: 'excl-fee-1'
  });
  assert.equal(excluded.bankTransaction.reconciliationStatus, 'excluded');
  assert.equal(excluded.bankTransaction.exclusionCategory, 'bank_fee');

  const restored = await unexcludeBankTransaction(db, {
    actor: treasurer,
    bankTransactionId: 'btx-fee',
    reason: 'Re-checking statement line item',
    expectedBankTxVersion: 2,
    idempotencyKey: 'unexcl-fee-1'
  });
  assert.equal(restored.bankTransaction.reconciliationStatus, 'unmatched');

  // 5. Unlink payment reconciliation -> restores initiated payment & payment_initiated claim
  const unlinked = await unlinkBankReconciliation(db, {
    actor: treasurer,
    bankTransactionId: 'btx-pay',
    reason: 'Matched to wrong EFT debit line',
    expectedBankTxVersion: 2,
    idempotencyKey: 'unlink-pay-1'
  });
  assert.equal(unlinked.bankTransaction.reconciliationStatus, 'unmatched');
  assert.equal(unlinked.reversedAllocationCount, 1);
  assert.equal(db._store.get(`${expensesCollection('payments')}/pay-1`).status, 'initiated');
  assert.equal(
    db._store.get(`${expensesCollection('expenses')}/exp-1`).status,
    'payment_initiated'
  );
  assert.equal(db._store.get(`${expensesCollection('expenses')}/exp-1`).reconciledAmountCents, 0);
});

test('VS-12 safeguards: exact amount mismatch (400), open payment duplicate guard (409), and HTTP RBAC/SoD (403)', async () => {
  const db = createMockDb(buildSampleSeed());
  const treasurer = makeTreasurer();
  const auditor = makeAuditor();
  const superOnly = makeSuperOnly();

  // Amount mismatch rejected with 400
  await assert.rejects(
    () =>
      confirmBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: 'btx-fee',
        targetType: 'payment',
        targetId: 'pay-1'
      }),
    (err) => err.status === 400 && err.code === 'amount-mismatch'
  );

  // Direct-claim match blocked when claim already has an open payment
  await assert.rejects(
    () =>
      confirmBankReconciliation(db, {
        actor: treasurer,
        bankTransactionId: 'btx-pay',
        targetType: 'claim',
        targetId: 'exp-1'
      }),
    (err) => err.status === 409 && err.code === 'claim-has-open-payment'
  );

  // Auditor blocked from mutating; Super Admin without Treasurer SoD-blocked
  await assert.rejects(
    () =>
      excludeBankTransaction(db, {
        actor: auditor,
        bankTransactionId: 'btx-fee',
        category: 'bank_fee',
        reason: 'Not allowed'
      }),
    (err) => err.status === 403 && err.code === 'missing-capability'
  );
  await assert.rejects(
    () =>
      excludeBankTransaction(db, {
        actor: superOnly,
        bankTransactionId: 'btx-fee',
        category: 'bank_fee',
        reason: 'SoD blocked'
      }),
    (err) => err.status === 403 && err.code === 'super-admin-sod-blocked'
  );

  // Seed auditor access doc + owner admin doc for real HTTP auth + RBAC bridge
  db._store.set(`${expensesCollection('access')}/auditor@muhammadiwelfare.org.au`, {
    uid: 'aud-1',
    email: 'auditor@muhammadiwelfare.org.au',
    status: 'active',
    claimantEligible: false,
    roles: ['auditor']
  });
  db._store.set(`${expensesCollection('access')}/${OWNER_EMAIL}`, {
    uid: 'sa-1',
    email: OWNER_EMAIL,
    status: 'active',
    claimantEligible: false,
    roles: []
  });

  // HTTP API route check for GET /reconciliation/queue + POST /reconciliation/exclude
  const runRequest = async (method, path, principal, body = null) => {
    const req = {
      method,
      path: `/api/expenses${path}`,
      headers: {
        origin: 'https://muhammadiwelfare.org.au',
        authorization: 'Bearer test-token',
        'content-type': 'application/json'
      },
      get(k) {
        return this.headers[String(k || '').toLowerCase()] || '';
      },
      query: {},
      body,
      is: (t) => t === 'application/json'
    };
    const res = {
      statusCode: 200,
      headers: {},
      payload: null,
      set(k, v) {
        this.headers[k] = v;
        return this;
      },
      setHeader(k, v) {
        this.headers[k] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.payload = data;
        return this;
      },
      send(data) {
        this.payload = data;
        return this;
      },
      end() {
        return this;
      }
    };
    await handle(req, res, {
      db,
      origins: new Set(['https://muhammadiwelfare.org.au']),
      getAuth: () => ({
        verifyIdToken: async () => ({
          uid: principal.uid,
          email: principal.email,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        })
      })
    });
    return res;
  };

  const audGet = await runRequest('GET', '/reconciliation/queue', auditor);
  assert.equal(audGet.statusCode, 200);
  assert.equal(audGet.payload.canManage, false);
  assert.equal(audGet.payload.counts.suggested, 2);

  const saPost = await runRequest('POST', '/reconciliation/exclude', superOnly, {
    bankTransactionId: 'btx-fee',
    category: 'bank_fee',
    reason: 'Should fail SoD'
  });
  assert.equal(saPost.statusCode, 403);
  assert.equal(saPost.payload.code, 'super-admin-sod-blocked');

  const saAlloc = await runRequest('POST', '/reconciliation/allocate', superOnly, {
    bankTransactionId: 'btx-direct',
    allocations: [{ expenseId: 'exp-2', amountCents: 1000 }]
  });
  assert.equal(saAlloc.statusCode, 403);
  assert.equal(saAlloc.payload.code, 'super-admin-sod-blocked');
});

test('VS-13 split/grouped/instalment allocations, 1c over-allocation 400 guards, and per-line reversal', async () => {
  const seed = buildSampleSeed();
  const bankTxCol = expensesCollection('bankTransactions');
  const expensesCol = expensesCollection('expenses');

  // Add a $150.00 grouped debit, two $60/$40 instalment debits, and two claims ($100 + $45)
  seed[`${bankTxCol}/btx-grouped`] = {
    id: 'btx-grouped',
    bankImportId: 'imp-1',
    bankAccountId: 'cba-operating',
    transactionDate: '2026-12-20',
    statementSequence: 5,
    fingerprint: 'e'.repeat(64),
    direction: 'debit',
    currency: 'AUD',
    amountCents: -15000,
    allocatedAmountCents: 0,
    runningBalanceCents: 335500,
    narrative: 'GROUPED EFT + BANK FEE',
    reconciliationStatus: 'unmatched',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  };
  seed[`${bankTxCol}/btx-inst-1`] = {
    id: 'btx-inst-1',
    bankImportId: 'imp-1',
    bankAccountId: 'cba-operating',
    transactionDate: '2026-12-20',
    statementSequence: 6,
    fingerprint: 'f'.repeat(64),
    direction: 'debit',
    currency: 'AUD',
    amountCents: -6000,
    allocatedAmountCents: 0,
    runningBalanceCents: 329500,
    narrative: 'INSTALMENT 1',
    reconciliationStatus: 'unmatched',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  };
  seed[`${bankTxCol}/btx-inst-2`] = {
    id: 'btx-inst-2',
    bankImportId: 'imp-1',
    bankAccountId: 'cba-operating',
    transactionDate: '2026-12-21',
    statementSequence: 7,
    fingerprint: '1'.repeat(64),
    direction: 'debit',
    currency: 'AUD',
    amountCents: -4000,
    allocatedAmountCents: 0,
    runningBalanceCents: 325500,
    narrative: 'INSTALMENT 2',
    reconciliationStatus: 'unmatched',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  };
  seed[`${expensesCol}/exp-a`] = {
    id: 'exp-a',
    claimNumber: 'EXP-FY2026-27-0010',
    claimantUid: 'vol-a',
    claimantEmail: 'a@example.org',
    claimantDisplayName: 'Amina Ali',
    portfolioId: 'facilities',
    settlementMode: 'personal_reimbursement',
    status: 'payable',
    currency: 'AUD',
    totalAmountCents: 10000,
    totalGstCents: 909,
    paidAmountCents: 0,
    reconciledAmountCents: 0,
    attachmentCount: 1,
    description: 'Catering supplies',
    incurredDate: '2026-12-18',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  };
  seed[`${expensesCol}/exp-b`] = {
    id: 'exp-b',
    claimNumber: 'EXP-FY2026-27-0011',
    claimantUid: 'vol-b',
    claimantEmail: 'b@example.org',
    claimantDisplayName: 'Bilal Hassan',
    portfolioId: 'facilities',
    settlementMode: 'personal_reimbursement',
    status: 'payable',
    currency: 'AUD',
    totalAmountCents: 4500,
    totalGstCents: 409,
    paidAmountCents: 0,
    reconciledAmountCents: 0,
    attachmentCount: 1,
    description: 'Printing',
    incurredDate: '2026-12-18',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  };
  seed[`${expensesCol}/exp-inst`] = {
    id: 'exp-inst',
    claimNumber: 'EXP-FY2026-27-0012',
    claimantUid: 'vol-c',
    claimantEmail: 'c@example.org',
    claimantDisplayName: 'Zainab',
    portfolioId: 'youth',
    settlementMode: 'direct_supplier_invoice',
    status: 'payable',
    currency: 'AUD',
    totalAmountCents: 10000,
    totalGstCents: 909,
    paidAmountCents: 0,
    reconciledAmountCents: 0,
    attachmentCount: 1,
    description: 'Two-instalment hall hire',
    incurredDate: '2026-12-18',
    financialYear: 'FY2026-27',
    retentionUntil: '2034-06-30',
    version: 1
  };

  const db = createMockDb(seed);
  const treasurer = makeTreasurer();

  // 1. Over-allocating bank debit by 1c is rejected with 400
  await assert.rejects(
    () =>
      allocateBankTransactionSplit(db, {
        actor: treasurer,
        bankTransactionId: 'btx-grouped',
        allocations: [
          { expenseId: 'exp-a', amountCents: 10000 },
          { expenseId: 'exp-b', amountCents: 4500 }
        ],
        adjustments: [{ category: 'bank_fee', amountCents: 501, reason: '1c over debit' }]
      }),
    (err) => err.status === 400 && err.code === 'over-allocation-bank-debit'
  );

  // 2. Over-allocating a claim by 1c is rejected with 400
  await assert.rejects(
    () =>
      allocateBankTransactionSplit(db, {
        actor: treasurer,
        bankTransactionId: 'btx-grouped',
        allocations: [{ expenseId: 'exp-b', amountCents: 4501 }]
      }),
    (err) => err.status === 400 && err.code === 'over-allocation-claim'
  );

  // 3. 1 debit -> 2 claims ($100 + $45) + $5 bank fee adjustment => fully reconciled
  const splitRes = await allocateBankTransactionSplit(db, {
    actor: treasurer,
    bankTransactionId: 'btx-grouped',
    allocations: [
      { expenseId: 'exp-a', amountCents: 10000 },
      { expenseId: 'exp-b', amountCents: 4500 }
    ],
    adjustments: [{ category: 'bank_fee', amountCents: 500, reason: 'CommBiz batch fee' }],
    expectedBankTxVersion: 1,
    idempotencyKey: 'split-grouped-1'
  });
  assert.equal(splitRes.bankTransaction.reconciliationStatus, 'reconciled');
  assert.equal(splitRes.bankTransaction.allocatedAmountCents, 15000);
  assert.equal(splitRes.allocations.length, 2);
  assert.equal(splitRes.adjustments.length, 1);
  assert.equal(db._store.get(`${expensesCol}/exp-a`).status, 'reconciled');
  assert.equal(db._store.get(`${expensesCol}/exp-b`).status, 'reconciled');

  // 4. Per-line reversal of exp-b ($45) -> debit moves to partially_matched ($105 allocated, $45 remaining)
  const allocB = splitRes.allocations.find((a) => a.expenseId === 'exp-b');
  const revLine = await unlinkBankReconciliation(db, {
    actor: treasurer,
    bankTransactionId: 'btx-grouped',
    allocationId: allocB.id,
    reason: 'Reversing exp-b line only',
    expectedBankTxVersion: 2,
    idempotencyKey: 'rev-line-b'
  });
  assert.equal(revLine.bankTransaction.reconciliationStatus, 'partially_matched');
  assert.equal(revLine.bankTransaction.allocatedAmountCents, 10500);
  assert.equal(revLine.bankTransaction.remainingAmountCents, 4500);
  assert.equal(db._store.get(`${expensesCol}/exp-a`).status, 'reconciled');
  assert.equal(db._store.get(`${expensesCol}/exp-b`).status, 'payable');
  assert.equal(db._store.get(`${expensesCol}/exp-b`).reconciledAmountCents, 0);

  // Queue places btx-grouped into partially_matched bucket
  const qMid = await listReconciliationQueue(db, treasurer);
  assert.equal(qMid.counts.partially_matched, 1);
  assert.equal(qMid.queues.partially_matched[0].id, 'btx-grouped');

  // Per-line reversal of the $5 bank fee adjustment -> $100 allocated, $50 remaining
  const adjId = splitRes.adjustments[0].id;
  const revAdj = await unlinkBankReconciliation(db, {
    actor: treasurer,
    bankTransactionId: 'btx-grouped',
    adjustmentId: adjId,
    reason: 'Fee waived by CBA',
    expectedBankTxVersion: 3,
    idempotencyKey: 'rev-adj-1'
  });
  assert.equal(revAdj.bankTransaction.reconciliationStatus, 'partially_matched');
  assert.equal(revAdj.bankTransaction.allocatedAmountCents, 10000);
  assert.equal(revAdj.reversedAdjustmentCount, 1);

  // 5. Many debits -> 1 claim (instalments: $60 then $40 on $100 claim)
  const inst1 = await allocateBankTransactionSplit(db, {
    actor: treasurer,
    bankTransactionId: 'btx-inst-1',
    allocations: [{ expenseId: 'exp-inst', amountCents: 6000 }],
    idempotencyKey: 'inst-1'
  });
  assert.equal(inst1.bankTransaction.reconciliationStatus, 'reconciled');
  assert.equal(db._store.get(`${expensesCol}/exp-inst`).status, 'partially_paid');
  assert.equal(db._store.get(`${expensesCol}/exp-inst`).reconciledAmountCents, 6000);

  const inst2 = await allocateBankTransactionSplit(db, {
    actor: treasurer,
    bankTransactionId: 'btx-inst-2',
    allocations: [{ expenseId: 'exp-inst', amountCents: 4000 }],
    idempotencyKey: 'inst-2'
  });
  assert.equal(inst2.bankTransaction.reconciliationStatus, 'reconciled');
  assert.equal(db._store.get(`${expensesCol}/exp-inst`).status, 'reconciled');
  assert.equal(db._store.get(`${expensesCol}/exp-inst`).reconciledAmountCents, 10000);
  assert.equal(inst2.notificationsQueued, 1);
});
