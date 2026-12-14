const test = require('node:test');
const assert = require('node:assert/strict');
const { OWNER_EMAIL } = require('./adminAccess');
const {
  expensesAccessCollection,
  isActiveClaimant,
  resolveExpenseClaimant
} = require('./expenseClaimant');

function createMockDb(initial = {}) {
  const records = { ...initial };
  return {
    records,
    doc: (path) => ({
      path,
      get: async () => ({
        exists: Object.hasOwn(records, path),
        data: () => records[path]
      })
    }),
    runTransaction: async (fn) =>
      fn({
        get: (r) => r.get(),
        update: (r, v) => {
          records[r.path] = { ...records[r.path], ...v };
        }
      })
  };
}

test('expenseClaimant resolves active verified Google volunteer, binds UID, and rejects mismatch/admin/inactive', async () => {
  assert.equal(expensesAccessCollection({}), '_expensesUat_access');
  assert.equal(expensesAccessCollection({ MWA_EXPENSES_ENV: 'production' }), 'expenseAccess');
  assert.equal(isActiveClaimant({ status: 'active', claimantEligible: true }), true);
  assert.equal(isActiveClaimant({ status: 'suspended', claimantEligible: true }), false);
  assert.equal(isActiveClaimant({ status: 'inactive', roles: ['volunteer'] }), false);

  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: true },
    '_expensesUat_access/vol@example.org': {
      email: 'vol@example.org',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer']
    }
  });

  // Unverified email rejected
  assert.equal(
    await resolveExpenseClaimant(db, 'u1', {
      email: 'vol@example.org',
      email_verified: false,
      firebase: { sign_in_provider: 'google.com' }
    }),
    null
  );

  // Password sign-in rejected (Google-only for volunteers)
  assert.equal(
    await resolveExpenseClaimant(db, 'u1', {
      email: 'vol@example.org',
      email_verified: true,
      firebase: { sign_in_provider: 'password' }
    }),
    null
  );

  // Verified Google sign-in succeeds and binds UID
  const googleToken = {
    email: 'vol@example.org',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  };
  const granted = await resolveExpenseClaimant(db, 'u1', googleToken);
  assert.ok(granted);
  assert.equal(granted.expenseClaimant, true);
  assert.equal(granted.environment, 'uat');
  assert.equal(db.records['_expensesUat_access/vol@example.org'].uid, 'u1');

  // UID mismatch rejected
  assert.equal(await resolveExpenseClaimant(db, 'u2', googleToken), null);

  // Suspended volunteer immediately rejected
  db.records['_expensesUat_access/vol@example.org'].status = 'suspended';
  assert.equal(await resolveExpenseClaimant(db, 'u1', googleToken), null);

  // Re-activate, then confirm adminAllowlist takes precedence (never returns claimant bridge)
  db.records['_expensesUat_access/vol@example.org'].status = 'active';
  db.records['adminAllowlist/vol@example.org'] = { modules: [] };
  assert.equal(await resolveExpenseClaimant(db, 'u1', googleToken), null);

  // Owner never resolves as non-admin claimant
  assert.equal(
    await resolveExpenseClaimant(db, 'owner-uid', {
      email: OWNER_EMAIL,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }),
    null
  );
});
