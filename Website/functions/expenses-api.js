// Isolated Expenses Management API handler (#174 / VS-1).
// Serves /api/expenses/** via a dedicated 2nd Gen Cloud Function (`expensesApi`)
// with zero unrelated websiteCmsApi secrets, strict MWA CORS/Origin checks,
// capability-based RBAC, transactional access management, and financeAudit inspection.

const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const {
  resolveExpensesPrincipal,
  upsertExpensesAccess,
  assertCapability
} = require('./expensesAccess');
const {
  getOwnVolunteerPayee,
  upsertOwnVolunteerPayee,
  listPayeeVaultRecords,
  verifyOrRejectPayee
} = require('./expensesPayeeVault');
const {
  EXPENSE_CATEGORIES,
  saveClaim,
  withdrawClaim,
  listClaims,
  getClaimDetail,
  getOverviewSummary,
  loadCalendarEvents,
  getEventExpensesSummary
} = require('./expensesClaims');
const { listApprovalPolicies, saveApprovalPolicyVersion } = require('./expensesApprovalPolicies');
const {
  listApprovalQueue,
  reviewClaim,
  bulkReviewClaims,
  recordConstitutionalEvidence
} = require('./expensesApprovals');
const {
  previewTransferStatementQueue,
  generateTransferStatementPdf
} = require('./expensesTransferStatements');
const {
  listPaymentsWorkspace,
  recordManualPayment,
  markPaymentPaid,
  reversePayment
} = require('./expensesPayments');
const {
  upsertBankAccount,
  previewBankStatementImport,
  commitBankStatementImport,
  voidBankImport,
  listBankImportsWorkspace,
  listBankTransactions
} = require('./expensesBankImports');
const {
  listReconciliationQueue,
  confirmBankReconciliation,
  allocateBankTransactionSplit,
  unlinkBankReconciliation,
  excludeBankTransaction,
  unexcludeBankTransaction
} = require('./expensesReconciliation');
const {
  loadReminderSettings,
  loadReminderState,
  saveReminderSettings,
  evaluateReconciliationHealth,
  evaluateSydneyScheduleContext,
  runExpensesMonthlyReminder
} = require('./expensesReminders');
const {
  listSuppliers,
  getSupplierDetail,
  saveSupplier,
  updateSupplierStatus,
  findDuplicateSupplierInvoices
} = require('./expensesSuppliers');
const {
  listPurchaseRequests,
  getPurchaseRequestDetail,
  savePurchaseRequest,
  reviewPurchaseRequest,
  convertPurchaseRequestToClaim,
  voidOrDiscardPurchaseRequest
} = require('./expensesPurchaseRequests');
const { listBudgets, saveBudget, updateBudgetStatus } = require('./expensesBudgets');
const {
  listObaExportPresets,
  saveObaExportPreset,
  archiveObaExportPreset,
  queryExpensesReport,
  exportExpensesReport
} = require('./expensesReports');

const ALLOWED_AUDIT_ENTITY_TYPES = new Set([
  'all',
  'expenseAccess',
  'expenses',
  'attachments',
  'payeeVault',
  'transferStatements',
  'payments',
  'bankImports',
  'bankTransactions',
  'suppliers',
  'purchaseRequests',
  'budgets',
  'reports',
  'approvalPolicies',
  'approvalActions',
  'settings',
  'exportJobs',
  'outbox'
]);

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function serializeAccessRecord(docData = {}) {
  const revision = Number(docData.revision ?? docData.version ?? 0);
  return {
    email: normalizeEmail(docData.email),
    displayName: typeof docData.displayName === 'string' ? docData.displayName : '',
    status: docData.status || 'inactive',
    claimantEligible: Boolean(docData.claimantEligible),
    roles: Array.isArray(docData.roles) ? [...docData.roles] : [],
    portfolioIds: Array.isArray(docData.portfolioIds) ? [...docData.portfolioIds] : [],
    bound: Boolean(docData.uid),
    revision,
    version: revision,
    createdAt: serializeTimestamp(docData.createdAt),
    createdBy: docData.createdBy || null,
    updatedAt: serializeTimestamp(docData.updatedAt),
    updatedBy: docData.updatedBy || null
  };
}

function serializeAuditRecord(id, docData = {}) {
  return {
    id,
    entityType: docData.entityType || '',
    entityId: docData.entityId || '',
    entityVersion: docData.entityVersion ?? null,
    action: docData.action || '',
    actorEmail: docData.actorEmail || '',
    actorRoles: Array.isArray(docData.actorRoles) ? [...docData.actorRoles] : [],
    note: docData.note || '',
    before: docData.before ?? null,
    after: docData.after ?? null,
    timestamp: serializeTimestamp(docData.timestamp)
  };
}

function normalizeSubPath(rawPath) {
  const clean = String(rawPath || '/').replace(/\/+$/, '') || '/';
  if (clean === '/api/expenses') return '/';
  if (clean.startsWith('/api/expenses/')) return clean.slice('/api/expenses'.length);
  return clean;
}

async function authenticate(req, { db, getAuth, env }) {
  try {
    const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!match) return null;
    const token = await getAuth().verifyIdToken(match[1], true);
    return await resolveExpensesPrincipal(db, token.uid, token, { env });
  } catch {
    return null;
  }
}

