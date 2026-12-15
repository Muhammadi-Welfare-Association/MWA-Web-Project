import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldAlert, ShieldCheck, X, XCircle } from 'lucide-react';
import { formatSydneyDateTime } from './expenses-model.mjs';

const PAYEE_STATUS_META = {
  pending_verification: { label: 'Pending verification', tone: 'uat' },
  verified: { label: 'Verified', tone: 'active' },
  suspended: { label: 'Suspended / Rejected', tone: 'suspended' }
};

function makeIdempotencyKey(prefix, payeeId) {
  return `${prefix}:${String(payeeId || 'payee').slice(0, 40)}:${Date.now()}`;
}

export default function ExpensesPayeeVerification({ api, principal }) {
  const [items, setItems] = useState([]);
  const [canVerify, setCanVerify] = useState(
    Boolean(principal?.capabilities?.includes('payees.verify'))
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [reviewTarget, setReviewTarget] = useState(null);
  const [decision, setDecision] = useState('verify');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [drawerError, setDrawerError] = useState('');
  const [conflict, setConflict] = useState(false);

  const loadPayees = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api('payees');
      setItems(Array.isArray(data.items) ? data.items : []);
      setCanVerify(Boolean(data.canVerify));
    } catch (err) {
      setError(err?.message || 'Could not load payee verification queue.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadPayees();
  }, [loadPayees]);

  const stats = useMemo(() => {
    let pending = 0;
    let verified = 0;
    let suspended = 0;
    for (const row of items) {
      if (row.verificationStatus === 'pending_verification') pending += 1;
      else if (row.verificationStatus === 'verified') verified += 1;
      else suspended += 1;
    }
    return { total: items.length, pending, verified, suspended };
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((row) => {
      if (statusFilter && row.verificationStatus !== statusFilter) return false;
      if (q) {
        const hay =
          `${row.ownerDisplayName || ''} ${row.ownerEmail || ''} ${row.maskedBsb || ''} ${row.maskedAccountNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, search, statusFilter]);

  function openReview(row, initialDecision) {
    setReviewTarget(row);
    setDecision(initialDecision);
    setNote('');
    setDrawerError('');
    setConflict(false);
  }

  function closeReview() {
    if (saving) return;
    setReviewTarget(null);
    setDrawerError('');
    setConflict(false);
  }

  async function handleConfirmDecision(event) {
    event.preventDefault();
    if (!reviewTarget || !canVerify || saving) return;
    setSaving(true);
    setDrawerError('');
    setConflict(false);
    setNotice('');
    try {
      const result = await api('payees/verify', {
        method: 'POST',
        body: JSON.stringify({
          payeeId: reviewTarget.id,
          decision,
          note: note.trim(),
          expectedVersion: Number(reviewTarget.version),
          idempotencyKey: makeIdempotencyKey(`payee-${decision}`, reviewTarget.id)
        })
      });
      setReviewTarget(null);
      setNotice(
        decision === 'verify'
          ? `Verified payee bank details for ${result.item?.ownerEmail || reviewTarget.ownerEmail} (v${result.item?.version ?? ''}).`
          : `Rejected payee bank details for ${result.item?.ownerEmail || reviewTarget.ownerEmail} (status set to Suspended).`
      );
      await loadPayees();
    } catch (err) {
      if (err?.status === 409 || err?.code === 'version-conflict') setConflict(true);
      setDrawerError(err?.message || 'Could not record verification decision.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>Payee Bank Verification Queue</h2>
          <p>
            Dual-control verification for AES-256-GCM encrypted payee bank details. An independent
            Office Bearer (Treasurer, President, or Secretary — never the person who edited the
            record) must verify before payouts can proceed.
          </p>
        </div>
        <button
          type="button"
          className="expenses-btn-sm"
          onClick={() => loadPayees()}
          disabled={loading}
        >
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </button>
      </div>

      {!canVerify && (
        <div className="expenses-notice" role="status">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>
            <strong>Read-only view:</strong> Only Office Bearers (Treasurer, President, or
            Secretary) can verify or reject payee bank details.
          </span>
        </div>
      )}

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

      <div className="expenses-stats">
        <div className="expenses-stat">
          <span>Pending verification</span>
          <strong>{stats.pending}</strong>
        </div>
        <div className="expenses-stat">
          <span>Verified payees</span>
          <strong>{stats.verified}</strong>
        </div>
        <div className="expenses-stat">
          <span>Suspended / rejected</span>
          <strong>{stats.suspended}</strong>
        </div>
        <div className="expenses-stat">
          <span>Total vault records</span>
          <strong>{stats.total}</strong>
        </div>
      </div>

      <div className="expenses-toolbar">
        <input
          type="search"
          aria-label="Search payees by name, email, or masked bank number"
          placeholder="Search by name, email, or masked BSB/account…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter payees by verification status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">All statuses</option>
          <option value="pending_verification">Pending verification</option>
          <option value="verified">Verified</option>
          <option value="suspended">Suspended / Rejected</option>
        </select>
      </div>

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading encrypted payee verification queue…
        </div>
      ) : filtered.length === 0 ? (
        <div className="expenses-empty">
          {items.length === 0
            ? 'No payee bank details have been submitted in UAT yet.'
            : 'No payee records match your current search or filter.'}
        </div>
      ) : (
        <div className="expenses-table-wrap">
          <table className="expenses-table">
            <thead>
              <tr>
                <th>Payee</th>
                <th>Masked Bank Details</th>
                <th>Status</th>
                <th>Last Edited</th>
                <th>Verification</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => {
                const statusInfo = PAYEE_STATUS_META[row.verificationStatus] || {
                  label: row.verificationStatus,
                  tone: 'inactive'
                };
                return (
                  <tr key={row.id}>
                    <td>
                      <span className="expenses-person-name">
                        {row.ownerDisplayName || row.ownerEmail || row.ownerId}
                      </span>
                      <span className="expenses-person-email">{row.ownerEmail || row.ownerId}</span>
                      <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                        <span className="expenses-badge">{row.ownerType}</span>
                        <span className="expenses-badge">v{row.version}</span>
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{row.maskedAccountHolder || '—'}</div>
                      <div className="expenses-person-email">
                        BSB: <code>{row.maskedBsb}</code> · Acct:{' '}
                        <code>{row.maskedAccountNumber}</code>
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                        AES-256-GCM · key v{row.keyVersion}
                      </div>
                    </td>
                    <td>
                      <span className={`expenses-badge is-${statusInfo.tone}`}>
                        {statusInfo.label}
                      </span>
                      {row.verificationStatus === 'verified' && row.verifiedByEmail && (
                        <div className="expenses-person-email" style={{ marginTop: '6px' }}>
                          By {row.verifiedByEmail}
                        </div>
                      )}
                      {row.verificationStatus === 'suspended' && row.rejectionReason && (
                        <div className="expenses-person-email" style={{ marginTop: '6px' }}>
                          Reason: {row.rejectionReason}
                        </div>
                      )}
                    </td>
                    <td>
                      <div style={{ fontSize: '13px' }}>{formatSydneyDateTime(row.updatedAt)}</div>
                      {row.editedByEmail && (
                        <div className="expenses-person-email">{row.editedByEmail}</div>
                      )}
                    </td>
                    <td>
                      {!canVerify ? (
                        <span className="expenses-badge is-inactive">Read-only</span>
                      ) : !row.canVerifyByActor ? (
                        <span
                          className="expenses-badge is-sod"
                          title="Dual-control rule: the editor cannot verify their own bank details."
                        >
                          <ShieldAlert size={13} aria-hidden="true" /> Dual-control locked
                        </span>
                      ) : row.verificationStatus === 'pending_verification' ? (
                        <div className="expenses-row-actions">
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => openReview(row, 'verify')}
                          >
                            <CheckCircle2 size={14} aria-hidden="true" /> Verify
                          </button>
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => openReview(row, 'reject')}
                          >
                            <XCircle size={14} aria-hidden="true" /> Reject
                          </button>
                        </div>
                      ) : row.verificationStatus === 'verified' ? (
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() => openReview(row, 'reject')}
                        >
                          <XCircle size={14} aria-hidden="true" /> Suspend
                        </button>
                      ) : (
                        <span className="expenses-badge is-inactive">Awaiting resubmission</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {reviewTarget && (
        <div
          className="expenses-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeReview();
          }}
        >
          <aside
            className="expenses-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="payee-verify-drawer-title"
          >
            <div className="expenses-drawer-head">
              <div>
                <h2 id="payee-verify-drawer-title">
                  {decision === 'verify'
                    ? 'Verify Payee Bank Details'
                    : 'Reject / Suspend Payee Bank Details'}
                </h2>
                <p>
                  {reviewTarget.ownerEmail || reviewTarget.ownerId} · v{reviewTarget.version}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={closeReview}
                aria-label="Close drawer"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {drawerError && (
              <div className="expenses-alert" role="alert">
                <span>{drawerError}</span>
                {conflict && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={async () => {
                      await loadPayees();
                      closeReview();
                    }}
                  >
                    Reload latest
                  </button>
                )}
              </div>
            )}

            <div className="expenses-stat">
              <span>Masked Vault Summary (Zero Plaintext)</span>
              <div style={{ marginTop: '8px', fontSize: '14px', lineHeight: 1.6 }}>
                <div>
                  Account Holder: <strong>{reviewTarget.maskedAccountHolder || '—'}</strong>
                </div>
                <div>
                  BSB: <code>{reviewTarget.maskedBsb}</code> · Account:{' '}
                  <code>{reviewTarget.maskedAccountNumber}</code>
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
                  Last edited by {reviewTarget.editedByEmail} on{' '}
                  {formatSydneyDateTime(reviewTarget.updatedAt)}
                </div>
              </div>
            </div>

            <form onSubmit={handleConfirmDecision} style={{ display: 'grid', gap: '16px' }}>
              <div className="expenses-field">
                <label htmlFor="payee-verify-note">
                  {decision === 'verify'
                    ? 'Out-of-Band Verification Note (optional)'
                    : 'Rejection Reason (required — shown to claimant)'}
                </label>
                <textarea
                  id="payee-verify-note"
                  rows={3}
                  required={decision === 'reject'}
                  maxLength={300}
                  placeholder={
                    decision === 'verify'
                      ? 'e.g. Confirmed masked BSB/account via phone call with claimant'
                      : 'Explain what needs to be corrected before resubmission'
                  }
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              <div className="expenses-drawer-actions">
                <button type="button" className="btn alt" onClick={closeReview} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="btn" disabled={saving} aria-busy={saving}>
                  <ShieldCheck size={16} aria-hidden="true" />{' '}
                  {saving
                    ? 'Recording…'
                    : decision === 'verify'
                      ? 'Confirm verification'
                      : 'Reject & suspend'}
                </button>
              </div>
            </form>
          </aside>
        </div>
      )}
    </div>
  );
}
