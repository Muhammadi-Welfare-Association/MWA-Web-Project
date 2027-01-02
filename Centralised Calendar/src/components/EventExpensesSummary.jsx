import { useEffect, useState } from 'react';
import { fetchEventExpensesSummary } from '../services/expensesCardService.js';

function formatAudCents(cents) {
  const n = Number(cents || 0) / 100;
  return `$${n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function EventExpensesSummary({
  eventId,
  canAccess = false,
  expensesLive = false,
  initialSummary = null
}) {
  const [summary, setSummary] = useState(initialSummary);
  const [loading, setLoading] = useState(canAccess && !initialSummary);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!canAccess || !eventId || initialSummary) return;
    let live = true;
    setLoading(true);
    setError('');
    fetchEventExpensesSummary(eventId)
      .then((data) => {
        if (live) setSummary(data);
      })
      .catch((problem) => {
        if (live) setError(problem?.message || 'Could not load Expenses summary.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [eventId, canAccess, initialSummary]);

  if (!canAccess || !eventId) return null;

  const isUat = summary?.environment ? summary.environment !== 'production' : !expensesLive;
  const viewHref = summary?.capabilities?.canViewReports
    ? `/admin-login?module=expenses&tab=reports&eventId=${encodeURIComponent(eventId)}`
    : '/admin-login?module=expenses&tab=overview';
  const submitHref = `/admin-login?module=expenses&tab=new-expense&eventId=${encodeURIComponent(eventId)}`;

  const totals = summary?.totals || {};
  const counts = summary?.counts || {};
  const budget = summary?.activeBudget || null;

  return (
    <div className="extras-section expenses-card-section" aria-label="Event Expenses Summary">
      <div className="extras-head">
        <b>
          Expenses Management
          {isUat && (
            <span
              style={{
                marginLeft: 6,
                fontSize: 11,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: 999,
                background: 'var(--warn-bg, #fff6e5)',
                color: 'var(--warn-ink, #9a5a00)',
                border: '1px solid currentColor'
              }}
            >
              UAT
            </span>
          )}
        </b>
        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
          {summary?.capabilities?.canSubmit && (
            <a className="btn sm" href={submitHref} target="_top">
              Submit Claim
            </a>
          )}
          <a className="btn sm" href={viewHref} target="_top">
            View in Expenses
          </a>
        </span>
      </div>

      {loading ? (
        <div className="muted" role="status">
          Loading event expenses…
        </div>
      ) : error ? (
        <div className="err" role="alert">
          {error}
        </div>
      ) : summary?.unauthorized ? (
        <div className="muted">
          No Expenses role is assigned to your account for event totals. Open Expenses Management to
          check role access.
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px' }}>
            <span>
              <b>Pending / Committed:</b> {formatAudCents(totals.committedCents)}
              {(counts.pendingClaims > 0 || counts.committedPurchaseRequests > 0) && (
                <span className="muted">
                  {' '}
                  ({counts.pendingClaims || 0} claim{counts.pendingClaims === 1 ? '' : 's'}
                  {counts.committedPurchaseRequests > 0
                    ? `, ${counts.committedPurchaseRequests} PR`
                    : ''}
                  )
                </span>
              )}
            </span>
            <span>
              <b>Approved / Payable:</b> {formatAudCents(totals.approvedCents)}
              {counts.approvedClaims > 0 && (
                <span className="muted">
                  {' '}
                  ({counts.approvedClaims} claim{counts.approvedClaims === 1 ? '' : 's'})
                </span>
              )}
            </span>
            <span>
              <b>Paid / Reconciled:</b> {formatAudCents(totals.paidCents)}
              {counts.paidClaims > 0 && (
                <span className="muted">
                  {' '}
                  ({counts.paidClaims} claim{counts.paidClaims === 1 ? '' : 's'})
                </span>
              )}
            </span>
          </div>

          {budget && (
            <div
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                fontSize: 12,
                background:
                  budget.alertLevel === 'over'
                    ? '#fef2f2'
                    : budget.alertLevel === 'warning'
                      ? '#fffbeb'
                      : '#f2f7f4',
                color:
                  budget.alertLevel === 'over'
                    ? '#b91c1c'
                    : budget.alertLevel === 'warning'
                      ? '#92400e'
                      : '#11603f',
                border: '1px solid currentColor'
              }}
            >
              <b>Event Budget ({budget.financialYear}):</b>{' '}
              {formatAudCents(budget.totalUtilisedCents)} of{' '}
              {formatAudCents(budget.allocatedAmountCents)} ({budget.utilisationPct}%)
              {budget.alertLevel === 'over'
                ? ' — Over budget'
                : budget.alertLevel === 'warning'
                  ? ' — Near limit'
                  : ''}
            </div>
          )}

          {summary?.scope === 'portfolio' && (
            <div className="muted" style={{ fontSize: 12 }}>
              Showing totals scoped to your assigned portfolio(s).
            </div>
          )}
        </div>
      )}
    </div>
  );
}
