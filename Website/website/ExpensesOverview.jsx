import React, { useCallback, useEffect, useState } from 'react';
import { PlusCircle, Receipt, RefreshCw, Settings, ShieldCheck } from 'lucide-react';
import { CLAIM_STATUS_META, SETTLEMENT_MODE_META, formatAudCents } from './expenses-model.mjs';

export default function ExpensesOverview({ api, principal, portfolios = [], onNavigateTab }) {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api('overview');
      setSummary(data.summary || null);
    } catch (err) {
      setError(err?.message || 'Could not load Expenses overview.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const portfolioMap = new Map(portfolios.map((p) => [p.id, p.name || p.id]));
  const canSubmit = Boolean(principal?.capabilities?.includes('claims.submit'));
  const canSeeSettings = Boolean(
    principal?.capabilities?.some((c) =>
      ['roles.manage', 'settings.manage', 'audit.read', 'backups.export'].includes(c)
    )
  );

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>Expenses Overview</h2>
          <p>
            Live role-scoped KPI summary across your visible expense claims, settlement modes, and
            pending payee verifications.
          </p>
        </div>
        <div className="expenses-row-actions">
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadOverview()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {canSubmit && onNavigateTab && (
            <button type="button" className="btn" onClick={() => onNavigateTab('new-expense')}>
              <PlusCircle size={16} aria-hidden="true" /> New Expense
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="expenses-alert" role="alert">
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading live Expenses KPIs…
        </div>
      ) : summary ? (
        <>
          <div className="expenses-stats" aria-label="Expenses KPI summary">
            <div className="expenses-stat">
              <span>Visible claims</span>
              <strong>{summary.totalClaims}</strong>
            </div>
            <div className="expenses-stat">
              <span>Submitted / in review</span>
              <strong>{summary.submittedCount}</strong>
              <span style={{ marginTop: '4px', marginBottom: 0 }}>
                {formatAudCents(summary.submittedAmountCents)}
              </span>
            </div>
            <div className="expenses-stat">
              <span>Drafts</span>
              <strong>{summary.draftCount}</strong>
            </div>
            <div className="expenses-stat">
              <span>Returned for correction</span>
              <strong>{summary.returnedCount}</strong>
            </div>
            <div className="expenses-stat">
              <span>Total active claimed</span>
              <strong>{formatAudCents(summary.totalClaimedCents)}</strong>
            </div>
            {summary.pendingPayeeVerifications !== null && (
              <div className="expenses-stat">
                <span>Pending payee verifications</span>
                <strong>{summary.pendingPayeeVerifications}</strong>
              </div>
            )}
          </div>

          <div
            className="expenses-pill-row"
            style={{ marginBottom: '18px' }}
            aria-label="Claims by settlement mode"
          >
            {Object.entries(SETTLEMENT_MODE_META).map(([key, meta]) => (
              <span key={key} className="expenses-badge">
                {meta.short}: {summary.bySettlementMode?.[key] ?? 0}
              </span>
            ))}
          </div>

          <div className="expenses-row-actions" style={{ marginBottom: '20px' }}>
            {canSubmit && onNavigateTab && (
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => onNavigateTab('my-expenses')}
              >
                <Receipt size={15} aria-hidden="true" /> Open My Expenses
              </button>
            )}
            {canSeeSettings && onNavigateTab && (
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => onNavigateTab('settings')}
              >
                <Settings size={15} aria-hidden="true" /> Settings, Roles &amp; Payee Verification
              </button>
            )}
            {summary.pendingPayeeVerifications > 0 && canSeeSettings && onNavigateTab && (
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => onNavigateTab('settings')}
              >
                <ShieldCheck size={15} aria-hidden="true" /> Review{' '}
                {summary.pendingPayeeVerifications} pending{' '}
                {summary.pendingPayeeVerifications === 1 ? 'payee' : 'payees'}
              </button>
            )}
          </div>

          <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>Recent Claims</h3>
          {(summary.recentClaims || []).length === 0 ? (
            <div className="expenses-empty">
              No claims recorded in UAT yet. Use <strong>New Expense</strong> to submit the first
              claim.
            </div>
          ) : (
            <div className="expenses-table-wrap">
              <table className="expenses-table">
                <thead>
                  <tr>
                    <th>Claim #</th>
                    <th>Summary</th>
                    <th>Claimant</th>
                    <th>Portfolio</th>
                    <th>Total</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.recentClaims.map((row) => {
                    const st = CLAIM_STATUS_META[row.status] || {
                      label: row.status,
                      tone: 'inactive'
                    };
                    return (
                      <tr key={row.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong>{row.claimNumber}</strong>
                          <div className="expenses-person-email">{row.incurredDate}</div>
                        </td>
                        <td>{row.description}</td>
                        <td className="expenses-person-email">{row.claimantEmail}</td>
                        <td>{portfolioMap.get(row.portfolioId) || row.portfolioId}</td>
                        <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          <strong>{formatAudCents(row.totalAmountCents)}</strong>
                        </td>
                        <td>
                          <span className={`expenses-badge is-${st.tone}`}>{st.label}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
