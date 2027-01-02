// Pure frontend model for MWA Expenses Management (#174 / VS-1).
// Defines the 11 Brief §4 workspace tabs, role/status metadata, role-filtered
// navigation, default tab resolution, and audit summary formatting.

export const ASSIGNABLE_ROLES = Object.freeze([
  'volunteer',
  'portfolio_manager',
  'treasurer',
  'president',
  'secretary',
  'auditor'
]);

export const OFFICE_BEARER_ROLES = Object.freeze(['treasurer', 'president', 'secretary']);

export const CLAIMANT_STATUSES = Object.freeze(['active', 'suspended', 'inactive']);

export const ROLE_META = Object.freeze({
  super_admin: {
    label: 'Super Admin',
    short: 'Super Admin',
    description:
      'Technical configuration, role management, backups, and audit visibility only (Separation-of-Duties locked from approvals/payments).',
    officeBearer: false
  },
  volunteer: {
    label: 'Volunteer Claimant',
    short: 'Volunteer',
    description: 'Submit, view, withdraw, and correct own expense claims via /expenses/.',
    officeBearer: false
  },
  portfolio_manager: {
    label: 'Portfolio Manager',
    short: 'Portfolio Mgr',
    description:
      'Review claims and purchase requests scoped to assigned MWA portfolios, and submit own claims.',
    officeBearer: false
  },
  treasurer: {
    label: 'Treasurer',
    short: 'Treasurer',
    description:
      'Office bearer: approve claims, initiate manual payments, reconcile bank statements, manage suppliers, payees, settings, and roles.',
    officeBearer: true
  },
  president: {
    label: 'President',
    short: 'President',
    description:
      'Office bearer: approve claims, generate restricted Bank Transfer Statements, verify payee bank details, and review reports/audit.',
    officeBearer: true
  },
  secretary: {
    label: 'Secretary',
    short: 'Secretary',
    description:
      'Office bearer: approve claims, generate restricted Bank Transfer Statements, verify payee bank details, and record EC evidence.',
    officeBearer: true
  },
  auditor: {
    label: 'Auditor',
    short: 'Auditor',
    description:
      'Read-only oversight across claims, evidence, reports, roles registry, and immutable financeAudit history.',
    officeBearer: false
  }
});

export const STATUS_META = Object.freeze({
  active: { label: 'Active', tone: 'active' },
  suspended: { label: 'Suspended', tone: 'suspended' },
  inactive: { label: 'Inactive', tone: 'inactive' }
});

// Brief §4 — 11 role-filtered workspace tabs.
export const WORKSPACE_TABS = Object.freeze([
  {
    id: 'overview',
    label: 'Overview',
    liveInSlice: 'VS-3',
    live: true,
    summary:
      'Operational KPIs, pending approval counts, bank reconciliation health banner, and quick actions.',
    requiredAnyCapabilities: null
  },
  {
    id: 'new-expense',
    label: 'New Expense',
    liveInSlice: 'VS-3',
    live: true,
    summary:
      'Submit a 3-mode expense claim (Personal Reimbursement, Direct Supplier Invoice, or MWA Paid / Petty Cash Acquittal) with receipt uploads or No-Receipt Declarations.',
    requiredAnyCapabilities: ['claims.submit']
  },
  {
    id: 'my-expenses',
    label: 'My Expenses',
    liveInSlice: 'VS-3',
    live: true,
    summary:
      'Track your submitted claims, status timelines, return/correction requests, and downloadable Certificates of Expense.',
    requiredAnyCapabilities: ['claims.read_own']
  },
  {
    id: 'pending-approvals',
    label: 'Pending Approvals',
    liveInSlice: 'VS-8',
    live: true,
    summary:
      'Portfolio Manager reviews, Office Bearer approvals, two-step constitutional authorisation evidence, and anti-self-approval safeguards.',
    requiredAnyCapabilities: ['claims.review_portfolio', 'claims.approve', 'claims.read_all']
  },
  {
    id: 'payments',
    label: 'Payments',
    liveInSlice: 'VS-10',
    live: true,
    summary:
      'Restricted vector Bank Transfer Statement PDFs, payee verification gates, manual payment initiation, and multi-claim allocations.',
    requiredAnyCapabilities: [
      'payments.initiate',
      'transfer_statements.generate_unmasked',
      'claims.read_all'
    ]
  },
  {
    id: 'bank-reconciliation',
    label: 'Bank Reconciliation',
    liveInSlice: 'VS-11',
    live: true,
    summary:
      'CBA NetBank & CommBiz CSV/XLSX upload wizard, multi-factor auto-matching, partial/grouped/split debit allocations, and reversals.',
    requiredAnyCapabilities: ['bank.import_reconcile', 'claims.read_all']
  },
  {
    id: 'suppliers',
    label: 'Suppliers',
    liveInSlice: 'VS-15',
    live: true,
    summary:
      'MWA supplier directory with ABN checksum validation, duplicate invoice detection, and dual-control payee bank verification.',
    requiredAnyCapabilities: ['suppliers.manage', 'claims.read_all']
  },
  {
    id: 'purchase-requests',
    label: 'Purchase Requests',
    liveInSlice: 'VS-16',
    live: true,
    summary:
      'Optional pre-spend purchase requests linked to portfolios, events, and downstream expense claims.',
    requiredAnyCapabilities: [
      'purchase_requests.review_portfolio',
      'claims.read_all',
      'claims.submit'
    ]
  },
  {
    id: 'budgets',
    label: 'Budgets',
    liveInSlice: 'VS-16',
    live: true,
    summary:
      'Three-level operational budget tracking across Annual, Portfolio, and Event allocations.',
    requiredAnyCapabilities: ['claims.read_portfolio', 'claims.read_all', 'settings.manage']
  },
  {
    id: 'reports',
    label: 'Reports',
    liveInSlice: 'VS-17',
    live: true,
    summary:
      'Filtered operational reports with full-dataset server vector PDF export and configurable OBA CSV/XLSX exports.',
    requiredAnyCapabilities: ['reports.read_filtered']
  },
  {
    id: 'settings',
    label: 'Settings & Backups',
    liveInSlice: 'VS-1',
    live: true,
    summary:
      'Manage Expenses roles, Volunteer claimant eligibility, approval policy thresholds, declaration templates, and R2 ZIP backups.',
    requiredAnyCapabilities: ['roles.manage', 'settings.manage', 'audit.read', 'backups.export']
  }
]);

