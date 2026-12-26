import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRightCircle,
  Ban,
  CheckCircle2,
  ClipboardList,
  Edit3,
  PlusCircle,
  RefreshCw,
  ThumbsUp,
  Trash2,
  XCircle
} from 'lucide-react';
import {
  PURCHASE_REQUEST_STATUS_META,
  formatAudCents,
  parseAudDollarsToCents,
  todaySydneyIsoDate
} from './expenses-model.mjs';

function makeIdempotencyKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function ExpensesPurchaseRequests({
  api,
  principal = null,
  portfolios = [],
  categories = [],
  scope = 'scoped',
  onConvertedToClaim = null,
  onChanged = null,
  initialItems = null
}) {
  const canSubmit = Boolean(scope === 'mine' || principal?.capabilities?.includes('claims.submit'));
  const [items, setItems] = useState(Array.isArray(initialItems) ? initialItems : []);
  const [events, setEvents] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(!Array.isArray(initialItems));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [statusFilter, setStatusFilter] = useState('all');
  const [portfolioFilter, setPortfolioFilter] = useState('');
  const [search, setSearch] = useState('');

  // Create / edit form state
  const [showForm, setShowForm] = useState(false);
  const [editingPr, setEditingPr] = useState(null);
  const [formPortfolioId, setFormPortfolioId] = useState(portfolios[0]?.id || '');
  const [formEventId, setFormEventId] = useState('');
  const [formSupplierId, setFormSupplierId] = useState('');
  const [formCategory, setFormCategory] = useState(categories[0] || '');
  const [formAmount, setFormAmount] = useState('');
  const [formRequestedDate, setFormRequestedDate] = useState(() => todaySydneyIsoDate());
  const [formDescription, setFormDescription] = useState('');
  const [formJustification, setFormJustification] = useState('');
  const [saving, setSaving] = useState(false);

  // Action modal state (endorse / approve / reject / void)
  const [actionModal, setActionModal] = useState(null);
  const [actionNote, setActionNote] = useState('');
  const [busyId, setBusyId] = useState('');

  const portfolioMap = useMemo(
    () => new Map(portfolios.map((p) => [p.id, p.name || p.id])),
    [portfolios]
  );

  const loadPurchaseRequests = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = scope === 'mine' ? '?scope=mine' : '';
      const data = await api(`purchase-requests${qs}`);
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(err?.message || 'Could not load Purchase Requests.');
    } finally {
      setLoading(false);
    }
  }, [api, scope]);

  useEffect(() => {
    if (!Array.isArray(initialItems)) {
      loadPurchaseRequests();
    }
  }, [initialItems, loadPurchaseRequests]);

  useEffect(() => {
    if (!showForm) return;
    let cancelled = false;
    api('events')
      .then((d) => {
        if (!cancelled) setEvents(Array.isArray(d.items) ? d.items : []);
      })
      .catch(() => {});
    api('suppliers?status=active')
      .then((d) => {
        if (!cancelled) setSuppliers(Array.isArray(d.items) ? d.items : []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showForm, api]);

  function openNewForm() {
    setEditingPr(null);
    setFormPortfolioId(portfolios[0]?.id || '');
    setFormEventId('');
    setFormSupplierId('');
    setFormCategory(categories[0] || '');
    setFormAmount('');
    setFormRequestedDate(todaySydneyIsoDate());
    setFormDescription('');
    setFormJustification('');
    setShowForm(true);
    setError('');
    setNotice('');
  }

  function openEditForm(pr) {
    setEditingPr(pr);
    setFormPortfolioId(pr.portfolioId || portfolios[0]?.id || '');
    setFormEventId(pr.eventId || '');
    setFormSupplierId(pr.supplierId || '');
    setFormCategory(pr.category || categories[0] || '');
    setFormAmount(((Number(pr.estimatedAmountCents) || 0) / 100).toFixed(2));
    setFormRequestedDate(pr.requestedDate || todaySydneyIsoDate());
    setFormDescription(pr.description || '');
    setFormJustification(pr.justification || '');
    setShowForm(true);
    setError('');
    setNotice('');
  }

  async function handleSave(mode) {
    setError('');
    setNotice('');
    if (!formPortfolioId) {
      setError('Select a portfolio for this purchase request.');
      return;
    }
    if (!formDescription.trim()) {
      setError('Enter a short description of the planned expenditure.');
      return;
    }
    const parsedCents = parseAudDollarsToCents(formAmount);
    if (parsedCents === null || (mode === 'submit' && parsedCents <= 0)) {
      setError('Enter a valid positive AUD estimated amount (e.g. 250.00).');
      return;
    }

    setSaving(true);
    try {
      await api('purchase-requests', {
        method: 'POST',
        body: JSON.stringify({
          purchaseRequestId: editingPr?.id || null,
          mode,
          portfolioId: formPortfolioId,
          eventId: formEventId || null,
          supplierId: formSupplierId || null,
          category: formCategory || null,
          estimatedAmountCents: parsedCents,
          description: formDescription.trim(),
          justification: formJustification.trim() || null,
          requestedDate: formRequestedDate || todaySydneyIsoDate(),
          expectedVersion: editingPr ? editingPr.version : null,
          idempotencyKey: makeIdempotencyKey('pr-save')
        })
      });
      setShowForm(false);
      setEditingPr(null);
      setNotice(
        mode === 'submit'
          ? 'Purchase request submitted for optional Portfolio Manager endorsement & Office Bearer approval.'
          : 'Purchase request draft saved.'
      );
      await loadPurchaseRequests();
      onChanged?.();
    } catch (err) {
      setError(err?.message || 'Could not save purchase request.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmModalAction() {
    if (!actionModal) return;
    const { pr, kind } = actionModal;
    if ((kind === 'reject' || kind === 'void') && !actionNote.trim()) {
      setError(
        kind === 'reject'
          ? 'Enter a rejection reason before confirming.'
          : 'Enter a void reason before confirming.'
      );
      return;
    }
    setBusyId(pr.id);
    setError('');
    setNotice('');
    try {
      if (kind === 'void') {
        await api(`purchase-requests/${encodeURIComponent(pr.id)}/void`, {
          method: 'POST',
          body: JSON.stringify({
            action: 'void',
            voidReason: actionNote.trim(),
            expectedVersion: pr.version,
            idempotencyKey: makeIdempotencyKey('pr-void')
          })
        });
        setNotice(`Purchase request ${pr.id} voided.`);
      } else {
        await api(`purchase-requests/${encodeURIComponent(pr.id)}/review`, {
          method: 'POST',
          body: JSON.stringify({
            decision: kind,
            note: actionNote.trim(),
            expectedVersion: pr.version,
            idempotencyKey: makeIdempotencyKey(`pr-${kind}`)
          })
        });
        setNotice(
          kind === 'endorse'
            ? 'Purchase request endorsed by Portfolio Manager.'
            : kind === 'approve'
              ? 'Purchase request approved — ready to convert into an Expense Claim.'
              : 'Purchase request rejected.'
        );
      }
      setActionModal(null);
      setActionNote('');
      await loadPurchaseRequests();
      onChanged?.();
    } catch (err) {
      setError(err?.message || 'Could not update purchase request.');
    } finally {
      setBusyId('');
    }
  }

  async function handleDiscardDraft(pr) {
    setBusyId(pr.id);
    setError('');
    setNotice('');
    try {
      await api(`purchase-requests/${encodeURIComponent(pr.id)}/void`, {
        method: 'POST',
        body: JSON.stringify({
          action: 'discard',
          expectedVersion: pr.version,
          idempotencyKey: makeIdempotencyKey('pr-discard')
        })
      });
      setNotice('Draft purchase request discarded.');
      await loadPurchaseRequests();
      onChanged?.();
    } catch (err) {
      setError(err?.message || 'Could not discard draft.');
    } finally {
      setBusyId('');
    }
  }

  async function handleConvert(pr) {
    setBusyId(pr.id);
    setError('');
    setNotice('');
    try {
      const result = await api(`purchase-requests/${encodeURIComponent(pr.id)}/convert`, {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: pr.version,
          idempotencyKey: makeIdempotencyKey('pr-convert')
        })
      });
      setNotice(
        `Converted into Draft Expense Claim ${result.claim?.claimNumber || result.claim?.id}.`
      );
      await loadPurchaseRequests();
      onChanged?.();
      if (onConvertedToClaim && result.claim) {
        onConvertedToClaim({
          claim: result.claim,
          lineItems: result.lineItems || [],
          attachments: []
        });
      }
    } catch (err) {
      setError(err?.message || 'Could not convert purchase request into an Expense Claim.');
    } finally {
      setBusyId('');
    }
  }

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((pr) => {
      if (statusFilter !== 'all' && pr.status !== statusFilter) return false;
      if (portfolioFilter && pr.portfolioId !== portfolioFilter) return false;
      if (q) {
        const hay =
          `${pr.id} ${pr.description} ${pr.requesterEmail} ${pr.supplierName || ''} ${portfolioMap.get(pr.portfolioId) || pr.portfolioId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, statusFilter, portfolioFilter, search, portfolioMap]);

  const counts = useMemo(() => {
    const c = { all: items.length, pending: 0, approved: 0, converted: 0 };
    for (const pr of items) {
      if (pr.status === 'submitted' || pr.status === 'endorsed') c.pending += 1;
      if (pr.status === 'approved') c.approved += 1;
      if (pr.status === 'converted') c.converted += 1;
    }
    return c;
  }, [items]);

  return (
    <div className="expenses-panel" role="tabpanel">
      <div className="expenses-panel-head">
        <div>
          <h2>
            <ClipboardList size={18} aria-hidden="true" /> Optional Purchase Requests
          </h2>
          <p>
            Request pre-spend authorisation before incurring an expense. Approved requests convert
            1:1 into a pre-filled Draft Expense Claim so you can attach receipts and submit actuals.
          </p>
        </div>
        <div className="expenses-row-actions">
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadPurchaseRequests()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {canSubmit && (
            <button type="button" className="btn" onClick={openNewForm}>
              <PlusCircle size={16} aria-hidden="true" /> New Purchase Request
            </button>
          )}
        </div>
      </div>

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

      <div className="expenses-stats" aria-label="Purchase Request summary">
        <div className="expenses-stat">
          <span>Visible requests</span>
          <strong>{counts.all}</strong>
        </div>
        <div className="expenses-stat">
          <span>Awaiting review</span>
          <strong>{counts.pending}</strong>
        </div>
        <div className="expenses-stat">
          <span>Approved (ready to convert)</span>
          <strong>{counts.approved}</strong>
        </div>
        <div className="expenses-stat">
          <span>Converted to claims</span>
          <strong>{counts.converted}</strong>
        </div>
      </div>

      {showForm && (
        <div className="expenses-subpanel" style={{ marginBottom: '18px' }}>
          <div className="expenses-panel-head" style={{ marginBottom: '12px' }}>
            <div>
              <h3 style={{ margin: 0 }}>
                {editingPr ? `Edit Draft PR (${editingPr.id})` : 'New Optional Purchase Request'}
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                Approved estimates appear in Committed operational budgets until converted to an
                Expense Claim.
              </p>
            </div>
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => {
                setShowForm(false);
                setEditingPr(null);
              }}
            >
              Cancel
            </button>
          </div>

          <div className="expenses-form-grid">
            <label className="expenses-field">
              <span>Portfolio *</span>
              <select value={formPortfolioId} onChange={(e) => setFormPortfolioId(e.target.value)}>
                <option value="">Select portfolio…</option>
                {portfolios.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name || p.id}
                  </option>
                ))}
              </select>
            </label>

            <label className="expenses-field">
              <span>Estimated Amount (AUD) *</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 450.00"
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
              />
            </label>

            <label className="expenses-field">
              <span>Planned Spend Date *</span>
              <input
                type="date"
                value={formRequestedDate}
                onChange={(e) => setFormRequestedDate(e.target.value)}
              />
            </label>

            <label className="expenses-field">
              <span>Expense Category (optional)</span>
              <select value={formCategory} onChange={(e) => setFormCategory(e.target.value)}>
                <option value="">— Optional —</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </label>

            <label className="expenses-field">
              <span>Calendar Event (optional)</span>
              <select value={formEventId} onChange={(e) => setFormEventId(e.target.value)}>
                <option value="">— No linked event —</option>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.startDate ? `${ev.startDate} · ` : ''}
                    {ev.title || ev.id}
                  </option>
                ))}
              </select>
            </label>

            <label className="expenses-field">
              <span>Expected Supplier (optional)</span>
              <select value={formSupplierId} onChange={(e) => setFormSupplierId(e.target.value)}>
                <option value="">— Not set / reimbursement —</option>
                {suppliers.map((sup) => (
                  <option key={sup.id} value={sup.id}>
                    {sup.name}
                    {sup.abnFormatted ? ` (ABN ${sup.abnFormatted})` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="expenses-field" style={{ marginTop: '10px' }}>
            <span>Description of planned purchase *</span>
            <input
              type="text"
              maxLength={1000}
              placeholder="e.g. Hall catering and disposables for Youth Night"
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
            />
          </label>

          <label className="expenses-field" style={{ marginTop: '10px' }}>
            <span>Business justification / quotes (optional)</span>
            <textarea
              rows={2}
              maxLength={1000}
              placeholder="Briefly note why this spend is needed or reference quotes."
              value={formJustification}
              onChange={(e) => setFormJustification(e.target.value)}
            />
          </label>

          <div className="expenses-row-actions" style={{ marginTop: '14px' }}>
            <button
              type="button"
              className="expenses-btn-sm"
              disabled={saving}
              onClick={() => handleSave('draft')}
            >
              Save Draft
            </button>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => handleSave('submit')}
            >
              {saving ? 'Saving…' : 'Submit Purchase Request'}
            </button>
          </div>
        </div>
      )}

      {actionModal && (
        <div
          className="expenses-subpanel"
          role="dialog"
          aria-label="Purchase Request action"
          style={{ marginBottom: '16px' }}
        >
          <h3 style={{ margin: '0 0 6px' }}>
            {actionModal.kind === 'endorse'
              ? 'Endorse Purchase Request (Portfolio Manager)'
              : actionModal.kind === 'approve'
                ? 'Approve Purchase Request (Office Bearer)'
                : actionModal.kind === 'reject'
                  ? 'Reject Purchase Request'
                  : 'Void Purchase Request'}
          </h3>
          <p style={{ margin: '0 0 10px', fontSize: '13px', color: 'var(--muted)' }}>
            {actionModal.pr.description} · {formatAudCents(actionModal.pr.estimatedAmountCents)}
          </p>
          <label className="expenses-field">
            <span>
              {actionModal.kind === 'reject' || actionModal.kind === 'void'
                ? 'Reason (required) *'
                : 'Note (optional)'}
            </span>
            <textarea
              rows={2}
              value={actionNote}
              onChange={(e) => setActionNote(e.target.value)}
              placeholder={
                actionModal.kind === 'reject'
                  ? 'Explain why this request is rejected'
                  : actionModal.kind === 'void'
                    ? 'Explain why this request is being voided'
                    : 'Optional endorsement or approval note'
              }
            />
          </label>
          <div className="expenses-row-actions" style={{ marginTop: '10px' }}>
            <button
              type="button"
              className="btn"
              disabled={busyId === actionModal.pr.id}
              onClick={handleConfirmModalAction}
            >
              Confirm
            </button>
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => {
                setActionModal(null);
                setActionNote('');
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="expenses-filter-bar" style={{ marginBottom: '14px' }}>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">All statuses</option>
          {Object.entries(PURCHASE_REQUEST_STATUS_META).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.label}
            </option>
          ))}
        </select>
        {scope !== 'mine' && (
          <select
            aria-label="Filter by portfolio"
            value={portfolioFilter}
            onChange={(e) => setPortfolioFilter(e.target.value)}
          >
            <option value="">All portfolios</option>
            {portfolios.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || p.id}
              </option>
            ))}
          </select>
        )}
        <input
          type="search"
          aria-label="Search purchase requests"
          placeholder="Search description, requester, supplier…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading Purchase Requests…
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="expenses-empty">
          No purchase requests match the current filter. Purchase Requests are optional — raise one
          whenever you want pre-spend approval before paying.
        </div>
      ) : (
        <div className="expenses-table-wrap">
          <table className="expenses-table">
            <thead>
              <tr>
                <th>Request</th>
                <th>Portfolio / FY</th>
                <th>Estimate</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((pr) => {
                const st = PURCHASE_REQUEST_STATUS_META[pr.status] || {
                  label: pr.status,
                  tone: 'inactive'
                };
                const perms = pr.actorPermissions || {};
                const isBusy = busyId === pr.id;
                return (
                  <tr key={pr.id}>
                    <td>
                      <strong>{pr.description}</strong>
                      <div className="expenses-person-email">
                        {pr.requesterEmail} · {pr.requestedDate}
                        {pr.supplierName ? ` · Supplier: ${pr.supplierName}` : ''}
                      </div>
                      {pr.endorsedByEmail && (
                        <div className="expenses-person-email">
                          PM endorsed by {pr.endorsedByEmail}
                          {pr.endorsementNote ? ` — “${pr.endorsementNote}”` : ''}
                        </div>
                      )}
                      {pr.approvedByEmail && (
                        <div className="expenses-person-email">
                          Approved by {pr.approvedByEmail}
                          {pr.approvalNote ? ` — “${pr.approvalNote}”` : ''}
                        </div>
                      )}
                      {pr.rejectionReason && (
                        <div className="expenses-person-email">Rejected: {pr.rejectionReason}</div>
                      )}
                      {pr.voidReason && (
                        <div className="expenses-person-email">Voided: {pr.voidReason}</div>
                      )}
                      {pr.convertedExpenseId && (
                        <div className="expenses-person-email">
                          Linked Claim: <code>{pr.convertedExpenseId}</code>
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{portfolioMap.get(pr.portfolioId) || pr.portfolioId}</div>
                      <div className="expenses-person-email">
                        {pr.financialYear}
                        {pr.eventId ? ` · Event linked` : ''}
                      </div>
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      <strong>{formatAudCents(pr.estimatedAmountCents)}</strong>
                    </td>
                    <td>
                      <span className={`expenses-badge is-${st.tone}`}>{st.label}</span>
                    </td>
                    <td>
                      <div className="expenses-row-actions">
                        {perms.canEdit && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={isBusy}
                            onClick={() => openEditForm(pr)}
                          >
                            <Edit3 size={14} aria-hidden="true" /> Edit
                          </button>
                        )}
                        {perms.canDiscardDraft && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={isBusy}
                            onClick={() => handleDiscardDraft(pr)}
                          >
                            <Trash2 size={14} aria-hidden="true" /> Discard
                          </button>
                        )}
                        {perms.canEndorse && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={isBusy}
                            onClick={() => {
                              setActionModal({ pr, kind: 'endorse' });
                              setActionNote('');
                            }}
                          >
                            <ThumbsUp size={14} aria-hidden="true" /> Endorse
                          </button>
                        )}
                        {perms.canApprove && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={isBusy}
                            onClick={() => {
                              setActionModal({ pr, kind: 'approve' });
                              setActionNote('');
                            }}
                          >
                            <CheckCircle2 size={14} aria-hidden="true" /> Approve
                          </button>
                        )}
                        {perms.canReject && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={isBusy}
                            onClick={() => {
                              setActionModal({ pr, kind: 'reject' });
                              setActionNote('');
                            }}
                          >
                            <XCircle size={14} aria-hidden="true" /> Reject
                          </button>
                        )}
                        {perms.canConvert && (
                          <button
                            type="button"
                            className="btn"
                            disabled={isBusy}
                            onClick={() => handleConvert(pr)}
                          >
                            <ArrowRightCircle size={15} aria-hidden="true" /> Convert to Claim
                          </button>
                        )}
                        {perms.canVoid && !perms.canDiscardDraft && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={isBusy}
                            onClick={() => {
                              setActionModal({ pr, kind: 'void' });
                              setActionNote('');
                            }}
                          >
                            <Ban size={14} aria-hidden="true" /> Void
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
