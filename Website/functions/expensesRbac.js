// Pure, server-side 6-role capability RBAC engine for Expenses Management (#67).
// Enforces fail-closed least privilege, Separation of Duties (SoD) for Super Admin,
// anti-self-approval, portfolio scoping, anti-self-escalation, and claimant status guards.

const { OWNER_EMAIL, normalizeEmail, isValidEmail } = require('./adminAccess');

const ASSIGNABLE_ROLES = Object.freeze([
  'volunteer',
  'portfolio_manager',
  'treasurer',
  'president',
  'secretary',
  'auditor'
]);

const ALL_ROLES = Object.freeze([...ASSIGNABLE_ROLES, 'super_admin']);
const OFFICE_BEARER_ROLES = Object.freeze(['treasurer', 'president', 'secretary']);
const CLAIMANT_STATUSES = Object.freeze(['active', 'suspended', 'inactive']);

const ASSIGNABLE_ROLE_SET = new Set(ASSIGNABLE_ROLES);
const OFFICE_BEARER_SET = new Set(OFFICE_BEARER_ROLES);
const STATUS_SET = new Set(CLAIMANT_STATUSES);

const CAPABILITIES = Object.freeze({
  CLAIMS_SUBMIT: 'claims.submit',
  CLAIMS_READ_OWN: 'claims.read_own',
  CLAIMS_WITHDRAW_OWN: 'claims.withdraw_own',
  CLAIMS_CORRECT_OWN: 'claims.correct_own',
  CLAIMS_READ_PORTFOLIO: 'claims.read_portfolio',
  CLAIMS_REVIEW_PORTFOLIO: 'claims.review_portfolio',
  PURCHASE_REQUESTS_REVIEW_PORTFOLIO: 'purchase_requests.review_portfolio',
  GOVERNANCE_RECORD_EC_EVIDENCE: 'governance.record_ec_evidence',
  CLAIMS_READ_ALL: 'claims.read_all',
  CLAIMS_APPROVE: 'claims.approve',
  TRANSFER_STATEMENTS_GENERATE_UNMASKED: 'transfer_statements.generate_unmasked',
  REPORTS_READ_FILTERED: 'reports.read_filtered',
  PAYMENTS_INITIATE: 'payments.initiate',
  BANK_IMPORT_RECONCILE: 'bank.import_reconcile',
  SUPPLIERS_MANAGE: 'suppliers.manage',
  PAYEES_MANAGE: 'payees.manage',
  PAYEES_VERIFY: 'payees.verify',
  SETTINGS_MANAGE: 'settings.manage',
  ROLES_MANAGE: 'roles.manage',
  BACKUPS_EXPORT: 'backups.export',
  AUDIT_READ: 'audit.read',
  EVIDENCE_READ_ALL: 'evidence.read_all'
});

