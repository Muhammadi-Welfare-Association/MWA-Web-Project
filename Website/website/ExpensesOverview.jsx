import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  CheckSquare,
  ClipboardList,
  CreditCard,
  Landmark,
  PieChart,
  PlusCircle,
  Receipt,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react';
import {
  BUDGET_ALERT_META,
  BUDGET_SCOPE_META,
  CLAIM_STATUS_META,
  SETTLEMENT_MODE_META,
  canReadOverviewClaims,
  formatActivityActionLabel,
  formatAudCents,
  formatSydneyDateTime
} from './expenses-model.mjs';
import ExpensesHealthBanner from './ExpensesHealthBanner.jsx';

export default function ExpensesOverview({
  api,
  principal,
  portfolios = [],
  onNavigateTab,
  initialSummary = null
}) {
  const canReadClaims = canReadOverviewClaims(principal);
  const hasAnyRole = (principal?.roles || []).length > 0;
  const [summary, setSummary] = useState(initialSummary);
  const [loading, setLoading] = useState(canReadClaims && !initialSummary);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async () => {
    if (!canReadClaims) {
      setSummary(null);
      setError('');
      setLoading(false);
      return;
    }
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
  }, [api, canReadClaims]);

  useEffect(() => {
    if (!initialSummary) loadOverview();
  }, [initialSummary, loadOverview]);

  const portfolioMap = new Map(portfolios.map((p) => [p.id, p.name || p.id]));
  const canSubmit = Boolean(principal?.capabilities?.includes('claims.submit'));
  const canSeeApprovals = Boolean(
    principal?.capabilities?.some((c) =>
      ['claims.review_portfolio', 'claims.approve', 'claims.read_all'].includes(c)
    )
  );
  const canSeePayments = Boolean(
    principal?.capabilities?.some((c) =>
      ['payments.initiate', 'transfer_statements.generate_unmasked', 'claims.read_all'].includes(c)
    )
  );
  const canSeeBankReconciliation = Boolean(
    principal?.capabilities?.some((c) => ['bank.import_reconcile', 'claims.read_all'].includes(c))
  );
  const canSeePurchaseRequests = Boolean(
    principal?.capabilities?.some((c) =>
      ['purchase_requests.review_portfolio', 'claims.read_all', 'claims.submit'].includes(c)
    )
  );
  const canSeeBudgets = Boolean(
    principal?.capabilities?.some((c) =>
      ['claims.read_portfolio', 'claims.read_all', 'settings.manage'].includes(c)
    )
  );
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
          {canReadClaims && (
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => loadOverview()}
              disabled={loading}
            >
              <RefreshCw size={15} aria-hidden="true" /> Refresh
            </button>
          )}
          {canSubmit && onNavigateTab && (
            <button type="button" className="btn" onClick={() => onNavigateTab('new-expense')}>
              <PlusCircle size={16} aria-hidden="true" /> New Expense
            </button>
          )}
        </div>
      </div>

      {!canReadClaims ? (
        <div className="expenses-empty" role="status">
          {!hasAnyRole ? (
            <>
              <p style={{ margin: '0 0 8px' }}>
                <strong>No Expenses role assigned yet.</strong>
              </p>
              <p style={{ margin: 0 }}>
                Your account can open this workspace, but financial capabilities fail closed until
                an Expenses role is assigned. Ask an MWA Super Admin (
                <code>admin@muhammadiwelfare.org.au</code>) or Treasurer to assign your role under{' '}
                <strong>Settings &amp; Backups → Roles &amp; Volunteer Claimants</strong>.
              </p>
            </>
          ) : (
            <>
              <p style={{ margin: '0 0 8px' }}>
                <ShieldAlert size={15} aria-hidden="true" />
                <strong>Separation-of-Duties view (no claim-reading role assigned).</strong>
              </p>
              <p style={{ margin: '0 0 14px' }}>
                Your current role provides technical settings, role management, audit visibility,
                and backups. Live claim KPIs appear once you also hold an Office Bearer, Portfolio
                Manager, Auditor, or Volunteer role.
              </p>
              {canSeeSettings && onNavigateTab && (
                <button
                  type="button"
                  className="expenses-btn-sm"
                  onClick={() => onNavigateTab('settings')}
                >
                  <Settings size={15} aria-hidden="true" /> Open Settings, Roles &amp; Payee
                  Verification
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <>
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
              <ExpensesHealthBanner
                health={summary.reconciliationHealth}
                context="overview"
                canSeeBankReconciliation={canSeeBankReconciliation}
                canSeeApprovals={canSeeApprovals}
                canSeeSettings={canSeeSettings}
                onNavigateTab={onNavigateTab}
              />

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
                {(summary.awaitingGateCount ?? 0) > 0 && (
                  <div className="expenses-stat">
                    <span>Approved — awaiting gate</span>
                    <strong>{summary.awaitingGateCount}</strong>
                  </div>
                )}
                {(summary.payableCount ?? 0) > 0 && (
                  <div className="expenses-stat">
                    <span>Payable / gate ready</span>
                    <strong>{summary.payableCount}</strong>
                  </div>
                )}
                {((summary.initiatedClaimCount ?? summary.paymentInitiatedCount ?? 0) > 0 ||
                  (summary.totalInitiatedCents ?? 0) > 0) && (
                  <div className="expenses-stat">
                    <span>Payment initiated</span>
                    <strong>
                      {summary.initiatedClaimCount ?? summary.paymentInitiatedCount ?? 0}
                    </strong>
                    <span style={{ marginTop: '4px', marginBottom: 0 }}>
                      {formatAudCents(summary.totalInitiatedCents ?? 0)}
                    </span>
                  </div>
                )}
                {((summary.disbursedClaimCount ?? summary.paidCount ?? 0) > 0 ||
                  (summary.totalDisbursedCents ?? summary.totalPaidCents ?? 0) > 0) && (
                  <div className="expenses-stat">
                    <span>Paid / disbursed</span>
                    <strong>{summary.disbursedClaimCount ?? summary.paidCount ?? 0}</strong>
                    <span style={{ marginTop: '4px', marginBottom: 0 }}>
                      {formatAudCents(summary.totalDisbursedCents ?? summary.totalPaidCents ?? 0)}
                    </span>
                  </div>
                )}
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
                {summary.bankRegisterSummary &&
                  (summary.bankRegisterSummary.activeTransactionCount ?? 0) > 0 && (
                    <div className="expenses-stat">
                      <span>Unmatched bank debits</span>
                      <strong>{summary.bankRegisterSummary.unmatchedDebitCount ?? 0}</strong>
                      <span style={{ marginTop: '4px', marginBottom: 0 }}>
                        {formatAudCents(
                          Math.abs(summary.bankRegisterSummary.unmatchedDebitCents ?? 0)
                        )}
                      </span>
                    </div>
                  )}
                {(summary.pendingPurchaseRequestsCount ?? 0) > 0 && (
                  <div className="expenses-stat">
                    <span>Pending purchase requests</span>
                    <strong>{summary.pendingPurchaseRequestsCount}</strong>
                  </div>
                )}
              </div>

              {summary.budgetSummary && summary.budgetSummary.activeCount > 0 && (
                <div className="expenses-subpanel" style={{ marginBottom: '18px' }}>
                  <div className="expenses-panel-head" style={{ marginBottom: '10px' }}>
                    <div>
                      <h3 style={{ margin: 0, fontSize: '1rem' }}>
                        <PieChart size={15} aria-hidden="true" /> Operational Budgets (
                        {summary.budgetSummary.financialYear})
                      </h3>
                      <p style={{ margin: '2px 0 0', fontSize: '12.5px', color: 'var(--muted)' }}>
                        {summary.budgetSummary.activeCount} active ·{' '}
                        {summary.budgetSummary.warningCount ?? 0} near limit ·{' '}
                        {summary.budgetSummary.overBudgetCount ?? 0} over budget (advisory only)
                      </p>
                    </div>
                    {canSeeBudgets && onNavigateTab && (
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        onClick={() => onNavigateTab('budgets')}
                      >
                        Open Budgets
                      </button>
                    )}
                  </div>
                  <div className="expenses-pill-row" style={{ margin: 0 }}>
                    {[
                      ...(summary.budgetSummary.annualBudget
                        ? [summary.budgetSummary.annualBudget]
                        : []),
                      ...(summary.budgetSummary.highlighted || [])
                    ].map((b) => {
                      const alertMeta =
                        BUDGET_ALERT_META[b.rollup?.alertLevel] || BUDGET_ALERT_META.healthy;
                      const scopeLabel = BUDGET_SCOPE_META[b.scope]?.label || b.scope;
                      const title =
                        b.label ||
                        (b.scope === 'annual'
                          ? `Annual ${b.financialYear}`
                          : b.scope === 'portfolio'
                            ? portfolioMap.get(b.portfolioId) || b.portfolioId
                            : b.eventTitle || b.eventId);
                      return (
                        <span key={b.id} className={`expenses-badge is-${alertMeta.tone}`}>
                          {scopeLabel}: {title} · {b.rollup?.utilisationPct ?? 0}% (
                          {formatAudCents(b.rollup?.totalUtilisedCents ?? 0)} /{' '}
                          {formatAudCents(b.allocatedAmountCents)})
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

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
                {canSeeApprovals && onNavigateTab && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => onNavigateTab('pending-approvals')}
                  >
                    <CheckSquare size={15} aria-hidden="true" /> Open Pending Approvals
                    {summary.submittedCount > 0 ? ` (${summary.submittedCount})` : ''}
                  </button>
                )}
                {canSeePayments && onNavigateTab && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => onNavigateTab('payments')}
                  >
                    <CreditCard size={15} aria-hidden="true" /> Payments &amp; Transfer Statements
                    {(summary.payableCount ?? 0) > 0 ? ` (${summary.payableCount} payable)` : ''}
                  </button>
                )}
                {canSeeBankReconciliation && onNavigateTab && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => onNavigateTab('bank-reconciliation')}
                  >
                    <Landmark size={15} aria-hidden="true" /> Bank Reconciliation
                    {(summary.bankRegisterSummary?.unmatchedDebitCount ?? 0) > 0
                      ? ` (${summary.bankRegisterSummary.unmatchedDebitCount} unmatched)`
                      : ''}
                  </button>
                )}
                {canSeePurchaseRequests && onNavigateTab && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => onNavigateTab('purchase-requests')}
                  >
                    <ClipboardList size={15} aria-hidden="true" /> Purchase Requests
                    {(summary.pendingPurchaseRequestsCount ?? 0) > 0
                      ? ` (${summary.pendingPurchaseRequestsCount})`
                      : ''}
                  </button>
                )}
                {canSeeBudgets && onNavigateTab && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => onNavigateTab('budgets')}
                  >
                    <PieChart size={15} aria-hidden="true" /> Operational Budgets
                  </button>
                )}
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
                    <Settings size={15} aria-hidden="true" /> Settings, Roles &amp; Payee
                    Verification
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
                  No claims recorded in UAT yet. Use <strong>New Expense</strong> to submit the
                  first claim.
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
                            <td
                              style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
                            >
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

              <div className="expenses-overview-activity">
                <div className="expenses-overview-activity-head">
                  <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
                    <Activity size={16} aria-hidden="true" /> Recent Activity &amp; Notifications
                  </h3>
                  {summary.notificationSummary && (
                    <div className="expenses-pill-row" style={{ margin: 0 }}>
                      <span className="expenses-badge is-uat">
                        <Bell size={11} aria-hidden="true" /> Queued:{' '}
                        {summary.notificationSummary.queued ?? 0}
                      </span>
                      <span className="expenses-badge is-active">
                        Sent: {summary.notificationSummary.sent ?? 0}
                      </span>
                      {(summary.notificationSummary.actionRequired ?? 0) > 0 && (
                        <span className="expenses-badge is-suspended">
                          Action required: {summary.notificationSummary.actionRequired}
                        </span>
                      )}
                      {(summary.notificationSummary.suppressed ?? 0) > 0 && (
                        <span className="expenses-badge is-inactive">
                          UAT suppressed: {summary.notificationSummary.suppressed}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {(summary.recentActivity || []).length === 0 ? (
                  <div className="expenses-empty">
                    No claim activity recorded yet. Submitting or updating a claim will appear here
                    with live notification delivery status.
                  </div>
                ) : (
                  <div className="expenses-activity-list">
                    {summary.recentActivity.map((ev) => (
                      <div key={ev.id} className="expenses-activity-card">
                        <div className="expenses-activity-head">
                          <div className="expenses-pill-row" style={{ margin: 0 }}>
                            <span className="expenses-badge">
                              {formatActivityActionLabel(ev.action)}
                            </span>
                            {ev.claimNumber && (
                              <span className="expenses-badge is-inactive">{ev.claimNumber}</span>
                            )}
                          </div>
                          <span className="expenses-activity-time">
                            {formatSydneyDateTime(ev.timestamp)}
                          </span>
                        </div>
                        <div className="expenses-activity-meta">
                          By {ev.actorEmail}
                          {ev.note ? ` · ${ev.note}` : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
