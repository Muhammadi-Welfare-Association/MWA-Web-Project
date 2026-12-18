const test = require('node:test');
const assert = require('node:assert/strict');
const { OWNER_EMAIL } = require('./adminAccess');
const {
  expensesEnvironment,
  isUatEnvironment,
  expensesCollection
} = require('./expensesNamespace');
const {
  CAPABILITIES,
  buildPrincipal,
  canPerform,
  validateRoleAssignment
} = require('./expensesRbac');
const {
  resolveExpensesPrincipal,
  upsertExpensesAccess,
  assertCapability
} = require('./expensesAccess');

function createMockDb(initialRecords = {}) {
  const records = { ...initialRecords };
  let auditSeq = 0;
  const db = {
    records,
    doc: (path) => ({
      path,
      get: async () => ({
        exists: Object.hasOwn(records, path),
        data: () => records[path]
      })
    }),
    collection: (name) => ({
      doc: () => ({ path: `${name}/audit-${++auditSeq}` })
    }),
    runTransaction: async (fn) =>
      fn({
        get: (r) => r.get(),
        set: (r, v) => {
          records[r.path] = v;
        },
        update: (r, v) => {
          records[r.path] = { ...records[r.path], ...v };
        }
      })
  };
  return db;
}

test('expensesNamespace defaults to UAT collections and switches to prod only on explicit env', () => {
  assert.equal(expensesEnvironment({}), 'uat');
  assert.equal(isUatEnvironment({}), true);
  assert.equal(expensesCollection('access', {}), '_expensesUat_access');
  assert.equal(expensesCollection('financeAudit', {}), '_expensesUat_financeAudit');

  assert.equal(expensesEnvironment({ MWA_EXPENSES_ENV: 'production' }), 'production');
  assert.equal(isUatEnvironment({ MWA_EXPENSES_ENV: 'production' }), false);
  assert.equal(expensesCollection('access', { MWA_EXPENSES_ENV: 'production' }), 'expenseAccess');
  assert.equal(
    expensesCollection('financeAudit', { MWA_EXPENSES_ENV: 'production' }),
    'financeAudit'
  );
  assert.throws(() => expensesCollection('unknownKey', {}), /Unknown Expenses collection key/);
});

test('Super Admin is server-blocked (403) from approvals, payments, and unmasked transfer statements unless explicitly holding an office-bearer role', () => {
  const superOnly = buildPrincipal({
    uid: 'owner-uid',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null
  });
  assert.deepEqual(superOnly.roles, ['super_admin']);
  assert.equal(canPerform(superOnly, CAPABILITIES.SETTINGS_MANAGE).allowed, true);
  assert.equal(canPerform(superOnly, CAPABILITIES.ROLES_MANAGE).allowed, true);
  assert.equal(canPerform(superOnly, CAPABILITIES.BACKUPS_EXPORT).allowed, true);

  for (const lockedCap of [
    CAPABILITIES.CLAIMS_APPROVE,
    CAPABILITIES.PAYMENTS_INITIATE,
    CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED,
    CAPABILITIES.BANK_IMPORT_RECONCILE
  ]) {
    const res = canPerform(superOnly, lockedCap, {
      claim: { claimantUid: 'vol-1', claimantEmail: 'vol@example.org' }
    });
    assert.equal(res.allowed, false);
    assert.equal(res.status, 403);
    assert.equal(res.reason, 'super-admin-sod-blocked');
  }

  // When Super Admin explicitly holds treasurer role, office-bearer actions succeed
  // EXCEPT self-approval, which remains strictly blocked.
  const superTreasurer = buildPrincipal({
    uid: 'owner-uid',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
  });
  assert.equal(
    canPerform(superTreasurer, CAPABILITIES.CLAIMS_APPROVE, {
      claim: { claimantUid: 'vol-1', claimantEmail: 'vol@example.org' }
    }).allowed,
    true
  );
  assert.equal(
    canPerform(superTreasurer, CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED).allowed,
    true
  );
  assert.equal(canPerform(superTreasurer, CAPABILITIES.PAYMENTS_INITIATE).allowed, true);

  const selfApprove = canPerform(superTreasurer, CAPABILITIES.CLAIMS_APPROVE, {
    claim: { claimantUid: 'owner-uid', claimantEmail: OWNER_EMAIL }
  });
  assert.equal(selfApprove.allowed, false);
  assert.equal(selfApprove.status, 403);
  assert.equal(selfApprove.reason, 'self-approval-blocked');
});