const ROLE_CAPABILITIES = Object.freeze({
  volunteer: Object.freeze([
    CAPABILITIES.CLAIMS_SUBMIT,
    CAPABILITIES.CLAIMS_READ_OWN,
    CAPABILITIES.CLAIMS_WITHDRAW_OWN,
    CAPABILITIES.CLAIMS_CORRECT_OWN
  ]),
  portfolio_manager: Object.freeze([
    CAPABILITIES.CLAIMS_SUBMIT,
    CAPABILITIES.CLAIMS_READ_OWN,
    CAPABILITIES.CLAIMS_WITHDRAW_OWN,
    CAPABILITIES.CLAIMS_CORRECT_OWN,
    CAPABILITIES.CLAIMS_READ_PORTFOLIO,
    CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO,
    CAPABILITIES.PURCHASE_REQUESTS_REVIEW_PORTFOLIO,
    CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE
  ]),
  treasurer: Object.freeze([
    CAPABILITIES.CLAIMS_SUBMIT,
    CAPABILITIES.CLAIMS_READ_OWN,
    CAPABILITIES.CLAIMS_WITHDRAW_OWN,
    CAPABILITIES.CLAIMS_CORRECT_OWN,
    CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE,
    CAPABILITIES.CLAIMS_READ_ALL,
    CAPABILITIES.CLAIMS_APPROVE,
    CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED,
    CAPABILITIES.REPORTS_READ_FILTERED,
    CAPABILITIES.PAYMENTS_INITIATE,
    CAPABILITIES.BANK_IMPORT_RECONCILE,
    CAPABILITIES.SUPPLIERS_MANAGE,
    CAPABILITIES.PAYEES_MANAGE,
    CAPABILITIES.PAYEES_VERIFY,
    CAPABILITIES.SETTINGS_MANAGE,
    CAPABILITIES.ROLES_MANAGE,
    CAPABILITIES.BACKUPS_EXPORT,
    CAPABILITIES.AUDIT_READ,
    CAPABILITIES.EVIDENCE_READ_ALL
  ]),
  president: Object.freeze([
    CAPABILITIES.CLAIMS_SUBMIT,
    CAPABILITIES.CLAIMS_READ_OWN,
    CAPABILITIES.CLAIMS_WITHDRAW_OWN,
    CAPABILITIES.CLAIMS_CORRECT_OWN,
    CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE,
    CAPABILITIES.CLAIMS_READ_ALL,
    CAPABILITIES.CLAIMS_APPROVE,
    CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED,
    CAPABILITIES.REPORTS_READ_FILTERED,
    CAPABILITIES.PAYEES_VERIFY,
    CAPABILITIES.AUDIT_READ,
    CAPABILITIES.EVIDENCE_READ_ALL
  ]),
  secretary: Object.freeze([
    CAPABILITIES.CLAIMS_SUBMIT,
    CAPABILITIES.CLAIMS_READ_OWN,
    CAPABILITIES.CLAIMS_WITHDRAW_OWN,
    CAPABILITIES.CLAIMS_CORRECT_OWN,
    CAPABILITIES.GOVERNANCE_RECORD_EC_EVIDENCE,
    CAPABILITIES.CLAIMS_READ_ALL,
    CAPABILITIES.CLAIMS_APPROVE,
    CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED,
    CAPABILITIES.REPORTS_READ_FILTERED,
    CAPABILITIES.PAYEES_VERIFY,
    CAPABILITIES.AUDIT_READ,
    CAPABILITIES.EVIDENCE_READ_ALL
  ]),
  auditor: Object.freeze([
    CAPABILITIES.CLAIMS_READ_ALL,
    CAPABILITIES.REPORTS_READ_FILTERED,
    CAPABILITIES.AUDIT_READ,
    CAPABILITIES.EVIDENCE_READ_ALL
  ]),
  // Hard Separation-of-Duties lock: super_admin receives technical configuration,
  // role management, audit visibility, and backups ONLY — never automatic financial
  // approval, payment initiation, or unmasked Bank Transfer Statements.
  super_admin: Object.freeze([
    CAPABILITIES.SETTINGS_MANAGE,
    CAPABILITIES.ROLES_MANAGE,
    CAPABILITIES.BACKUPS_EXPORT,
    CAPABILITIES.AUDIT_READ
  ])
});

const CLAIMANT_SUBMISSION_CAPABILITIES = new Set([
  CAPABILITIES.CLAIMS_SUBMIT,
  CAPABILITIES.CLAIMS_WITHDRAW_OWN,
  CAPABILITIES.CLAIMS_CORRECT_OWN
]);

const OWN_CLAIM_CAPABILITIES = new Set([
  CAPABILITIES.CLAIMS_READ_OWN,
  CAPABILITIES.CLAIMS_WITHDRAW_OWN,
  CAPABILITIES.CLAIMS_CORRECT_OWN
]);

const PORTFOLIO_SCOPED_CAPABILITIES = new Set([
  CAPABILITIES.CLAIMS_READ_PORTFOLIO,
  CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO,
  CAPABILITIES.PURCHASE_REQUESTS_REVIEW_PORTFOLIO
]);

const SOD_LOCKED_CAPABILITIES = new Set([
  CAPABILITIES.CLAIMS_APPROVE,
  CAPABILITIES.PAYMENTS_INITIATE,
  CAPABILITIES.TRANSFER_STATEMENTS_GENERATE_UNMASKED,
  CAPABILITIES.BANK_IMPORT_RECONCILE
]);

