import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BACKUP_JOB_STATE_META,
  BANK_IMPORT_STATUS_META,
  BANK_PRESET_META,
  BANK_RECONCILIATION_SUBVIEWS,
  DEFAULT_DECLARATION_TEMPLATES,
  PAYMENT_STATUS_META,
  PAYMENT_SUBVIEWS,
  REPORT_RECONCILIATION_FILTERS,
  WORKSPACE_TABS,
  canGenerateUnmaskedTransferStatement,
  canInitiatePayments,
  canManageBackups,
  canManageBankReconciliation,
  canManageObaPresets,
  canViewBackupHistory,
  canViewBankReconciliation,
  canViewFilteredReports,
  computeGst10Cents,
  filterVisibleTabs,
  formatActivityActionLabel,
  formatAudCents,
  formatAustralianAbn,
  formatFileBytes,
  inferClientMimeType,
  isCertificateStale,
  parseAudDollarsToCents,
  resolveDefaultTab,
  summarizeAuditChange,
  todaySydneyIsoDate,
  validateAustralianAbnClient
} from './expenses-model.mjs';
import { adminReturnTarget } from './admin-entry-route.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = await build({
  stdin: {
    contents: `
      export { default as AdminEntry } from './website/AdminEntry.jsx';
      export { default as ExpensesEntry } from './website/ExpensesEntry.jsx';
      export { default as TreasurerDashboard } from './website/TreasurerDashboard.jsx';
      export { default as ExpensesAdmin } from './website/ExpensesAdmin.jsx';
      export { default as ExpensesRolesSettings } from './website/ExpensesRolesSettings.jsx';
      export { default as ExpensesPayeeBankForm } from './website/ExpensesPayeeBankForm.jsx';
      export { default as ExpensesPayeeVerification } from './website/ExpensesPayeeVerification.jsx';
      export { default as ExpensesOverview } from './website/ExpensesOverview.jsx';
      export { default as ExpensesApprovalPolicies } from './website/ExpensesApprovalPolicies.jsx';
      export { default as ExpensesPendingApprovals } from './website/ExpensesPendingApprovals.jsx';
      export { default as ExpensesPayments } from './website/ExpensesPayments.jsx';
      export { default as ExpensesBankReconciliation } from './website/ExpensesBankReconciliation.jsx';
      export { default as ExpensesHealthBanner } from './website/ExpensesHealthBanner.jsx';
      export { default as ExpensesReminderSettings } from './website/ExpensesReminderSettings.jsx';
      export { default as ExpensesSuppliers } from './website/ExpensesSuppliers.jsx';
      export { default as ExpensesPurchaseRequests } from './website/ExpensesPurchaseRequests.jsx';
      export { default as ExpensesBudgets } from './website/ExpensesBudgets.jsx';
      export { default as ExpensesReports } from './website/ExpensesReports.jsx';
      export { default as ExpensesBackups } from './website/ExpensesBackups.jsx';
      export { default as ExpensesTransferStatementModal } from './website/ExpensesTransferStatementModal.jsx';
      export { default as ExpensesNewClaimForm } from './website/ExpensesNewClaimForm.jsx';
      export { default as ExpensesClaimsList } from './website/ExpensesClaimsList.jsx';
      export { default as ExpensesEvidenceViewer } from './website/ExpensesEvidenceViewer.jsx';
    `,
    resolveDir: root,
    loader: 'jsx'
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  plugins: [
    {
      name: 'expenses-fixtures',
      setup(builder) {
        builder.onResolve({ filter: /^@calendar\/contexts\/AuthContext\.jsx$/ }, () => ({
          path: 'auth',
          namespace: 'fixture'
        }));
        builder.onResolve({ filter: /^@calendar\/components\/AdminBackButton\.jsx$/ }, () => ({
          path: 'back',
          namespace: 'fixture'
        }));
        builder.onResolve({ filter: /^@calendar\/firebase\/firebase\.js$/ }, () => ({
          path: 'firebase',
          namespace: 'fixture'
        }));
        builder.onResolve({ filter: /^@mwa\/access$/ }, () => ({
          path: path.resolve(root, 'shared/module-access.js')
        }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: p }) => ({
          contents:
            p === 'auth'
              ? 'export const OWNER_EMAIL = "admin@muhammadiwelfare.org.au"; export const useAuth = () => globalThis.__expensesSession;'
              : p === 'firebase'
                ? 'export const auth = { currentUser: null }; export const db = null; export const firebaseConfigured = false;'
                : 'export default function AdminBackButton() { return null; }',
          loader: 'js'
        }));
        builder.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
      }
    }
  ]
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', output.outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports
);
const {
  AdminEntry,
  ExpensesEntry,
  TreasurerDashboard,
  ExpensesAdmin,
  ExpensesRolesSettings,
  ExpensesPayeeBankForm,
  ExpensesPayeeVerification,
  ExpensesOverview,
  ExpensesApprovalPolicies,
  ExpensesPendingApprovals,
  ExpensesPayments,
  ExpensesBankReconciliation,
  ExpensesHealthBanner,
  ExpensesReminderSettings,
  ExpensesSuppliers,
  ExpensesPurchaseRequests,
  ExpensesBudgets,
  ExpensesReports,
  ExpensesBackups,
  ExpensesTransferStatementModal,
  ExpensesNewClaimForm,
  ExpensesClaimsList,
  ExpensesEvidenceViewer
} = mod.exports;

test('AdminEntry blocks non-admin Expense Claimants (403) from Admin Console modules', () => {
  globalThis.location = { search: '?module=donations', pathname: '/admin-login' };
  globalThis.__expensesSession = {
    loading: false,
    isAdmin: false,
    isResponseViewer: false,
    isExpenseClaimant: true,
    user: { email: 'vol@example.org' }
  };
  const html = renderToStaticMarkup(React.createElement(AdminEntry));
  assert.match(html, /ACCESS RESTRICTED · 403/);
  assert.match(html, /Admin Console access is not permitted/);
  assert.match(html, /href="\/expenses\/"/);
});

test('ExpensesEntry renders Google-only sign-in when signed out and UAT Claimant shell when signed in', () => {
  globalThis.__expensesSession = {
    loading: false,
    isAdmin: false,
    isExpenseClaimant: false,
    user: null,
    authError: ''
  };
  const signedOutHtml = renderToStaticMarkup(React.createElement(ExpensesEntry));
  assert.match(signedOutHtml, /MWA · UAT TEST ENVIRONMENT/);
  assert.match(signedOutHtml, /Sign in with Google/);
  assert.doesNotMatch(signedOutHtml, /type="password"/);

  globalThis.__expensesSession = {
    loading: false,
    isAdmin: false,
    isExpenseClaimant: true,
    user: { email: 'vol@example.org' },
    authError: ''
  };
  const signedInHtml = renderToStaticMarkup(React.createElement(ExpensesEntry));
  assert.match(signedInHtml, /MWA · UAT TEST ENVIRONMENT/);
  assert.match(signedInHtml, /vol@example\.org/);
  assert.match(signedInHtml, /Active Volunteer Claimant/);
  assert.match(signedInHtml, /My Expenses/);
  assert.match(signedInHtml, /New Expense/);
  assert.match(signedInHtml, /Payee Bank Details/);
  assert.doesNotMatch(signedInHtml, /Open Admin Expenses/);
});

test('TreasurerDashboard renders clickable UAT Preview Expenses link for expenses-authorised admins', () => {
  globalThis.__expensesSession = {
    loading: false,
    isAdmin: true,
    canAccess: (id) => id === 'donations' || id === 'expenses',
    user: { email: 'treasurer@mwa.test' }
  };
  const html = renderToStaticMarkup(React.createElement(TreasurerDashboard));
  assert.match(html, /href="\/admin-login\?module=expenses"/);
  assert.match(html, /UAT Preview/);
});

