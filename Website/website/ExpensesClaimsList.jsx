import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Clock,
  CreditCard,
  Download,
  Eye,
  FileText,
  Lock,
  Mail,
  Paperclip,
  Pencil,
  PlusCircle,
  RefreshCw,
  Scale,
  Undo2,
  X
} from 'lucide-react';
import {
  ATTACHMENT_KIND_META,
  CLAIM_STATUS_META,
  NOTIFICATION_DELIVERY_META,
  SETTLEMENT_MODE_META,
  formatActivityActionLabel,
  formatAudCents,
  formatFileBytes,
  formatSydneyDateTime
} from './expenses-model.mjs';
import { triggerAuthenticatedDownload } from './expenses-documents-client.mjs';
import ExpensesEvidenceViewer from './ExpensesEvidenceViewer.jsx';

const EDITABLE_STATUSES = new Set(['draft', 'returned_for_correction']);
const WITHDRAWABLE_STATUSES = new Set([
  'draft',
  'submitted',
  'returned_for_correction',
  'under_portfolio_review',
  'pending_approval'
]);

export default function ExpensesClaimsList({
  api,
  getIdToken = null,
  scope = 'mine',
  portfolios = [],
  currentUserEmail = '',
  onStartNew,
  onEditClaim,
  refreshToken = 0
}) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');

  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [viewerAttachment, setViewerAttachment] = useState(null);

  const portfolioMap = useMemo(() => {
    const m = new Map();
    for (const p of portfolios) m.set(p.id, p.name || p.id);
    return m;
  }, [portfolios]);

  const loadClaims = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ scope, limit: '100' });
      const data = await api('claims?' + params.toString());
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(err?.message || 'Could not load expense claims.');
    } finally {
      setLoading(false);
    }
  }, [api, scope]);

  useEffect(() => {
    loadClaims();
  }, [loadClaims, refreshToken]);

  async function openDetail(claimId) {
    setDetail({ claim: { id: claimId }, lineItems: [], attachments: [], timeline: [] });
    setDetailLoading(true);
    setDetailError('');
    setWithdrawReason('');
    try {
      const data = await api(`claims/${claimId}`);
      setDetail(data);
    } catch (err) {
      setDetailError(err?.message || 'Could not load claim details.');
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    if (withdrawing) return;
    setDetail(null);
    setDetailError('');
    setWithdrawReason('');
  }

  async function handleWithdraw() {
    if (!detail?.claim?.id || withdrawing) return;
    setWithdrawing(true);
    setDetailError('');
    setNotice('');
    try {
      const res = await api(`claims/${detail.claim.id}/withdraw`, {
        method: 'POST',
        body: JSON.stringify({
          reason: withdrawReason.trim() || 'Withdrawn by claimant',
          expectedVersion: Number(detail.claim.version),
          idempotencyKey: `withdraw:${detail.claim.id}:${Date.now()}`
        })
      });
      setNotice(`Withdrew claim ${res.claim?.claimNumber || detail.claim.claimNumber}.`);
      await Promise.all([loadClaims(), openDetail(detail.claim.id)]);
    } catch (err) {
      setDetailError(err?.message || 'Could not withdraw claim.');
    } finally {
      setWithdrawing(false);
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((row) => {
      if (statusFilter && row.status !== statusFilter) return false;
      if (modeFilter && row.settlementMode !== modeFilter) return false;
      if (q) {
        const hay =
          `${row.claimNumber || ''} ${row.description || ''} ${row.claimantEmail || ''} ${row.supplierName || ''} ${row.invoiceNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, search, statusFilter, modeFilter]);

  const ownEmail = currentUserEmail.trim().toLowerCase();

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>{scope === 'mine' ? 'My Expense Claims' : 'Expense Claims'}</h2>
          <p>
            {scope === 'mine'
              ? 'View your drafts, submitted claims, status timelines, and withdraw open claims.'
              : 'Role-scoped expense claims across your authorised portfolios.'}
          </p>
        </div>
        <div className="expenses-row-actions">
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadClaims()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {onStartNew && (
            <button type="button" className="btn" onClick={onStartNew}>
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
      {notice && (
        <div className="expenses-notice" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="expenses-toolbar">
        <input
          type="search"
          aria-label="Search claims by number, description, or invoice"
          placeholder="Search by claim #, description, supplier, or invoice…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter claims by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">All statuses</option>
          {Object.entries(CLAIM_STATUS_META).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter claims by settlement mode"
          value={modeFilter}
          onChange={(e) => setModeFilter(e.target.value)}
        >
          <option value="">All settlement modes</option>
          {Object.entries(SETTLEMENT_MODE_META).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.label}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading expense claims…
        </div>
      ) : filtered.length === 0 ? (
        <div className="expenses-empty">
          {items.length === 0
            ? 'No expense claims found yet. Use New Expense to submit your first claim.'
            : 'No claims match your current search or filters.'}
        </div>
      ) : (
        <div className="expenses-table-wrap">
          <table className="expenses-table">
            <thead>
              <tr>
                <th>Claim #</th>
                <th>Summary &amp; Portfolio</th>
                <th>Mode</th>
                <th>Total (AUD)</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => {
                const st = CLAIM_STATUS_META[row.status] || {
                  label: row.status,
                  tone: 'inactive'
                };
                const mode = SETTLEMENT_MODE_META[row.settlementMode]?.short || row.settlementMode;
                const isOwn = ownEmail && row.claimantEmail?.toLowerCase() === ownEmail;
                const canEdit = isOwn && EDITABLE_STATUSES.has(row.status);
                return (
                  <tr key={row.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <strong>{row.claimNumber}</strong>
                      <div className="expenses-person-email">{row.incurredDate}</div>
                    </td>
                    <td>
                      <span className="expenses-person-name">{row.description}</span>
                      <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                        <span className="expenses-badge">
                          {portfolioMap.get(row.portfolioId) || row.portfolioId}
                        </span>
                        <span className="expenses-badge is-inactive">
                          {row.lineItemCount} {row.lineItemCount === 1 ? 'item' : 'items'}
                        </span>
                        {Number(row.attachmentCount || 0) > 0 && (
                          <span className="expenses-badge is-active">
                            <Paperclip size={11} aria-hidden="true" /> {row.attachmentCount}{' '}
                            {row.attachmentCount === 1 ? 'file' : 'files'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span className="expenses-badge">{mode}</span>
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      <strong>{formatAudCents(row.totalAmountCents)}</strong>
                      <div className="expenses-person-email">
                        GST {formatAudCents(row.totalGstCents)}
                      </div>
                    </td>
                    <td>
                      <span className={`expenses-badge is-${st.tone}`}>{st.label}</span>
                    </td>
                    <td>
                      <div className="expenses-row-actions">
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() => openDetail(row.id)}
                        >
                          <Eye size={14} aria-hidden="true" /> View
                        </button>
                        {canEdit && onEditClaim && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={async () => {
                              try {
                                const full = await api(`claims/${row.id}`);
                                onEditClaim(full.claim, full.lineItems, full.attachments || []);
                              } catch (err) {
                                setError(err?.message || 'Could not load draft for editing.');
                              }
                            }}
                          >
                            <Pencil size={14} aria-hidden="true" /> Edit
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

      {detail && (
        <div
          className="expenses-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDetail();
          }}
        >
          <aside
            className="expenses-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="claim-detail-drawer-title"
          >
            <div className="expenses-drawer-head">
              <div>
                <h2 id="claim-detail-drawer-title">
                  {detail.claim?.claimNumber || 'Claim Details'}
                </h2>
                <p>
                  {detail.claim?.claimantEmail || ''} · v{detail.claim?.version ?? 1} ·{' '}
                  {detail.claim?.financialYear || ''}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={closeDetail}
                aria-label="Close claim drawer"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {detailError && (
              <div className="expenses-alert" role="alert">
                <span>{detailError}</span>
              </div>
            )}

            {detailLoading ? (
              <div className="expenses-empty" role="status">
                Loading claim details and status timeline…
              </div>
            ) : (
              <>
                <div className="expenses-pill-row">
                  <span
                    className={`expenses-badge is-${(CLAIM_STATUS_META[detail.claim.status] || { tone: 'inactive' }).tone}`}
                  >
                    {
                      (CLAIM_STATUS_META[detail.claim.status] || { label: detail.claim.status })
                        .label
                    }
                  </span>
                  <span className="expenses-badge">
                    {SETTLEMENT_MODE_META[detail.claim.settlementMode]?.label ||
                      detail.claim.settlementMode}
                  </span>
                  <span className="expenses-badge is-inactive">
                    Retain until {detail.claim.retentionUntil || '—'}
                  </span>
                </div>

                {detail.claim.returnReason && (
                  <div className="expenses-alert" role="status" style={{ margin: 0 }}>
                    <span>
                      <strong>Returned for correction:</strong> {detail.claim.returnReason}
                    </span>
                  </div>
                )}
                {detail.claim.rejectionReason && (
                  <div className="expenses-alert" role="status" style={{ margin: 0 }}>
                    <span>
                      <strong>Rejection reason:</strong> {detail.claim.rejectionReason}
                    </span>
                  </div>
                )}

                <div className="expenses-stat">
                  <span>Summary</span>
                  <div style={{ fontSize: '14px', lineHeight: 1.5 }}>
                    {detail.claim.description}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '6px' }}>
                    Portfolio:{' '}
                    {portfolioMap.get(detail.claim.portfolioId) || detail.claim.portfolioId} ·
                    Incurred: {detail.claim.incurredDate}
                    {detail.claim.invoiceNumber ? ` · Ref: ${detail.claim.invoiceNumber}` : ''}
                    {detail.claim.supplierName ? ` · Supplier: ${detail.claim.supplierName}` : ''}
                    {detail.claim.paymentMethodNote
                      ? ` · Paid via: ${detail.claim.paymentMethodNote}`
                      : ''}
                  </div>
                </div>

                <div className="expenses-stats" style={{ marginBottom: 0 }}>
                  <div className="expenses-stat">
                    <span>Total Amount</span>
                    <strong>{formatAudCents(detail.claim.totalAmountCents)}</strong>
                  </div>
                  <div className="expenses-stat">
                    <span>Total GST</span>
                    <strong>{formatAudCents(detail.claim.totalGstCents)}</strong>
                  </div>
                  {Number(detail.claim.paidAmountCents || 0) > 0 && (
                    <div className="expenses-stat">
                      <span>Paid / Allocated</span>
                      <strong>{formatAudCents(detail.claim.paidAmountCents)}</strong>
                      <span style={{ marginTop: '4px', marginBottom: 0 }}>
                        Remaining{' '}
                        {formatAudCents(
                          Math.max(
                            0,
                            Number(detail.claim.totalAmountCents || 0) -
                              Number(detail.claim.paidAmountCents || 0)
                          )
                        )}
                      </span>
                    </div>
                  )}
                </div>

                {(detail.paymentAllocations || []).length > 0 && (
                  <div>
                    <h3 style={{ margin: '0 0 8px', fontSize: '1rem' }}>
                      <CreditCard size={15} aria-hidden="true" /> Payment Allocations
                    </h3>
                    <div className="expenses-activity-list">
                      {detail.paymentAllocations.map((pa) => (
                        <div key={pa.id} className="expenses-activity-card">
                          <div className="expenses-activity-head">
                            <div className="expenses-pill-row" style={{ margin: 0 }}>
                              <span
                                className={`expenses-badge is-${pa.status === 'reversed' ? 'suspended' : 'active'}`}
                              >
                                {pa.status === 'reversed' ? 'Reversed' : 'Allocated'}{' '}
                                {formatAudCents(pa.amountCents)}
                              </span>
                              {pa.paymentNumber && (
                                <span className="expenses-badge">{pa.paymentNumber}</span>
                              )}
                              {pa.paymentReference && (
                                <span className="expenses-badge is-inactive">
                                  Ref: {pa.paymentReference}
                                </span>
                              )}
                            </div>
                            <span className="expenses-activity-time">
                              {pa.paymentDate || formatSydneyDateTime(pa.createdAt)}
                            </span>
                          </div>
                          {pa.reversalReason && (
                            <div className="expenses-activity-note">
                              Reversed: {pa.reversalReason}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {detail.policyGate && (
                  <div className="expenses-activity-card">
                    <div className="expenses-activity-head">
                      <strong style={{ fontSize: '13px' }}>
                        <Scale size={14} aria-hidden="true" />
                        Two-Step Constitutional Gate (Policy v{detail.policyGate.policyVersion})
                      </strong>
                      <span
                        className={`expenses-badge is-${detail.policyGate.payabilityGate?.payableReady ? 'active' : 'uat'}`}
                      >
                        {detail.policyGate.payabilityGate?.payableReady
                          ? 'Payable Ready'
                          : 'Gate Pending'}
                      </span>
                    </div>
                    <div className="expenses-pill-row" style={{ marginTop: '8px' }}>
                      <span className="expenses-badge">
                        Band: {detail.policyGate.matchedBand?.label}
                      </span>
                      <span
                        className={`expenses-badge is-${detail.policyGate.payabilityGate?.payeeVerified?.satisfied ? 'active' : 'uat'}`}
                      >
                        Payee:{' '}
                        {!detail.policyGate.payabilityGate?.payeeVerified?.required
                          ? 'N/A (Acquittal)'
                          : detail.policyGate.payabilityGate?.payeeVerified?.satisfied
                            ? 'Verified'
                            : 'Pending'}
                      </span>
                      <span
                        className={`expenses-badge is-${detail.policyGate.payabilityGate?.expenditureAuthorisation?.satisfied ? 'active' : 'uat'}`}
                      >
                        {detail.policyGate.payabilityGate?.expenditureAuthorisation?.type ===
                        'ec_resolution'
                          ? 'EC Resolution'
                          : '2 Office Bearers'}
                        :{' '}
                        {detail.policyGate.payabilityGate?.expenditureAuthorisation?.satisfied
                          ? 'Recorded'
                          : 'Required'}
                      </span>
                      {detail.policyGate.payabilityGate?.paymentAuthorisation?.required && (
                        <span
                          className={`expenses-badge is-${detail.policyGate.payabilityGate?.paymentAuthorisation?.satisfied ? 'active' : 'uat'}`}
                        >
                          Dual Payment Auth:{' '}
                          {detail.policyGate.payabilityGate?.paymentAuthorisation?.satisfied
                            ? 'Recorded'
                            : 'Required'}
                        </span>
                      )}
                    </div>
                    {(detail.policyGate.payabilityGate?.missingRequirements || []).length > 0 && (
                      <div className="expenses-activity-meta" style={{ marginTop: '8px' }}>
                        Required before payout:{' '}
                        {detail.policyGate.payabilityGate.missingRequirements.join(' · ')}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: '1rem' }}>Line Items</h3>
                  <div className="expenses-table-wrap">
                    <table className="expenses-table">
                      <thead>
                        <tr>
                          <th>Category &amp; Description</th>
                          <th>Amount</th>
                          <th>GST</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(detail.lineItems || []).map((li) => (
                          <tr key={li.id}>
                            <td>
                              <strong>{li.category}</strong>
                              <div className="expenses-person-email">{li.description}</div>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              {formatAudCents(li.amountCents)}
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>{formatAudCents(li.gstCents)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      flexWrap: 'wrap',
                      marginBottom: '8px'
                    }}
                  >
                    <h3 style={{ margin: 0, fontSize: '1rem' }}>
                      <Paperclip size={15} aria-hidden="true" /> Receipts &amp; Supporting Evidence
                    </h3>
                    {!EDITABLE_STATUSES.has(detail.claim.status) &&
                      (detail.attachments || []).length > 0 && (
                        <span
                          className="expenses-badge is-inactive"
                          title="Submitted financial evidence is retained for 7 years under ACNC Act 2012 s 55-5 & NSW Associations Incorporation Act 2009 s 50."
                        >
                          <Lock size={11} aria-hidden="true" /> Locked (7-yr retention)
                        </span>
                      )}
                  </div>
                  {(detail.attachments || []).length === 0 ? (
                    <p style={{ color: 'var(--muted)', fontSize: '13px', margin: 0 }}>
                      No receipts or tax invoices attached to this claim.
                    </p>
                  ) : (
                    <div className="expenses-attachment-list">
                      {(detail.attachments || []).map((att) => {
                        const isSuperseded = att.status === 'superseded';
                        const kindLabel = ATTACHMENT_KIND_META[att.kind]?.label || att.kind;
                        return (
                          <div
                            key={att.id}
                            className={`expenses-attachment-card${isSuperseded ? ' is-superseded' : ''}`}
                          >
                            <div className="expenses-attachment-top">
                              <div>
                                <strong style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>
                                  <FileText size={14} aria-hidden="true" />
                                  {att.originalFileName}
                                </strong>
                                <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                                  <span className="expenses-badge">{kindLabel}</span>
                                  <span className="expenses-badge is-inactive">
                                    {formatFileBytes(att.sizeBytes)}
                                  </span>
                                  {isSuperseded && (
                                    <span className="expenses-badge is-inactive">
                                      Superseded (Retained)
                                    </span>
                                  )}
                                  {att.kind === 'no_receipt_certificate' &&
                                    att.declaration?.templateVersion && (
                                      <span className="expenses-badge is-uat">
                                        Certificate PDF ({att.declaration.templateVersion})
                                      </span>
                                    )}
                                  {att.hasPreview && (
                                    <span className="expenses-badge is-uat">HEIC WebP Preview</span>
                                  )}
                                  {att.sha256 && (
                                    <span
                                      className="expenses-badge is-inactive"
                                      title={`SHA-256: ${att.sha256}`}
                                    >
                                      SHA-256 {att.sha256.slice(0, 10)}…
                                    </span>
                                  )}
                                </div>
                                {att.kind === 'no_receipt_certificate' && att.declaration && (
                                  <div
                                    style={{
                                      marginTop: '6px',
                                      fontSize: '12px',
                                      color: 'var(--muted)'
                                    }}
                                  >
                                    Attested by <strong>{att.declaration.declarantName}</strong> ·{' '}
                                    {att.declaration.reasonCode}
                                  </div>
                                )}
                              </div>
                              <div className="expenses-row-actions">
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() => setViewerAttachment(att)}
                                >
                                  <Eye size={14} aria-hidden="true" />{' '}
                                  {att.kind === 'no_receipt_certificate'
                                    ? 'Preview Certificate'
                                    : 'Preview'}
                                </button>
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() =>
                                    triggerAuthenticatedDownload({
                                      getIdToken,
                                      attachment: att
                                    }).catch((err) =>
                                      setDetailError(
                                        err?.message || 'Could not download attachment.'
                                      )
                                    )
                                  }
                                >
                                  <Download size={14} aria-hidden="true" />{' '}
                                  {att.kind === 'no_receipt_certificate'
                                    ? 'Download PDF'
                                    : 'Original'}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: '1rem' }}>
                    <Mail size={15} aria-hidden="true" /> Email Notification Delivery
                  </h3>
                  {(detail.notifications || []).length === 0 ? (
                    <p style={{ color: 'var(--muted)', fontSize: '13px', margin: 0 }}>
                      {detail.claim.status === 'draft'
                        ? 'Draft claims do not enqueue emails. Submit this claim to trigger notifications.'
                        : 'No email notifications recorded for this claim yet.'}
                    </p>
                  ) : (
                    <div className="expenses-activity-list">
                      {(detail.notifications || []).map((notif) => {
                        const meta = NOTIFICATION_DELIVERY_META[notif.deliveryStatus] || {
                          label: notif.deliveryLabel || notif.state || 'Queued',
                          tone: 'uat'
                        };
                        return (
                          <div key={notif.id} className="expenses-activity-card">
                            <div className="expenses-activity-head">
                              <div className="expenses-pill-row" style={{ margin: 0 }}>
                                <span className={`expenses-badge is-${meta.tone}`}>
                                  <Bell size={11} aria-hidden="true" /> {meta.label}
                                </span>
                                <span className="expenses-badge">
                                  {notif.templateLabel || notif.template}
                                </span>
                                <span className="expenses-badge is-inactive">
                                  {notif.audience === 'reviewer' ? 'Reviewer' : 'Claimant'}
                                </span>
                              </div>
                              <span className="expenses-activity-time">
                                {formatSydneyDateTime(
                                  notif.sentAt || notif.completedAt || notif.createdAt
                                )}
                              </span>
                            </div>
                            <div className="expenses-activity-meta">
                              To <strong>{notif.recipientEmail}</strong>
                              {notif.redirectedTo
                                ? ` (UAT redirected to ${notif.redirectedTo})`
                                : ''}
                              {notif.attempts > 0
                                ? ` · Attempt ${notif.attempts}/${notif.maxAttempts || 5}`
                                : ''}
                            </div>
                            {notif.lastError && (
                              <div className="expenses-activity-note">{notif.lastError}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: '1rem' }}>
                    <Clock size={15} aria-hidden="true" /> Claim Activity Timeline
                  </h3>
                  {(detail.timeline || []).length === 0 ? (
                    <p style={{ color: 'var(--muted)', fontSize: '13px', margin: 0 }}>
                      No activity events recorded yet.
                    </p>
                  ) : (
                    <div className="expenses-activity-list">
                      {detail.timeline.map((ev) => (
                        <div key={ev.id} className="expenses-activity-card">
                          <div className="expenses-activity-head">
                            <span className="expenses-badge">
                              {formatActivityActionLabel(ev.action)}
                            </span>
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

                {ownEmail &&
                  detail.claim.claimantEmail?.toLowerCase() === ownEmail &&
                  WITHDRAWABLE_STATUSES.has(detail.claim.status) && (
                    <div
                      style={{
                        borderTop: '1px solid var(--line)',
                        paddingTop: '14px',
                        display: 'grid',
                        gap: '10px'
                      }}
                    >
                      {EDITABLE_STATUSES.has(detail.claim.status) && onEditClaim && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            const c = detail.claim;
                            const l = detail.lineItems;
                            const a = detail.attachments || [];
                            closeDetail();
                            onEditClaim(c, l, a);
                          }}
                        >
                          <Pencil size={15} aria-hidden="true" /> Edit this claim
                        </button>
                      )}
                      <div className="expenses-field">
                        <label htmlFor="claim-withdraw-reason">Withdrawal Reason (optional)</label>
                        <input
                          id="claim-withdraw-reason"
                          type="text"
                          maxLength={300}
                          placeholder="e.g. Duplicate submission or cancelled purchase"
                          value={withdrawReason}
                          onChange={(e) => setWithdrawReason(e.target.value)}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn alt"
                        disabled={withdrawing}
                        onClick={handleWithdraw}
                      >
                        <Undo2 size={15} aria-hidden="true" />{' '}
                        {withdrawing ? 'Withdrawing…' : 'Withdraw claim'}
                      </button>
                    </div>
                  )}
              </>
            )}
          </aside>
        </div>
      )}
      {viewerAttachment && (
        <ExpensesEvidenceViewer
          item={{ type: 'stored', attachment: viewerAttachment }}
          getIdToken={getIdToken}
          onClose={() => setViewerAttachment(null)}
        />
      )}
    </div>
  );
}