export const SUPPLIER_STATUS_META = Object.freeze({
  active: { label: 'Active', tone: 'active' },
  inactive: { label: 'Inactive', tone: 'inactive' },
  archived: { label: 'Archived', tone: 'suspended' }
});

export const PAYEE_VERIFICATION_META = Object.freeze({
  verified: { label: 'Verified', tone: 'active' },
  pending_verification: { label: 'Pending verification', tone: 'uat' },
  suspended: { label: 'Suspended / Rejected', tone: 'suspended' },
  missing: { label: 'Not linked', tone: 'inactive' }
});

export const ABN_WEIGHTS = Object.freeze([10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);

export function formatAustralianAbn(raw) {
  if (raw == null) return '';
  const digits = String(raw).replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 5) return `${digits.slice(0, 2)} ${digits.slice(2)}`;
  if (digits.length <= 8) return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
  return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8, 11)}`;
}

export function validateAustralianAbnClient(raw) {
  if (raw == null || String(raw).trim() === '') {
    return { valid: true, empty: true, digits: null, formatted: '', error: '' };
  }
  const digits = String(raw).replace(/[\s-]+/g, '');
  if (!/^\d{11}$/.test(digits)) {
    return {
      valid: false,
      empty: false,
      digits: null,
      formatted: formatAustralianAbn(raw),
      error: 'ABN must be exactly 11 digits (e.g. 51 824 753 556).'
    };
  }
  const first = Number(digits[0]) - 1;
  let sum = first * ABN_WEIGHTS[0];
  for (let i = 1; i < 11; i += 1) {
    sum += Number(digits[i]) * ABN_WEIGHTS[i];
  }
  if (sum % 89 !== 0) {
    return {
      valid: false,
      empty: false,
      digits,
      formatted: formatAustralianAbn(digits),
      error: 'ABN failed the official ATO 11-digit modulus-89 checksum.'
    };
  }
  return {
    valid: true,
    empty: false,
    digits,
    formatted: formatAustralianAbn(digits),
    error: ''
  };
}

export const CLAIM_READ_CAPABILITIES = Object.freeze([
  'claims.read_own',
  'claims.read_portfolio',
  'claims.read_all'
]);

export function canReadOverviewClaims(principal) {
  const caps = principal?.capabilities || [];
  return CLAIM_READ_CAPABILITIES.some((cap) => caps.includes(cap));
}

export function canGenerateUnmaskedTransferStatement(principal) {
  if (!principal) return false;
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const caps = Array.isArray(principal.capabilities) ? principal.capabilities : [];
  return (
    roles.some((r) => OFFICE_BEARER_ROLES.includes(r)) &&
    caps.includes('transfer_statements.generate_unmasked')
  );
}

export function canInitiatePayments(principal) {
  if (!principal) return false;
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const caps = Array.isArray(principal.capabilities) ? principal.capabilities : [];
  return roles.includes('treasurer') && caps.includes('payments.initiate');
}

export function canManageBankReconciliation(principal) {
  if (!principal) return false;
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const caps = Array.isArray(principal.capabilities) ? principal.capabilities : [];
  return roles.includes('treasurer') && caps.includes('bank.import_reconcile');
}

export function canViewBankReconciliation(principal) {
  if (!principal) return false;
  const caps = Array.isArray(principal.capabilities) ? principal.capabilities : [];
  return caps.includes('bank.import_reconcile') || caps.includes('claims.read_all');
}

export function todaySydneyIsoDate(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function filterVisibleTabs(principal) {
  if (!principal) return [];
  const caps = new Set(principal.capabilities || []);
  return WORKSPACE_TABS.filter((tab) => {
    if (!tab.requiredAnyCapabilities) return true;
    return tab.requiredAnyCapabilities.some((cap) => caps.has(cap));
  });
}

export function resolveDefaultTab(visibleTabs, requestedTab = '', principal = null) {
  const clean = typeof requestedTab === 'string' ? requestedTab.trim().toLowerCase() : '';
  if (clean && visibleTabs.some((t) => t.id === clean)) return clean;
  if (principal && !canReadOverviewClaims(principal)) {
    const settingsTab = visibleTabs.find((t) => t.live && t.id === 'settings');
    if (settingsTab) return settingsTab.id;
    const altLiveTab = visibleTabs.find((t) => t.live && t.id !== 'overview');
    if (altLiveTab) return altLiveTab.id;
  }
  const liveTab = visibleTabs.find((t) => t.live);
  if (liveTab) return liveTab.id;
  return visibleTabs[0]?.id || 'overview';
}

export function formatRoleLabel(role) {
  return ROLE_META[role]?.label || role;
}

export function formatSydneyDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleString('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return date.toISOString();
  }
}

export function summarizeAuditChange(entry) {
  const after = entry?.after || {};
  const parts = [];
  if (after.status) parts.push(`Status: ${after.status}`);
  if (typeof after.claimantEligible === 'boolean') {
    parts.push(after.claimantEligible ? 'Claimant: Eligible' : 'Claimant: Disabled');
  }
  if (Array.isArray(after.roles)) {
    parts.push(
      `Roles: ${after.roles.length ? after.roles.map((r) => ROLE_META[r]?.short || r).join(', ') : 'None'}`
    );
  }
  if (Array.isArray(after.portfolioIds) && after.portfolioIds.length) {
    parts.push(`Portfolios: ${after.portfolioIds.join(', ')}`);
  }
  return parts.join(' · ') || 'Record updated';
}

export const DEFAULT_EXPENSE_CATEGORIES = Object.freeze([
  'Catering & Hospitality',
  'Venue & Equipment Hire',
  'Printing & Stationery',
  'Transport & Fuel',
  'Supplies & Consumables',
  'Utilities & Maintenance',
  'Software & Subscriptions',
  'Youth & Education Materials',
  'Other'
]);

export const SETTLEMENT_MODE_META = Object.freeze({
  personal_reimbursement: {
    label: 'Personal Reimbursement',
    short: 'Reimbursement',
    description: 'You paid personally and require reimbursement to your verified bank account.'
  },
  direct_supplier_invoice: {
    label: 'Direct Supplier Invoice',
    short: 'Supplier Invoice',
    description: 'Unpaid supplier invoice for MWA to pay directly to the supplier.'
  },
  already_paid_acquittal: {
    label: 'Already Paid / Petty Cash Acquittal',
    short: 'Acquittal',
    description: 'Already paid via MWA card or petty cash — recording evidence and acquittal only.'
  }
});

export const CLAIM_STATUS_META = Object.freeze({
  draft: { label: 'Draft', tone: 'inactive' },
  submitted: { label: 'Submitted', tone: 'uat' },
  returned_for_correction: { label: 'Returned for Correction', tone: 'suspended' },
  under_portfolio_review: { label: 'Portfolio Review', tone: 'uat' },
  pending_approval: { label: 'Pending Approval', tone: 'uat' },
  approved: {
    label: 'Approved — Awaiting Payability Gate',
    shortLabel: 'Awaiting Gate',
    tone: 'uat'
  },
  payable: { label: 'Payable', shortLabel: 'Payable', tone: 'active' },
  payment_initiated: { label: 'Payment Initiated', tone: 'active' },
  partially_paid: { label: 'Partially Paid', tone: 'uat' },
  paid: { label: 'Paid', tone: 'active' },
  reconciled: { label: 'Reconciled', tone: 'active' },
  rejected: { label: 'Rejected', tone: 'suspended' },
  withdrawn: { label: 'Withdrawn', tone: 'inactive' },
  voided: { label: 'Voided', tone: 'inactive' }
});

// Pure integer-cents AUD parser/formatter (zero float multiplication).
export function parseAudDollarsToCents(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^\$?\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?$/.exec(trimmed);
  if (!match) return null;
  const dollars = match[1].replace(/,/g, '');
  if (dollars.length > 10) return null;
  const cents = (match[2] || '').padEnd(2, '0');
  return Number(dollars) * 100 + Number(cents);
}

export function formatAudCents(cents) {
  const n = Number.isSafeInteger(cents) ? cents : 0;
  const neg = n < 0;
  const abs = Math.abs(n);
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}$${whole}.${frac}`;
}