test('non-owner adminAllowlist user fails closed with zero financial capabilities until explicitly assigned an Expenses role', () => {
  const unassignedAdmin = buildPrincipal({
    uid: 'admin-2',
    email: 'staff@example.org',
    isAdmin: true,
    accessDoc: null
  });
  assert.deepEqual(unassignedAdmin.roles, []);
  assert.deepEqual(unassignedAdmin.capabilities, []);
  assert.equal(canPerform(unassignedAdmin, CAPABILITIES.CLAIMS_SUBMIT).allowed, false);
  assert.equal(canPerform(unassignedAdmin, CAPABILITIES.CLAIMS_APPROVE).allowed, false);
  assert.equal(canPerform(unassignedAdmin, CAPABILITIES.SETTINGS_MANAGE).allowed, false);
});

test('volunteer, portfolio_manager, president, secretary, and auditor enforce exact role boundaries', () => {
  const volunteer = buildPrincipal({
    uid: 'vol-1',
    email: 'vol@example.org',
    isAdmin: false,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
  });
  assert.equal(volunteer.isExpenseClaimant, true);
  assert.equal(canPerform(volunteer, CAPABILITIES.CLAIMS_SUBMIT).allowed, true);
  assert.equal(
    canPerform(volunteer, CAPABILITIES.CLAIMS_READ_OWN, {
      claim: { claimantUid: 'vol-1', claimantEmail: 'vol@example.org' }
    }).allowed,
    true
  );
  assert.equal(
    canPerform(volunteer, CAPABILITIES.CLAIMS_READ_OWN, {
      claim: { claimantUid: 'vol-2', claimantEmail: 'other@example.org' }
    }).status,
    403
  );
  assert.equal(canPerform(volunteer, CAPABILITIES.CLAIMS_APPROVE).status, 403);
  assert.equal(canPerform(volunteer, CAPABILITIES.PAYMENTS_INITIATE).status, 403);

  const pm = buildPrincipal({
    uid: 'pm-1',
    email: 'pm@example.org',
    isAdmin: false,
    accessDoc: {
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['youth', 'education']
    }
  });
  assert.equal(
    canPerform(pm, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO, { portfolioId: 'youth' }).allowed,
    true
  );
  assert.equal(
    canPerform(pm, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO, { portfolioId: 'facilities' }).status,
    403
  );
  assert.equal(canPerform(pm, CAPABILITIES.CLAIMS_APPROVE).status, 403);

  const president = buildPrincipal({
    uid: 'pres-1',
    email: 'president@example.org',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['president'] }
  });
  assert.equal(
    canPerform(president, CAPABILITIES.CLAIMS_APPROVE, {
      claim: { claimantUid: 'vol-1', claimantEmail: 'vol@example.org' }
    }).allowed,
    true
  );
  assert.equal(
    canPerform(president, CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED).allowed,
    true
  );
  assert.equal(canPerform(president, CAPABILITIES.PAYMENTS_INITIATE).status, 403);
  assert.equal(canPerform(president, CAPABILITIES.BACKUPS_EXPORT).status, 403);

  const auditor = buildPrincipal({
    uid: 'aud-1',
    email: 'auditor@example.org',
    isAdmin: false,
    accessDoc: { status: 'active', claimantEligible: false, roles: ['auditor'] }
  });
  assert.equal(canPerform(auditor, CAPABILITIES.CLAIMS_READ_ALL).allowed, true);
  assert.equal(canPerform(auditor, CAPABILITIES.AUDIT_READ).allowed, true);
  assert.equal(canPerform(auditor, CAPABILITIES.CLAIMS_SUBMIT).status, 403);
  assert.equal(canPerform(auditor, CAPABILITIES.CLAIMS_APPROVE).status, 403);
  assert.equal(canPerform(auditor, CAPABILITIES.PAYMENTS_INITIATE).status, 403);
  assert.equal(canPerform(auditor, CAPABILITIES.SETTINGS_MANAGE).status, 403);
});

