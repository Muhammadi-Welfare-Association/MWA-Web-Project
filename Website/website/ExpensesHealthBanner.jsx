import React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckSquare,
  Landmark,
  Settings,
  ShieldCheck
} from 'lucide-react';
import { formatAudCents } from './expenses-model.mjs';

export default function ExpensesHealthBanner({
  health = null,
  context = 'overview',
  canSeeBankReconciliation = false,
  canSeeApprovals = false,
  canSeeSettings = false,
  onNavigateTab = null
}) {
  if (!health || health.visible === false) return null;

  const isPortfolioOnly = health.scope === 'portfolio';
  const isHealthy = health.status === 'healthy' || Number(health.totalActionItems ?? 0) === 0;
  const priorDebits = health.priorMonthUnmatchedDebits || null;
  const paidUnreconciled = health.paidUnreconciledClaims || null;
  const overdue = health.overdueApprovals || null;
  const schedule = health.schedule || {};
  const thresholds = health.thresholds || {};
  const remindersPaused = thresholds.enabled === false;

  const heading = isPortfolioOnly
    ? isHealthy
      ? 'Portfolio Approval Health — All Clear'
      : 'Portfolio Approval Health — Action Required'
    : isHealthy
      ? 'Reconciliation & Approval Health — All Clear'
      : 'Reconciliation & Approval Health — Action Required';

  return (
    <section
      className={`expenses-health-banner ${isHealthy ? 'is-healthy' : 'is-attention'}`}
      role={isHealthy ? 'status' : 'region'}
      aria-label={heading}
    >
      <div className="expenses-health-head">
        <div className="expenses-health-title-wrap">
          {isHealthy ? (
            <ShieldCheck size={19} aria-hidden="true" className="expenses-health-icon is-healthy" />
          ) : (
            <AlertTriangle
              size={19}
              aria-hidden="true"
              className="expenses-health-icon is-attention"
            />
          )}
          <div>
            <h3 className="expenses-health-title">{heading}</h3>
            <p className="expenses-health-sub">
              {isHealthy
                ? isPortfolioOnly
                  ? `No portfolio claims waiting more than ${overdue?.thresholdDays ?? 7} days.`
                  : `0 prior-month (${priorDebits?.periodLabel || schedule.priorMonthLabel || 'prior month'}) unmatched debits, 0 overdue paid claims (> ${paidUnreconciled?.graceDays ?? 14}d), and 0 overdue approvals (> ${overdue?.thresholdDays ?? 7}d).`
                : `${health.totalActionItems} item${health.totalActionItems === 1 ? '' : 's'} require attention before monthly close (${priorDebits?.periodLabel || schedule.priorMonthLabel || 'current cycle'}).`}
            </p>
          </div>
        </div>
        <div className="expenses-health-badges">
          {remindersPaused && (
            <span className="expenses-badge is-inactive">Monthly reminders paused</span>
          )}
          {schedule.nextScheduledRunDate && (
            <span
              className="expenses-badge"
              title="Scheduled 1st business day of the month at 09:00 Australia/Sydney"
            >
              <CalendarClock size={12} aria-hidden="true" /> Next digest:{' '}
              {schedule.nextScheduledRunDate}
            </span>
          )}
        </div>
      </div>

      {!isHealthy && (
        <div className="expenses-health-signals">
          {!isPortfolioOnly && priorDebits && (
            <div
              className={`expenses-health-signal ${priorDebits.count > 0 ? 'has-items' : 'is-clear'}`}
            >
              <span className="expenses-health-signal-label">
                Unmatched debits ({priorDebits.periodLabel || schedule.priorMonthLabel})
              </span>
              <strong>{priorDebits.count}</strong>
              <span className="expenses-health-signal-meta">
                {formatAudCents(priorDebits.totalCents ?? 0)}
                {priorDebits.allUnmatchedCount > priorDebits.count
                  ? ` · ${priorDebits.allUnmatchedCount} total unmatched`
                  : ''}
              </span>
            </div>
          )}

          {!isPortfolioOnly && paidUnreconciled && (
            <div
              className={`expenses-health-signal ${paidUnreconciled.count > 0 ? 'has-items' : 'is-clear'}`}
            >
              <span className="expenses-health-signal-label">
                Paid claims unreconciled (&ge; {paidUnreconciled.graceDays ?? 14}d)
              </span>
              <strong>{paidUnreconciled.count}</strong>
              <span className="expenses-health-signal-meta">
                {formatAudCents(paidUnreconciled.totalCents ?? 0)}
              </span>
            </div>
          )}

          {overdue && (
            <div
              className={`expenses-health-signal ${overdue.count > 0 ? 'has-items' : 'is-clear'}`}
            >
              <span className="expenses-health-signal-label">
                Overdue approvals (&ge; {overdue.thresholdDays ?? 7}d)
              </span>
              <strong>{overdue.count}</strong>
              <span className="expenses-health-signal-meta">
                {formatAudCents(overdue.totalCents ?? 0)}
              </span>
            </div>
          )}
        </div>
      )}

      {onNavigateTab && (
        <div className="expenses-health-actions">
          {!isPortfolioOnly &&
            context !== 'bank-reconciliation' &&
            canSeeBankReconciliation &&
            ((priorDebits?.count ?? 0) > 0 || (paidUnreconciled?.count ?? 0) > 0) && (
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => onNavigateTab('bank-reconciliation')}
              >
                <Landmark size={14} aria-hidden="true" /> Review Bank Queue
              </button>
            )}
          {canSeeApprovals && (overdue?.count ?? 0) > 0 && (
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => onNavigateTab('pending-approvals')}
            >
              <CheckSquare size={14} aria-hidden="true" /> Open Pending Approvals
            </button>
          )}
          {canSeeSettings && (
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => onNavigateTab('settings')}
            >
              <Settings size={14} aria-hidden="true" /> Reminder Thresholds
            </button>
          )}
        </div>
      )}
    </section>
  );
}
