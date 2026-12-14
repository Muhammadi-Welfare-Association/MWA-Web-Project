// UAT vs production Firestore collection router for Expenses Management (#67 / #68).
// Defaults strictly to UAT (`_expensesUat_*`) until formal production cutover sets
// MWA_EXPENSES_ENV=production. All 21 logical collections are flat top-level
// collections so UAT and production remain 100% physically isolated without
// Firestore collectionGroup collisions.

const PRODUCTION_COLLECTIONS = Object.freeze({
  access: 'expenseAccess',
  expenses: 'expenses',
  lineItems: 'expenseLineItems',
  attachments: 'expenseAttachments',
  approvalPolicies: 'expenseApprovalPolicies',
  approvalActions: 'expenseApprovalActions',
  purchaseRequests: 'expensePurchaseRequests',
  suppliers: 'expenseSuppliers',
  payeeVault: '_expensePayeeVault',
  payments: 'expensePayments',
  paymentAllocations: 'expensePaymentAllocations',
  bankImports: 'bankImports',
  bankTransactions: 'bankTransactions',
  reconciliationAllocations: 'reconciliationAllocations',
  budgets: 'expenseBudgets',
  budgetAllocations: 'expenseBudgetAllocations',
  financeAudit: 'financeAudit',
  settings: 'expenseSettings',
  exportJobs: 'expenseExportJobs',
  outbox: '_expenseOutbox',
  idempotency: '_expenseIdempotency'
});

const COLLECTION_KEYS = Object.freeze(Object.keys(PRODUCTION_COLLECTIONS));

const UAT_COLLECTIONS = Object.freeze(
  Object.fromEntries(COLLECTION_KEYS.map((key) => [key, `_expensesUat_${key}`]))
);

const ALL_EXPENSES_COLLECTION_NAMES = Object.freeze([
  ...COLLECTION_KEYS.flatMap((key) => [UAT_COLLECTIONS[key], PRODUCTION_COLLECTIONS[key]])
]);

function expensesEnvironment(env = process.env) {
  return String(env?.MWA_EXPENSES_ENV || '')
    .trim()
    .toLowerCase() === 'production'
    ? 'production'
    : 'uat';
}

function isUatEnvironment(env = process.env) {
  return expensesEnvironment(env) !== 'production';
}

function expensesCollection(key, env = process.env) {
  if (!Object.hasOwn(PRODUCTION_COLLECTIONS, key)) {
    throw new Error(`Unknown Expenses collection key: ${key}`);
  }
  return isUatEnvironment(env) ? UAT_COLLECTIONS[key] : PRODUCTION_COLLECTIONS[key];
}

function expensesCollections(env = process.env) {
  return isUatEnvironment(env) ? UAT_COLLECTIONS : PRODUCTION_COLLECTIONS;
}

module.exports = {
  COLLECTION_KEYS,
  PRODUCTION_COLLECTIONS,
  UAT_COLLECTIONS,
  ALL_EXPENSES_COLLECTION_NAMES,
  expensesEnvironment,
  isUatEnvironment,
  expensesCollection,
  expensesCollections
};