test('ExpensesAdmin renders UAT banner when authorised and access alert when not authorised', () => {
  globalThis.location = { search: '?module=expenses', pathname: '/admin-login' };
  globalThis.__expensesSession = {
    loading: false,
    isAdmin: true,
    canAccess: () => false,
    user: { email: 'other@mwa.test' }
  };
  const deniedHtml = renderToStaticMarkup(React.createElement(ExpensesAdmin));
  assert.match(deniedHtml, /does not have access to Expenses Administration/);

  globalThis.__expensesSession = {
    loading: false,
    isAdmin: true,
    canAccess: (id) => id === 'expenses',
    user: { email: 'admin@muhammadiwelfare.org.au' }
  };
  const okHtml = renderToStaticMarkup(React.createElement(ExpensesAdmin));
  assert.match(okHtml, /MWA · UAT TEST ENVIRONMENT/);
  assert.match(okHtml, /UAT Preview · v1\.0/);
  assert.match(okHtml, /Expenses Administration/);
});

test('ExpensesOverview, ExpensesNewClaimForm, and ExpensesClaimsList render cleanly in SSR', () => {
  const noopApi = async () => ({ items: [], summary: null });
  const ovHtml = renderToStaticMarkup(
    React.createElement(ExpensesOverview, {
      api: noopApi,
      principal: {
        roles: ['treasurer'],
        capabilities: ['claims.read_all', 'claims.submit', 'roles.manage']
      },
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(ovHtml, /Expenses Overview/);
  assert.match(ovHtml, /Refresh/);

  const unassignedHtml = renderToStaticMarkup(
    React.createElement(ExpensesOverview, {
      api: noopApi,
      principal: { roles: [], capabilities: [] },
      portfolios: []
    })
  );
  assert.match(unassignedHtml, /No Expenses role assigned yet/);
  assert.doesNotMatch(unassignedHtml, /Loading live Expenses KPIs/);
  assert.doesNotMatch(unassignedHtml, /Refresh/);

  const sodHtml = renderToStaticMarkup(
    React.createElement(ExpensesOverview, {
      api: noopApi,
      principal: {
        roles: ['super_admin'],
        capabilities: ['settings.manage', 'roles.manage', 'backups.export', 'audit.read']
      },
      portfolios: [],
      onNavigateTab: () => {}
    })
  );
  assert.match(sodHtml, /Separation-of-Duties view/);
  assert.match(sodHtml, /Open Settings, Roles &amp; Payee Verification/);
  assert.doesNotMatch(sodHtml, /Loading live Expenses KPIs/);

  const formHtml = renderToStaticMarkup(
    React.createElement(ExpensesNewClaimForm, {
      api: noopApi,
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }],
      initialAttachments: [
        {
          id: 'att_heic_1',
          originalFileName: 'IMG_4021.HEIC',
          kind: 'receipt',
          status: 'active',
          mimeType: 'image/heic',
          sizeBytes: 1540200,
          sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
          hasPreview: true
        }
      ]
    })
  );
  assert.match(formHtml, /New Expense Claim/);
  assert.match(formHtml, /expenses-mode-card is-active/);
  assert.match(formHtml, /Personal Reimbursement/);
  assert.match(formHtml, /Direct Supplier Invoice/);
  assert.match(formHtml, /Already Paid \/ Petty Cash Acquittal/);
  assert.match(formHtml, /3\. Receipts &amp; Supporting Documents \(Private R2\)/);
  assert.match(formHtml, /Take Receipt Photo/);
  assert.match(formHtml, /capture="environment"/);
  assert.match(formHtml, /accept="image\/\*,\s*application\/pdf,\.heic,\.heif,\.pdf"/);
  assert.match(formHtml, /IMG_4021\.HEIC/);
  assert.match(formHtml, /HEIC WebP Preview/);
  assert.match(formHtml, /No receipt available — complete Statutory\/Expense Declaration/);

  assert.equal(Object.keys(DEFAULT_DECLARATION_TEMPLATES.variants).length, 3);
  const sampleCert = {
    id: 'att_cert_1',
    originalFileName: 'Certificate_of_Expense_EXP-FY2026-27-0011.pdf',
    kind: 'no_receipt_certificate',
    status: 'active',
    mimeType: 'application/pdf',
    sizeBytes: 18420,
    declaration: {
      templateVersion: 'v1',
      declarantName: 'Amina Hassan',
      reasonCode: 'Lost or damaged receipt',
      claimSettlementMode: 'personal_reimbursement',
      claimTotalAmountCents: 6500
    }
  };
  assert.equal(
    isCertificateStale(sampleCert, {
      settlementMode: 'personal_reimbursement',
      totalAmountCents: 6500
    }),
    false
  );
  assert.equal(
    isCertificateStale(sampleCert, {
      settlementMode: 'personal_reimbursement',
      totalAmountCents: 7000
    }),
    true
  );

  const certFormHtml = renderToStaticMarkup(
    React.createElement(ExpensesNewClaimForm, {
      api: noopApi,
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }],
      displayName: 'Amina Hassan',
      initialAttachments: [sampleCert]
    })
  );
  assert.match(certFormHtml, /Certificate PDF \(v1\)/);
  assert.match(
    certFormHtml,
    /Generate &amp; Preview Certificate PDF|Regenerate &amp; Preview Certificate PDF/
  );

  const viewerHtml = renderToStaticMarkup(
    React.createElement(ExpensesEvidenceViewer, {
      item: {
        type: 'stored',
        attachment: {
          id: 'att_pdf_1',
          originalFileName: 'Tax-Invoice-101.pdf',
          kind: 'tax_invoice',
          mimeType: 'application/pdf',
          sizeBytes: 84200,
          sha256: 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f',
          hasPreview: false
        }
      },
      onClose: () => {}
    })
  );
  assert.match(viewerHtml, /Tax-Invoice-101\.pdf/);
  assert.match(viewerHtml, /Download Untouched PDF/);

  const expensesCss = readFileSync(path.join(root, 'website/expenses.css'), 'utf8');
  assert.match(expensesCss, /\.expenses-check-row input\[type='radio'\]/);
  assert.match(expensesCss, /\.expenses-mode-card\.is-active/);
  assert.match(expensesCss, /\.expenses-dropzone/);
  assert.match(expensesCss, /\.expenses-viewer-frame/);

  const hostingCfg = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8'));
  const webSite = hostingCfg.hosting.find((h) => h.target === 'website');
  const docIdx = webSite.rewrites.findIndex((r) => r.source === '/api/expenses/documents/**');
  const expIdx = webSite.rewrites.findIndex((r) => r.source === '/api/expenses/**');
  assert.ok(
    docIdx >= 0 && docIdx < expIdx,
    'expensesDocumentsApi rewrite must precede expensesApi'
  );
  const csp = webSite.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /frame-src 'self' blob:/);
  const perm = webSite.headers[0].headers.find((h) => h.key === 'Permissions-Policy').value;
  assert.match(perm, /camera=\(\)/);

  const listHtml = renderToStaticMarkup(
    React.createElement(ExpensesClaimsList, {
      api: noopApi,
      scope: 'mine',
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(listHtml, /My Expense Claims/);
});

test('ExpensesPayeeBankForm and ExpensesPayeeVerification render cleanly in SSR', () => {
  const noopApi = async () => ({ item: null, items: [], canSubmit: true, canVerify: false });
  const bankHtml = renderToStaticMarkup(
    React.createElement(ExpensesPayeeBankForm, { api: noopApi, displayName: 'Volunteer' })
  );
  assert.match(bankHtml, /My Reimbursement Bank Details/);
  assert.match(bankHtml, /AES-256-GCM/);

  const audVerifyHtml = renderToStaticMarkup(
    React.createElement(ExpensesPayeeVerification, {
      api: noopApi,
      principal: { email: 'auditor@mwa.test', roles: ['auditor'], capabilities: ['audit.read'] }
    })
  );
  assert.match(audVerifyHtml, /Payee Bank Verification Queue/);
  assert.match(audVerifyHtml, /Read-only view/);
});

test('ExpensesRolesSettings renders Add person for managers and read-only notice for auditors', () => {
  const noopApi = async () => ({ items: [], portfolios: [], canManage: false });
  const managerHtml = renderToStaticMarkup(
    React.createElement(ExpensesRolesSettings, {
      api: noopApi,
      principal: {
        email: 'treasurer@mwa.test',
        roles: ['treasurer'],
        capabilities: ['roles.manage', 'audit.read']
      }
    })
  );
  assert.match(managerHtml, /Roles &amp; Volunteer Claimants/);
  assert.match(managerHtml, /Add person/);
  assert.match(managerHtml, /Immutable Access Audit History/);

  const auditorHtml = renderToStaticMarkup(
    React.createElement(ExpensesRolesSettings, {
      api: noopApi,
      principal: {
        email: 'auditor@mwa.test',
        roles: ['auditor'],
        capabilities: ['audit.read']
      }
    })
  );
  assert.match(auditorHtml, /Read-only view/);
  assert.doesNotMatch(auditorHtml, /Add person/);
});

test('expenses-model filters the 11 Brief §4 tabs by capability and routes SoD-only admins to Settings', () => {
  assert.equal(WORKSPACE_TABS.length, 11);

  const superPrincipal = {
    roles: ['super_admin'],
    capabilities: ['settings.manage', 'roles.manage', 'backups.export', 'audit.read']
  };
  const superTabs = filterVisibleTabs(superPrincipal);
  const superIds = superTabs.map((t) => t.id);
  assert.ok(superIds.includes('settings'));
  assert.ok(!superIds.includes('reports'));
  assert.ok(!superIds.includes('pending-approvals'));
  assert.ok(!superIds.includes('payments'));
  assert.equal(resolveDefaultTab(superTabs, '', superPrincipal), 'settings');
  assert.equal(resolveDefaultTab(superTabs, 'budgets', superPrincipal), 'budgets');

  const treasurerPrincipal = {
    roles: ['treasurer'],
    capabilities: ['claims.read_all', 'claims.submit', 'roles.manage']
  };
  const treasurerTabs = filterVisibleTabs(treasurerPrincipal);
  assert.equal(resolveDefaultTab(treasurerTabs, '', treasurerPrincipal), 'overview');

  const unassignedPrincipal = { roles: [], capabilities: [] };
  const unassignedTabs = filterVisibleTabs(unassignedPrincipal);
  assert.deepEqual(
    unassignedTabs.map((t) => t.id),
    ['overview']
  );
  assert.equal(resolveDefaultTab(unassignedTabs, '', unassignedPrincipal), 'overview');

  assert.equal(parseAudDollarsToCents('125.50'), 12550);
  assert.equal(parseAudDollarsToCents('$1,200.05'), 120005);
  assert.equal(parseAudDollarsToCents('abc'), null);
  assert.equal(formatAudCents(12550), '$125.50');
  assert.equal(computeGst10Cents(1100), 100);
  assert.equal(formatFileBytes(512), '512 B');
  assert.equal(formatFileBytes(2 * 1024 * 1024), '2.00 MB');
  assert.equal(inferClientMimeType({ name: 'IMG_001.HEIC', type: '' }), 'image/heic');
  assert.equal(
    inferClientMimeType({ name: 'inv.PDF', type: 'application/octet-stream' }),
    'application/pdf'
  );

  const summary = summarizeAuditChange({
    after: {
      status: 'active',
      claimantEligible: true,
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-events']
    }
  });
  assert.match(summary, /Status: active/);
  assert.match(summary, /Claimant: Eligible/);
  assert.match(summary, /Portfolio Mgr/);
  assert.match(summary, /dept-events/);
});

test('adminReturnTarget allows /admin-login?module=expenses and valid tab deep links', () => {
  assert.equal(adminReturnTarget('/admin-login?module=expenses'), '/admin-login?module=expenses');
  assert.equal(
    adminReturnTarget('/admin-login?module=expenses&tab=settings'),
    '/admin-login?module=expenses&tab=settings'
  );
  assert.equal(adminReturnTarget('/admin-login?module=expenses&tab=evil'), null);
});

test('adminModules.json keeps expenses feature-flagged live: false until formal UAT sign-off', () => {
  const catalog = JSON.parse(readFileSync(path.join(root, 'functions/adminModules.json'), 'utf8'));
  const expenses = catalog.modules.find((m) => m.id === 'expenses');
  assert.ok(expenses);
  assert.equal(expenses.live, false);
});

test('VS-6 notification delivery metadata and human-readable activity action labels work cleanly', async () => {
  const { NOTIFICATION_DELIVERY_META, formatActivityActionLabel } =
    await import('./expenses-model.mjs');
  assert.equal(NOTIFICATION_DELIVERY_META.queued.label, 'Queued');
  assert.equal(NOTIFICATION_DELIVERY_META.sent.label, 'Sent');
  assert.equal(NOTIFICATION_DELIVERY_META.action_required.label, 'Action required');
  assert.equal(NOTIFICATION_DELIVERY_META.suppressed.label, 'Suppressed');
  assert.equal(formatActivityActionLabel('claim.submitted'), 'Claim submitted');
  assert.equal(
    formatActivityActionLabel('claim.no_receipt_certificate_generated'),
    'Certificate of Expense PDF generated'
  );
  assert.equal(formatActivityActionLabel('custom.event'), 'custom.event');
});

test('VS-7 ExpensesApprovalPolicies SSR renders editable and read-only views and evaluatePolicyGatePreview matches bands', async () => {
  const noopApi = async () => ({ activePolicy: null, history: [] });
  const editHtml = renderToStaticMarkup(
    React.createElement(ExpensesApprovalPolicies, {
      api: noopApi,
      principal: { roles: ['treasurer'], capabilities: ['settings.manage', 'audit.read'] }
    })
  );
  assert.match(editHtml, /Approval Policies &amp; Constitutional Thresholds/);
  assert.match(editHtml, /Hard Governance Invariants/);
  assert.doesNotMatch(editHtml, /Read-only governance view/);

  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(ExpensesApprovalPolicies, {
      api: noopApi,
      principal: { roles: ['auditor'], capabilities: ['audit.read'] }
    })
  );
  assert.match(readOnlyHtml, /Read-only governance view/);

  const { evaluatePolicyGatePreview } = await import('./expenses-model.mjs');
  const preview = evaluatePolicyGatePreview(75000, 'personal_reimbursement');
  assert.equal(preview.matchedBand.id, 'band_3');
  assert.equal(preview.requiresEcResolution, true);
  assert.equal(preview.requiresDualPayment, true);
});