function validateRoles(roles) {
  if (!Array.isArray(roles)) throw new Error('Roles must be an array.');
  const clean = [];
  for (const role of roles) {
    if (typeof role !== 'string' || !ASSIGNABLE_ROLE_SET.has(role)) {
      throw new Error(`Invalid Expenses role: ${String(role)}`);
    }
    if (!clean.includes(role)) clean.push(role);
  }
  return ASSIGNABLE_ROLES.filter((r) => clean.includes(r));
}

function validateStatus(status) {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (!STATUS_SET.has(normalized)) {
    throw new Error('Status must be active, suspended, or inactive.');
  }
  return normalized;
}

function validatePortfolioIds(portfolioIds) {
  if (portfolioIds == null) return [];
  if (!Array.isArray(portfolioIds)) throw new Error('portfolioIds must be an array.');
  const clean = [];
  for (const id of portfolioIds) {
    if (typeof id !== 'string') throw new Error('Each portfolioId must be a string.');
    const trimmed = id.trim();
    if (!trimmed || trimmed.length > 100 || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
      throw new Error(`Invalid portfolioId: ${trimmed}`);
    }
    if (!clean.includes(trimmed)) clean.push(trimmed);
  }
  return clean;
}

function isActiveRecord(accessDoc) {
  return !!accessDoc && accessDoc.status === 'active';
}

function resolveEffectiveRoles({ email, accessDoc }) {
  const normalized = normalizeEmail(email);
  const roles = [];
  if (normalized === OWNER_EMAIL) roles.push('super_admin');
  if (isActiveRecord(accessDoc) && Array.isArray(accessDoc.roles)) {
    for (const role of ASSIGNABLE_ROLES) {
      if (accessDoc.roles.includes(role) && !roles.includes(role)) {
        roles.push(role);
      }
    }
  }
  return roles;
}

function computeCapabilities({ roles, status, claimantEligible }) {
  const caps = new Set();
  const active = status === 'active';
  for (const role of roles || []) {
    const roleCaps = ROLE_CAPABILITIES[role];
    if (!roleCaps) continue;
    for (const cap of roleCaps) {
      if (CLAIMANT_SUBMISSION_CAPABILITIES.has(cap) && (!active || claimantEligible !== true)) {
        continue;
      }
      caps.add(cap);
    }
  }
  return Array.from(caps);
}

function buildPrincipal({ uid, email, isAdmin = false, accessDoc = null, environment = 'uat' }) {
  const normalizedEmail = normalizeEmail(email);
  const isOwner = normalizedEmail === OWNER_EMAIL;
  const status = accessDoc?.status || (isOwner ? 'active' : 'inactive');
  const active = isActiveRecord(accessDoc);
  const roles = resolveEffectiveRoles({ email: normalizedEmail, accessDoc });
  const portfolioIds =
    active && Array.isArray(accessDoc.portfolioIds)
      ? accessDoc.portfolioIds.filter((id) => typeof id === 'string' && id.trim())
      : [];
  const claimantEligible = active && accessDoc.claimantEligible === true;
  const capabilities = computeCapabilities({
    roles,
    status: active ? 'active' : status,
    claimantEligible
  });
  const hasOfficeBearerRole = roles.some((r) => OFFICE_BEARER_SET.has(r));
  const isExpenseClaimant = !isAdmin && active && (claimantEligible || roles.includes('volunteer'));

  return {
    uid: uid || null,
    email: normalizedEmail,
    isOwner,
    isAdmin: !!isAdmin,
    isExpenseClaimant,
    status,
    claimantEligible,
    roles,
    portfolioIds,
    hasOfficeBearerRole,
    capabilities,
    environment
  };
}

function isSameClaimant(principal, claim) {
  if (!principal || !claim) return false;
  if (claim.claimantUid && principal.uid && claim.claimantUid === principal.uid) return true;
  const claimEmail = normalizeEmail(claim.claimantEmail);
  return !!claimEmail && claimEmail === normalizeEmail(principal.email);
}

