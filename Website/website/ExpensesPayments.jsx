import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  CreditCard,
  Download,
  Eye,
  FileText,
  History,
  Lock,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import {
  CLAIM_STATUS_META,
  SETTLEMENT_MODE_META,
  canGenerateUnmaskedTransferStatement,
  formatAudCents,
  formatSydneyDateTime
} from './expenses-model.mjs';
import { requestTransferStatementPdf, triggerBlobDownload } from './expenses-documents-client.mjs';
import ExpensesEvidenceViewer from './ExpensesEvidenceViewer.jsx';

export default function ExpensesPayments({
  api,
  getIdToken,
  principal,
  portfolios = [],
  onOpenPayeeVerification = null,
  onOpenApprovals = null
}) {
  const canGenerate = canGenerateUnmaskedTransferStatement(principal);
  const canAudit = Boolean(principal?.capabilities?.includes('audit.read'));
  const isReadOnlyAuditor = !canGenerate;

  const [portfolioFilter, setPortfolioFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const [preview, setPreview] = useState(null);
  const [auditItems, setAuditItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyMode, setBusyMode] = useState('');
  const [statementNote, setStatementNote] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [viewerItem, setViewerItem] = useState(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (portfolioFilter) params.set('portfolioId', portfolioFilter);
      if (modeFilter) params.set('settlementMode', modeFilter);
      const qs = params.toString();

      const requests = [api(`transfer-statements/preview${qs ? '?' + qs : ''}`)];
      if (canAudit) {
        requests.push(
          api('audit?entityType=transferStatements&limit=12').catch(() => ({ items: [] }))
        );
      }
      const [previewRes, auditRes] = await Promise.all(requests);
      setPreview(previewRes || null);
      if (auditRes?.items) setAuditItems(auditRes.items);

      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set([
          ...(previewRes?.payableItems || []).map((x) => x.claim.id),
          ...(previewRes?.excludedItems || []).map((x) => x.claim.id)
        ]);
        return new Set([...prev].filter((id) => valid.has(id)));
      });
    } catch (err) {
      setError(err?.message || 'Could not load Payments & Bank Transfer Statements workspace.');
    } finally {
      setLoading(false);
    }
  }, [api, portfolioFilter, modeFilter, canAudit]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const payableItems = useMemo(() => preview?.payableItems || [], [preview]);
  const payeeGroups = useMemo(() => preview?.payeeGroups || [], [preview]);
  const excludedItems = useMemo(() => preview?.excludedItems || [], [preview]);
  const totals = preview?.totals || {
    evaluatedClaimCount: 0,
    payableClaimCount: 0,
    payablePayeeCount: 0,
    totalPayableCents: 0,
    excludedClaimCount: 0,
    totalExcludedCents: 0
  };

  const selectedPayableCents = useMemo(() => {
    if (selectedIds.size === 0) return totals.totalPayableCents;
    return payableItems
      .filter((item) => selectedIds.has(item.claim.id))
      .reduce((acc, item) => acc + Number(item.outstandingAmountCents || 0), 0);
  }, [selectedIds, payableItems, totals.totalPayableCents]);

  function toggleClaimSelection(claimId) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(claimId)) next.delete(claimId);
      else if (next.size < 100) next.add(claimId);
      return next;
    });
  }

  function toggleSelectAllPayable() {
    if (payableItems.length === 0) return;
    const allSelected = payableItems.every((x) => selectedIds.has(x.claim.id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(payableItems.map((x) => x.claim.id)));
    }
  }

  async function handleGeneratePdf({ openInlinePreview = false }) {
    if (!canGenerate || busyMode) return;
    const modeTag = openInlinePreview ? 'preview' : 'download';
    setBusyMode(modeTag);
    setError('');
    setNotice('');
    try {
      const scopedClaimIds = selectedIds.size > 0 ? [...selectedIds] : null;
      const res = await requestTransferStatementPdf({
        getIdToken,
        claimIds: scopedClaimIds,
        portfolioId: scopedClaimIds ? null : portfolioFilter || null,
        settlementMode: scopedClaimIds ? null : modeFilter || null,
        note: statementNote.trim(),
        idempotencyKey: `payments-bts:${modeTag}:${Date.now()}`
      });

      setNotice(
        `Generated ${res.statementId} (${res.payableCount} payable · ${res.excludedCount} excluded) — download recorded in financeAudit.`
      );
      setStatementNote('');

      if (openInlinePreview) {
        setViewerItem({
          type: 'ephemeral_pdf',
          blob: res.blob,
          fileName: res.fileName,
          sha256: res.sha256,
          kind: 'bank_transfer_statement'
        });
      } else {
        triggerBlobDownload({ blob: res.blob, fileName: res.fileName });
      }
      await loadWorkspace();
    } catch (err) {
      setError(err?.message || 'Could not generate restricted Bank Transfer Statement PDF.');
    } finally {
      setBusyMode('');
    }
  }

  const canGenerateNow = canGenerate && totals.evaluatedClaimCount > 0;

  return (
    <>
      <div className="expenses-panel" role="tabpanel">
        <div className="expenses-panel-head">
          <div>
            <h2>Payments &amp; Restricted Bank Transfer Statements</h2>
            <p>
              Generate server-side vector Bank Transfer Statement PDFs (decrypting verified payee
              BSB &amp; account numbers strictly in memory for authorised Office Bearers) and review
              claims excluded by Constitutional Payability Gates.
            </p>
          </div>
          <div className="expenses-row-actions">
            {canGenerate ? (
              <span className="expenses-badge is-active">
                <Lock size={12} aria-hidden="true" /> Office-Bearer Statement Access
              </span>
            ) : (
              <span className="expenses-badge is-uat">
                <Eye size={12} aria-hidden="true" /> Masked Audit View Only
              </span>
            )}
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={() => loadWorkspace()}
              disabled={loading || Boolean(busyMode)}
            >
              <RefreshCw size={15} aria-hidden="true" /> Refresh
            </button>
          </div>
        </div>

        {isReadOnlyAuditor && (
          <div className="expenses-policy-callout" role="status">
            <Eye size={16} aria-hidden="true" />
            <div>
              <strong>Read-only masked oversight.</strong> Unmasked Bank Transfer Statement PDFs are
              restricted strictly to <strong>Treasurer</strong>, <strong>President</strong>, and{' '}
              <strong>Secretary</strong> (<code>transfer_statements.generate_unmasked</code>). You
              can inspect the masked payable schedule, gate exclusions, and immutable{' '}
              <code>financeAudit</code> statement generation log below.
            </div>
          </div>
        )}

        {error && (
          <div className="expenses-alert" role="alert">
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="expenses-notice" role="status">
            <span>
              <CheckCircle2
                size={15}
                aria-hidden="true"
                style={{ verticalAlign: '-2px', marginRight: '6px' }}
              />
              {notice}
            </span>
          </div>
        )}

        <div className="expenses-toolbar">
          {portfolios.length > 0 && (
            <select
              aria-label="Filter transfer statement queue by portfolio"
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
          <select
            aria-label="Filter transfer statement queue by settlement mode"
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
          {canGenerate && (
            <input
              type="text"
              maxLength={300}
              aria-label="Optional statement audit note"
              placeholder="Optional statement audit note (recorded in financeAudit)…"
              value={statementNote}
              onChange={(e) => setStatementNote(e.target.value)}
              style={{ flex: '1 1 240px', minWidth: 0 }}
            />
          )}
          {canGenerate && (
            <div className="expenses-row-actions">
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={!canGenerateNow || loading || Boolean(busyMode)}
                onClick={() => handleGeneratePdf({ openInlinePreview: true })}
              >
                <Eye size={15} aria-hidden="true" />{' '}
                {busyMode === 'preview' ? 'Rendering…' : 'Preview Statement PDF'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canGenerateNow || loading || Boolean(busyMode)}
                onClick={() => handleGeneratePdf({ openInlinePreview: false })}
              >
                <Download size={15} aria-hidden="true" />{' '}
                {busyMode === 'download'
                  ? 'Generating PDF…'
                  : selectedIds.size > 0
                    ? `Download Selected Statement PDF (${selectedIds.size})`
                    : 'Download Bank Transfer Statement PDF'}
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="expenses-empty" role="status">
            Loading payable EFT schedule &amp; Constitutional Gate exclusions…
          </div>
        ) : (
          <>
            <div className="expenses-stats">
              <div className="expenses-stat">
                <span>Payable EFT Ready</span>
                <strong>{formatAudCents(totals.totalPayableCents)}</strong>
                <span style={{ marginTop: '4px', marginBottom: 0 }}>
                  {totals.payableClaimCount} {totals.payableClaimCount === 1 ? 'claim' : 'claims'} ·{' '}
                  {totals.payablePayeeCount} verified{' '}
                  {totals.payablePayeeCount === 1 ? 'payee' : 'payees'}
                </span>
              </div>
              <div className="expenses-stat">
                <span>Excluded / Gated Claims</span>
                <strong>{totals.excludedClaimCount}</strong>
                <span style={{ marginTop: '4px', marginBottom: 0 }}>
                  {formatAudCents(totals.totalExcludedCents)} excluded from EFT
                </span>
              </div>
              <div className="expenses-stat">
                <span>Active Policy Thresholds</span>
                <strong>Policy v{preview?.activePolicy?.policyVersion ?? 1}</strong>
                <span style={{ marginTop: '4px', marginBottom: 0 }}>
                  Dual Pay &gt;{' '}
                  {formatAudCents(preview?.activePolicy?.dualSignatoryThresholdCents ?? 20000)}
                </span>
              </div>
            </div>

            {canGenerate && selectedIds.size > 0 && (
              <div
                className="expenses-bulk-bar"
                role="region"
                aria-label="Selected statement claims"
              >
                <div>
                  <strong>
                    <CheckSquare
                      size={15}
                      aria-hidden="true"
                      style={{ verticalAlign: '-2px', marginRight: '6px' }}
                    />
                    {selectedIds.size} {selectedIds.size === 1 ? 'claim' : 'claims'} selected for
                    scoped Statement PDF
                  </strong>{' '}
                  <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                    ({formatAudCents(selectedPayableCents)} payable EFT subtotal)
                  </span>
                </div>
                <div className="expenses-row-actions">
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    Clear Selection (Use Full Queue)
                  </button>
                </div>
              </div>
            )}

            <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>
              1. Consolidated EFT Schedule by Verified Payee (Masked UI · Unmasked in Server PDF)
            </h3>
            {payeeGroups.length === 0 ? (
              <div className="expenses-empty" style={{ padding: '22px 16px' }}>
                No gate-cleared payable claims are currently awaiting EFT disbursement.
                {onOpenApprovals && (
                  <div style={{ marginTop: '10px' }}>
                    <button type="button" className="expenses-btn-sm" onClick={onOpenApprovals}>
                      <CheckSquare size={14} aria-hidden="true" /> Open Pending Approvals
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="expenses-table-wrap" style={{ marginBottom: '20px' }}>
                <table className="expenses-table">
                  <thead>
                    <tr>
                      <th>Verified Payee</th>
                      <th>Masked Bank Account</th>
                      <th>Suggested EFT Reference &amp; Claims</th>
                      <th>Bank Verified By</th>
                      <th>Payee EFT Total (AUD)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payeeGroups.map((g) => (
                      <tr key={g.payeeId}>
                        <td>
                          <strong>{g.payeeDisplayLabel}</strong>
                          {g.payeeEmail && g.payeeEmail !== g.payeeDisplayLabel && (
                            <div className="expenses-person-email">{g.payeeEmail}</div>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {g.maskedAccountHolder && (
                            <div style={{ fontSize: '13px' }}>{g.maskedAccountHolder}</div>
                          )}
                          <div className="expenses-person-email">
                            BSB <code>{g.maskedBsb}</code> · Acct{' '}
                            <code>{g.maskedAccountNumber}</code>
                          </div>
                        </td>
                        <td>
                          <code>{g.suggestedBankReference}</code>
                          <div className="expenses-person-email">
                            {g.claimCount} {g.claimCount === 1 ? 'claim' : 'claims'}:{' '}
                            {g.claimNumbers.join(', ')}
                          </div>
                        </td>
                        <td className="expenses-person-email">{g.verifiedByEmail || 'Verified'}</td>
                        <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          <strong>{formatAudCents(g.totalPayableCents)}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {payableItems.length > 0 && (
              <>
                <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>
                  2. Itemised Payable Claims ({payableItems.length})
                </h3>
                <div className="expenses-table-wrap" style={{ marginBottom: '20px' }}>
                  <table className="expenses-table">
                    <thead>
                      <tr>
                        {canGenerate && (
                          <th style={{ width: '36px' }}>
                            <input
                              type="checkbox"
                              aria-label="Select all payable claims for statement"
                              checked={
                                payableItems.length > 0 &&
                                payableItems.every((x) => selectedIds.has(x.claim.id))
                              }
                              onChange={toggleSelectAllPayable}
                            />
                          </th>
                        )}
                        <th>Claim # &amp; Date</th>
                        <th>Payee, Portfolio &amp; Description</th>
                        <th>Constitutional Gate Provenance</th>
                        <th>Payable (AUD)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payableItems.map((item) => (
                        <tr key={item.claim.id}>
                          {canGenerate && (
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Include ${item.claim.claimNumber} in statement`}
                                checked={selectedIds.has(item.claim.id)}
                                onChange={() => toggleClaimSelection(item.claim.id)}
                              />
                            </td>
                          )}
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <strong>{item.claim.claimNumber}</strong>
                            <div className="expenses-person-email">{item.claim.incurredDate}</div>
                          </td>
                          <td>
                            <span className="expenses-person-name">{item.claim.description}</span>
                            <div className="expenses-pill-row" style={{ marginTop: '4px' }}>
                              <span className="expenses-badge">{item.portfolioName}</span>
                              <span className="expenses-badge">
                                {SETTLEMENT_MODE_META[item.claim.settlementMode]?.short ||
                                  item.claim.settlementMode}
                              </span>
                              <span className="expenses-badge is-active">{item.maskedBsb}</span>
                            </div>
                          </td>
                          <td style={{ fontSize: '13px', color: 'var(--muted)' }}>
                            {item.provenanceSummary}
                          </td>
                          <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                            <strong>{formatAudCents(item.outstandingAmountCents)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
                marginBottom: '10px'
              }}
            >
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
                <AlertTriangle
                  size={15}
                  aria-hidden="true"
                  style={{ verticalAlign: '-2px', marginRight: '6px' }}
                />
                {payableItems.length > 0 ? '3.' : '2.'} Excluded Claims &amp; Reasons (
                {excludedItems.length})
              </h3>
              {excludedItems.some((x) =>
                (x.reasons || []).some((r) => r.toLowerCase().includes('payee bank verification'))
              ) &&
                onOpenPayeeVerification && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={onOpenPayeeVerification}
                  >
                    <ShieldCheck size={14} aria-hidden="true" /> Open Payee Bank Verification Queue
                  </button>
                )}
            </div>

            {excludedItems.length === 0 ? (
              <div className="expenses-empty" style={{ padding: '20px 16px' }}>
                No approved claims are currently blocked on Payee Bank Verification or
                Constitutional Evidence.
              </div>
            ) : (
              <div className="expenses-table-wrap" style={{ marginBottom: '20px' }}>
                <table className="expenses-table">
                  <thead>
                    <tr>
                      {canGenerate && <th style={{ width: '36px' }} />}
                      <th>Claim # &amp; Status</th>
                      <th>Claimant / Supplier &amp; Portfolio</th>
                      <th>Claimed (AUD)</th>
                      <th>Exclusion / Gate Blocker Reasons</th>
                    </tr>
                  </thead>
                  <tbody>
                    {excludedItems.map((ex) => {
                      const st = CLAIM_STATUS_META[ex.claim.status] || {
                        shortLabel: ex.claim.status,
                        label: ex.claim.status,
                        tone: 'uat'
                      };
                      return (
                        <tr key={ex.claim.id}>
                          {canGenerate && (
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Include ${ex.claim.claimNumber} in statement exclusion section`}
                                checked={selectedIds.has(ex.claim.id)}
                                onChange={() => toggleClaimSelection(ex.claim.id)}
                              />
                            </td>
                          )}
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <strong>{ex.claim.claimNumber}</strong>
                            <div style={{ marginTop: '4px' }}>
                              <span className={`expenses-badge is-${st.tone}`}>
                                {st.shortLabel || st.label}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className="expenses-person-name">
                              {ex.claim.supplierName ||
                                ex.claim.claimantDisplayName ||
                                ex.claim.claimantEmail}
                            </span>
                            <div className="expenses-pill-row" style={{ marginTop: '4px' }}>
                              <span className="expenses-badge">{ex.portfolioName}</span>
                              <span className="expenses-badge">
                                {SETTLEMENT_MODE_META[ex.claim.settlementMode]?.short ||
                                  ex.claim.settlementMode}
                              </span>
                            </div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                            <strong>{formatAudCents(ex.claim.totalAmountCents)}</strong>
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
            )}

            {canAudit && (
              <div style={{ marginTop: '16px' }}>
                <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>
                  <History
                    size={15}
                    aria-hidden="true"
                    style={{ verticalAlign: '-2px', marginRight: '6px' }}
                  />
                  Immutable Statement Download Audit Log (<code>financeAudit</code>)
                </h3>
                {auditItems.length === 0 ? (
                  <div className="expenses-empty" style={{ padding: '18px 16px' }}>
                    No Bank Transfer Statements have been generated yet in this environment.
                  </div>
                ) : (
                  <div className="expenses-activity-list">
                    {auditItems.map((entry) => (
                      <div key={entry.id} className="expenses-activity-card">
                        <div className="expenses-activity-head">
                          <div className="expenses-pill-row" style={{ margin: 0 }}>
                            <span className="expenses-badge is-active">
                              <FileText size={11} aria-hidden="true" /> {entry.entityId}
                            </span>
                            {typeof entry.after?.payableClaimCount === 'number' && (
                              <span className="expenses-badge">
                                {entry.after.payableClaimCount} payable (
                                {formatAudCents(entry.after.totalPayableCents || 0)})
                              </span>
                            )}
                            {typeof entry.after?.excludedClaimCount === 'number' && (
                              <span className="expenses-badge is-inactive">
                                {entry.after.excludedClaimCount} excluded
                              </span>
                            )}
                          </div>
                          <span className="expenses-activity-time">
                            {formatSydneyDateTime(entry.timestamp)}
                          </span>
                        </div>
                        <div className="expenses-activity-meta">
                          Generated by <strong>{entry.actorEmail}</strong>
                          {entry.after?.pdfSha256
                            ? ` · SHA-256 ${String(entry.after.pdfSha256).slice(0, 12)}…`
                            : ''}
                          {entry.note ? ` · ${entry.note}` : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="expenses-panel">
        <div className="expenses-panel-head" style={{ marginBottom: 0 }}>
          <div>
            <span className="expenses-badge is-uat">Scheduled for VS-10 (#183)</span>
            <h3 style={{ margin: '8px 0 4px', fontSize: '1.05rem' }}>
              <CreditCard
                size={16}
                aria-hidden="true"
                style={{ verticalAlign: '-2px', marginRight: '6px' }}
              />
              Manual Payment Recording, Multi-Claim Allocations &amp; Reversals
            </h3>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
              Once the Treasurer executes EFT transfers in CBA NetBank / CommBiz from the Restricted
              Bank Transfer Statement above, <strong>VS-10</strong> adds the{' '}
              <em>Record Manual Payment</em> drawer, partial &amp; grouped multi-claim allocations,
              and non-destructive payment reversals directly in this workspace.
            </p>
          </div>
        </div>
      </div>

      {viewerItem && (
        <ExpensesEvidenceViewer
          item={viewerItem}
          getIdToken={getIdToken}
          onClose={() => setViewerItem(null)}
        />
      )}
    </>
  );
}
