import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import { Landmark, PlusCircle, Receipt } from 'lucide-react';
import ExpensesPayeeBankForm from './ExpensesPayeeBankForm.jsx';
import './expenses.css';

const CLAIMANT_TABS = [
  {
    id: 'payee-bank',
    label: 'Payee Bank Details',
    icon: Landmark,
    slice: 'Live',
    live: true,
    title: 'My Reimbursement Bank Details',
    description:
      'Submit your BSB and account number securely into the AES-256-GCM encrypted payee vault for independent officer verification.'
  },
  {
    id: 'my-expenses',
    label: 'My Expenses',
    icon: Receipt,
    slice: 'VS-3',
    live: false,
    title: 'My Expense Claims',
    description:
      'Track your submitted claims, review status timelines, respond to return/correction requests, and download Certificates of Expense.'
  },
  {
    id: 'new-expense',
    label: 'New Expense',
    icon: PlusCircle,
    slice: 'VS-3',
    live: false,
    title: 'Submit a New Expense Claim',
    description:
      'Submit Personal Reimbursements, Direct Supplier Invoices, or Petty Cash Acquittals with mobile camera receipt capture or No-Receipt Declarations.'
  }
];

export default function ExpensesEntry() {
  const session = useAuth();
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [activeTab, setActiveTab] = useState('payee-bank');

  useEffect(() => {
    window.mwaPageReady?.();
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
          <span className="expenses-badge is-uat">UAT Preview · VS-2</span>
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
                onClick={() => setActiveTab(tab.id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{tab.label}</span>
                <span className="expenses-tab-tag">{tab.slice}</span>
              </button>
            );
          })}
        </nav>

        {currentTab.id === 'payee-bank' ? (
          <div role="tabpanel">
            <ExpensesPayeeBankForm api={api} displayName={session.user?.displayName || ''} />
          </div>
        ) : (
          <div className="expenses-panel" role="tabpanel">
            <div className="expenses-panel-head">
              <div>
                <span className="expenses-badge is-uat">Scheduled for {currentTab.slice}</span>
                <h2 style={{ marginTop: '10px' }}>{currentTab.title}</h2>
                <p>{currentTab.description}</p>
              </div>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: '14px', margin: 0 }}>
              Your verified Expenses session is active. 3-mode Claim Submission &amp; My Expenses
              arrive in <strong>VS-3</strong>.
            </p>
          </div>
        )}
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
