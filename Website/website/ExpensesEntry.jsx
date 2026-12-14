import React, { useEffect, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';

export default function ExpensesEntry() {
  const session = useAuth();
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    window.mwaPageReady?.();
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
      <section className="admin-console" aria-labelledby="expenses-portal-title">
        <div className="admin-console-intro">
          <div className="eyebrow">MWA · UAT TEST ENVIRONMENT</div>
          <h1 id="expenses-portal-title">Expenses Portal</h1>
          <p role="status">Checking your Expenses session…</p>
        </div>
      </section>
    );
  }

  if (session.isExpenseClaimant || session.isAdmin) {
    return (
      <section className="admin-console" aria-labelledby="expenses-portal-title">
        <div className="admin-console-intro">
          <div className="eyebrow" role="status">
            MWA · UAT TEST ENVIRONMENT
          </div>
          <h1 id="expenses-portal-title">Expenses Portal</h1>
          <p>
            Signed in as <strong>{session.user?.email}</strong> (
            {session.isAdmin ? 'MWA Admin session' : 'Active Volunteer Claimant'}).
          </p>
          <p>
            Your verified Expenses session is active. The full Claimant Workspace (My Expenses &amp;
            New Expense) will open here in Milestone 2.
          </p>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '16px' }}>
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
          {errorMessage && (
            <p role="alert" style={{ marginTop: '12px' }}>
              {errorMessage}
            </p>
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
