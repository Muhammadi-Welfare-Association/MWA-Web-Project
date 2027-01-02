import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import {
  Building2,
  CheckSquare,
  ClipboardList,
  CreditCard,
  FileBarChart2,
  Landmark,
  LayoutDashboard,
  PieChart,
  PlusCircle,
  Receipt,
  Settings,
  ShieldAlert
} from 'lucide-react';
import { ROLE_META, filterVisibleTabs, resolveDefaultTab } from './expenses-model.mjs';
import ExpensesRolesSettings from './ExpensesRolesSettings.jsx';
import ExpensesApprovalPolicies from './ExpensesApprovalPolicies.jsx';
import ExpensesPayeeVerification from './ExpensesPayeeVerification.jsx';
import ExpensesPayeeBankForm from './ExpensesPayeeBankForm.jsx';
import ExpensesOverview from './ExpensesOverview.jsx';
import ExpensesNewClaimForm from './ExpensesNewClaimForm.jsx';
import ExpensesClaimsList from './ExpensesClaimsList.jsx';
import ExpensesPendingApprovals from './ExpensesPendingApprovals.jsx';
import ExpensesPayments from './ExpensesPayments.jsx';
import ExpensesBankReconciliation from './ExpensesBankReconciliation.jsx';
import ExpensesReminderSettings from './ExpensesReminderSettings.jsx';
import ExpensesSuppliers from './ExpensesSuppliers.jsx';
import ExpensesPurchaseRequests from './ExpensesPurchaseRequests.jsx';
import ExpensesBudgets from './ExpensesBudgets.jsx';
import ExpensesReports from './ExpensesReports.jsx';
import ExpensesBackups from './ExpensesBackups.jsx';
import './expenses.css';

const TAB_ICONS = {
  overview: LayoutDashboard,
  'new-expense': PlusCircle,
  'my-expenses': Receipt,
  'pending-approvals': CheckSquare,
  payments: CreditCard,
  'bank-reconciliation': Landmark,
  suppliers: Building2,
  'purchase-requests': ClipboardList,
  budgets: PieChart,
  reports: FileBarChart2,
  settings: Settings
};

