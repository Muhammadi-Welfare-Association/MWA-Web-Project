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
  DEFAULT_DECLARATION_TEMPLATES,
  PAYMENT_STATUS_META,
  PAYMENT_SUBVIEWS,
  WORKSPACE_TABS,
  canGenerateUnmaskedTransferStatement,
  canInitiatePayments,
  computeGst10Cents,
  filterVisibleTabs,
  formatActivityActionLabel,
  formatAudCents,
  formatFileBytes,
  inferClientMimeType,
  isCertificateStale,
  parseAudDollarsToCents,
  resolveDefaultTab,
  summarizeAuditChange,
  todaySydneyIsoDate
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
  assert.match(okHtml, /UAT Preview · VS-10/);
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
  assert.ok(superIds.includes('reports'));
  assert.ok(!superIds.includes('pending-approvals'));
  assert.ok(!superIds.includes('payments'));
  assert.equal(resolveDefaultTab(superTabs, '', superPrincipal), 'settings');
  assert.equal(resolveDefaultTab(superTabs, 'reports', superPrincipal), 'reports');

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