async function loadPortfolios(db) {
  try {
    const snap = await db.collection('departments').get();
    const items = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() || {};
      const name =
        typeof data.name === 'string' && data.name.trim() ? data.name.trim() : docSnap.id;
      items.push({
        id: docSnap.id,
        name,
        color: typeof data.color === 'string' ? data.color : ''
      });
    });
    items.sort((a, b) => a.name.localeCompare(b.name, 'en-AU'));
    return items;
  } catch {
    return [];
  }
}

function resolvePayeeSecret(payeeKey, env) {
  if (typeof payeeKey === 'function') {
    try {
      const val = payeeKey();
      if (typeof val === 'string' && val.trim()) return val;
    } catch {
      // Secret may be unset in local emulator; handled by parseKeyRing.
    }
  } else if (typeof payeeKey === 'string' && payeeKey.trim()) {
    return payeeKey;
  }
  return env?.MWA_EXPENSES_PAYEE_KEY || '';
}

async function handle(req, res, { db, getAuth, origins, payeeKey = null, env = process.env }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');

  const origin = req.get('Origin');
  if (origin && origins.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set(
      'Access-Control-Expose-Headers',
      'Content-Disposition, X-Transfer-Statement-Id, X-Expense-Sha256, X-Payable-Count, X-Excluded-Count, X-Report-Id, X-Report-Format, X-Report-Row-Count'
    );
  }

  if (req.method === 'OPTIONS') {
    return res.status(origin && origins.has(origin) ? 204 : 403).end();
  }

  const subPath = normalizeSubPath(req.path);
  const environment = expensesEnvironment(env);

  const principal = await authenticate(req, { db, getAuth, env });
  if (!principal) {
    return res.status(401).json({ error: 'Sign in with an authorised MWA account.' });
  }

  try {
    if (subPath === '/me') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const portfolios = await loadPortfolios(db);
      return res.json({
        principal,
        environment,
        portfolios,
        categories: EXPENSE_CATEGORIES
      });
    }

    if (subPath === '/events') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const items = await loadCalendarEvents(db);
      return res.json({
        items,
        environment
      });
    }

    const eventSummaryMatch = /^\/events\/([a-zA-Z0-9._:-]+)\/summary$/.exec(subPath);
    if (eventSummaryMatch) {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const summary = await getEventExpensesSummary(db, principal, eventSummaryMatch[1], { env });
      return res.json({
        ...summary,
        environment
      });
    }

    if (subPath === '/overview') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const summary = await getOverviewSummary(db, principal, { env });
      return res.json({
        summary,
        environment
      });
    }

    if (subPath === '/claims') {
      if (req.method === 'GET') {
        const scope = req.query?.scope === 'mine' ? 'mine' : 'scoped';
        const portfolioId =
          typeof req.query?.portfolioId === 'string' ? req.query.portfolioId.trim() : null;
        const status = typeof req.query?.status === 'string' ? req.query.status.trim() : null;
        const limit = Number.parseInt(String(req.query?.limit ?? '50'), 10);
        const items = await listClaims(db, principal, {
          scope,
          portfolioId: portfolioId || null,
          status: status || null,
          limit: Number.isFinite(limit) ? limit : 50,
          env
        });
        return res.json({
          items,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 0)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a non-negative integer or null.' });
        }

        const result = await saveClaim(db, {
          actor: principal,
          claimId: body.claimId || null,
          mode: body.mode === 'submit' ? 'submit' : 'draft',
          settlementMode: body.settlementMode || 'personal_reimbursement',
          portfolioId: body.portfolioId,
          eventId: body.eventId || null,
          description: body.description,
          incurredDate: body.incurredDate,
          invoiceNumber: body.invoiceNumber || null,
          supplierId: body.supplierId || null,
          supplierName: body.supplierName || '',
          duplicateInvoiceAcknowledged: body.duplicateInvoiceAcknowledged === true,
          paymentMethodNote: body.paymentMethodNote || '',
          lineItems: body.lineItems || [],
          displayName: body.displayName || '',
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({
          ok: true,
          ...result,
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const claimActionMatch = /^\/claims\/([a-zA-Z0-9._:-]+)\/(withdraw|resubmit)$/.exec(subPath);
    if (claimActionMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const [, claimId, action] = claimActionMatch;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }

      if (action === 'withdraw') {
        const claim = await withdrawClaim(db, {
          actor: principal,
          claimId,
          reason: body.reason || '',
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({
          ok: true,
          claim,
          environment
        });
      }

      const result = await saveClaim(db, {
        actor: principal,
        claimId,
        mode: 'submit',
        settlementMode: body.settlementMode || 'personal_reimbursement',
        portfolioId: body.portfolioId,
        eventId: body.eventId || null,
        description: body.description,
        incurredDate: body.incurredDate,
        invoiceNumber: body.invoiceNumber || null,
        supplierId: body.supplierId || null,
        supplierName: body.supplierName || '',
        duplicateInvoiceAcknowledged: body.duplicateInvoiceAcknowledged === true,
        paymentMethodNote: body.paymentMethodNote || '',
        lineItems: body.lineItems || [],
        displayName: body.displayName || '',
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/claims/duplicate-check') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const canCheck =
        canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed ||
        canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed ||
        canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
      if (!canCheck) {
        return res.status(403).json({
          error: 'Your account does not have permission to check duplicate invoices.',
          code: 'missing-capability'
        });
      }
      const supplierId =
        typeof req.query?.supplierId === 'string' ? req.query.supplierId.trim() : '';
      const invoiceNumber =
        typeof req.query?.invoiceNumber === 'string' ? req.query.invoiceNumber.trim() : '';
      const excludeClaimId =
        typeof req.query?.excludeClaimId === 'string' ? req.query.excludeClaimId.trim() : null;
      const includeReviewerDetails =
        canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
        canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed;
      const matches = await findDuplicateSupplierInvoices(db, {
        supplierId,
        invoiceNumber,
        excludeClaimId: excludeClaimId || null,
        includeReviewerDetails,
        env
      });
      return res.json({
        matches,
        hasDuplicates: matches.length > 0,
        environment
      });
    }

    const claimDetailMatch = /^\/claims\/([a-zA-Z0-9._:-]+)$/.exec(subPath);
    if (claimDetailMatch) {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const detail = await getClaimDetail(db, principal, claimDetailMatch[1], { env });
      return res.json({
        ...detail,
        environment
      });
    }

    if (subPath === '/approvals') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const view = typeof req.query?.view === 'string' ? req.query.view.trim() : 'needs_review';
      const portfolioId =
        typeof req.query?.portfolioId === 'string' ? req.query.portfolioId.trim() : null;
      const bandId = typeof req.query?.bandId === 'string' ? req.query.bandId.trim() : null;
      const settlementMode =
        typeof req.query?.settlementMode === 'string' ? req.query.settlementMode.trim() : null;
      const status = typeof req.query?.status === 'string' ? req.query.status.trim() : null;
      const limit = Number.parseInt(String(req.query?.limit ?? '100'), 10);
      const result = await listApprovalQueue(db, principal, {
        view,
        portfolioId: portfolioId || null,
        bandId: bandId || null,
        settlementMode: settlementMode || null,
        status: status || null,
        limit: Number.isFinite(limit) ? limit : 100,
        env
      });
      return res.json({
        ...result,
        environment
      });
    }

    if (subPath === '/approvals/bulk') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await bulkReviewClaims(db, {
        actor: principal,
        items: Array.isArray(body.items) ? body.items : [],
        decision: body.decision,
        note: body.note || '',
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    const approvalActionMatch = /^\/approvals\/([a-zA-Z0-9._:-]+)\/(review|constitutional)$/.exec(
      subPath
    );
    if (approvalActionMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const [, claimId, action] = approvalActionMatch;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }

      if (action === 'review') {
        const result = await reviewClaim(db, {
          actor: principal,
          claimId,
          decision: body.decision,
          note: body.note || '',
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({
          ok: true,
          ...result,
          environment
        });
      }

      const result = await recordConstitutionalEvidence(db, {
        actor: principal,
        claimId,
        coAuthoriseExpenditure: Boolean(body.coAuthoriseExpenditure),
        coAuthorisePayment: Boolean(body.coAuthorisePayment),
        ecMinutesRef: body.ecMinutesRef ?? null,
        ecMeetingDate: body.ecMeetingDate ?? null,
        attachmentId: body.attachmentId ?? null,
        note: body.note || '',
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/transfer-statements/preview') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const rawClaimIds =
        typeof req.query?.claimIds === 'string' && req.query.claimIds.trim()
          ? req.query.claimIds
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : null;
      const portfolioId =
        typeof req.query?.portfolioId === 'string' ? req.query.portfolioId.trim() : null;
      const settlementMode =
        typeof req.query?.settlementMode === 'string' ? req.query.settlementMode.trim() : null;
      const preview = await previewTransferStatementQueue(db, principal, {
        claimIds: rawClaimIds,
        portfolioId: portfolioId || null,
        settlementMode: settlementMode || null,
        env
      });
      return res.json({
        ...preview,
        environment
      });
    }

    if (subPath === '/transfer-statements') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const generated = await generateTransferStatementPdf(db, {
        actor: principal,
        claimIds: body.claimIds ?? null,
        portfolioId: body.portfolioId ?? null,
        settlementMode: body.settlementMode ?? null,
        note: body.note || '',
        idempotencyKey: body.idempotencyKey || null,
        rawSecret: resolvePayeeSecret(payeeKey, env),
        env
      });
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('Pragma', 'no-cache');
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Disposition', `attachment; filename="${generated.fileName}"`);
      res.set('X-Transfer-Statement-Id', generated.statementId);
      res.set('X-Expense-Sha256', generated.pdfSha256);
      res.set('X-Payable-Count', String(generated.totals.payableClaimCount));
      res.set('X-Excluded-Count', String(generated.totals.excludedClaimCount));
      return res.status(200).send(generated.pdfBuffer);
    }

    if (subPath === '/payments') {
      if (req.method === 'GET') {
        const portfolioId =
          typeof req.query?.portfolioId === 'string' ? req.query.portfolioId.trim() : null;
        const settlementMode =
          typeof req.query?.settlementMode === 'string' ? req.query.settlementMode.trim() : null;
        const paymentStatus =
          typeof req.query?.paymentStatus === 'string' ? req.query.paymentStatus.trim() : null;
        const cursor = typeof req.query?.cursor === 'string' ? req.query.cursor.trim() : null;
        const historyOnly =
          String(req.query?.historyOnly || '')
            .trim()
            .toLowerCase() === 'true';
        const limit = Number.parseInt(String(req.query?.limit ?? '100'), 10);
        const workspace = await listPaymentsWorkspace(db, principal, {
          portfolioId: portfolioId || null,
          settlementMode: settlementMode || null,
          paymentStatus: paymentStatus || null,
          cursor: cursor || null,
          historyOnly,
          limit: Number.isFinite(limit) ? limit : 100,
          env
        });
        return res.json({
          ...workspace,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const result = await recordManualPayment(db, {
          actor: principal,
          mode: body.mode || 'paid',
          paymentDate: body.paymentDate,
          paymentReference: body.paymentReference,
          totalAmountCents: body.totalAmountCents ?? null,
          totalAmount: body.totalAmount ?? null,
          allocations: Array.isArray(body.allocations) ? body.allocations : [],
          note: body.note || '',
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({
          ok: true,
          ...result,
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const paymentActionMatch = /^\/payments\/([a-zA-Z0-9._:-]+)\/(mark-paid|reverse)$/.exec(
      subPath
    );
    if (paymentActionMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const [, paymentId, action] = paymentActionMatch;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }

      if (action === 'mark-paid') {
        const result = await markPaymentPaid(db, {
          actor: principal,
          paymentId,
          expectedVersion,
          note: body.note || '',
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({
          ok: true,
          ...result,
          environment
        });
      }

      const result = await reversePayment(db, {
        actor: principal,
        paymentId,
        reversalReason: body.reversalReason,
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/bank-accounts') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a non-negative integer or null.' });
      }

      const result = await upsertBankAccount(db, {
        actor: principal,
        accountId: body.accountId || null,
        label: body.label,
        institution: body.institution || 'CBA',
        maskedSuffix: body.maskedSuffix ?? null,
        defaultPreset: body.defaultPreset || 'cba_netbank_csv',
        status: body.status || 'active',
        customMapping: body.customMapping ?? null,
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        note: body.note || '',
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/bank-imports/preview') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const preview = await previewBankStatementImport(db, {
        actor: principal,
        bankAccountId: body.bankAccountId,
        preset: body.preset || null,
        customMapping: body.customMapping ?? null,
        worksheetName: body.worksheetName || null,
        fileName: body.fileName,
        contentBase64: body.contentBase64,
        env
      });
      return res.json({
        ok: true,
        ...preview,
        environment
      });
    }

    if (subPath === '/bank-imports') {
      if (req.method === 'GET') {
        const bankAccountId =
          typeof req.query?.bankAccountId === 'string' ? req.query.bankAccountId.trim() : null;
        const limit = Number.parseInt(String(req.query?.limit ?? '100'), 10);
        const workspace = await listBankImportsWorkspace(db, principal, {
          bankAccountId: bankAccountId || null,
          limit: Number.isFinite(limit) ? limit : 100,
          env
        });
        return res.json({
          ...workspace,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const committed = await commitBankStatementImport(db, {
          actor: principal,
          bankAccountId: body.bankAccountId,
          preset: body.preset || null,
          customMapping: body.customMapping ?? null,
          saveCustomMappingToAccount: Boolean(body.saveCustomMappingToAccount),
          worksheetName: body.worksheetName || null,
          fileName: body.fileName,
          contentBase64: body.contentBase64,
          note: body.note || '',
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({
          ok: true,
          ...committed,
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const bankImportActionMatch = /^\/bank-imports\/([a-zA-Z0-9._:-]+)\/void$/.exec(subPath);
    if (bankImportActionMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }
      const voided = await voidBankImport(db, {
        actor: principal,
        importId: bankImportActionMatch[1],
        voidReason: body.voidReason,
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...voided,
        environment
      });
    }

    if (subPath === '/bank-transactions') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const limit = Number.parseInt(String(req.query?.limit ?? '200'), 10);
      const result = await listBankTransactions(db, principal, {
        bankAccountId: str(req.query?.bankAccountId),
        direction: str(req.query?.direction),
        reconciliationStatus: str(req.query?.reconciliationStatus),
        financialYear: str(req.query?.financialYear),
        bankImportId: str(req.query?.bankImportId),
        dateFrom: str(req.query?.dateFrom),
        dateTo: str(req.query?.dateTo),
        includeVoided: req.query?.includeVoided === 'true' || req.query?.includeVoided === '1',
        search: str(req.query?.search),
        limit: Number.isFinite(limit) ? limit : 200,
        env
      });
      return res.json({
        ...result,
        environment
      });
    }

    if (subPath === '/reconciliation/queue') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const limit = Number.parseInt(String(req.query?.limit ?? '200'), 10);
      const [queue, health] = await Promise.all([
        listReconciliationQueue(db, principal, {
          bankAccountId: str(req.query?.bankAccountId),
          financialYear: str(req.query?.financialYear),
          search: str(req.query?.search),
          limit: Number.isFinite(limit) ? limit : 200,
          env
        }),
        evaluateReconciliationHealth(db, { principal, env }).catch(() => null)
      ]);
      return res.json({
        ...queue,
        health,
        environment
      });
    }

    if (subPath === '/reconciliation/health') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const health = await evaluateReconciliationHealth(db, { principal, env });
      return res.json({
        health,
        environment
      });
    }

    if (subPath === '/reconciliation/confirm') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedBankTxVersion =
        body.expectedBankTxVersion === null || body.expectedBankTxVersion === undefined
          ? null
          : Number(body.expectedBankTxVersion);
      if (
        expectedBankTxVersion !== null &&
        (!Number.isInteger(expectedBankTxVersion) || expectedBankTxVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedBankTxVersion must be a positive integer or null.' });
      }
      const expectedTargetVersion =
        body.expectedTargetVersion === null || body.expectedTargetVersion === undefined
          ? null
          : Number(body.expectedTargetVersion);
      if (
        expectedTargetVersion !== null &&
        (!Number.isInteger(expectedTargetVersion) || expectedTargetVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedTargetVersion must be a positive integer or null.' });
      }
      const result = await confirmBankReconciliation(db, {
        actor: principal,
        bankTransactionId: body.bankTransactionId,
        targetType: body.targetType,
        targetId: body.targetId,
        expectedBankTxVersion,
        expectedTargetVersion,
        note: body.note || '',
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/reconciliation/allocate') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedBankTxVersion =
        body.expectedBankTxVersion === null || body.expectedBankTxVersion === undefined
          ? null
          : Number(body.expectedBankTxVersion);
      if (
        expectedBankTxVersion !== null &&
        (!Number.isInteger(expectedBankTxVersion) || expectedBankTxVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedBankTxVersion must be a positive integer or null.' });
      }
      const result = await allocateBankTransactionSplit(db, {
        actor: principal,
        bankTransactionId: body.bankTransactionId,
        allocations: Array.isArray(body.allocations) ? body.allocations : [],
        adjustments: Array.isArray(body.adjustments) ? body.adjustments : [],
        expectedBankTxVersion,
        note: body.note || '',
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/reconciliation/unlink') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedBankTxVersion =
        body.expectedBankTxVersion === null || body.expectedBankTxVersion === undefined
          ? null
          : Number(body.expectedBankTxVersion);
      if (
        expectedBankTxVersion !== null &&
        (!Number.isInteger(expectedBankTxVersion) || expectedBankTxVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedBankTxVersion must be a positive integer or null.' });
      }
      const result = await unlinkBankReconciliation(db, {
        actor: principal,
        bankTransactionId: body.bankTransactionId,
        reason: body.reason,
        allocationId: body.allocationId || null,
        adjustmentId: body.adjustmentId || null,
        expectedBankTxVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/reconciliation/exclude') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedBankTxVersion =
        body.expectedBankTxVersion === null || body.expectedBankTxVersion === undefined
          ? null
          : Number(body.expectedBankTxVersion);
      if (
        expectedBankTxVersion !== null &&
        (!Number.isInteger(expectedBankTxVersion) || expectedBankTxVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedBankTxVersion must be a positive integer or null.' });
      }
      const result = await excludeBankTransaction(db, {
        actor: principal,
        bankTransactionId: body.bankTransactionId,
        category: body.category,
        reason: body.reason,
        expectedBankTxVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/reconciliation/unexclude') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedBankTxVersion =
        body.expectedBankTxVersion === null || body.expectedBankTxVersion === undefined
          ? null
          : Number(body.expectedBankTxVersion);
      if (
        expectedBankTxVersion !== null &&
        (!Number.isInteger(expectedBankTxVersion) || expectedBankTxVersion < 1)
      ) {
        return res
          .status(400)
          .json({ error: 'expectedBankTxVersion must be a positive integer or null.' });
      }
      const result = await unexcludeBankTransaction(db, {
        actor: principal,
        bankTransactionId: body.bankTransactionId,
        reason: body.reason,
        expectedBankTxVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    if (subPath === '/access') {
      if (req.method === 'GET') {
        const canManage = canPerform(principal, CAPABILITIES.ROLES_MANAGE).allowed;
        const canAudit = canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
        if (!canManage && !canAudit) {
          return res.status(403).json({
            error: 'Your account does not have permission to view Expenses roles and claimants.',
            code: 'missing-capability'
          });
        }
        const accessCol = expensesCollection('access', env);
        const [snap, portfolios] = await Promise.all([
          db.collection(accessCol).get(),
          loadPortfolios(db)
        ]);
        const items = [];
        snap.forEach((docSnap) => {
          items.push(serializeAccessRecord({ email: docSnap.id, ...docSnap.data() }));
        });
        items.sort((a, b) => a.email.localeCompare(b.email, 'en-AU'));
        return res.json({
          items,
          portfolios,
          canManage,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        assertCapability(principal, CAPABILITIES.ROLES_MANAGE);

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedRevision =
          body.expectedRevision === null || body.expectedRevision === undefined
            ? null
            : Number(body.expectedRevision);
        if (
          expectedRevision !== null &&
          (!Number.isInteger(expectedRevision) || expectedRevision < 0)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedRevision must be a non-negative integer or null.' });
        }

        const record = await upsertExpensesAccess(db, {
          actor: principal,
          email: body.email,
          displayName: body.displayName,
          status: body.status,
          claimantEligible: body.claimantEligible,
          roles: body.roles,
          portfolioIds: body.portfolioIds,
          expectedRevision,
          idempotencyKey: body.idempotencyKey || null,
          note: body.note,
          env
        });

        return res.json({
          ok: true,
          item: serializeAccessRecord(record),
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (subPath === '/approval-policies') {
      if (req.method === 'GET') {
        const canManage = canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed;
        const canAudit = canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
        if (!canManage && !canAudit) {
          return res.status(403).json({
            error: 'Your account does not have permission to view Expenses approval policies.',
            code: 'missing-capability'
          });
        }
        const result = await listApprovalPolicies(db, { env, autoSeed: true });
        return res.json({
          ...result,
          canManage,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        assertCapability(principal, CAPABILITIES.SETTINGS_MANAGE);

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 1)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a positive integer or null.' });
        }

        const policy = await saveApprovalPolicyVersion(db, {
          actor: principal,
          twoOfficeBearerThresholdCents: body.twoOfficeBearerThresholdCents,
          ecResolutionThresholdCents: body.ecResolutionThresholdCents,
          dualSignatoryThresholdCents: body.dualSignatoryThresholdCents,
          bands: body.bands,
          expectedVersion,
          note: body.note || '',
          env
        });
        const refreshed = await listApprovalPolicies(db, { env, autoSeed: false });
        return res.json({
          ok: true,
          policy,
          activePolicy: refreshed.activePolicy,
          history: refreshed.history,
          canManage: true,
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (subPath === '/settings/reminders') {
      const canManage = canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed;
      const canAudit = canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
      if (req.method === 'GET') {
        if (!canManage && !canAudit) {
          return res.status(403).json({
            error: 'Your account does not have permission to view reminder settings.',
            code: 'missing-capability'
          });
        }
        const [settings, lastRun] = await Promise.all([
          loadReminderSettings(db, { env }),
          loadReminderState(db, { env })
        ]);
        return res.json({
          settings,
          lastRun,
          schedule: evaluateSydneyScheduleContext(),
          canManage,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 0)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a non-negative integer or null.' });
        }

        const settings = await saveReminderSettings(db, {
          actor: principal,
          enabled: body.enabled,
          overdueApprovalDays: body.overdueApprovalDays,
          paidUnreconciledGraceDays: body.paidUnreconciledGraceDays,
          sendHealthyDigest: body.sendHealthyDigest,
          expectedVersion,
          note: body.note || '',
          env
        });
        const lastRun = await loadReminderState(db, { env });
        return res.json({
          ok: true,
          settings,
          lastRun,
          schedule: evaluateSydneyScheduleContext(),
          canManage: true,
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (subPath === '/settings/reminders/preview') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const canManage = canPerform(principal, CAPABILITIES.SETTINGS_MANAGE).allowed;
      const canAudit = canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
      if (!canManage && !canAudit) {
        return res.status(403).json({
          error: 'Your account does not have permission to preview monthly reminders.',
          code: 'missing-capability'
        });
      }
      const preview = await runExpensesMonthlyReminder(db, { dryRun: true, env });
      return res.json({
        preview,
        environment
      });
    }

    if (subPath === '/audit') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      assertCapability(principal, CAPABILITIES.AUDIT_READ);

      const rawType =
        typeof req.query?.entityType === 'string' && req.query.entityType.trim()
          ? req.query.entityType.trim()
          : 'expenseAccess';
      if (!ALLOWED_AUDIT_ENTITY_TYPES.has(rawType)) {
        return res.status(400).json({ error: 'Unsupported audit entityType filter.' });
      }

      const rawEntityId = typeof req.query?.entityId === 'string' ? req.query.entityId.trim() : '';
      const entityId = rawType === 'expenseAccess' ? normalizeEmail(rawEntityId) : rawEntityId;

      const parsedLimit = Number.parseInt(String(req.query?.limit ?? '50'), 10);
      const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 50;

      const auditCol = expensesCollection('financeAudit', env);
      let items = [];

      if (rawType !== 'all' && entityId) {
        const snap = await db
          .collection(auditCol)
          .where('entityType', '==', rawType)
          .where('entityId', '==', entityId)
          .orderBy('timestamp', 'desc')
          .limit(limit)
          .get();
        snap.forEach((docSnap) => items.push(serializeAuditRecord(docSnap.id, docSnap.data())));
      } else {
        const fetchLimit = rawType === 'all' ? limit : Math.min(limit * 4, 200);
        const snap = await db
          .collection(auditCol)
          .orderBy('timestamp', 'desc')
          .limit(fetchLimit)
          .get();
        snap.forEach((docSnap) => {
          const rec = serializeAuditRecord(docSnap.id, docSnap.data());
          if (rawType === 'all' || rec.entityType === rawType) {
            items.push(rec);
          }
        });
        items = items.slice(0, limit);
      }

      return res.json({
        items,
        environment
      });
    }

    if (subPath === '/payees/me') {
      if (req.method === 'GET') {
        const item = await getOwnVolunteerPayee(db, principal, { env });
        return res.json({
          item,
          canSubmit: canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed,
          environment
        });
      }
      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 0)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a non-negative integer or null.' });
        }

        const item = await upsertOwnVolunteerPayee(db, {
          actor: principal,
          accountHolder: body.accountHolder,
          bsb: body.bsb,
          accountNumber: body.accountNumber,
          displayName: body.displayName,
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          rawSecret: resolvePayeeSecret(payeeKey, env),
          env
        });
        return res.json({
          ok: true,
          item,
          environment
        });
      }
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (subPath === '/payees') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const canVerify = canPerform(principal, CAPABILITIES.PAYEES_VERIFY).allowed;
      const canManage = canPerform(principal, CAPABILITIES.PAYEES_MANAGE).allowed;
      const canAudit = canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
      if (!canVerify && !canManage && !canAudit) {
        return res.status(403).json({
          error: 'Your account does not have permission to view the payee verification queue.',
          code: 'missing-capability'
        });
      }
      const items = await listPayeeVaultRecords(db, principal, { env });
      return res.json({
        items,
        canVerify,
        environment
      });
    }

    if (subPath === '/payees/verify') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }

      const item = await verifyOrRejectPayee(db, {
        actor: principal,
        payeeId: body.payeeId,
        decision: body.decision,
        note: body.note,
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        item,
        environment
      });
    }

    if (subPath === '/suppliers') {
      if (req.method === 'GET') {
        const status = typeof req.query?.status === 'string' ? req.query.status.trim() : null;
        const result = await listSuppliers(db, principal, {
          status: status || null,
          env
        });
        return res.json({
          ...result,
          environment
        });
      }

      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 0)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a non-negative integer or null.' });
        }

        const result = await saveSupplier(db, {
          actor: principal,
          supplierId: body.supplierId || null,
          name: body.name,
          abn: body.abn ?? null,
          defaultCategory: body.defaultCategory ?? null,
          contactEmail: body.contactEmail ?? null,
          contactPhone: body.contactPhone ?? null,
          notes: body.notes ?? null,
          status: body.status ?? null,
          bankDetails: body.bankDetails ?? null,
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          rawSecret: resolvePayeeSecret(payeeKey, env),
          env
        });
        return res.json({
          ok: true,
          ...result,
          environment
        });
      }

      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const supplierStatusMatch = /^\/suppliers\/([a-zA-Z0-9._:-]+)\/status$/.exec(subPath);
    if (supplierStatusMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }
      const result = await updateSupplierStatus(db, {
        actor: principal,
        supplierId: supplierStatusMatch[1],
        status: body.status,
        reason: body.reason || '',
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({
        ok: true,
        ...result,
        environment
      });
    }

    const supplierDetailMatch = /^\/suppliers\/([a-zA-Z0-9._:-]+)$/.exec(subPath);
    if (supplierDetailMatch) {
      if (req.method === 'GET') {
        const result = await getSupplierDetail(db, principal, supplierDetailMatch[1], { env });
        return res.json({
          ...result,
          environment
        });
      }
      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 1)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a positive integer or null.' });
        }
        const result = await saveSupplier(db, {
          actor: principal,
          supplierId: supplierDetailMatch[1],
          name: body.name,
          abn: body.abn ?? null,
          defaultCategory: body.defaultCategory ?? null,
          contactEmail: body.contactEmail ?? null,
          contactPhone: body.contactPhone ?? null,
          notes: body.notes ?? null,
          status: body.status ?? null,
          bankDetails: body.bankDetails ?? null,
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          rawSecret: resolvePayeeSecret(payeeKey, env),
          env
        });
        return res.json({
          ok: true,
          ...result,
          environment
        });
      }
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (subPath === '/purchase-requests') {
      if (req.method === 'GET') {
        const scope = req.query?.scope === 'mine' ? 'mine' : 'scoped';
        const status = typeof req.query?.status === 'string' ? req.query.status.trim() : null;
        const portfolioId =
          typeof req.query?.portfolioId === 'string' ? req.query.portfolioId.trim() : null;
        const financialYear =
          typeof req.query?.financialYear === 'string' ? req.query.financialYear.trim() : null;
        const limit = Number.parseInt(String(req.query?.limit ?? '100'), 10);
        const items = await listPurchaseRequests(db, principal, {
          scope,
          status: status || null,
          portfolioId: portfolioId || null,
          financialYear: financialYear || null,
          limit: Number.isFinite(limit) ? limit : 100,
          env
        });
        return res.json({ items, environment });
      }
      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 1)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a positive integer or null.' });
        }
        const result = await savePurchaseRequest(db, {
          actor: principal,
          purchaseRequestId: body.purchaseRequestId || null,
          mode: body.mode === 'submit' ? 'submit' : 'draft',
          portfolioId: body.portfolioId,
          eventId: body.eventId || null,
          supplierId: body.supplierId || null,
          category: body.category || null,
          estimatedAmountCents: body.estimatedAmountCents,
          description: body.description,
          justification: body.justification || null,
          requestedDate: body.requestedDate || null,
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({ ok: true, ...result, environment });
      }
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const prReviewMatch = /^\/purchase-requests\/([a-zA-Z0-9._:-]+)\/review$/.exec(subPath);
    if (prReviewMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }
      const result = await reviewPurchaseRequest(db, {
        actor: principal,
        purchaseRequestId: prReviewMatch[1],
        decision: body.decision,
        note: body.note || '',
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({ ok: true, ...result, environment });
    }

    const prConvertMatch = /^\/purchase-requests\/([a-zA-Z0-9._:-]+)\/convert$/.exec(subPath);
    if (prConvertMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }
      const result = await convertPurchaseRequestToClaim(db, {
        actor: principal,
        purchaseRequestId: prConvertMatch[1],
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({ ok: true, ...result, environment });
    }

    const prVoidMatch = /^\/purchase-requests\/([a-zA-Z0-9._:-]+)\/void$/.exec(subPath);
    if (prVoidMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }
      const result = await voidOrDiscardPurchaseRequest(db, {
        actor: principal,
        purchaseRequestId: prVoidMatch[1],
        action: body.action === 'discard' ? 'discard' : 'void',
        voidReason: body.voidReason || '',
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({ ok: true, ...result, environment });
    }

    const prDetailMatch = /^\/purchase-requests\/([a-zA-Z0-9._:-]+)$/.exec(subPath);
    if (prDetailMatch) {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const purchaseRequest = await getPurchaseRequestDetail(db, principal, prDetailMatch[1], {
        env
      });
      return res.json({ purchaseRequest, environment });
    }

    if (subPath === '/budgets') {
      if (req.method === 'GET') {
        const financialYear =
          typeof req.query?.financialYear === 'string' ? req.query.financialYear.trim() : null;
        const scope = typeof req.query?.scope === 'string' ? req.query.scope.trim() : null;
        const status = typeof req.query?.status === 'string' ? req.query.status.trim() : null;
        const result = await listBudgets(db, principal, {
          financialYear: financialYear || null,
          scope: scope || null,
          status: status || null,
          env
        });
        return res.json({ ...result, environment });
      }
      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 1)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a positive integer or null.' });
        }
        const result = await saveBudget(db, {
          actor: principal,
          budgetId: body.budgetId || null,
          scope: body.scope,
          financialYear: body.financialYear,
          portfolioId: body.portfolioId || null,
          eventId: body.eventId || null,
          eventTitle: body.eventTitle || null,
          label: body.label || null,
          status: body.status || 'active',
          allocatedAmountCents: body.allocatedAmountCents,
          notes: body.notes ?? null,
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({ ok: true, ...result, environment });
      }
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const budgetStatusMatch = /^\/budgets\/([a-zA-Z0-9._:-]+)\/status$/.exec(subPath);
    if (budgetStatusMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a positive integer or null.' });
      }
      const result = await updateBudgetStatus(db, {
        actor: principal,
        budgetId: budgetStatusMatch[1],
        status: body.status,
        voidReason: body.voidReason || '',
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({ ok: true, ...result, environment });
    }

    if (subPath === '/reports') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
      const result = await queryExpensesReport(db, principal, req.query || {}, { env });
      return res.json({ ...result, environment });
    }

    if (subPath === '/reports/presets') {
      if (req.method === 'GET') {
        const result = await listObaExportPresets(db, principal, { env });
        return res.json({ ...result, environment });
      }
      if (req.method === 'POST') {
        if (!origin || !origins.has(origin)) {
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        }
        if (!req.is('application/json')) {
          return res.status(415).json({ error: 'Use a JSON request body.' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const expectedVersion =
          body.expectedVersion === null || body.expectedVersion === undefined
            ? null
            : Number(body.expectedVersion);
        if (
          expectedVersion !== null &&
          (!Number.isInteger(expectedVersion) || expectedVersion < 0)
        ) {
          return res
            .status(400)
            .json({ error: 'expectedVersion must be a non-negative integer or null.' });
        }
        const result = await saveObaExportPreset(db, {
          actor: principal,
          presetId: body.presetId || null,
          name: body.name,
          description: body.description || '',
          granularity: body.granularity || 'claims',
          columns: body.columns,
          expectedVersion,
          idempotencyKey: body.idempotencyKey || null,
          env
        });
        return res.json({ ok: true, ...result, environment });
      }
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const reportPresetArchiveMatch = /^\/reports\/presets\/([a-zA-Z0-9._:-]+)\/archive$/.exec(
      subPath
    );
    if (reportPresetArchiveMatch) {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedVersion =
        body.expectedVersion === null || body.expectedVersion === undefined
          ? null
          : Number(body.expectedVersion);
      if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
        return res
          .status(400)
          .json({ error: 'expectedVersion must be a non-negative integer or null.' });
      }
      const result = await archiveObaExportPreset(db, {
        actor: principal,
        presetId: reportPresetArchiveMatch[1],
        expectedVersion,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      return res.json({ ok: true, ...result, environment });
    }

    if (subPath === '/reports/export') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin)) {
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      }
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Use a JSON request body.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const exported = await exportExpensesReport(db, {
        actor: principal,
        format: body.format,
        filters: body.filters && typeof body.filters === 'object' ? body.filters : {},
        presetId: body.presetId || null,
        columnsOverride: Array.isArray(body.columnsOverride) ? body.columnsOverride : null,
        idempotencyKey: body.idempotencyKey || null,
        env
      });
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('Pragma', 'no-cache');
      res.set('Content-Type', exported.contentType);
      res.set('Content-Disposition', `attachment; filename="${exported.fileName}"`);
      res.set('X-Report-Id', exported.reportId);
      res.set('X-Report-Format', exported.format);
      res.set('X-Report-Row-Count', String(exported.rowCount));
      res.set('X-Expense-Sha256', exported.sha256);
      return res.status(200).send(exported.buffer);
    }

    return res.status(404).json({ error: 'Expenses route not found.' });
  } catch (err) {
    if (err?.status) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code || null
      });
    }
    return res.status(503).json({ error: 'Expenses service is temporarily unavailable.' });
  }
}

module.exports = {
  handle,
  normalizeSubPath,
  serializeAccessRecord,
  serializeAuditRecord
};
