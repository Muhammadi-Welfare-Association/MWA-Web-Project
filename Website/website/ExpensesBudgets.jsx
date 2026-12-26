import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Ban,
  Edit3,
  PieChart,
  PlusCircle,
  RefreshCw,
  RotateCcw
} from 'lucide-react';
import {
  BUDGET_ALERT_META,
  BUDGET_SCOPE_META,
  BUDGET_STATUS_META,
  buildAuFinancialYearOptions,
  canManageBudgets,
  computeCurrentAuFinancialYearClient,
  formatAudCents,
  parseAudDollarsToCents
} from './expenses-model.mjs';

function makeIdempotencyKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function ExpensesBudgets({
  api,
  principal = null,
  portfolios = [],
  onChanged = null,
  initialData = null
}) {
  const canManage = canManageBudgets(principal);
  const defaultFy = useMemo(() => computeCurrentAuFinancialYearClient(), []);

  const [items, setItems] = useState(Array.isArray(initialData?.items) ? initialData.items : []);
  const [summary, setSummary] = useState(initialData?.summary || null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [fyFilter, setFyFilter] = useState(defaultFy);
  const [scopeFilter, setScopeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('active');

  // Create / edit form
  const [showForm, setShowForm] = useState(false);
  const [editingBudget, setEditingBudget] = useState(null);
  const [formScope, setFormScope] = useState('portfolio');
  const [formFy, setFormFy] = useState(defaultFy);
  const [formPortfolioId, setFormPortfolioId] = useState(portfolios[0]?.id || '');
  const [formEventId, setFormEventId] = useState('');
  const [formLabel, setFormLabel] = useState('');
  const [formAmount, setFormAmount] = useState('');
  const [formStatus, setFormStatus] = useState('active');
  const [formNotes, setFormNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const [voidModal, setVoidModal] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [busyId, setBusyId] = useState('');

  const portfolioMap = useMemo(
    () => new Map(portfolios.map((p) => [p.id, p.name || p.id])),
    [portfolios]
  );

  const fyOptions = useMemo(() => {
    const base = new Set(buildAuFinancialYearOptions());
    for (const fy of summary?.availableFinancialYears || []) base.add(fy);
    return [...base].sort().reverse();
  }, [summary]);

  const loadBudgets = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (fyFilter && fyFilter !== 'all') params.set('financialYear', fyFilter);
      if (scopeFilter && scopeFilter !== 'all') params.set('scope', scopeFilter);
      if (statusFilter && statusFilter !== 'all') params.set('status', statusFilter);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const data = await api(`budgets${qs}`);
      setItems(Array.isArray(data.items) ? data.items : []);
      setSummary(data.summary || null);
    } catch (err) {
      setError(err?.message || 'Could not load operational budgets.');
    } finally {
      setLoading(false);
    }
  }, [api, fyFilter, scopeFilter, statusFilter]);

  useEffect(() => {
    if (!initialData) {
      loadBudgets();
    }
  }, [initialData, loadBudgets]);

  useEffect(() => {
    if (!showForm) return;
    let cancelled = false;
    api('events')
      .then((d) => {
        if (!cancelled) setEvents(Array.isArray(d.items) ? d.items : []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showForm, api]);

  function openNewForm() {
    setEditingBudget(null);
    setFormScope('portfolio');
    setFormFy(fyFilter !== 'all' ? fyFilter : defaultFy);
    setFormPortfolioId(portfolios[0]?.id || '');
    setFormEventId('');
    setFormLabel('');
    setFormAmount('');
    setFormStatus('active');
    setFormNotes('');
    setShowForm(true);
    setError('');
    setNotice('');
  }

  function openEditForm(budget) {
    setEditingBudget(budget);
    setFormScope(budget.scope);
    setFormFy(budget.financialYear);
    setFormPortfolioId(budget.portfolioId || '');
    setFormEventId(budget.eventId || '');
    setFormLabel(budget.label || '');
    setFormAmount(((Number(budget.allocatedAmountCents) || 0) / 100).toFixed(2));
    setFormStatus(budget.status === 'voided' ? 'closed' : budget.status);
    setFormNotes(budget.notes || '');
    setShowForm(true);
    setError('');
    setNotice('');
  }

  async function handleSave(e) {
    e.preventDefault();
    setError('');
    setNotice('');

    if (formScope === 'portfolio' && !formPortfolioId) {
      setError('Select a portfolio for a Portfolio budget.');
      return;
    }
    if (formScope === 'event' && !formEventId) {
      setError('Select a Calendar Event for an Event budget.');
      return;
    }
    const parsedCents = parseAudDollarsToCents(formAmount);
    if (parsedCents === null || parsedCents < 0) {
      setError('Enter a valid AUD allocated budget amount (e.g. 5000.00).');
      return;
    }

    const matchedEvent = events.find((ev) => ev.id === formEventId);

    setSaving(true);
    try {
      await api('budgets', {
        method: 'POST',
        body: JSON.stringify({
          budgetId: editingBudget?.id || null,
          scope: formScope,
          financialYear: formFy,
          portfolioId: formScope === 'annual' ? null : formPortfolioId || null,
          eventId: formScope === 'event' ? formEventId : null,
          eventTitle:
            formScope === 'event' ? matchedEvent?.title || editingBudget?.eventTitle || null : null,
          label: formLabel.trim() || null,
          status: formStatus,
          allocatedAmountCents: parsedCents,
          notes: formNotes.trim() || null,
          expectedVersion: editingBudget ? editingBudget.version : null,
          idempotencyKey: makeIdempotencyKey('bdg-save')
        })
      });
      setShowForm(false);
      setEditingBudget(null);
      setNotice(editingBudget ? 'Operational budget updated.' : 'Operational budget created.');
      await loadBudgets();
      onChanged?.();
    } catch (err) {
      setError(err?.message || 'Could not save budget.');
    } finally {
      setSaving(false);
    }
  }

  async function handleStatusChange(budget, nextStatus, reason = '') {
    setBusyId(budget.id);
    setError('');
    setNotice('');
    try {
      await api(`budgets/${encodeURIComponent(budget.id)}/status`, {
        method: 'POST',
        body: JSON.stringify({
          status: nextStatus,
          voidReason: reason,
          expectedVersion: budget.version,
          idempotencyKey: makeIdempotencyKey(`bdg-${nextStatus}`)
        })
      });
      setVoidModal(null);
      setVoidReason('');
      setNotice(`Budget marked ${nextStatus}.`);
      await loadBudgets();
      onChanged?.();
    } catch (err) {
      setError(err?.message || 'Could not update budget status.');
    } finally {
      setBusyId('');
    }
  }

  function resolveBudgetTitle(b) {
    if (b.label) return b.label;
    if (b.scope === 'annual') return `MWA Annual Operational Budget (${b.financialYear})`;
    if (b.scope === 'portfolio') {
      return `${portfolioMap.get(b.portfolioId) || b.portfolioId} (${b.financialYear})`;
    }
    return `${b.eventTitle || b.eventId} (${b.financialYear})`;
  }

  return (
    <div className="expenses-panel" role="tabpanel">
      <div className="expenses-panel-head">
        <div>
          <h2>
            <PieChart size={18} aria-hidden="true" /> Three-Level Operational Budgets
          </h2>
          <p>
            Track Annual, Portfolio, and Calendar Event allocations against Committed (approved PRs
            + pending claims), Approved/Payable, and Paid/Reconciled spend. Strictly advisory — OBA
            remains MWA&apos;s authoritative general ledger.
          </p>
        </div>
        <div className="expenses-row-actions">
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadBudgets()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {canManage && (
            <button type="button" className="btn" onClick={openNewForm}>
              <PlusCircle size={16} aria-hidden="true" /> Add Budget
            </button>
          )}
        </div>
      </div>

      {!canManage && (
        <div className="expenses-alert" role="status" style={{ marginBottom: '14px' }}>
          <span>
            Read-only budget view. Only Treasurer and Super Admin (<code>settings.manage</code>) can
            create or edit operational budgets.
          </span>
        </div>
      )}

      {error && (
        <div className="expenses-alert" role="alert">
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="expenses-alert is-ok" role="status">
          <span>{notice}</span>
        </div>
      )}

      {summary && (
        <div className="expenses-stats" aria-label="Budgets KPI summary">
          <div className="expenses-stat">
            <span>Active budgets</span>
            <strong>{summary.activeCount ?? 0}</strong>
          </div>
          <div className="expenses-stat">
            <span>Annual / Portfolio / Event</span>
            <strong>
              {summary.annualCount ?? 0} / {summary.portfolioCount ?? 0} / {summary.eventCount ?? 0}
            </strong>
          </div>
          <div className="expenses-stat">
            <span>Near limit (&gt;=80%)</span>
            <strong>{summary.warningCount ?? 0}</strong>
          </div>
          <div className="expenses-stat">
            <span>Over budget (&gt;100%)</span>
            <strong>{summary.overBudgetCount ?? 0}</strong>
          </div>
        </div>
      )}

      {showForm && canManage && (
        <form className="expenses-subpanel" onSubmit={handleSave} style={{ marginBottom: '18px' }}>
          <div className="expenses-panel-head" style={{ marginBottom: '12px' }}>
            <div>
              <h3 style={{ margin: 0 }}>
                {editingBudget ? 'Edit Operational Budget' : 'New Operational Budget'}
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                One active budget is permitted per (Scope, Financial Year, Portfolio, Event) tuple.
              </p>
            </div>
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => {
                setShowForm(false);
                setEditingBudget(null);
              }}
            >
              Cancel
            </button>
          </div>

          <div className="expenses-form-grid">
            <label className="expenses-field">
              <span>Budget Level *</span>
              <select
                value={formScope}
                disabled={Boolean(editingBudget)}
                onChange={(e) => setFormScope(e.target.value)}
              >
                {Object.entries(BUDGET_SCOPE_META).map(([key, meta]) => (
                  <option key={key} value={key}>
                    {meta.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="expenses-field">
              <span>Financial Year *</span>
              <select
                value={formFy}
                disabled={Boolean(editingBudget)}
                onChange={(e) => setFormFy(e.target.value)}
              >
                {fyOptions.map((fy) => (
                  <option key={fy} value={fy}>
                    {fy}
                  </option>
                ))}
              </select>
            </label>

            {formScope !== 'annual' && (
              <label className="expenses-field">
                <span>
                  Portfolio {formScope === 'portfolio' ? '*' : '(optional tag for PM visibility)'}
                </span>
                <select
                  value={formPortfolioId}
                  disabled={Boolean(editingBudget && formScope === 'portfolio')}
                  onChange={(e) => setFormPortfolioId(e.target.value)}
                >
                  <option value="">
                    {formScope === 'portfolio' ? 'Select portfolio…' : '— Optional —'}
                  </option>
                  {portfolios.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || p.id}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {formScope === 'event' && (
              <label className="expenses-field">
                <span>Calendar Event *</span>
                <select
                  value={formEventId}
                  disabled={Boolean(editingBudget)}
                  onChange={(e) => setFormEventId(e.target.value)}
                >
                  <option value="">Select event…</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.startDate ? `${ev.startDate} · ` : ''}
                      {ev.title || ev.id}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="expenses-field">
              <span>Allocated Budget (AUD) *</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 15000.00"
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
              />
            </label>

            <label className="expenses-field">
              <span>Status *</span>
              <select value={formStatus} onChange={(e) => setFormStatus(e.target.value)}>
                <option value="active">Active</option>
                <option value="draft">Draft</option>
                <option value="closed">Closed</option>
              </select>
            </label>

            <label className="expenses-field">
              <span>Display Label (optional)</span>
              <input
                type="text"
                maxLength={160}
                placeholder="Optional custom heading"
                value={formLabel}
                onChange={(e) => setFormLabel(e.target.value)}
              />
            </label>
          </div>

          <label className="expenses-field" style={{ marginTop: '10px' }}>
            <span>Operational Notes (optional)</span>
            <textarea
              rows={2}
              maxLength={1000}
              placeholder="EC budget approval reference or operational notes"
              value={formNotes}
              onChange={(e) => setFormNotes(e.target.value)}
            />
          </label>

          <div className="expenses-row-actions" style={{ marginTop: '14px' }}>
            <button type="submit" className="btn" disabled={saving}>
              {saving ? 'Saving…' : editingBudget ? 'Save Changes' : 'Create Budget'}
            </button>
          </div>
        </form>
      )}

      {voidModal && (
        <div
          className="expenses-subpanel"
          role="dialog"
          aria-label="Void budget"
          style={{ marginBottom: '16px' }}
        >
          <h3 style={{ margin: '0 0 6px' }}>Void Budget: {resolveBudgetTitle(voidModal)}</h3>
          <label className="expenses-field">
            <span>Void reason (required) *</span>
            <textarea
              rows={2}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Explain why this budget is being voided"
            />
          </label>
          <div className="expenses-row-actions" style={{ marginTop: '10px' }}>
            <button
              type="button"
              className="btn"
              disabled={busyId === voidModal.id || !voidReason.trim()}
              onClick={() => handleStatusChange(voidModal, 'voided', voidReason.trim())}
            >
              Confirm Void
            </button>
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => {
                setVoidModal(null);
                setVoidReason('');
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="expenses-filter-bar" style={{ marginBottom: '16px' }}>
        <select
          aria-label="Filter by financial year"
          value={fyFilter}
          onChange={(e) => setFyFilter(e.target.value)}
        >
          <option value="all">All Financial Years</option>
          {fyOptions.map((fy) => (
            <option key={fy} value={fy}>
              {fy}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by budget level"
          value={scopeFilter}
          onChange={(e) => setScopeFilter(e.target.value)}
        >
          <option value="all">All levels (Annual, Portfolio, Event)</option>
          {Object.entries(BUDGET_SCOPE_META).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by budget status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="active">Active budgets</option>
          <option value="all">All statuses</option>
          <option value="draft">Draft</option>
          <option value="closed">Closed</option>
          <option value="voided">Voided</option>
        </select>
      </div>

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading operational budgets…
        </div>
      ) : items.length === 0 ? (
        <div className="expenses-empty">
          No operational budgets configured for this filter yet.
          {canManage ? ' Click Add Budget to set an Annual, Portfolio, or Event allocation.' : ''}
        </div>
      ) : (
        <div className="expenses-budget-list">
          {items.map((b) => {
            const rollup = b.rollup || {
              allocatedAmountCents: b.allocatedAmountCents,
              committedCents: 0,
              approvedCents: 0,
              paidCents: 0,
              totalUtilisedCents: 0,
              remainingCents: b.allocatedAmountCents,
              utilisationPct: 0,
              alertLevel: 'healthy'
            };
            const scopeMeta = BUDGET_SCOPE_META[b.scope] || { label: b.scope };
            const statusMeta = BUDGET_STATUS_META[b.status] || {
              label: b.status,
              tone: 'inactive'
            };
            const alertMeta = BUDGET_ALERT_META[rollup.alertLevel] || BUDGET_ALERT_META.healthy;

            const denom = Math.max(rollup.allocatedAmountCents, rollup.totalUtilisedCents, 1);
            const paidW = Math.min(100, (rollup.paidCents / denom) * 100);
            const approvedW = Math.min(100 - paidW, (rollup.approvedCents / denom) * 100);
            const committedW = Math.min(
              100 - paidW - approvedW,
              (rollup.committedCents / denom) * 100
            );
            const isBusy = busyId === b.id;

            return (
              <article
                key={b.id}
                className={`expenses-budget-card is-${rollup.alertLevel}`}
                aria-label={resolveBudgetTitle(b)}
              >
                <div className="expenses-budget-card-head">
                  <div>
                    <div className="expenses-pill-row" style={{ marginBottom: '6px' }}>
                      <span className="expenses-badge">{scopeMeta.label}</span>
                      <span className={`expenses-badge is-${statusMeta.tone}`}>
                        {statusMeta.label}
                      </span>
                      <span className={`expenses-badge is-${alertMeta.tone}`}>
                        {rollup.alertLevel === 'over' && (
                          <AlertTriangle size={12} aria-hidden="true" />
                        )}
                        {alertMeta.label} ({rollup.utilisationPct}%)
                      </span>
                    </div>
                    <h3 style={{ margin: 0 }}>{resolveBudgetTitle(b)}</h3>
                    {b.notes && (
                      <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                        {b.notes}
                      </p>
                    )}
                  </div>

                  <div className="expenses-budget-totals">
                    <div>
                      <span>Allocated</span>
                      <strong>{formatAudCents(rollup.allocatedAmountCents)}</strong>
                    </div>
                    <div>
                      <span>Utilised</span>
                      <strong>{formatAudCents(rollup.totalUtilisedCents)}</strong>
                    </div>
                    <div>
                      <span>{rollup.remainingCents < 0 ? 'Over by' : 'Remaining'}</span>
                      <strong className={rollup.remainingCents < 0 ? 'expenses-text-danger' : ''}>
                        {formatAudCents(Math.abs(rollup.remainingCents))}
                      </strong>
                    </div>
                  </div>
                </div>

                <div
                  className={`expenses-budget-bar ${rollup.alertLevel === 'over' ? 'is-over' : ''}`}
                  role="img"
                  aria-label={`Budget utilisation ${rollup.utilisationPct}%`}
                >
                  {paidW > 0 && (
                    <span
                      className="expenses-budget-seg is-paid"
                      style={{ width: `${paidW}%` }}
                      title={`Paid / Reconciled: ${formatAudCents(rollup.paidCents)}`}
                    />
                  )}
                  {approvedW > 0 && (
                    <span
                      className="expenses-budget-seg is-approved"
                      style={{ width: `${approvedW}%` }}
                      title={`Approved / Payable: ${formatAudCents(rollup.approvedCents)}`}
                    />
                  )}
                  {committedW > 0 && (
                    <span
                      className="expenses-budget-seg is-committed"
                      style={{ width: `${committedW}%` }}
                      title={`Committed (PRs + Pending Claims): ${formatAudCents(rollup.committedCents)}`}
                    />
                  )}
                </div>

                <div className="expenses-budget-legend">
                  <span>
                    <i className="expenses-dot is-paid" /> Paid / Reconciled:{' '}
                    <strong>{formatAudCents(rollup.paidCents)}</strong>
                  </span>
                  <span>
                    <i className="expenses-dot is-approved" /> Approved / Payable:{' '}
                    <strong>{formatAudCents(rollup.approvedCents)}</strong>
                  </span>
                  <span>
                    <i className="expenses-dot is-committed" /> Committed (PRs + Pending):{' '}
                    <strong>{formatAudCents(rollup.committedCents)}</strong>
                  </span>
                </div>

                {canManage && b.status !== 'voided' && (
                  <div className="expenses-row-actions" style={{ marginTop: '10px' }}>
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      disabled={isBusy}
                      onClick={() => openEditForm(b)}
                    >
                      <Edit3 size={14} aria-hidden="true" /> Edit
                    </button>
                    {b.status === 'active' && (
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        disabled={isBusy}
                        onClick={() => handleStatusChange(b, 'closed')}
                      >
                        <Archive size={14} aria-hidden="true" /> Close
                      </button>
                    )}
                    {b.status === 'closed' && (
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        disabled={isBusy}
                        onClick={() => handleStatusChange(b, 'active')}
                      >
                        <RotateCcw size={14} aria-hidden="true" /> Reactivate
                      </button>
                    )}
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      disabled={isBusy}
                      onClick={() => {
                        setVoidModal(b);
                        setVoidReason('');
                      }}
                    >
                      <Ban size={14} aria-hidden="true" /> Void
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