test('VS-8 ExpensesPendingApprovals SSR renders Office Bearer, Portfolio Manager, and read-only Auditor views cleanly', () => {
  const noopApi = async () => ({ items: [], counts: {}, activePolicy: null });
  const treasurerHtml = renderToStaticMarkup(
    React.createElement(ExpensesPendingApprovals, {
      api: noopApi,
      principal: {
        email: 'treasurer@mwa.test',
        roles: ['treasurer'],
        capabilities: [
          'claims.read_all',
          'claims.approve',
          'governance.record_ec_evidence',
          'audit.read'
        ]
      },
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(treasurerHtml, /Pending Approvals &amp; Constitutional Gate/);
  assert.match(treasurerHtml, /Needs Review/);
  assert.match(treasurerHtml, /Approved — Awaiting Gate/);
  assert.match(treasurerHtml, /Payable \/ Ready/);
  assert.doesNotMatch(treasurerHtml, /Read-only audit view/);

  const auditorHtml = renderToStaticMarkup(
    React.createElement(ExpensesPendingApprovals, {
      api: noopApi,
      principal: {
        email: 'auditor@mwa.test',
        roles: ['auditor'],
        capabilities: ['claims.read_all', 'audit.read']
      },
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(auditorHtml, /Read-only audit view/);

  const audTabs = filterVisibleTabs({
    roles: ['auditor'],
    capabilities: ['claims.read_all', 'audit.read', 'reports.read_filtered']
  });
  const pendingTab = audTabs.find((t) => t.id === 'pending-approvals');
  assert.ok(pendingTab);
  assert.equal(pendingTab.live, true);

  const volTabs = filterVisibleTabs({
    roles: ['volunteer'],
    capabilities: ['claims.submit', 'claims.read_own']
  });
  assert.ok(!volTabs.some((t) => t.id === 'pending-approvals'));

  const expensesCss = readFileSync(path.join(root, 'website/expenses.css'), 'utf8');
  assert.match(expensesCss, /\.expenses-table input\[type='checkbox'\]/);
  assert.match(expensesCss, /\.expenses-bulk-bar/);
});

test('VS-9 & VS-10 ExpensesPayments, ExpensesTransferStatementModal, ephemeral PDF viewer, and RBAC payment/statement guards render cleanly in SSR', () => {
  const noopApi = async () => ({
    totals: {
      evaluatedClaimCount: 0,
      payableClaimCount: 0,
      payablePayeeCount: 0,
      totalPayableCents: 0,
      excludedClaimCount: 0,
      totalExcludedCents: 0
    },
    payeeGroups: [],
    payableItems: [],
    acquittalItems: [],
    gatedExcludedItems: [],
    excludedItems: [],
    payments: [],
    items: []
  });

  const trPrincipal = {
    email: 'treasurer@mwa.test',
    roles: ['treasurer'],
    capabilities: [
      'claims.read_all',
      'claims.approve',
      'transfer_statements.generate_unmasked',
      'payments.initiate',
      'audit.read'
    ]
  };
  const prPrincipal = {
    email: 'president@mwa.test',
    roles: ['president'],
    capabilities: [
      'claims.read_all',
      'claims.approve',
      'transfer_statements.generate_unmasked',
      'audit.read'
    ]
  };
  const audPrincipal = {
    email: 'auditor@mwa.test',
    roles: ['auditor'],
    capabilities: ['claims.read_all', 'audit.read']
  };
  const superOnlyPrincipal = {
    email: 'admin@muhammadiwelfare.org.au',
    roles: ['super_admin'],
    capabilities: ['settings.manage', 'roles.manage', 'backups.export', 'audit.read']
  };

  assert.equal(canGenerateUnmaskedTransferStatement(trPrincipal), true);
  assert.equal(canGenerateUnmaskedTransferStatement(prPrincipal), true);
  assert.equal(canGenerateUnmaskedTransferStatement(audPrincipal), false);
  assert.equal(canGenerateUnmaskedTransferStatement(superOnlyPrincipal), false);

  assert.equal(canInitiatePayments(trPrincipal), true);
  assert.equal(canInitiatePayments(prPrincipal), false);
  assert.equal(canInitiatePayments(audPrincipal), false);
  assert.equal(canInitiatePayments(superOnlyPrincipal), false);

  assert.equal(PAYMENT_SUBVIEWS.length, 2);
  assert.equal(PAYMENT_STATUS_META.allocated.label, 'Paid / Disbursed');
  assert.equal(PAYMENT_STATUS_META.reversed.label, 'Reversed');
  assert.match(todaySydneyIsoDate(new Date('2026-12-18T00:00:00Z')), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(formatActivityActionLabel('payment.allocated'), 'Manual payment recorded (paid)');
  assert.equal(formatActivityActionLabel('payment.reversed'), 'Manual payment reversed');

  const paymentsTab = WORKSPACE_TABS.find((t) => t.id === 'payments');
  assert.ok(paymentsTab);
  assert.equal(paymentsTab.live, true);
  assert.equal(paymentsTab.liveInSlice, 'VS-10');

  const trPaymentsHtml = renderToStaticMarkup(
    React.createElement(ExpensesPayments, {
      api: noopApi,
      principal: trPrincipal,
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(trPaymentsHtml, /Payments &amp; Restricted Bank Transfer Statements/);
  assert.match(trPaymentsHtml, /Treasurer Payment &amp; Statement Access/);
  assert.match(trPaymentsHtml, /Ready to Pay &amp; Statements/);
  assert.match(trPaymentsHtml, /Payment History &amp; Audit/);
  assert.match(trPaymentsHtml, /Download Bank Transfer Statement PDF/);
  assert.doesNotMatch(trPaymentsHtml, /Scheduled for VS-10 \(#183\)/);
  assert.doesNotMatch(trPaymentsHtml, /Read-only masked oversight/);

  const prPaymentsHtml = renderToStaticMarkup(
    React.createElement(ExpensesPayments, {
      api: noopApi,
      principal: prPrincipal,
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(prPaymentsHtml, /Office-Bearer Statement Access/);
  assert.match(prPaymentsHtml, /Office-Bearer Statement &amp; Oversight Access/);
  assert.match(prPaymentsHtml, /Download Bank Transfer Statement PDF/);
  assert.doesNotMatch(prPaymentsHtml, /Record Manual Payment/);

  const audPaymentsHtml = renderToStaticMarkup(
    React.createElement(ExpensesPayments, {
      api: noopApi,
      principal: audPrincipal,
      portfolios: [{ id: 'dept-events', name: 'Events & Programs' }]
    })
  );
  assert.match(audPaymentsHtml, /Read-only masked oversight/);
  assert.match(audPaymentsHtml, /Masked Audit View Only/);
  assert.doesNotMatch(audPaymentsHtml, /Download Bank Transfer Statement PDF/);
  assert.doesNotMatch(audPaymentsHtml, /Record Manual Payment/);

  const modalHtml = renderToStaticMarkup(
    React.createElement(ExpensesTransferStatementModal, {
      api: noopApi,
      principal: trPrincipal,
      context: {
        title: 'Download Bank Transfer Statement PDF — EXP-FY2026-27-0004',
        claimIds: ['exp_0004']
      },
      onClose: () => {},
      onPreviewPdf: () => {}
    })
  );
  assert.match(modalHtml, /Restricted Office-Bearer Statement/);
  assert.match(modalHtml, /EXP-FY2026-27-0004/);
  assert.match(modalHtml, /Download Bank Transfer Statement PDF/);
  assert.match(modalHtml, /Download Full Payable Queue PDF/);

  const ephemeralViewerHtml = renderToStaticMarkup(
    React.createElement(ExpensesEvidenceViewer, {
      item: {
        type: 'ephemeral_pdf',
        blob: { size: 24800 },
        fileName: 'MWA-Bank-Transfer-Statement-BTS-20261216-ABCD.pdf',
        sha256: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
        kind: 'bank_transfer_statement'
      },
      onClose: () => {}
    })
  );
  assert.match(ephemeralViewerHtml, /MWA-Bank-Transfer-Statement-BTS-20261216-ABCD\.pdf/);
  assert.match(ephemeralViewerHtml, /Restricted Bank Transfer Statement/);
  assert.match(ephemeralViewerHtml, /Download Statement PDF/);
});

test('global SVG reset keeps inline icons on the same line with a standard gap (#245)', () => {
  const indexHtml = readFileSync(path.join(root, 'website/index.html'), 'utf8');
  assert.doesNotMatch(indexHtml, /img,svg\{[^}]*display:block/);
  assert.match(indexHtml, /img\{max-width:100%;display:block\}/);
  assert.match(
    indexHtml,
    /svg\{max-width:100%;display:inline-block;vertical-align:-.125em;flex-shrink:0\}/
  );
  assert.match(indexHtml, /\.hero-art svg\{display:block;/);
  assert.match(indexHtml, /\.path-art svg\{display:block;/);
  assert.match(indexHtml, /\.gallery-item svg,\.gallery-item img\{display:block;/);
  assert.match(indexHtml, /\.modal-art svg,\.modal-art img\{display:block;/);
  assert.match(indexHtml, /\.sun-journey svg\{display:block;/);

  const sharedCss = readFileSync(path.join(root, 'shared/admin-ui.css'), 'utf8');
  assert.match(sharedCss, /--mwa-icon-gap:/);
  assert.match(
    sharedCss,
    /svg\.lucide\{display:inline-block;vertical-align:-.125em;flex-shrink:0\}/
  );
  assert.match(sharedCss, />svg\.lucide\{margin-inline-end:var\(--mwa-icon-gap/);
});

test('ExpensesBankReconciliation renders upload wizard & canonical Bank Register for Treasurer and read-only oversight for President/Auditor while SoD-filtering Super Admin (VS-11)', () => {
  const noopApi = () => new Promise(() => {});
  const trPrincipal = {
    uid: 'tr-1',
    email: 'treasurer@muhammadiwelfare.org.au',
    roles: ['treasurer'],
    hasOfficeBearerRole: true,
    capabilities: ['bank.import_reconcile', 'claims.read_all', 'audit.read']
  };
  const audPrincipal = {
    uid: 'aud-1',
    email: 'auditor@muhammadiwelfare.org.au',
    roles: ['auditor'],
    hasOfficeBearerRole: false,
    capabilities: ['claims.read_all', 'audit.read']
  };
  const superOnlyPrincipal = {
    uid: 'owner-1',
    email: 'admin@muhammadiwelfare.org.au',
    roles: ['super_admin'],
    hasOfficeBearerRole: false,
    capabilities: ['settings.manage', 'roles.manage', 'backups.export', 'audit.read']
  };

  assert.equal(canManageBankReconciliation(trPrincipal), true);
  assert.equal(canManageBankReconciliation(audPrincipal), false);
  assert.equal(canManageBankReconciliation(superOnlyPrincipal), false);

  assert.equal(canViewBankReconciliation(trPrincipal), true);
  assert.equal(canViewBankReconciliation(audPrincipal), true);
  assert.equal(canViewBankReconciliation(superOnlyPrincipal), false);
  assert.equal(
    filterVisibleTabs(superOnlyPrincipal).some((t) => t.id === 'bank-reconciliation'),
    false
  );
  assert.equal(
    filterVisibleTabs(audPrincipal).some((t) => t.id === 'bank-reconciliation'),
    true
  );

  const bankTab = WORKSPACE_TABS.find((t) => t.id === 'bank-reconciliation');
  assert.ok(bankTab);
  assert.equal(bankTab.live, true);
  assert.equal(bankTab.liveInSlice, 'VS-11');
  assert.equal(BANK_RECONCILIATION_SUBVIEWS.length, 4);
  assert.equal(BANK_PRESET_META.cba_netbank_csv.primary, true);
  assert.equal(BANK_PRESET_META.cba_commbiz.supportsXlsx, true);
  assert.equal(BANK_IMPORT_STATUS_META.voided.label, 'Voided');
  assert.equal(formatActivityActionLabel('bankImport.completed'), 'Bank statement imported');

  const sampleWorkspace = {
    canManage: true,
    accountsVersion: 1,
    accounts: [
      {
        id: 'cba-operating',
        label: 'MWA CBA Operating Account',
        institution: 'CBA',
        maskedSuffix: '****1234',
        defaultPreset: 'cba_netbank_csv',
        status: 'active',
        customMapping: null
      }
    ],
    kpis: {
      activeTransactionCount: 2,
      unmatchedDebitCount: 1,
      unmatchedDebitCents: -14350,
      reconciledDebitCount: 0,
      reconciledDebitCents: 0,
      creditCount: 1,
      creditTotalCents: 25000,
      completedImportCount: 1,
      voidedImportCount: 0,
      latestTransactionDate: '2026-12-18'
    },
    imports: []
  };
  const sampleTransactions = [
    {
      id: 'btx-1',
      bankImportId: 'bimp-1',
      bankAccountId: 'cba-operating',
      bankAccountLabel: 'MWA CBA Operating Account',
      transactionDate: '2026-12-18',
      statementSequence: 1,
      fingerprint: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
      direction: 'debit',
      amountCents: -14350,
      runningBalanceCents: 500650,
      narrative: 'Transfer to xx6789 CommBank app EXP-FY2026-27-0009',
      reconciliationStatus: 'unmatched',
      financialYear: 'FY2026-27'
    },
    {
      id: 'btx-2',
      bankImportId: 'bimp-1',
      bankAccountId: 'cba-operating',
      bankAccountLabel: 'MWA CBA Operating Account',
      transactionDate: '2026-12-17',
      statementSequence: 0,
      fingerprint: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      direction: 'credit',
      amountCents: 25000,
      runningBalanceCents: 515000,
      narrative: 'DIRECT CREDIT COMMUNITY DONATION',
      reconciliationStatus: 'unmatched',
      financialYear: 'FY2026-27'
    }
  ];

  // Treasurer Upload Wizard SSR render
  const trWizardHtml = renderToStaticMarkup(
    React.createElement(ExpensesBankReconciliation, {
      api: noopApi,
      principal: trPrincipal,
      initialWorkspace: sampleWorkspace,
      initialTransactions: sampleTransactions,
      initialSubView: 'upload_wizard'
    })
  );
  assert.match(trWizardHtml, /Bank Reconciliation &amp; Canonical Bank Register/);
  assert.match(trWizardHtml, /Treasurer Import &amp; Reconcile Access/);
  assert.match(trWizardHtml, /Commonwealth Bank — NetBank CSV \(4-column headerless\)/);
  assert.match(trWizardHtml, /Commonwealth Bank — CommBiz CSV \/ XLSX/);
  assert.match(trWizardHtml, /Parse &amp; Preview Statement/);

  // Treasurer Canonical Bank Register SSR render
  const trRegisterHtml = renderToStaticMarkup(
    React.createElement(ExpensesBankReconciliation, {
      api: noopApi,
      principal: trPrincipal,
      initialWorkspace: sampleWorkspace,
      initialTransactions: sampleTransactions,
      initialSubView: 'transactions'
    })
  );
  assert.match(trRegisterHtml, /Transfer to xx6789 CommBank app EXP-FY2026-27-0009/);
  assert.match(trRegisterHtml, /-\$143\.50/);
  assert.match(trRegisterHtml, /\$5,006\.50/);
  assert.match(trRegisterHtml, /Credit \/ Deposit \(Non-Expense\)/);

  // VS-12 Reconciliation Queue SSR render (Treasurer vs Auditor read-only)
  const sampleQueue = {
    canManage: true,
    counts: {
      totalDebits: 1,
      suggested: 1,
      suggestedCents: 14350,
      unmatched: 0,
      unmatchedCents: 0,
      reconciled: 0,
      reconciledCents: 0,
      excluded: 0,
      excludedCents: 0
    },
    queues: {
      suggested: [
        {
          id: 'btx-1',
          bankAccountId: 'cba-operating',
          bankAccountLabel: 'MWA CBA Operating Account',
          transactionDate: '2026-12-18',
          amountCents: -14350,
          absAmountCents: 14350,
          narrative: 'Transfer to xx6789 CommBank app EXP-FY2026-27-0009',
          reconciliationStatus: 'unmatched',
          financialYear: 'FY2026-27',
          version: 1,
          suggestions: [
            {
              targetType: 'payment',
              targetId: 'pay-9',
              version: 1,
              status: 'initiated',
              paymentNumber: 'PAY-FY2026-27-0009',
              paymentReference: 'EXP-FY2026-27-0009',
              paymentDate: '2026-12-18',
              amountCents: 14350,
              payeeDisplayLabel: 'Ali Raza',
              claimCount: 1,
              claimNumbers: ['EXP-FY2026-27-0009'],
              score: 100,
              confidence: 'high',
              exactAmount: true,
              factors: [
                { key: 'exact_amount', label: 'Exact amount', points: 55 },
                { key: 'reference_match', label: 'Ref match (EXP-FY2026-27-0009)', points: 30 }
              ]
            }
          ],
          allocations: []
        }
      ],
      unmatched: [],
      reconciled: [],
      excluded: []
    },
    manualCandidates: { payments: [], claims: [] }
  };

  const trQueueHtml = renderToStaticMarkup(
    React.createElement(ExpensesBankReconciliation, {
      api: noopApi,
      principal: trPrincipal,
      initialWorkspace: sampleWorkspace,
      initialTransactions: sampleTransactions,
      initialQueue: sampleQueue,
      initialSubView: 'reconciliation_queue'
    })
  );
  assert.match(trQueueHtml, /Suggested Matches/);
  assert.match(trQueueHtml, /Partially Matched/);
  assert.match(trQueueHtml, /High · 100%/);
  assert.match(trQueueHtml, /PAY-FY2026-27-0009/);
  assert.match(trQueueHtml, /Confirm Match/);
  assert.match(trQueueHtml, /Split \/ Grouped Allocate/);
  assert.match(trQueueHtml, /Exclude Non-Expense/);

  const audQueueHtml = renderToStaticMarkup(
    React.createElement(ExpensesBankReconciliation, {
      api: noopApi,
      principal: audPrincipal,
      initialWorkspace: { ...sampleWorkspace, canManage: false },
      initialTransactions: sampleTransactions,
      initialQueue: { ...sampleQueue, canManage: false },
      initialSubView: 'reconciliation_queue'
    })
  );
  assert.match(audQueueHtml, /Read-only oversight mode/);
  assert.match(audQueueHtml, /PAY-FY2026-27-0009/);
  assert.doesNotMatch(audQueueHtml, /Confirm Match/);
  assert.doesNotMatch(audQueueHtml, /Split \/ Grouped Allocate/);
  assert.doesNotMatch(audQueueHtml, /Exclude Non-Expense/);

  // Auditor read-only oversight SSR render (hides Upload Statement Wizard)
  const audRegisterHtml = renderToStaticMarkup(
    React.createElement(ExpensesBankReconciliation, {
      api: noopApi,
      principal: audPrincipal,
      initialWorkspace: { ...sampleWorkspace, canManage: false },
      initialTransactions: sampleTransactions
    })
  );
  assert.match(audRegisterHtml, /Read-Only Register Oversight/);
  assert.match(audRegisterHtml, /Read-only oversight mode:/);
  assert.doesNotMatch(audRegisterHtml, /Upload Statement Wizard/);
});

test('VS-14 Reconciliation Health Banner & Monthly Reminder Settings SSR render (Treasurer editable vs Auditor read-only vs PM scoped)', () => {
  const noopApi = async () => ({});
  const attentionHealth = {
    visible: true,
    scope: 'organization',
    status: 'attention_required',
    totalActionItems: 4,
    schedule: {
      priorMonthKey: '2026-11',
      priorMonthLabel: 'November 2026',
      nextScheduledRunDate: '2027-01-04'
    },
    thresholds: {
      enabled: true,
      overdueApprovalDays: 7,
      paidUnreconciledGraceDays: 14,
      sendHealthyDigest: false
    },
    priorMonthUnmatchedDebits: {
      periodKey: '2026-11',
      periodLabel: 'November 2026',
      count: 2,
      totalCents: 17000,
      allUnmatchedCount: 3
    },
    paidUnreconciledClaims: {
      graceDays: 14,
      count: 1,
      totalCents: 25000
    },
    overdueApprovals: {
      thresholdDays: 7,
      count: 1,
      totalCents: 15000
    }
  };

  const bannerHtml = renderToStaticMarkup(
    React.createElement(ExpensesHealthBanner, {
      health: attentionHealth,
      context: 'overview',
      canSeeBankReconciliation: true,
      canSeeApprovals: true,
      canSeeSettings: true,
      onNavigateTab: () => {}
    })
  );
  assert.match(bannerHtml, /Reconciliation &amp; Approval Health — Action Required/);
  assert.match(bannerHtml, /Unmatched debits \(November 2026\)/);
  assert.match(bannerHtml, /\$170\.00/);
  assert.match(bannerHtml, /2027-01-04/);
  assert.match(bannerHtml, /Review Bank Queue/);
  assert.match(bannerHtml, /Open Pending Approvals/);

  const healthyHtml = renderToStaticMarkup(
    React.createElement(ExpensesHealthBanner, {
      health: {
        ...attentionHealth,
        status: 'healthy',
        totalActionItems: 0,
        priorMonthUnmatchedDebits: {
          ...attentionHealth.priorMonthUnmatchedDebits,
          count: 0,
          totalCents: 0
        },
        paidUnreconciledClaims: {
          ...attentionHealth.paidUnreconciledClaims,
          count: 0,
          totalCents: 0
        },
        overdueApprovals: { ...attentionHealth.overdueApprovals, count: 0, totalCents: 0 }
      },
      context: 'overview'
    })
  );
  assert.match(healthyHtml, /Reconciliation &amp; Approval Health — All Clear/);

  const pmBannerHtml = renderToStaticMarkup(
    React.createElement(ExpensesHealthBanner, {
      health: {
        ...attentionHealth,
        scope: 'portfolio',
        totalActionItems: 1,
        priorMonthUnmatchedDebits: null,
        paidUnreconciledClaims: null
      },
      context: 'overview',
      canSeeApprovals: true,
      onNavigateTab: () => {}
    })
  );
  assert.match(pmBannerHtml, /Portfolio Approval Health — Action Required/);
  assert.doesNotMatch(pmBannerHtml, /Unmatched debits/);
  assert.doesNotMatch(pmBannerHtml, /Review Bank Queue/);

  // Treasurer editable vs Auditor read-only Reminder Settings
  const sampleSettings = {
    enabled: true,
    overdueApprovalDays: 7,
    paidUnreconciledGraceDays: 14,
    sendHealthyDigest: false,
    version: 2
  };
  const trSettingsHtml = renderToStaticMarkup(
    React.createElement(ExpensesReminderSettings, {
      api: noopApi,
      principal: { roles: ['treasurer'], capabilities: ['settings.manage', 'audit.read'] },
      initialSettings: sampleSettings,
      initialSchedule: { nextScheduledRunDate: '2027-01-04' }
    })
  );
  assert.match(trSettingsHtml, /Monthly Reminders &amp; Health Thresholds/);
  assert.match(trSettingsHtml, /Configurable/);
  assert.match(trSettingsHtml, /Save Reminder Thresholds/);
  assert.match(trSettingsHtml, /Preview Next Digest \(Dry-Run\)/);

  const audSettingsHtml = renderToStaticMarkup(
    React.createElement(ExpensesReminderSettings, {
      api: noopApi,
      principal: { roles: ['auditor'], capabilities: ['audit.read'] },
      initialSettings: sampleSettings,
      initialSchedule: { nextScheduledRunDate: '2027-01-04' }
    })
  );
  assert.match(audSettingsHtml, /Read-only/);
  assert.doesNotMatch(audSettingsHtml, /Save Reminder Thresholds/);
  assert.match(audSettingsHtml, /Preview Next Digest \(Dry-Run\)/);
});

test('VS-15 Suppliers workspace SSR render (Treasurer, President, Auditor), live tab metadata & client ATO ABN checksum', () => {
  const noopApi = async () => ({ items: [], canManage: false, canVerifyPayees: false });

  // Client ATO ABN modulus-89 validation & formatting
  assert.equal(formatAustralianAbn('51824753556'), '51 824 753 556');
  assert.equal(validateAustralianAbnClient('51 824 753 556').valid, true);
  assert.equal(validateAustralianAbnClient('51 824 753 557').valid, false);
  assert.equal(validateAustralianAbnClient('').valid, true);

  // Suppliers tab is live in VS-15
  const supTab = WORKSPACE_TABS.find((t) => t.id === 'suppliers');
  assert.ok(supTab);
  assert.equal(supTab.live, true);

  // Treasurer sees Add Supplier action and no read-only banner
  const trHtml = renderToStaticMarkup(
    React.createElement(ExpensesSuppliers, {
      api: noopApi,
      principal: {
        roles: ['treasurer'],
        capabilities: ['suppliers.manage', 'payees.manage', 'payees.verify', 'claims.read_all']
      }
    })
  );
  assert.match(trHtml, /Suppliers Directory/);
  assert.match(trHtml, /Add Supplier/);
  assert.doesNotMatch(trHtml, /Read-only directory/);

  // President sees read-only directory banner + Office Bearer bank verification guidance
  const prHtml = renderToStaticMarkup(
    React.createElement(ExpensesSuppliers, {
      api: noopApi,
      principal: {
        roles: ['president'],
        capabilities: ['payees.verify', 'claims.read_all']
      }
    })
  );
  assert.match(prHtml, /Read-only directory/);
  assert.match(prHtml, /verify or reject pending supplier bank details/);
  assert.doesNotMatch(prHtml, /Add Supplier/);

  // Auditor sees read-only directory without Add Supplier or verification guidance
  const audHtml = renderToStaticMarkup(
    React.createElement(ExpensesSuppliers, {
      api: noopApi,
      principal: {
        roles: ['auditor'],
        capabilities: ['claims.read_all', 'audit.read']
      }
    })
  );
  assert.match(audHtml, /Read-only directory/);
  assert.doesNotMatch(audHtml, /Add Supplier/);
  assert.doesNotMatch(audHtml, /verify or reject pending supplier bank details/);
});

test('VS-16 Purchase Requests & 3-level Operational Budgets SSR render (Treasurer, Portfolio Manager, Volunteer, Auditor) & live tab metadata', () => {
  const noopApi = async () => ({ items: [] });

  const prTab = WORKSPACE_TABS.find((t) => t.id === 'purchase-requests');
  const budgetTab = WORKSPACE_TABS.find((t) => t.id === 'budgets');
  assert.equal(prTab?.live, true);
  assert.equal(budgetTab?.live, true);

  const samplePrs = [
    {
      id: 'pr_demo1',
      requesterEmail: 'vol@muhammadiwelfare.org.au',
      portfolioId: 'mwayg',
      status: 'approved',
      estimatedAmountCents: 45000,
      description: 'Youth dinner catering',
      requestedDate: '2026-12-26',
      financialYear: 'FY2026-27',
      version: 3,
      actorPermissions: { canConvert: true, canApprove: false, canEndorse: false }
    }
  ];

  // Volunteer portal PR render shows New Purchase Request + Convert to Claim
  const volPrHtml = renderToStaticMarkup(
    React.createElement(ExpensesPurchaseRequests, {
      api: noopApi,
      scope: 'mine',
      portfolios: [{ id: 'mwayg', name: 'MWAYG' }],
      initialItems: samplePrs
    })
  );
  assert.match(volPrHtml, /Optional Purchase Requests/);
  assert.match(volPrHtml, /New Purchase Request/);
  assert.match(volPrHtml, /Convert to Claim/);
  assert.match(volPrHtml, /Youth dinner catering/);

  // Auditor PR render hides New Purchase Request
  const audPrHtml = renderToStaticMarkup(
    React.createElement(ExpensesPurchaseRequests, {
      api: noopApi,
      principal: { roles: ['auditor'], capabilities: ['claims.read_all', 'audit.read'] },
      portfolios: [{ id: 'mwayg', name: 'MWAYG' }],
      initialItems: [{ ...samplePrs[0], actorPermissions: {} }]
    })
  );
  assert.doesNotMatch(audPrHtml, /New Purchase Request/);
  assert.doesNotMatch(audPrHtml, /Convert to Claim/);

  const sampleBudgets = {
    summary: {
      activeCount: 2,
      annualCount: 1,
      portfolioCount: 1,
      eventCount: 0,
      warningCount: 1,
      overBudgetCount: 0,
      availableFinancialYears: ['FY2026-27']
    },
    items: [
      {
        id: 'bdg_1',
        scope: 'annual',
        financialYear: 'FY2026-27',
        status: 'active',
        allocatedAmountCents: 1000000,
        version: 1,
        rollup: {
          allocatedAmountCents: 1000000,
          committedCents: 200000,
          approvedCents: 300000,
          paidCents: 350000,
          totalUtilisedCents: 850000,
          remainingCents: 150000,
          utilisationPct: 85,
          alertLevel: 'warning'
        }
      }
    ]
  };

  // Treasurer sees Add Budget & Edit controls
  const trBudgetHtml = renderToStaticMarkup(
    React.createElement(ExpensesBudgets, {
      api: noopApi,
      principal: { roles: ['treasurer'], capabilities: ['settings.manage', 'claims.read_all'] },
      portfolios: [{ id: 'mwayg', name: 'MWAYG' }],
      initialData: sampleBudgets
    })
  );
  assert.match(trBudgetHtml, /Three-Level Operational Budgets/);
  assert.match(trBudgetHtml, /Add Budget/);
  assert.match(trBudgetHtml, /Near limit/);
  assert.doesNotMatch(trBudgetHtml, /Read-only budget view/);

  // Auditor sees read-only notice without Add Budget
  const audBudgetHtml = renderToStaticMarkup(
    React.createElement(ExpensesBudgets, {
      api: noopApi,
      principal: { roles: ['auditor'], capabilities: ['claims.read_all', 'audit.read'] },
      portfolios: [{ id: 'mwayg', name: 'MWAYG' }],
      initialData: sampleBudgets
    })
  );
  assert.match(audBudgetHtml, /Read-only budget view/);
  assert.doesNotMatch(audBudgetHtml, /Add Budget/);
});

test('VS-17 ExpensesReports SSR renders Treasurer, Auditor, and SoD-only Super Admin guards cleanly', () => {
  const noopApi = async () => ({});
  const noopToken = async () => 'tok';

  const reportsTab = WORKSPACE_TABS.find((t) => t.id === 'reports');
  assert.ok(reportsTab);
  assert.equal(reportsTab.live, true);
  assert.deepEqual(reportsTab.requiredAnyCapabilities, ['reports.read_filtered']);
  assert.equal(REPORT_RECONCILIATION_FILTERS.length, 5);
  assert.equal(formatActivityActionLabel('report.exported'), 'Operational report exported');

  const trPrincipal = {
    roles: ['treasurer'],
    capabilities: ['reports.read_filtered', 'settings.manage', 'claims.read_all']
  };
  const audPrincipal = {
    roles: ['auditor'],
    capabilities: ['reports.read_filtered', 'claims.read_all', 'audit.read']
  };
  const superOnlyPrincipal = {
    roles: ['super_admin'],
    capabilities: ['settings.manage', 'roles.manage', 'backups.export', 'audit.read']
  };

  assert.equal(canViewFilteredReports(trPrincipal), true);
  assert.equal(canManageObaPresets(trPrincipal), true);
  assert.equal(canViewFilteredReports(audPrincipal), true);
  assert.equal(canManageObaPresets(audPrincipal), false);
  assert.equal(canViewFilteredReports(superOnlyPrincipal), false);

  const sampleReportData = {
    filters: { financialYear: 'FY2026-27', granularity: 'claims', includeDraftsWithdrawn: false },
    pagination: { page: 1, pageSize: 50, totalRows: 1, totalPages: 1 },
    summary: {
      granularity: 'claims',
      claimCount: 1,
      lineItemCount: 2,
      rowCount: 1,
      totalAmountCents: 55000,
      totalGstCents: 5000,
      totalNetExGstCents: 50000,
      totalPaidCents: 55000,
      totalReconciledCents: 55000,
      totalOutstandingCents: 0,
      byCategory: [{ id: 'Catering', label: 'Catering', lineCount: 2, amountCents: 55000 }],
      byPortfolio: [{ id: 'mwayg', label: 'MWAYG', claimCount: 1, amountCents: 55000 }],
      byStatus: [{ id: 'reconciled', label: 'Reconciled', claimCount: 1, amountCents: 55000 }]
    },
    rows: [
      {
        id: 'exp_1',
        claimNumber: 'EXP-FY2026-27-0001',
        incurredDate: '2026-08-15',
        portfolioName: 'MWAYG',
        eventTitle: 'Youth Night',
        supplierName: 'Al-Noor Catering',
        supplierAbn: '51 824 753 556',
        description: 'Youth dinner',
        category: 'Catering',
        status: 'reconciled',
        statusLabel: 'Reconciled',
        reconciliationState: 'reconciled',
        reconciliationStateLabel: 'Reconciled',
        gstCents: 5000,
        amountCents: 55000,
        paidAmountCents: 55000,
        payeeBankMasked: '***-456 / ****7890 (Verified)'
      }
    ],
    presets: [
      {
        id: 'oba_claim_register',
        name: 'Standard OBA Claim Register',
        description: 'Default OBA claim export',
        granularity: 'claims',
        builtIn: true,
        columns: [{ key: 'claimNumber', header: 'Claim Number' }]
      }
    ],
    presetsVersion: 1,
    fieldCatalog: [{ key: 'claimNumber', defaultHeader: 'Claim Number', granularity: 'both' }]
  };

  // Treasurer sees preset manager controls + PDF/CSV/XLSX exports
  const trHtml = renderToStaticMarkup(
    React.createElement(ExpensesReports, {
      api: noopApi,
      getIdToken: noopToken,
      principal: trPrincipal,
      portfolios: [{ id: 'mwayg', name: 'MWAYG' }],
      initialData: sampleReportData
    })
  );
  assert.match(trHtml, /Filtered Operational Reports &amp; OBA Exports/);
  assert.match(trHtml, /Customise \/ Manage OBA Presets/);
  assert.match(trHtml, /Download Vector PDF/);
  assert.match(trHtml, /Export OBA CSV/);
  assert.match(trHtml, /Export OBA XLSX/);
  assert.match(trHtml, /\*\*\*-456 \/ \*\*\*\*7890 \(Verified\)/);

  // Auditor sees read-only report access (no preset management label)
  const audHtml = renderToStaticMarkup(
    React.createElement(ExpensesReports, {
      api: noopApi,
      getIdToken: noopToken,
      principal: audPrincipal,
      portfolios: [{ id: 'mwayg', name: 'MWAYG' }],
      initialData: sampleReportData
    })
  );
  assert.match(audHtml, /Read-Only Report &amp; Export Access/);
  assert.doesNotMatch(audHtml, /Manage OBA Presets/);

  // SoD-only Super Admin gets clean access-denied guard if component ever mounted directly
  const superHtml = renderToStaticMarkup(
    React.createElement(ExpensesReports, {
      api: noopApi,
      getIdToken: noopToken,
      principal: superOnlyPrincipal,
      portfolios: []
    })
  );
  assert.match(superHtml, /does not include operational report access/);
});

test('VS-18 ExpensesBackups SSR renders Treasurer, Super Admin, Auditor (read-only), and Volunteer (hidden) views cleanly + all 11 Brief §4 tabs live', () => {
  const noopToken = async () => 'tok';

  // Milestone 5 complete: all 11 Brief §4 tabs are now live!
  assert.equal(WORKSPACE_TABS.length, 11);
  assert.ok(
    WORKSPACE_TABS.every((t) => t.live === true),
    'All 11 Brief §4 workspace tabs should be live in VS-18'
  );
  assert.equal(BACKUP_JOB_STATE_META.completed.label, 'Ready to Download');
  assert.equal(formatActivityActionLabel('backup.zip_downloaded'), 'Backup ZIP archive downloaded');

  const trPrincipal = {
    roles: ['treasurer'],
    capabilities: ['backups.export', 'audit.read', 'settings.manage']
  };
  const superPrincipal = {
    roles: ['super_admin'],
    capabilities: ['backups.export', 'audit.read', 'settings.manage', 'roles.manage']
  };
  const audPrincipal = {
    roles: ['auditor'],
    capabilities: ['audit.read', 'claims.read_all']
  };
  const volPrincipal = {
    roles: ['volunteer'],
    capabilities: ['claims.submit', 'claims.read_own']
  };

  assert.equal(canManageBackups(trPrincipal), true);
  assert.equal(canManageBackups(superPrincipal), true);
  assert.equal(canManageBackups(audPrincipal), false);
  assert.equal(canViewBackupHistory(audPrincipal), true);
  assert.equal(canViewBackupHistory(volPrincipal), false);

  const sampleBackupData = {
    expiryDays: 7,
    availableFinancialYears: ['FY2026-27'],
    items: [
      {
        id: 'BKP-20261226-ABC123',
        state: 'completed',
        rawState: 'completed',
        scopeLabel: 'FY2026-27',
        requestedByEmail: 'admin@muhammadiwelfare.org.au',
        fileName: 'MWA-Expenses-Backup-FY2026-27-BKP-20261226-ABC123.zip',
        zipSizeBytes: 204800,
        manifestSha256: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
        claimCount: 4,
        fileCount: 7,
        verifiedCount: 7,
        mismatchCount: 0,
        missingCount: 0,
        downloadable: true,
        createdAt: '2026-12-26T02:00:00.000Z',
        expiresAt: '2027-01-02T02:00:00.000Z'
      }
    ]
  };

  // Super Admin sees full launcher & Download ZIP button
  const superHtml = renderToStaticMarkup(
    React.createElement(ExpensesBackups, {
      getIdToken: noopToken,
      principal: superPrincipal,
      initialData: sampleBackupData
    })
  );
  assert.match(superHtml, /R2 Evidence ZIP Backups/);
  assert.match(superHtml, /Build R2 ZIP Backup/);
  assert.match(superHtml, /Download ZIP/);
  assert.match(superHtml, /7\/7 verified/);
  assert.match(superHtml, /manifest abcdef1234/);

  // Auditor sees read-only job history without launcher or Download ZIP
  const audHtml = renderToStaticMarkup(
    React.createElement(ExpensesBackups, {
      getIdToken: noopToken,
      principal: audPrincipal,
      initialData: sampleBackupData
    })
  );
  assert.match(audHtml, /Read-Only Backup History/);
  assert.match(audHtml, /BKP-20261226-ABC123/);
  assert.doesNotMatch(audHtml, /Build R2 ZIP Backup/);
  assert.doesNotMatch(audHtml, /Download ZIP/);

  // Volunteer renders nothing
  const volHtml = renderToStaticMarkup(
    React.createElement(ExpensesBackups, {
      getIdToken: noopToken,
      principal: volPrincipal,
      initialData: sampleBackupData
    })
  );
  assert.equal(
    formatActivityActionLabel('event.merged_relinked'),
    'Calendar event merged (expenses re-linked)'
  );
  assert.equal(volHtml, '');
});