export function centsToInputString(cents) {
  const n = Number.isSafeInteger(cents) ? cents : 0;
  const abs = Math.abs(n);
  const whole = String(Math.trunc(abs / 100));
  const frac = String(abs % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

export function computeGst10Cents(amountCents) {
  const n = Number.isSafeInteger(amountCents) && amountCents > 0 ? amountCents : 0;
  return Math.floor((n + 5) / 11);
}

export const DEFAULT_UPLOAD_POLICY = Object.freeze({
  maxFileBytes: 10 * 1024 * 1024,
  maxFilesPerClaim: 10,
  maxTotalBytesPerClaim: 25 * 1024 * 1024
});

export const ATTACHMENT_KIND_META = Object.freeze({
  receipt: { label: 'Receipt', short: 'Receipt', userSelectable: true },
  tax_invoice: { label: 'Tax Invoice', short: 'Tax Invoice', userSelectable: true },
  supporting_document: {
    label: 'Supporting Document',
    short: 'Supporting Doc',
    userSelectable: true
  },
  no_receipt_certificate: {
    label: 'No-Receipt Certificate',
    short: 'Certificate',
    userSelectable: false
  },
  constitutional_evidence: {
    label: 'Constitutional Evidence',
    short: 'EC Evidence',
    userSelectable: false
  },
  bank_transfer_statement: {
    label: 'Restricted Bank Transfer Statement',
    short: 'Transfer Statement',
    userSelectable: false
  }
});

export const ALLOWED_UPLOAD_MIMES = Object.freeze([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif'
]);

export function inferClientMimeType(file) {
  const rawType = String(file?.type || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (rawType === 'image/jpg') return 'image/jpeg';
  if (rawType === 'image/heic-sequence') return 'image/heic';
  if (rawType === 'image/heif-sequence') return 'image/heif';
  if (ALLOWED_UPLOAD_MIMES.includes(rawType)) return rawType;

  const lowerName = String(file?.name || '')
    .trim()
    .toLowerCase();
  if (lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  if (lowerName.endsWith('.heic')) return 'image/heic';
  if (lowerName.endsWith('.heif')) return 'image/heif';
  return rawType;
}

export function formatFileBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const DEFAULT_DECLARATION_TEMPLATES = Object.freeze({
  id: 'declarationTemplates',
  version: 1,
  templateVersion: 'v1',
  variants: {
    personal_reimbursement: {
      variant: 'personal_reimbursement',
      templateVersion: 'v1',
      title: 'Certificate of Expense — Personal Reimbursement',
      shortLabel: 'Personal Reimbursement (No Receipt)',
      subtitle: 'Declaration for personal out-of-pocket expenditure without a supplier receipt',
      legalNotice:
        'I solemnly declare that I personally incurred and paid the exact Australian Dollar (AUD) expenditure detailed on this Certificate wholly and exclusively for the authorised charitable and operational activities of Muhammadi Welfare Association (MWA). I confirm that a tax invoice or supplier receipt was genuinely lost, damaged, or could not reasonably be obtained for the reason stated below, that this expense has not been and will not be claimed more than once, and that I understand making a false or misleading declaration is a serious breach of MWA governance and financial accountability policies.',
      reasonOptions: [
        'Lost or damaged receipt',
        'Supplier does not issue receipts (e.g. cash market / stall)',
        'Parking, toll, or unattended machine without receipt',
        'Small cash purchase / community incidental without receipt',
        'Other genuine circumstance'
      ],
      requireVendorName: true,
      requirePaymentMethod: true,
      paymentMethodLabel: 'How you paid personally (e.g. Personal debit card, Cash)'
    },
    direct_supplier_invoice: {
      variant: 'direct_supplier_invoice',
      templateVersion: 'v1',
      title: 'Certificate of Expense — Direct Supplier Obligation',
      shortLabel: 'Direct Supplier Obligation (No Tax Invoice)',
      subtitle: 'Declaration for an unpaid supplier obligation without a formal tax invoice',
      legalNotice:
        'I solemnly declare that the goods or services detailed on this Certificate were genuinely supplied and delivered to Muhammadi Welfare Association (MWA) by the named supplier/payee for authorised charitable or operational purposes. I confirm that a formal supplier tax invoice is unavailable for the reason stated below, that MWA has not yet paid this obligation, and that the stated AUD amount is true, accurate, and ready for independent Office Bearer review and constitutional authorisation prior to payment.',
      reasonOptions: [
        'Individual / community provider who does not issue formal tax invoices',
        'Invoice lost or unavailable (goods/services delivery independently confirmed)',
        'Small local tradesperson / casual service without formal invoice',
        'Other genuine circumstance'
      ],
      requireVendorName: true,
      requirePaymentMethod: false,
      paymentMethodLabel: 'Payment reference or delivery verification note (optional)'
    },
    already_paid_acquittal: {
      variant: 'already_paid_acquittal',
      templateVersion: 'v1',
      title: 'Certificate of Expense — MWA Paid / Petty Cash Acquittal',
      shortLabel: 'MWA Paid / Petty Cash Acquittal (No Receipt)',
      subtitle: 'Acquittal declaration for funds already disbursed from MWA accounts or petty cash',
      legalNotice:
        'I solemnly declare that the exact Australian Dollar (AUD) amount detailed on this Certificate was disbursed directly from Muhammadi Welfare Association (MWA) funds (MWA bank card, petty cash float, or direct MWA account) wholly and exclusively for authorised charitable or operational purposes. I confirm that a supplier receipt could not reasonably be obtained or was genuinely lost for the reason stated below, that no personal reimbursement is sought, and that this acquittal accurately accounts for the MWA funds expended.',
      reasonOptions: [
        'Lost or damaged receipt after MWA card / petty cash purchase',
        'Cash market / community stall with no receipt issued',
        'Parking, toll, or petty cash incidental without receipt',
        'Other genuine circumstance'
      ],
      requireVendorName: true,
      requirePaymentMethod: true,
      paymentMethodLabel: 'MWA payment source (e.g. MWA Debit Card, Petty Cash Float)'
    }
  }
});

export function isCertificateStale(attachment, { settlementMode, totalAmountCents }) {
  if (!attachment || attachment.kind !== 'no_receipt_certificate') return false;
  if ((attachment.status || 'active') !== 'active') return false;
  const decl = attachment.declaration;
  if (!decl) return false;
  return (
    decl.claimSettlementMode !== settlementMode ||
    Number(decl.claimTotalAmountCents) !== Number(totalAmountCents)
  );
}

export const NOTIFICATION_DELIVERY_META = Object.freeze({
  queued: { label: 'Queued', tone: 'uat' },
  sent: { label: 'Sent', tone: 'active' },
  action_required: { label: 'Action required', tone: 'suspended' },
  suppressed: { label: 'Suppressed', tone: 'inactive' }
});

export const ACTIVITY_ACTION_LABELS = Object.freeze({
  'claim.draft_created': 'Draft created',
  'claim.draft_updated': 'Draft updated',
  'claim.submitted': 'Claim submitted',
  'claim.resubmitted': 'Claim resubmitted',
  'claim.withdrawn': 'Claim withdrawn',
  'claim.portfolio_endorsed': 'Portfolio endorsed for approval',
  'claim.approval_recorded': 'Office Bearer approval recorded',
  'claim.returned': 'Returned for correction',
  'claim.rejected': 'Claim rejected',
  'claim.approved': 'Claim approved',
  'claim.constitutional_recorded': 'Constitutional evidence recorded',
  'claim.promoted_to_payable': 'Promoted to Payable (Gate satisfied)',
  'claim.payable_gated': 'Returned to Awaiting Payability Gate',
  'claim.payee_status_synced': 'Payee verification synced',
  'claim.payment_initiated': 'Payment initiated',
  'claim.partially_paid': 'Partial payment recorded',
  'claim.paid': 'Claim paid',
  'claim.reconciled': 'Claim bank-reconciled',
  'claim.partially_reconciled': 'Claim partially bank-reconciled',
  'claim.reconciliation_reversed': 'Claim reconciliation unlinked',
  'claim.payment_reversed': 'Payment reversed',
  'claim.no_receipt_certificate_generated': 'Certificate of Expense PDF generated',
  'claim.constitutional_evidence_uploaded': 'Constitutional evidence document attached',
  'attachment.uploaded': 'Receipt / document uploaded',
  'attachment.constitutional_evidence_uploaded': 'Constitutional evidence stored in R2',
  'attachment.certificate_generated': 'Certificate PDF stored',
  'attachment.removed': 'Draft attachment removed',
  'attachment.superseded': 'Attachment superseded (retained)',
  'report.exported': 'Operational report exported',
  'report.preset_created': 'OBA export preset created',
  'report.preset_updated': 'OBA export preset updated',
  'report.preset_archived': 'OBA export preset archived',
  'backup.job_started': 'R2 ZIP backup started',
  'backup.job_completed': 'R2 ZIP backup completed',
  'backup.job_failed': 'R2 ZIP backup failed',
  'backup.job_expired': 'Expired backup ZIP purged',
  'backup.zip_downloaded': 'Backup ZIP archive downloaded',
  'event.merged_relinked': 'Calendar event merged (expenses re-linked)',
  'payee.updated': 'Payee bank details updated',
  'payee.verified': 'Payee bank details verified',
  'payee.rejected': 'Payee bank details rejected',
  'access.updated': 'Expenses role updated',
  'approvalPolicy.updated': 'Approval policy updated',
  'transferStatement.generated': 'Restricted Bank Transfer Statement PDF generated',
  'payment.initiated': 'Manual payment initiated',
  'payment.allocated': 'Manual payment recorded (paid)',
  'payment.marked_paid': 'Payment marked as disbursed',
  'payment.reconciled': 'Payment bank-reconciled',
  'payment.reconciliation_reversed': 'Payment reconciliation unlinked',
  'payment.reversed': 'Manual payment reversed',
  'bankImport.completed': 'Bank statement imported',
  'bankImport.voided': 'Bank statement import voided',
  'bankTransaction.reconciled': 'Bank debit matched & reconciled',
  'bankTransaction.partially_allocated': 'Bank debit partially allocated',
  'bankTransaction.reconciliation_reversed': 'Bank debit match unlinked',
  'bankTransaction.excluded': 'Bank debit excluded (non-expense)',
  'bankTransaction.unexcluded': 'Excluded bank debit restored',
  'bankAccount.created': 'MWA bank account configured',
  'bankAccount.updated': 'MWA bank account mapping updated',
  'reminderSettings.updated': 'Monthly reminder thresholds updated',
  'monthlyReminder.evaluated': 'Monthly reconciliation reminder evaluated'
});

export const BANK_PRESET_META = Object.freeze({
  cba_netbank_csv: {
    label: 'Commonwealth Bank — NetBank CSV (4-column headerless)',
    shortLabel: 'CBA NetBank CSV',
    institution: 'CBA',
    primary: true,
    supportsXlsx: false
  },
  cba_commbiz: {
    label: 'Commonwealth Bank — CommBiz CSV / XLSX',
    shortLabel: 'CBA CommBiz',
    institution: 'CBA',
    primary: true,
    supportsXlsx: true
  },
  westpac: {
    label: 'Westpac — Live / Corporate CSV & XLSX',
    shortLabel: 'Westpac',
    institution: 'Westpac',
    primary: false,
    supportsXlsx: true
  },
  nab: {
    label: 'NAB — Internet Banking / NAB Connect CSV & XLSX',
    shortLabel: 'NAB',
    institution: 'NAB',
    primary: false,
    supportsXlsx: true
  },
  anz: {
    label: 'ANZ — Internet Banking / Transactive CSV & XLSX',
    shortLabel: 'ANZ',
    institution: 'ANZ',
    primary: false,
    supportsXlsx: true
  },
  stgeorge: {
    label: 'St.George — Internet Banking CSV & XLSX',
    shortLabel: 'St.George',
    institution: 'St.George',
    primary: false,
    supportsXlsx: true
  },
  custom: {
    label: 'Custom Column Mapping (Saveable per Account)',
    shortLabel: 'Custom Mapping',
    institution: 'Custom',
    primary: false,
    supportsXlsx: true
  }
});

export const BANK_RECONCILIATION_STATUS_META = Object.freeze({
  unmatched: { label: 'Unmatched Debit', shortLabel: 'Unmatched', tone: 'uat' },
  suggested: { label: 'Suggested Match', shortLabel: 'Suggested', tone: 'uat' },
  partially_matched: { label: 'Partially Matched', shortLabel: 'Partial', tone: 'uat' },
  reconciled: { label: 'Reconciled', shortLabel: 'Reconciled', tone: 'active' },
  excluded: { label: 'Excluded (Non-Expense)', shortLabel: 'Excluded', tone: 'inactive' },
  reversed: { label: 'Voided / Reversed', shortLabel: 'Voided', tone: 'suspended' }
});

export const BANK_IMPORT_STATUS_META = Object.freeze({
  staged: { label: 'Staged', tone: 'uat' },
  completed: { label: 'Completed', tone: 'active' },
  voided: { label: 'Voided', tone: 'suspended' }
});

export const BANK_RECONCILIATION_SUBVIEWS = Object.freeze([
  {
    id: 'reconciliation_queue',
    label: 'Reconciliation Queue'
  },
  {
    id: 'transactions',
    label: 'Bank Register (All)'
  },
  {
    id: 'upload_wizard',
    label: 'Upload Statement Wizard'
  },
  {
    id: 'imports_accounts',
    label: 'Import History & Accounts'
  }
]);

export const RECONCILIATION_QUEUE_BUCKETS = Object.freeze([
  {
    id: 'suggested',
    label: 'Suggested Matches',
    emptyText: 'No unmatched bank debits currently have automated match suggestions.'
  },
  {
    id: 'unmatched',
    label: 'Unmatched Debits',
    emptyText: 'All active bank debits either have suggestions, are reconciled, or are excluded.'
  },
  {
    id: 'partially_matched',
    label: 'Partially Matched',
    emptyText: 'No bank debits are currently partially allocated.'
  },
  {
    id: 'reconciled',
    label: 'Reconciled',
    emptyText: 'No bank debits have been reconciled yet.'
  },
  {
    id: 'excluded',
    label: 'Excluded',
    emptyText: 'No non-expense bank debits have been excluded.'
  }
]);

export const RECONCILIATION_EXCLUSION_CATEGORIES = Object.freeze([
  {
    id: 'bank_fee',
    label: 'Bank Fee / Account Charge'
  },
  {
    id: 'internal_transfer',
    label: 'Internal Account Transfer'
  },
  {
    id: 'tax_statutory',
    label: 'Tax / Statutory Remittance'
  },
  {
    id: 'non_expense_other',
    label: 'Non-Expense / Other Debit'
  }
]);

export const PAYMENT_STATUS_META = Object.freeze({
  initiated: { label: 'Payment Initiated', shortLabel: 'Initiated', tone: 'uat' },
  allocated: { label: 'Paid / Disbursed', shortLabel: 'Paid', tone: 'active' },
  reconciled: { label: 'Bank Reconciled', shortLabel: 'Reconciled', tone: 'active' },
  reversed: { label: 'Reversed', shortLabel: 'Reversed', tone: 'suspended' },
  voided: { label: 'Voided', shortLabel: 'Voided', tone: 'inactive' }
});

export const PAYMENT_SUBVIEWS = Object.freeze([
  {
    id: 'ready_to_pay',
    label: 'Ready to Pay & Statements'
  },
  {
    id: 'payment_history',
    label: 'Payment History & Audit'
  }
]);

export function formatActivityActionLabel(action) {
  if (!action) return 'Activity';
  return ACTIVITY_ACTION_LABELS[action] || String(action);
}

export const DEFAULT_APPROVAL_POLICY_CLIENT = Object.freeze({
  id: 'default-v1',
  policyVersion: 1,
  active: true,
  twoOfficeBearerThresholdCents: 50000,
  ecResolutionThresholdCents: 50000,
  dualSignatoryThresholdCents: 20000,
  bands: [
    {
      id: 'band_1',
      label: 'Minor Operational (<= $100)',
      minCents: 0,
      maxCents: 10000,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: true,
      requiresEcResolution: false,
      requiresDualPaymentAuthority: false
    },
    {
      id: 'band_2',
      label: 'Standard Operational ($100.01 - $500)',
      minCents: 10001,
      maxCents: 50000,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: true,
      requiresEcResolution: false,
      requiresDualPaymentAuthority: true
    },
    {
      id: 'band_3',
      label: 'Executive Committee ($500.01 - $2,000)',
      minCents: 50001,
      maxCents: 200000,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: false,
      requiresEcResolution: true,
      requiresDualPaymentAuthority: true
    },
    {
      id: 'band_4',
      label: 'Major Expenditure (> $2,000)',
      minCents: 200001,
      maxCents: null,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: false,
      requiresEcResolution: true,
      requiresDualPaymentAuthority: true
    }
  ]
});

export function centsToDollarInput(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n) || n < 0) return '0.00';
  return (Math.round(n) / 100).toFixed(2);
}

export function evaluatePolicyGatePreview(
  amountCents,
  settlementMode = 'personal_reimbursement',
  policy = DEFAULT_APPROVAL_POLICY_CLIENT
) {
  const safeAmount = Math.max(0, Math.round(Number(amountCents) || 0));
  const bands =
    Array.isArray(policy?.bands) && policy.bands.length
      ? policy.bands
      : DEFAULT_APPROVAL_POLICY_CLIENT.bands;
  const matchedBand =
    bands.find((b) => {
      const min = Number(b.minCents ?? 0);
      const max = b.maxCents === null || b.maxCents === undefined ? Infinity : Number(b.maxCents);
      return safeAmount >= min && safeAmount <= max;
    }) || bands[bands.length - 1];

  const requiresPayout = settlementMode !== 'already_paid_acquittal';
  const ecThreshold = Number(policy?.ecResolutionThresholdCents ?? 50000);
  const twoObThreshold = Number(policy?.twoOfficeBearerThresholdCents ?? 50000);
  const dualPayThreshold = Number(policy?.dualSignatoryThresholdCents ?? 20000);

  const requiresEcResolution =
    safeAmount > ecThreshold || Boolean(matchedBand?.requiresEcResolution);
  const requiresDualPayment =
    requiresPayout &&
    (safeAmount > dualPayThreshold || Boolean(matchedBand?.requiresDualPaymentAuthority));

  return {
    policyVersion: Number(policy?.policyVersion ?? 1),
    matchedBand,
    requiresPayout,
    requiresEcResolution,
    requiresDualPayment,
    twoOfficeBearerThresholdCents: twoObThreshold,
    ecResolutionThresholdCents: ecThreshold,
    dualSignatoryThresholdCents: dualPayThreshold
  };
}

export const APPROVAL_DECISION_LABELS = Object.freeze({
  portfolio_endorsed: 'Portfolio Endorsed',
  approved: 'Office Bearer Approved',
  returned: 'Returned for Correction',
  rejected: 'Rejected',
  constitutional_recorded: 'Constitutional Evidence Recorded',
  voided: 'Voided'
});

export const APPROVAL_QUEUE_VIEWS = Object.freeze([
  {
    id: 'needs_review',
    label: 'Needs Review',
    countKey: 'needsReview',
    emptyText: 'No submitted claims are currently awaiting Portfolio or Office Bearer review.'
  },
  {
    id: 'awaiting_gate',
    label: 'Approved — Awaiting Gate',
    countKey: 'awaitingGate',
    emptyText:
      'No approved claims are blocked on Constitutional Evidence or Payee Bank Verification.'
  },
  {
    id: 'payable',
    label: 'Payable / Ready',
    countKey: 'payable',
    emptyText: 'No claims are currently in Payable status.'
  },
  {
    id: 'all',
    label: 'All Claims',
    countKey: 'all',
    emptyText: 'No submitted or processed claims are visible for your role scope.'
  }
]);

export const PURCHASE_REQUEST_STATUS_META = Object.freeze({
  draft: { label: 'Draft', tone: 'inactive' },
  submitted: { label: 'Submitted', tone: 'uat' },
  endorsed: { label: 'PM Endorsed', tone: 'uat' },
  approved: { label: 'Approved', tone: 'active' },
  rejected: { label: 'Rejected', tone: 'suspended' },
  converted: { label: 'Converted to Claim', tone: 'active' },
  voided: { label: 'Voided', tone: 'inactive' }
});

export const BUDGET_SCOPE_META = Object.freeze({
  annual: { label: 'Annual', description: 'Whole-of-MWA financial year operational ceiling' },
  portfolio: { label: 'Portfolio', description: 'Department / portfolio financial year budget' },
  event: { label: 'Calendar Event', description: 'Specific MWA event operational budget' }
});

export const BUDGET_STATUS_META = Object.freeze({
  draft: { label: 'Draft', tone: 'inactive' },
  active: { label: 'Active', tone: 'active' },
  closed: { label: 'Closed', tone: 'inactive' },
  voided: { label: 'Voided', tone: 'suspended' }
});

export const BUDGET_ALERT_META = Object.freeze({
  healthy: { label: 'On track', tone: 'active' },
  warning: { label: 'Near limit (>=80%)', tone: 'uat' },
  over: { label: 'Over budget (>100%)', tone: 'suspended' }
});

export function computeCurrentAuFinancialYearClient(now = new Date()) {
  const iso = todaySydneyIsoDate(now);
  const [y, m] = iso.split('-').map(Number);
  const startYear = m >= 7 ? y : y - 1;
  const shortEnd = String((startYear + 1) % 100).padStart(2, '0');
  return `FY${startYear}-${shortEnd}`;
}

export function buildAuFinancialYearOptions(baseDate = new Date()) {
  const iso = todaySydneyIsoDate(baseDate);
  const [y, m] = iso.split('-').map(Number);
  const startYear = m >= 7 ? y : y - 1;
  const years = [];
  for (let delta = -1; delta <= 1; delta += 1) {
    const sy = startYear + delta;
    years.push(`FY${sy}-${String((sy + 1) % 100).padStart(2, '0')}`);
  }
  return years;
}

export function canManageBudgets(principal) {
  return Boolean(principal?.capabilities?.includes('settings.manage'));
}

export const REPORT_RECONCILIATION_FILTERS = Object.freeze([
  { id: 'all', label: 'All Reconciliation States' },
  { id: 'unreconciled', label: 'Unreconciled (Any)' },
  { id: 'paid_unreconciled', label: 'Paid — Awaiting Bank Match' },
  { id: 'partially_reconciled', label: 'Partially Reconciled' },
  { id: 'reconciled', label: 'Reconciled' }
]);

export const REPORT_RECONCILIATION_META = Object.freeze({
  unreconciled: { label: 'Unreconciled', tone: 'inactive' },
  paid_unreconciled: { label: 'Paid (Unreconciled)', tone: 'uat' },
  partially_reconciled: { label: 'Partially Reconciled', tone: 'uat' },
  reconciled: { label: 'Reconciled', tone: 'active' }
});

export function canViewFilteredReports(principal) {
  return Boolean(principal?.capabilities?.includes('reports.read_filtered'));
}

export function canManageObaPresets(principal) {
  return Boolean(principal?.capabilities?.includes('settings.manage'));
}

export const BACKUP_JOB_STATE_META = Object.freeze({
  queued: { label: 'Queued', tone: 'uat' },
  running: { label: 'Building ZIP…', tone: 'uat' },
  completed: { label: 'Ready to Download', tone: 'active' },
  failed: { label: 'Failed', tone: 'suspended' },
  expired: { label: 'Expired', tone: 'inactive' }
});

export function canManageBackups(principal) {
  return Boolean(principal?.capabilities?.includes('backups.export'));
}

export function canViewBackupHistory(principal) {
  return Boolean(
    principal?.capabilities?.includes('backups.export') ||
    principal?.capabilities?.includes('audit.read')
  );
}