test('inactive or suspended volunteers immediately lose claim submission access', () => {
  const suspended = buildPrincipal({
    uid: 'vol-1',
    email: 'vol@example.org',
    isAdmin: false,
    accessDoc: { status: 'suspended', claimantEligible: true, roles: ['volunteer'] }
  });
  assert.equal(suspended.isExpenseClaimant, false);
  const submitRes = canPerform(suspended, CAPABILITIES.CLAIMS_SUBMIT);
  assert.equal(submitRes.allowed, false);
  assert.equal(submitRes.status, 403);
  assert.equal(submitRes.reason, 'claimant-inactive');
  assert.throws(
    () => assertCapability(suspended, CAPABILITIES.CLAIMS_SUBMIT),
    (err) => err.status === 403
  );
});

test('anti-self-escalation blocks treasurer from granting themselves president/secretary while allowing super_admin', () => {
  const treasurer = buildPrincipal({
    uid: 'tr-1',
    email: 'treasurer@example.org',
    isAdmin: true,
    accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
  });
  const selfEscalate = validateRoleAssignment({
    actor: treasurer,
    targetEmail: 'treasurer@example.org',
    nextRoles: ['treasurer', 'president'],
    nextStatus: 'active',
    nextClaimantEligible: true,
    nextPortfolioIds: []
  });
  assert.equal(selfEscalate.allowed, false);
  assert.equal(selfEscalate.status, 403);
  assert.equal(selfEscalate.reason, 'self-escalation-blocked');

  const superAdmin = buildPrincipal({
    uid: 'owner-uid',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null
  });
  const ownerAssign = validateRoleAssignment({
    actor: superAdmin,
    targetEmail: 'treasurer@example.org',
    nextRoles: ['treasurer'],
    nextStatus: 'active',
    nextClaimantEligible: true,
    nextPortfolioIds: []
  });
  assert.equal(ownerAssign.allowed, true);
});

test('resolveExpensesPrincipal enforces Google-only volunteer auth, UID binding, and sessionAllowed', async () => {
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: true },
    '_expensesUat_access/vol@example.org': {
      email: 'vol@example.org',
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 1
    }
  });

  // Password sign-in rejected for volunteer
  const pwRes = await resolveExpensesPrincipal(db, 'vol-uid-1', {
    email: 'vol@example.org',
    email_verified: true,
    firebase: { sign_in_provider: 'password' }
  });
  assert.equal(pwRes, null);

  // Verified Google sign-in succeeds and binds UID atomically
  const googleToken = {
    email: 'vol@example.org',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  };
  const okRes = await resolveExpensesPrincipal(db, 'vol-uid-1', googleToken);
  assert.ok(okRes);
  assert.equal(okRes.isExpenseClaimant, true);
  assert.equal(okRes.isAdmin, false);
  assert.equal(db.records['_expensesUat_access/vol@example.org'].uid, 'vol-uid-1');

  // Different UID rejected on mismatch
  const mismatch = await resolveExpensesPrincipal(db, 'vol-uid-other', googleToken);
  assert.equal(mismatch, null);
});

test('upsertExpensesAccess writes immutable financeAudit and resets sticky uid on reactivation', async () => {
  const db = createMockDb({
    '_expensesUat_access/vol@example.org': {
      email: 'vol@example.org',
      uid: 'old-deleted-uid',
      displayName: 'Volunteer One',
      status: 'suspended',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: [],
      revision: 2
    }
  });
  const superAdmin = buildPrincipal({
    uid: 'owner-uid',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null
  });

  const updated = await upsertExpensesAccess(db, {
    actor: superAdmin,
    email: 'vol@example.org',
    status: 'active',
    claimantEligible: true,
    roles: ['volunteer'],
    portfolioIds: [],
    expectedRevision: 2,
    note: 'Re-activated volunteer account'
  });

  assert.equal(updated.status, 'active');
  assert.equal(updated.uid, null);
  assert.equal(updated.revision, 3);
  const auditKeys = Object.keys(db.records).filter((k) =>
    k.startsWith('_expensesUat_financeAudit/')
  );
  assert.equal(auditKeys.length, 1);
  assert.equal(db.records[auditKeys[0]].action, 'access.updated');
  assert.equal(db.records[auditKeys[0]].before.status, 'suspended');
  assert.equal(db.records[auditKeys[0]].after.status, 'active');
});