function canPerform(principal, capability, context = {}) {
  if (!principal || !principal.email) {
    return { allowed: false, status: 403, reason: 'unauthenticated' };
  }

  const roles = principal.roles || [];
  const caps = new Set(principal.capabilities || []);

  // Hard Separation-of-Duties lock for Super Admin without an explicit office-bearer role.
  if (SOD_LOCKED_CAPABILITIES.has(capability)) {
    const isSuperOnly = roles.includes('super_admin') && !principal.hasOfficeBearerRole;
    if (isSuperOnly) {
      return {
        allowed: false,
        status: 403,
        reason: 'super-admin-sod-blocked'
      };
    }
  }

  if (!caps.has(capability)) {
    if (CLAIMANT_SUBMISSION_CAPABILITIES.has(capability) && principal.status !== 'active') {
      return { allowed: false, status: 403, reason: 'claimant-inactive' };
    }
    return { allowed: false, status: 403, reason: 'missing-capability' };
  }

  // Own-claim ownership check (volunteers cannot read/withdraw/correct other claimants' records).
  if (OWN_CLAIM_CAPABILITIES.has(capability) && context.claim) {
    if (!isSameClaimant(principal, context.claim)) {
      return { allowed: false, status: 403, reason: 'other-claimant-record' };
    }
  }

  // Anti-self-approval rule (applies even to Treasurer / President / Secretary).
  if (capability === CAPABILITIES.CLAIMS_APPROVE && context.claim) {
    if (isSameClaimant(principal, context.claim)) {
      return { allowed: false, status: 403, reason: 'self-approval-blocked' };
    }
  }

  // Dual-control payee bank verification rule.
  if (capability === CAPABILITIES.PAYEES_VERIFY && context.payee) {
    if (
      (context.payee.editedByUid && context.payee.editedByUid === principal.uid) ||
      (context.payee.editedByEmail &&
        normalizeEmail(context.payee.editedByEmail) === normalizeEmail(principal.email))
    ) {
      return { allowed: false, status: 403, reason: 'self-payee-verification-blocked' };
    }
  }

  // Portfolio Manager scoping check.
  if (PORTFOLIO_SCOPED_CAPABILITIES.has(capability) && context.portfolioId) {
    const allowedPortfolios = principal.portfolioIds || [];
    if (!allowedPortfolios.includes(context.portfolioId)) {
      return { allowed: false, status: 403, reason: 'portfolio-out-of-scope' };
    }
  }

  return { allowed: true, status: 200 };
}

function validateRoleAssignment({
  actor,
  targetEmail,
  nextRoles,
  nextStatus,
  nextClaimantEligible,
  nextPortfolioIds
}) {
  const perm = canPerform(actor, CAPABILITIES.ROLES_MANAGE);
  if (!perm.allowed) {
    return { allowed: false, status: 403, reason: perm.reason };
  }
  const email = normalizeEmail(targetEmail);
  if (!isValidEmail(email)) {
    return { allowed: false, status: 400, reason: 'invalid-email' };
  }
  let roles, status, portfolioIds;
  try {
    roles = validateRoles(nextRoles);
    status = validateStatus(nextStatus);
    portfolioIds = validatePortfolioIds(nextPortfolioIds);
  } catch (err) {
    return { allowed: false, status: 400, reason: err.message };
  }
  const claimantEligible = Boolean(nextClaimantEligible);

  // Anti-self-escalation: non-super_admin (e.g. treasurer) cannot grant themselves
  // additional office-bearer roles they do not already hold.
  const actorIsSuperAdmin = (actor.roles || []).includes('super_admin');
  if (!actorIsSuperAdmin && email === normalizeEmail(actor.email)) {
    const actorCurrentRoles = new Set(actor.roles || []);
    const addedOfficeBearer = roles.some(
      (r) => OFFICE_BEARER_SET.has(r) && !actorCurrentRoles.has(r)
    );
    if (addedOfficeBearer) {
      return { allowed: false, status: 403, reason: 'self-escalation-blocked' };
    }
  }

  return {
    allowed: true,
    status: 200,
    normalized: {
      email,
      roles,
      status,
      claimantEligible,
      portfolioIds
    }
  };
}

module.exports = {
  ASSIGNABLE_ROLES,
  ALL_ROLES,
  OFFICE_BEARER_ROLES,
  CLAIMANT_STATUSES,
  CAPABILITIES,
  ROLE_CAPABILITIES,
  validateRoles,
  validateStatus,
  validatePortfolioIds,
  isActiveRecord,
  resolveEffectiveRoles,
  computeCapabilities,
  buildPrincipal,
  canPerform,
  validateRoleAssignment
};