export default function ExpensesAdmin() {
  const session = useAuth();
  const allowed = session.isAdmin && session.canAccess('expenses');

  const [principal, setPrincipal] = useState(null);
  const [environment, setEnvironment] = useState('uat');
  const [portfolios, setPortfolios] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('');
  const [initialEventId] = useState(() =>
    typeof location !== 'undefined' ? new URLSearchParams(location.search).get('eventId') || '' : ''
  );
  const [editingClaim, setEditingClaim] = useState(null);
  const [claimsRefresh, setClaimsRefresh] = useState(0);

  const getIdToken = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in again.');
    return user.getIdToken();
  }, []);

  const api = useCallback(async (subPath, options = {}) => {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in again.');
    const headers = {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const response = await fetch('/api/expenses/' + subPath, {
      ...options,
      headers
    });
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    if (!response.ok) {
      const err = new Error(data.error || 'Expenses request failed.');
      err.status = response.status;
      err.code = data.code || null;
      throw err;
    }
    return data;
  }, []);

  useEffect(() => {
    if (!allowed) {
      setLoading(false);
      setPrincipal(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    api('me')
      .then((data) => {
        if (cancelled) return;
        setPrincipal(data.principal || null);
        setEnvironment(data.environment || 'uat');
        setPortfolios(Array.isArray(data.portfolios) ? data.portfolios : []);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'Could not load your Expenses profile.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, session.user?.uid, api]);

  const visibleTabs = useMemo(() => filterVisibleTabs(principal), [principal]);

  useEffect(() => {
    if (visibleTabs.length === 0) return;
    const requested =
      typeof location !== 'undefined' ? new URLSearchParams(location.search).get('tab') || '' : '';
    setActiveTab((prev) => {
      if (prev && visibleTabs.some((t) => t.id === prev)) return prev;
      return resolveDefaultTab(visibleTabs, requested, principal);
    });
  }, [visibleTabs, principal]);

  function selectTab(tabId) {
    setActiveTab(tabId);
    if (typeof location !== 'undefined' && typeof history !== 'undefined') {
      const url = new URL(location.href);
      url.searchParams.set('tab', tabId);
      history.replaceState(null, '', url.pathname + url.search);
    }
  }

  if (!allowed) {
    return (
      <section className="expenses-shell" aria-labelledby="expenses-admin-title">
        <AdminBackButton />
        <div className="expenses-panel" style={{ marginTop: '16px' }}>
          <div className="eyebrow">MWA · FINANCE</div>
          <h1 id="expenses-admin-title">Expenses Administration</h1>
          <p role="alert">Your account does not have access to Expenses Administration.</p>
        </div>
      </section>
    );
  }

  const currentTab = visibleTabs.find((t) => t.id === activeTab) || visibleTabs[0] || null;
  const isSuperOnly =
    Boolean(principal?.roles?.includes('super_admin')) && !principal?.hasOfficeBearerRole;

  return (
    <section className="expenses-shell" aria-labelledby="expenses-admin-title">
      <AdminBackButton />

      <div className="expenses-uat-banner" role="status">
        <div>
          <strong>
            {environment === 'production'
              ? 'MWA · PRODUCTION FINANCE'
              : 'MWA · UAT TEST ENVIRONMENT'}
          </strong>
          <div>
            Isolated UAT sandbox (<code>_expensesUat_*</code> collections). Public module flag
            remains <code>live: false</code> until Brief §10 sign-off.
          </div>
        </div>
        <span className="expenses-badge is-uat">UAT Preview · v1.0</span>
      </div>

      <div className="expenses-header">
        <div>
          <div className="eyebrow">MWA · FINANCE · TREASURER’S DASHBOARD</div>
          <h1 id="expenses-admin-title">Expenses Administration</h1>
          <p>
            Operational expense claims, configurable constitutional approvals, restricted Bank
            Transfer Statements, and CBA bank reconciliation.
          </p>
        </div>
        {principal && (
          <div className="expenses-principal-meta" aria-label="Your Expenses roles">
            {(principal.roles || []).length === 0 ? (
              <span className="expenses-badge is-inactive">No Expenses role assigned</span>
            ) : (
              principal.roles.map((r) => (
                <span key={r} className="expenses-badge is-active">
                  {ROLE_META[r]?.short || r}
                </span>
              ))
            )}
            {isSuperOnly && (
              <span
                className="expenses-badge is-sod"
                title="Super Admin is barred from approvals, payments, and unmasked Bank Transfer Statements unless also holding Treasurer, President, or Secretary."
              >
                <ShieldAlert size={13} aria-hidden="true" /> SoD Locked
              </span>
            )}
          </div>
        )}
      </div>

      {loading ? (
        <div className="expenses-panel">
          <div className="expenses-empty" role="status">
            Loading Expenses workspace…
          </div>
        </div>
      ) : error ? (
        <div className="expenses-alert" role="alert">
          <span>{error}</span>
        </div>
      ) : (
        <>
          <nav className="expenses-tabs" role="tablist" aria-label="Expenses workspace sections">
            {visibleTabs.map((tab) => {
              const Icon = TAB_ICONS[tab.id] || LayoutDashboard;
              const selected = currentTab?.id === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => selectTab(tab.id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{tab.label}</span>
                  <span className="expenses-tab-tag">{tab.live ? 'Live' : tab.liveInSlice}</span>
                </button>
              );
            })}
          </nav>

          {currentTab?.id === 'overview' ? (
            <ExpensesOverview
              api={api}
              principal={principal}
              portfolios={portfolios}
              onNavigateTab={(tabId) => {
                if (tabId === 'new-expense') setEditingClaim(null);
                selectTab(tabId);
              }}
            />
          ) : currentTab?.id === 'new-expense' ? (
            <ExpensesNewClaimForm
              key={editingClaim?.claim?.id || `new-${initialEventId || 'none'}`}
              api={api}
              getIdToken={getIdToken}
              portfolios={portfolios}
              categories={categories}
              displayName={session.user?.displayName || ''}
              initialClaim={editingClaim?.claim || null}
              initialEventId={editingClaim ? '' : initialEventId}
              initialLineItems={editingClaim?.lineItems || null}
              initialAttachments={editingClaim?.attachments || null}
              onCancelEdit={() => {
                setEditingClaim(null);
                selectTab('my-expenses');
              }}
              onOpenBankDetails={() => selectTab('settings')}
              onSaved={() => {
                setEditingClaim(null);
                setClaimsRefresh((n) => n + 1);
                selectTab('my-expenses');
              }}
            />
          ) : currentTab?.id === 'my-expenses' ? (
            <ExpensesClaimsList
              api={api}
              getIdToken={getIdToken}
              scope="mine"
              portfolios={portfolios}
              currentUserEmail={principal?.email || session.user?.email || ''}
              refreshToken={claimsRefresh}
              onStartNew={() => {
                setEditingClaim(null);
                selectTab('new-expense');
              }}
              onEditClaim={(claim, lineItems, attachments = []) => {
                setEditingClaim({ claim, lineItems, attachments });
                selectTab('new-expense');
              }}
            />
          ) : currentTab?.id === 'pending-approvals' ? (
            <ExpensesPendingApprovals
              api={api}
              getIdToken={getIdToken}
              principal={principal}
              portfolios={portfolios}
              onOpenPayeeVerification={
                visibleTabs.some((t) => t.id === 'settings') ? () => selectTab('settings') : null
              }
              onOpenPayments={
                visibleTabs.some((t) => t.id === 'payments') ? () => selectTab('payments') : null
              }
              onQueueChanged={() => setClaimsRefresh((n) => n + 1)}
            />
          ) : currentTab?.id === 'payments' ? (
            <ExpensesPayments
              api={api}
              getIdToken={getIdToken}
              principal={principal}
              portfolios={portfolios}
              onOpenPayeeVerification={
                visibleTabs.some((t) => t.id === 'settings') ? () => selectTab('settings') : null
              }
              onOpenApprovals={
                visibleTabs.some((t) => t.id === 'pending-approvals')
                  ? () => selectTab('pending-approvals')
                  : null
              }
              onPaymentsChanged={() => setClaimsRefresh((n) => n + 1)}
            />
          ) : currentTab?.id === 'bank-reconciliation' ? (
            <ExpensesBankReconciliation
              api={api}
              principal={principal}
              onBankRegisterChanged={() => setClaimsRefresh((n) => n + 1)}
              onNavigateTab={(tabId) => selectTab(tabId)}
            />
          ) : currentTab?.id === 'suppliers' ? (
            <ExpensesSuppliers
              api={api}
              principal={principal}
              categories={categories}
              onSuppliersChanged={() => setClaimsRefresh((n) => n + 1)}
            />
          ) : currentTab?.id === 'purchase-requests' ? (
            <ExpensesPurchaseRequests
              api={api}
              principal={principal}
              portfolios={portfolios}
              categories={categories}
              scope="scoped"
              onConvertedToClaim={(draft) => {
                setEditingClaim(draft);
                setClaimsRefresh((n) => n + 1);
                selectTab('new-expense');
              }}
              onChanged={() => setClaimsRefresh((n) => n + 1)}
            />
          ) : currentTab?.id === 'budgets' ? (
            <ExpensesBudgets
              api={api}
              principal={principal}
              portfolios={portfolios}
              onChanged={() => setClaimsRefresh((n) => n + 1)}
            />
          ) : currentTab?.id === 'reports' ? (
            <ExpensesReports
              api={api}
              getIdToken={getIdToken}
              principal={principal}
              portfolios={portfolios}
              categories={categories}
              initialEventId={initialEventId}
            />
          ) : currentTab?.id === 'settings' ? (
            <>
              {(principal?.capabilities?.includes('settings.manage') ||
                principal?.capabilities?.includes('audit.read')) && (
                <ExpensesApprovalPolicies api={api} principal={principal} />
              )}
              {(principal?.capabilities?.includes('settings.manage') ||
                principal?.capabilities?.includes('audit.read')) && (
                <ExpensesReminderSettings api={api} principal={principal} />
              )}
              {(principal?.capabilities?.includes('payees.verify') ||
                principal?.capabilities?.includes('payees.manage') ||
                principal?.capabilities?.includes('audit.read')) && (
                <ExpensesPayeeVerification api={api} principal={principal} />
              )}
              {principal?.capabilities?.includes('claims.submit') && (
                <ExpensesPayeeBankForm api={api} displayName={session.user?.displayName || ''} />
              )}
              <ExpensesRolesSettings
                api={api}
                principal={principal}
                initialPortfolios={portfolios}
              />
              {(principal?.capabilities?.includes('backups.export') ||
                principal?.capabilities?.includes('audit.read')) && (
                <ExpensesBackups getIdToken={getIdToken} principal={principal} />
              )}
              <div className="expenses-panel">
                <div className="expenses-panel-head">
                  <div>
                    <h2>Declaration Templates</h2>
                    <p>
                      Versioned v1 No-Receipt Declaration templates are active in New Expense across
                      all three settlement modes.
                    </p>
                  </div>
                </div>
                <div className="expenses-placeholder-grid">
                  <article className="expenses-placeholder-card">
                    <span className="expenses-badge is-active">Active · v1</span>
                    <h3>No-Receipt Declaration Templates</h3>
                    <p>
                      Personal Reimbursement, Direct Supplier Invoice, and Already Paid / Petty Cash
                      Acquittal Certificate templates are live and versioned.
                    </p>
                  </article>
                </div>
              </div>
            </>
          ) : currentTab ? (
            <div className="expenses-panel" role="tabpanel">
              <div className="expenses-panel-head">
                <div>
                  <span className="expenses-badge is-uat">
                    Scheduled for {currentTab.liveInSlice}
                  </span>
                  <h2 style={{ marginTop: '10px' }}>{currentTab.label}</h2>
                  <p>{currentTab.summary}</p>
                </div>
                {visibleTabs.some((t) => t.id === 'settings') && (
                  <button type="button" className="btn" onClick={() => selectTab('settings')}>
                    Open live Settings &amp; Roles
                  </button>
                )}
              </div>
              <p style={{ color: 'var(--muted)', fontSize: '14px', margin: 0 }}>
                This workspace tab is wired into your role-filtered Expenses navigation shell in{' '}
                <strong>VS-1</strong> and will light up with live API + UI functionality in{' '}
                <strong>{currentTab.liveInSlice}</strong>.
              </p>
            </div>
          ) : (
            <div className="expenses-panel">
              <p style={{ margin: 0 }}>
                Your MWA admin account has access to the Expenses module, but no Expenses role has
                been assigned to <strong>{principal?.email}</strong> yet. Ask the Super Admin or
                Treasurer to assign your role in{' '}
                <strong>Settings &rarr; Roles &amp; Claimants</strong>.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
