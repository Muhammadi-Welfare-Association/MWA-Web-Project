import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Download,
  Eye,
  FileText,
  Lock,
  ShieldCheck,
  X
} from 'lucide-react';
import {
  CLAIM_STATUS_META,
  SETTLEMENT_MODE_META,
  canGenerateUnmaskedTransferStatement,
  formatAudCents
} from './expenses-model.mjs';
import { requestTransferStatementPdf, triggerBlobDownload } from './expenses-documents-client.mjs';

export default function ExpensesTransferStatementModal({
  api,
  getIdToken,
  principal,
  context,
  onClose,
  onPreviewPdf = null,
  onOpenPayments = null,
  onOpenPayeeVerification = null,
  onGenerated = null
}) {
  const canGenerate = canGenerateUnmaskedTransferStatement(principal);
  const isScoped = Array.isArray(context?.claimIds) && context.claimIds.length > 0;

  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyMode, setBusyMode] = useState('');
  const [auditNote, setAuditNote] = useState('');
  const [error, setError] = useState('');
  const [generatedMeta, setGeneratedMeta] = useState(null);

  const claimIdsKey = isScoped ? context.claimIds.join(',') : '';
  const portfolioId = context?.portfolioId || '';
  const settlementMode = context?.settlementMode || '';

  const loadPreview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (claimIdsKey) params.set('claimIds', claimIdsKey);
      if (portfolioId) params.set('portfolioId', portfolioId);
      if (settlementMode) params.set('settlementMode', settlementMode);
      const qs = params.toString();
      const data = await api(`transfer-statements/preview${qs ? '?' + qs : ''}`);
      setPreview(data);
    } catch (err) {
      setError(err?.message || 'Could not load Bank Transfer Statement preview.');
    } finally {
      setLoading(false);
    }
  }, [api, claimIdsKey, portfolioId, settlementMode]);

  useEffect(() => {
    if (context) {
      setGeneratedMeta(null);
      setAuditNote('');
      loadPreview();
    }
  }, [context, loadPreview]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape' && !busyMode) onClose?.();
    }
    if (typeof window !== 'undefined' && context) {
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    return undefined;
  }, [context, busyMode, onClose]);

  if (!context) return null;

  async function runGenerate({ scopeOverride = null, openInlinePreview = false }) {
    if (!canGenerate || busyMode) return;
    const modeTag = openInlinePreview
      ? 'preview'
      : scopeOverride === 'full_queue'
        ? 'full_queue'
        : 'scoped';
    setBusyMode(modeTag);
    setError('');
    try {
      const useFullQueue = scopeOverride === 'full_queue' || !isScoped;
      const res = await requestTransferStatementPdf({
        getIdToken,
        claimIds: useFullQueue ? null : context.claimIds,
        portfolioId: useFullQueue ? null : portfolioId || null,
        settlementMode: useFullQueue ? null : settlementMode || null,
        note: auditNote.trim(),
        idempotencyKey: `bts:${modeTag}:${Date.now()}`
      });

      setGeneratedMeta({
        statementId: res.statementId,
        fileName: res.fileName,
        sha256: res.sha256,
        payableCount: res.payableCount,
        excludedCount: res.excludedCount
      });
      onGenerated?.(res);

      if (openInlinePreview && onPreviewPdf) {
        onPreviewPdf({
          type: 'ephemeral_pdf',
          blob: res.blob,
          fileName: res.fileName,
          sha256: res.sha256,
          kind: 'bank_transfer_statement'
        });
      } else {
        triggerBlobDownload({ blob: res.blob, fileName: res.fileName });
      }
    } catch (err) {
      setError(err?.message || 'Could not generate restricted Bank Transfer Statement PDF.');
    } finally {
      setBusyMode('');
    }
  }

  const totals = preview?.totals || {
    evaluatedClaimCount: 0,
    payableClaimCount: 0,
    payablePayeeCount: 0,
    totalPayableCents: 0,
    excludedClaimCount: 0,
    totalExcludedCents: 0
  };
  const hasBankVerificationBlocker = (preview?.excludedItems || []).some((item) =>
    (item.reasons || []).some((r) => r.toLowerCase().includes('payee bank verification'))
  );
  const canGenerateAny = totals.evaluatedClaimCount > 0 && canGenerate;

  return (
    <div
      className="expenses-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busyMode) onClose?.();
      }}
    >
      <div
        className="expenses-modal is-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="transfer-statement-modal-title"
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px'
          }}
        >
          <div>
            <div className="expenses-pill-row" style={{ marginBottom: '6px' }}>
              <span className="expenses-badge is-active">
                <Lock size={11} aria-hidden="true" /> Restricted Office-Bearer Statement
              </span>
              {preview?.activePolicy?.policyVersion && (
                <span className="expenses-badge is-uat">
                  Policy v{preview.activePolicy.policyVersion}
                </span>
              )}
            </div>
            <h3 id="transfer-statement-modal-title" style={{ margin: '0 0 4px' }}>
              {context.title || 'Download Bank Transfer Statement PDF'}
            </h3>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)', lineHeight: 1.5 }}>
              {context.subtitle ||
                'Verified payee BSB and account numbers are decrypted strictly in server memory when generating the vector PDF and never stored unmasked in Firestore, R2, or audit logs.'}
            </p>
          </div>
          <button
            type="button"
            className="expenses-btn-sm"
            disabled={Boolean(busyMode)}
            onClick={onClose}
            aria-label="Close Bank Transfer Statement modal"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
            <span>{error}</span>
          </div>
        )}

        {generatedMeta && (
          <div className="expenses-notice" role="status" style={{ margin: 0 }}>
            <div>
              <strong>
                <CheckCircle2
                  size={15}
                  aria-hidden="true"
                  style={{ verticalAlign: '-2px', marginRight: '6px' }}
                />
                Generated {generatedMeta.statementId}
              </strong>{' '}
              <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                ({generatedMeta.payableCount} payable · {generatedMeta.excludedCount} excluded ·
                logged in immutable <code>financeAudit</code>
                {generatedMeta.sha256 ? ` · SHA-256 ${generatedMeta.sha256.slice(0, 12)}…` : ''})
              </span>
            </div>
          </div>
        )}

        {loading ? (
          <div className="expenses-empty" role="status">
            Evaluating live Constitutional Payability Gates &amp; verified payee schedule…
          </div>
        ) : (
          <>
            <div className="expenses-stats" style={{ marginBottom: 0 }}>
              <div className="expenses-stat">
                <span>Payable EFT Total</span>
                <strong>{formatAudCents(totals.totalPayableCents)}</strong>
                <span style={{ marginTop: '4px', marginBottom: 0 }}>
                  {totals.payableClaimCount} {totals.payableClaimCount === 1 ? 'claim' : 'claims'}{' '}
                  across {totals.payablePayeeCount} verified{' '}
                  {totals.payablePayeeCount === 1 ? 'payee' : 'payees'}
                </span>
              </div>
              <div className="expenses-stat">
                <span>Excluded / Gated Claims</span>
                <strong>{totals.excludedClaimCount}</strong>
                <span style={{ marginTop: '4px', marginBottom: 0 }}>
                  {formatAudCents(totals.totalExcludedCents)} omitted from EFT payout
                </span>
              </div>
            </div>

            {(preview?.payeeGroups || []).length > 0 && (
              <div>
                <strong style={{ display: 'block', fontSize: '13px', marginBottom: '6px' }}>
                  Verified Payees Included in EFT Schedule (Masked UI Preview)
                </strong>
                <div className="expenses-table-wrap">
                  <table className="expenses-table">
                    <thead>
                      <tr>
                        <th>Payee &amp; Masked Account</th>
                        <th>Claims &amp; Suggested Ref</th>
                        <th>EFT Total (AUD)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.payeeGroups.map((g) => (
                        <tr key={g.payeeId}>
                          <td>
                            <strong>{g.payeeDisplayLabel}</strong>
                            <div className="expenses-person-email">
                              {g.maskedAccountHolder ? `${g.maskedAccountHolder} · ` : ''}
                              BSB <code>{g.maskedBsb}</code> · Acct{' '}
                              <code>{g.maskedAccountNumber}</code>
                            </div>
                          </td>
                          <td>
                            <code>{g.suggestedBankReference}</code>
                            <div className="expenses-person-email">{g.claimNumbers.join(', ')}</div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                            <strong>{formatAudCents(g.totalPayableCents)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(preview?.excludedItems || []).length > 0 && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    marginBottom: '6px'
                  }}
                >
                  <strong style={{ fontSize: '13px' }}>
                    <AlertTriangle
                      size={14}
                      aria-hidden="true"
                      style={{ verticalAlign: '-2px', marginRight: '5px' }}
                    />
                    Excluded Claims &amp; Reasons (Rendered on Statement PDF)
                  </strong>
                  {hasBankVerificationBlocker && onOpenPayeeVerification && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      onClick={() => {
                        onClose?.();
                        onOpenPayeeVerification();
                      }}
                    >
                      <ShieldCheck size={13} aria-hidden="true" /> Open Payee Bank Verification
                    </button>
                  )}
                </div>
                <div className="expenses-table-wrap">
                  <table className="expenses-table">
                    <thead>
                      <tr>
                        <th>Claim # &amp; Status</th>
                        <th>Mode &amp; Amount</th>
                        <th>Reason Excluded from EFT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.excludedItems.map((ex) => {
                        const st = CLAIM_STATUS_META[ex.claim.status] || {
                          shortLabel: ex.claim.status,
                          label: ex.claim.status,
                          tone: 'uat'
                        };
                        return (
                          <tr key={ex.claim.id}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <strong>{ex.claim.claimNumber}</strong>
                              <div style={{ marginTop: '3px' }}>
                                <span className={`expenses-badge is-${st.tone}`}>
                                  {st.shortLabel || st.label}
                                </span>
                              </div>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <strong>{formatAudCents(ex.claim.totalAmountCents)}</strong>
                              <div className="expenses-person-email">
                                {SETTLEMENT_MODE_META[ex.claim.settlementMode]?.short ||
                                  ex.claim.settlementMode}
                              </div>
                            </td>
                            <td style={{ fontSize: '13px', lineHeight: 1.45 }}>
                              {(ex.reasons || []).join(' · ')}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {totals.evaluatedClaimCount === 0 && (
              <div className="expenses-empty">
                No approved or payable claims are currently waiting in this scope.
              </div>
            )}

            {canGenerate && totals.evaluatedClaimCount > 0 && (
              <div className="expenses-field">
                <label htmlFor="bts-audit-note-input">
                  Statement Audit Note (optional — recorded in <code>financeAudit</code>)
                </label>
                <input
                  id="bts-audit-note-input"
                  type="text"
                  maxLength={300}
                  placeholder="Optional note (e.g. Post-approval EFT batch for CBA NetBank entry)"
                  value={auditNote}
                  onChange={(e) => setAuditNote(e.target.value)}
                />
              </div>
            )}
          </>
        )}

        <div
          className="expenses-row-actions"
          style={{
            justifyContent: 'space-between',
            borderTop: '1px solid var(--line)',
            paddingTop: '12px'
          }}
        >
          <div className="expenses-row-actions">
            {onOpenPayments && (
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={Boolean(busyMode)}
                onClick={() => {
                  onClose?.();
                  onOpenPayments();
                }}
              >
                <CreditCard size={14} aria-hidden="true" /> Open Payments Workspace
              </button>
            )}
            {isScoped && canGenerate && (
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={Boolean(busyMode) || loading}
                onClick={() =>
                  runGenerate({ scopeOverride: 'full_queue', openInlinePreview: false })
                }
              >
                <FileText size={14} aria-hidden="true" />{' '}
                {busyMode === 'full_queue'
                  ? 'Generating Queue PDF…'
                  : 'Download Full Payable Queue PDF'}
              </button>
            )}
          </div>

          <div className="expenses-row-actions">
            <button
              type="button"
              className="btn alt"
              disabled={Boolean(busyMode)}
              onClick={onClose}
            >
              Close
            </button>
            {canGenerate && onPreviewPdf && (
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={!canGenerateAny || Boolean(busyMode) || loading}
                onClick={() => runGenerate({ openInlinePreview: true })}
              >
                <Eye size={15} aria-hidden="true" />{' '}
                {busyMode === 'preview' ? 'Rendering…' : 'Preview PDF'}
              </button>
            )}
            {canGenerate && (
              <button
                type="button"
                className="btn"
                disabled={!canGenerateAny || Boolean(busyMode) || loading}
                onClick={() => runGenerate({ openInlinePreview: false })}
              >
                <Download size={15} aria-hidden="true" />{' '}
                {busyMode === 'scoped'
                  ? 'Generating PDF…'
                  : isScoped
                    ? 'Download Bank Transfer Statement PDF'
                    : 'Download Payable Queue PDF'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
