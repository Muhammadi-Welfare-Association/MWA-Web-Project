import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import { ClipboardList, Landmark, PlusCircle, Receipt } from 'lucide-react';
import ExpensesPayeeBankForm from './ExpensesPayeeBankForm.jsx';
import ExpensesNewClaimForm from './ExpensesNewClaimForm.jsx';
import ExpensesClaimsList from './ExpensesClaimsList.jsx';
import ExpensesPurchaseRequests from './ExpensesPurchaseRequests.jsx';
import './expenses.css';

const CLAIMANT_TABS = [
  {
    id: 'my-expenses',
    label: 'My Expenses',
    icon: Receipt,
    slice: 'Live',
    live: true
  },
  {
    id: 'new-expense',
    label: 'New Expense',
    icon: PlusCircle,
    slice: 'Live',
    live: true
  },
  {
    id: 'purchase-requests',
    label: 'Purchase Requests',
    icon: ClipboardList,
    slice: 'Live',
    live: true
  },
  {
    id: 'payee-bank',
    label: 'Payee Bank Details',
    icon: Landmark,
    slice: 'Live',
    live: true
  }
];

export default function ExpensesEntry() {
  const session = useAuth();
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [activeTab, setActiveTab] = useState('my-expenses');
  const [portfolios, setPortfolios] = useState([]);
  const [categories, setCategories] = useState([]);
  const [editingClaim, setEditingClaim] = useState(null);
  const [claimsRefresh, setClaimsRefresh] = useState(0);

  useEffect(() => {
    window.mwaPageReady?.();
  }, []);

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
    if (!(session.isExpenseClaimant || session.isAdmin) || !session.user?.uid) return;
    let cancelled = false;
    api('me')
      .then((data) => {
        if (cancelled) return;
        setPortfolios(Array.isArray(data.portfolios) ? data.portfolios : []);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session.isExpenseClaimant, session.isAdmin, session.user?.uid, api]);

  async function handleGoogleSignIn() {
    setBusy(true);
    setLocalError('');
    try {
      await session.loginWithGoogle();
    } catch (err) {
      if (err?.code !== 'auth/popup-closed-by-user') {
        setLocalError(err?.message || 'Could not sign in with Google. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    setLocalError('');
    try {
      await session.logout();
    } catch {
      setLocalError('Could not sign out. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const errorMessage = localError || session.authError;

  if (session.loading) {
    return (
      <section className="expenses-shell" aria-labelledby="expenses-portal-title">
        <div className="expenses-uat-banner" role="status">
          <strong>MWA · UAT TEST ENVIRONMENT</strong>
        </div>
        <div className="expenses-panel">
          <h1 id="expenses-portal-title">Expenses Portal</h1>
          <p role="status">Checking your Expenses session…</p>
        </div>
      </section>
    );
  }

  if (session.isExpenseClaimant || session.isAdmin) {
    const currentTab = CLAIMANT_TABS.find((t) => t.id === activeTab) || CLAIMANT_TABS[0];
    const canOpenAdminExpenses = session.isAdmin && session.canAccess?.('expenses');
    return (
      <section className="expenses-shell" aria-labelledby="expenses-portal-title">
        <div className="expenses-uat-banner" role="status">
          <div>
            <strong>MWA · UAT TEST ENVIRONMENT</strong>
            <div>
              Isolated Volunteer Claimant Sandbox. Submissions and bank details stay in UAT until
              formal go-live.
            </div>
          </div>
          <span className="expenses-badge is-uat">UAT Preview · v1.0</span>
        </div>

        <div className="expenses-header">
          <div>
            <div className="eyebrow">MWA · EXPENSES CLAIMANT PORTAL</div>
            <h1 id="expenses-portal-title">Expenses Portal</h1>
            <p>
              Signed in as <strong>{session.user?.email}</strong> (
              {session.isAdmin ? 'MWA Admin session' : 'Active Volunteer Claimant'}).
            </p>
          </div>
          <div className="expenses-row-actions">
            {canOpenAdminExpenses && (
              <a className="btn" href="/admin-login?module=expenses">
                Open Admin Expenses
              </a>
            )}
            <button
              className="btn alt"
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={handleSignOut}
            >
              Sign out
            </button>
          </div>
        </div>

        {errorMessage && (
          <div className="expenses-alert" role="alert">
            <span>{errorMessage}</span>
          </div>
        )}

        <nav className="expenses-tabs" role="tablist" aria-label="Volunteer Claimant sections">
          {CLAIMANT_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = currentTab.id === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  if (tab.id === 'new-expense') setEditingClaim(null);
                  setActiveTab(tab.id);
                }}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{tab.label}</span>
                <span className="expenses-tab-tag">{tab.slice}</span>
              </button>
            );
          })}
        </nav>

        <div role="tabpanel">
          {currentTab.id === 'payee-bank' ? (
            <ExpensesPayeeBankForm api={api} displayName={session.user?.displayName || ''} />
          ) : currentTab.id === 'purchase-requests' ? (
            <ExpensesPurchaseRequests
              api={api}
              portfolios={portfolios}
              categories={categories}
              scope="mine"
              onConvertedToClaim={(draft) => {
                setEditingClaim(draft);
                setClaimsRefresh((n) => n + 1);
                setActiveTab('new-expense');
              }}
              onChanged={() => setClaimsRefresh((n) => n + 1)}
            />
          ) : currentTab.id === 'new-expense' ? (
            <ExpensesNewClaimForm
              key={editingClaim?.claim?.id || 'new'}
              api={api}
              getIdToken={getIdToken}
              portfolios={portfolios}
              categories={categories}
              displayName={session.user?.displayName || ''}
              initialClaim={editingClaim?.claim || null}
              initialLineItems={editingClaim?.lineItems || null}
              initialAttachments={editingClaim?.attachments || null}
              onCancelEdit={() => {
                setEditingClaim(null);
                setActiveTab('my-expenses');
              }}
              onOpenBankDetails={() => setActiveTab('payee-bank')}
              onSaved={() => {
                setEditingClaim(null);
                setClaimsRefresh((n) => n + 1);
                setActiveTab('my-expenses');
              }}
            />
          ) : (
            <ExpensesClaimsList
              api={api}
              getIdToken={getIdToken}
              scope="mine"
              portfolios={portfolios}
              currentUserEmail={session.user?.email || ''}
              refreshToken={claimsRefresh}
              onStartNew={() => {
                setEditingClaim(null);
                setActiveTab('new-expense');
              }}
              onEditClaim={(claim, lineItems, attachments = []) => {
                setEditingClaim({ claim, lineItems, attachments });
                setActiveTab('new-expense');
              }}
            />
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="mwa-admin-auth" aria-labelledby="expenses-portal-title">
      <div className="admin-auth-intro">
        <div className="eyebrow" role="status">
          MWA · UAT TEST ENVIRONMENT
        </div>
        <h1 id="expenses-portal-title">MWA Expenses Portal.</h1>
        <p>
          Active registered MWA Volunteers sign in with their verified Google account to submit and
          track their own expense claims.
        </p>
      </div>
      <div className="admin-login-card">
        <button
          className="btn"
          type="button"
          disabled={busy}
          aria-busy={busy}
          onClick={handleGoogleSignIn}
        >
          Sign in with Google
        </button>
        {errorMessage && (
          <p role="alert" style={{ marginTop: '12px' }}>
            {errorMessage}
          </p>
        )}
      </div>
    </section>
  );
}
