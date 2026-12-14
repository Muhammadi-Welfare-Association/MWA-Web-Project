// UAT vs production Firestore collection router for Expenses Management (#67 / #68).
// Defaults strictly to UAT (`_expensesUat_*`) until formal production cutover sets
// MWA_EXPENSES_ENV=production.

const PRODUCTION_COLLECTIONS = Object.freeze({
  access: 'expenseAccess',
  expenses: 'expenses',
  settings: 'expenseSettings',
  suppliers: 'expenseSuppliers',
  budgets: 'expenseBudgets',
  purchaseRequests: 'expensePurchaseRequests',
  payeeVault: '_expensePayeeVault',
  bankImports: 'bankImports',
  bankTransactions: 'bankTransactions',
  exportJobs: 'expenseExportJobs',
  financeAudit: 'financeAudit',
  outbox: '_expenseOutbox'
});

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
  return isUatEnvironment(env) ? `_expensesUat_${key}` : PRODUCTION_COLLECTIONS[key];
}

module.exports = {
  PRODUCTION_COLLECTIONS,
  expensesEnvironment,
  isUatEnvironment,
  expensesCollection
};
