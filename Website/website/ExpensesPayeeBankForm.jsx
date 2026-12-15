import React, { useCallback, useEffect, useState } from 'react';
import { Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { formatSydneyDateTime } from './expenses-model.mjs';

const PAYEE_STATUS_LABELS = {
  pending_verification: { label: 'Pending verification', tone: 'uat' },
  verified: { label: 'Verified', tone: 'active' },
  suspended: { label: 'Action required (Suspended)', tone: 'suspended' }
};

function makeIdempotencyKey(prefix) {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

export default function ExpensesPayeeBankForm({ api, displayName = '' }) {
  const [record, setRecord] = useState(null);
  const [canSubmit, setCanSubmit] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState('');

  const [accountHolder, setAccountHolder] = useState('');
  const [bsb, setBsb] = useState('');
  const [accountNumber, setAccountNumber] = useState('');

  const loadOwn = useCallback(async () => {
    setLoading(true);
    setError('');
    setConflict(false);
    try {
      const data = await api('payees/me');
      setRecord(data.item || null);
      setCanSubmit(data.canSubmit !== false);
    } catch (err) {
      setError(err?.message || 'Could not load your bank details status.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadOwn();
  }, [loadOwn]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!canSubmit || saving) return;
    setSaving(true);
    setError('');
    setConflict(false);
    setNotice('');
    try {
      const result = await api('payees/me', {
        method: 'POST',
        body: JSON.stringify({
          accountHolder: accountHolder.trim(),
          bsb: bsb.trim(),
          accountNumber: accountNumber.trim(),
          displayName,
          expectedVersion: record ? Number(record.version) : 0,
          idempotencyKey: makeIdempotencyKey('payee-me-save')
        })
      });
      setRecord(result.item || null);
      // Immediately scrub plaintext inputs from client memory after encrypted save.
      setAccountHolder('');
      setBsb('');
      setAccountNumber('');
      setNotice(
        'Bank details encrypted and saved. Status is now Pending verification until an independent Office Bearer verifies them.'
      );
    } catch (err) {
      if (err?.status === 409 || err?.code === 'version-conflict') {
        setConflict(true);
      }
      setError(err?.message || 'Could not save bank details.');
    } finally {
      setSaving(false);
    }
  }

  const statusInfo = record
    ? PAYEE_STATUS_LABELS[record.verificationStatus] || {
        label: record.verificationStatus,
        tone: 'inactive'
      }
    : null;

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>My Reimbursement Bank Details</h2>
          <p>
            Encrypted at rest with AES-256-GCM. Only masked values (<code>***-456</code> /{' '}
            <code>****7890</code>) are displayed after saving.
          </p>
        </div>
        <button
          type="button"
          className="expenses-btn-sm"
          onClick={() => loadOwn()}
          disabled={loading}
        >
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </button>
      </div>

      {error && (
        <div className="expenses-alert" role="alert">
          <span>{error}</span>
          {conflict && (
            <button type="button" className="expenses-btn-sm" onClick={() => loadOwn()}>
              Reload latest
            </button>
          )}
        </div>
      )}

      {notice && (
        <div className="expenses-notice" role="status">
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading your encrypted bank details status…
        </div>
      ) : (
        <>
          {record ? (
            <div className="expenses-stats" aria-label="Current masked bank details">
              <div className="expenses-stat">
                <span>Verification status</span>
                <div style={{ marginTop: '6px' }}>
                  <span className={`expenses-badge is-${statusInfo.tone}`}>
                    <ShieldCheck size={14} aria-hidden="true" /> {statusInfo.label}
                  </span>
                </div>
              </div>
              <div className="expenses-stat">
                <span>Masked BSB</span>
                <strong>{record.maskedBsb}</strong>
              </div>
              <div className="expenses-stat">
                <span>Masked Account</span>
                <strong>{record.maskedAccountNumber}</strong>
              </div>
              <div className="expenses-stat">
                <span>Masked Account Holder</span>
                <strong style={{ fontSize: '1.05rem' }}>{record.maskedAccountHolder || '—'}</strong>
                <span style={{ marginTop: '4px', marginBottom: 0 }}>
                  v{record.version} · Updated {formatSydneyDateTime(record.updatedAt)}
                </span>
              </div>
            </div>
          ) : (
            <div className="expenses-notice" role="status">
              <span>No reimbursement bank details have been submitted yet.</span>
            </div>
          )}

          {record?.verificationStatus === 'suspended' && record.rejectionReason && (
            <div className="expenses-alert" role="alert">
              <span>
                <strong>
                  Verification rejected by {record.rejectedByEmail || 'Office Bearer'}:
                </strong>{' '}
                {record.rejectionReason} — Please check your details and resubmit below.
              </span>
            </div>
          )}

          {record?.verificationStatus === 'verified' && (
            <div className="expenses-notice" role="status">
              <span>
                Verified by <strong>{record.verifiedByEmail}</strong> on{' '}
                {formatSydneyDateTime(record.verifiedAt)}. Updating your bank details below will
                reset status to <strong>Pending verification</strong>.
              </span>
            </div>
          )}

          {!canSubmit ? (
            <div className="expenses-alert" role="status">
              <span>
                Your account is not currently eligible to submit reimbursement claims or bank
                details.
              </span>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              style={{
                display: 'grid',
                gap: '14px',
                maxWidth: '540px',
                marginTop: '14px'
              }}
            >
              <div className="expenses-field">
                <label htmlFor="payee-account-holder">Account Holder Name</label>
                <input
                  id="payee-account-holder"
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  autoComplete="name"
                  placeholder="Exact name on Australian bank account"
                  value={accountHolder}
                  onChange={(e) => setAccountHolder(e.target.value)}
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '12px'
                }}
              >
                <div className="expenses-field">
                  <label htmlFor="payee-bsb">Australian BSB (NNN-NNN)</label>
                  <input
                    id="payee-bsb"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={7}
                    placeholder="062-000"
                    value={bsb}
                    onChange={(e) => setBsb(e.target.value)}
                  />
                </div>
                <div className="expenses-field">
                  <label htmlFor="payee-account-number">Account Number</label>
                  <input
                    id="payee-account-number"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={14}
                    placeholder="5 to 10 digits"
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value)}
                  />
                </div>
              </div>

              <p style={{ margin: 0, fontSize: '12px', color: 'var(--muted)', lineHeight: 1.5 }}>
                <Lock size={12} aria-hidden="true" style={{ verticalAlign: '-1px' }} /> Details are
                encrypted server-side via AES-256-GCM and never stored in plaintext. An independent
                Office Bearer (Treasurer, President, or Secretary) must verify any new or changed
                bank details before payout.
              </p>

              <div>
                <button type="submit" className="btn" disabled={saving} aria-busy={saving}>
                  {saving
                    ? 'Encrypting & saving…'
                    : record
                      ? 'Update & re-verify bank details'
                      : 'Save bank details'}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
