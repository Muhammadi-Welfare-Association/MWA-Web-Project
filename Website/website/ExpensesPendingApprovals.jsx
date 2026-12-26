import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  CheckSquare,
  Clock,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Lock,
  Mail,
  Paperclip,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ThumbsUp,
  Undo2,
  Upload,
  X,
  XCircle
} from 'lucide-react';
import {
  APPROVAL_DECISION_LABELS,
  APPROVAL_QUEUE_VIEWS,
  ATTACHMENT_KIND_META,
  CLAIM_STATUS_META,
  DEFAULT_APPROVAL_POLICY_CLIENT,
  NOTIFICATION_DELIVERY_META,
  OFFICE_BEARER_ROLES,
  SETTLEMENT_MODE_META,
  canGenerateUnmaskedTransferStatement,
  formatActivityActionLabel,
  formatAudCents,
  formatFileBytes,
  formatSydneyDateTime
} from './expenses-model.mjs';
import {
  triggerAuthenticatedDownload,
  uploadExpenseDocument
} from './expenses-documents-client.mjs';
import ExpensesEvidenceViewer from './ExpensesEvidenceViewer.jsx';
import ExpensesTransferStatementModal from './ExpensesTransferStatementModal.jsx';

export default function ExpensesPendingApprovals({
  api,
  getIdToken = null,
  principal,
  portfolios = [],
  onOpenPayeeVerification = null,
  onOpenPayments = null,
  onQueueChanged = null
}) {
  const caps = useMemo(() => new Set(principal?.capabilities || []), [principal]);
  const roles = principal?.roles || [];
  const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
  const canApproveAny = isOfficeBearer && caps.has('claims.approve');
  const canGenerateStatements = canGenerateUnmaskedTransferStatement(principal);
  const canEndorseAny = caps.has('claims.review_portfolio');
  const canRecordEcAny = caps.has('governance.record_ec_evidence');
  const isReadOnlyAuditor = !canApproveAny && !canEndorseAny && !canRecordEcAny;

  const [view, setView] = useState('needs_review');
  const [portfolioFilter, setPortfolioFilter] = useState('');
  const [bandFilter, setBandFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const [search, setSearch] = useState('');

  const [items, setItems] = useState([]);
  const [counts, setCounts] = useState({
    needsReview: 0,
    awaitingGate: 0,
    payable: 0,
    all: 0
  });
  const [activePolicy, setActivePolicy] = useState(DEFAULT_APPROVAL_POLICY_CLIENT);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bulkReport, setBulkReport] = useState(null);

  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [busyAction, setBusyAction] = useState(false);

  // Reason modal state for single or bulk Return / Reject (and optional bulk note).
  const [reasonModal, setReasonModal] = useState(null);
  const [modalNote, setModalNote] = useState('');
  const [modalError, setModalError] = useState('');

  // Slide-over inspection & Constitutional Evidence drawer state.
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  // Constitutional Evidence form state inside drawer.
  const [coAuthExp, setCoAuthExp] = useState(false);
  const [coAuthPay, setCoAuthPay] = useState(false);
  const [ecMinutesRef, setEcMinutesRef] = useState('');
  const [ecMeetingDate, setEcMeetingDate] = useState('');
  const [constitutionalNote, setConstitutionalNote] = useState('');
  const [evidenceFile, setEvidenceFile] = useState(null);
  const [savingEvidence, setSavingEvidence] = useState(false);

  const [viewerAttachment, setViewerAttachment] = useState(null);
  const [viewerEphemeralPdf, setViewerEphemeralPdf] = useState(null);
  const [statementContext, setStatementContext] = useState(null);

  const portfolioMap = useMemo(() => {
    const m = new Map();
    for (const p of portfolios) m.set(p.id, p.name || p.id);
    return m;
  }, [portfolios]);

  const visiblePortfolios = useMemo(() => {
    if (caps.has('claims.read_all')) return portfolios;
    const allowed = new Set(principal?.portfolioIds || []);
    return portfolios.filter((p) => allowed.has(p.id));
  }, [portfolios, caps, principal]);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ view, limit: '100' });
      if (portfolioFilter) params.set('portfolioId', portfolioFilter);
      if (bandFilter) params.set('bandId', bandFilter);
      if (modeFilter) params.set('settlementMode', modeFilter);
      const data = await api('approvals?' + params.toString());
      setItems(Array.isArray(data.items) ? data.items : []);
      if (data.counts) setCounts(data.counts);
      if (data.activePolicy) setActivePolicy(data.activePolicy);
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const validIds = new Set((data.items || []).map((x) => x.claim?.id).filter(Boolean));
        const next = new Set([...prev].filter((id) => validIds.has(id)));
        return next;
      });
    } catch (err) {
      setError(err?.message || 'Could not load Pending Approvals queue.');
    } finally {
      setLoading(false);
    }
  }, [api, view, portfolioFilter, bandFilter, modeFilter]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(({ claim }) => {
      const hay = [
        claim.claimNumber,
        claim.description,
        claim.claimantEmail,
        claim.claimantDisplayName,
        claim.supplierName,
        claim.invoiceNumber,
        claim.constitutionalGate?.ecMinutesRef
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, search]);

  const selectableRows = useMemo(
    () =>
      filteredItems.filter(({ actorPermissions }) =>
        Boolean(
          actorPermissions?.canEndorse ||
          actorPermissions?.canApprove ||
          actorPermissions?.canReturn ||
          actorPermissions?.canReject
        )
      ),
    [filteredItems]
  );

  const selectedEntries = useMemo(
    () => filteredItems.filter((entry) => selectedIds.has(entry.claim.id)),
    [filteredItems, selectedIds]
  );

  const selectedTotalCents = useMemo(
    () =>
      selectedEntries.reduce((acc, entry) => acc + Number(entry.claim.totalAmountCents || 0), 0),
    [selectedEntries]
  );

  function toggleRowSelection(claimId) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(claimId)) {
        next.delete(claimId);
      } else if (next.size < 25) {
        next.add(claimId);
      }
      return next;
    });
  }

  function toggleSelectAll() {
    if (selectableRows.length === 0) return;
    const allSelected = selectableRows.every((r) => selectedIds.has(r.claim.id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableRows.slice(0, 25).map((r) => r.claim.id)));
    }
  }

  function hydrateConstitutionalForm(detailData) {
    const pg = detailData?.policyGate;
    const perms = detailData?.actorPermissions;
    const expGate = pg?.payabilityGate?.expenditureAuthorisation;
    const payGate = pg?.payabilityGate?.paymentAuthorisation;
    setCoAuthExp(
      Boolean(
        perms?.canCoAuthorise && expGate?.type === 'two_office_bearers' && !expGate?.satisfied
      )
    );
    setCoAuthPay(Boolean(perms?.canCoAuthorise && payGate?.required && !payGate?.satisfied));
    setEcMinutesRef(detailData?.claim?.constitutionalGate?.ecMinutesRef || '');
    setEcMeetingDate(detailData?.claim?.approvalSummary?.ecMeetingDate || '');
    setConstitutionalNote('');
    setEvidenceFile(null);
  }

  async function openDetail(claimId) {
    setDetail({ claim: { id: claimId }, lineItems: [], attachments: [], timeline: [] });
    setDetailLoading(true);
    setDetailError('');
    setReviewNote('');
    try {
      const data = await api(`claims/${claimId}`);
      setDetail(data);
      hydrateConstitutionalForm(data);
    } catch (err) {
      setDetailError(err?.message || 'Could not load claim review details.');
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    if (busyAction || savingEvidence) return;
    setDetail(null);
    setDetailError('');
    setReviewNote('');
    setEvidenceFile(null);
  }

  async function executeSingleReview({ claim, decision, note = '' }) {
    setBusyAction(true);
    setError('');
    setDetailError('');
    setNotice('');
    setBulkReport(null);
    try {
      const res = await api(`approvals/${claim.id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          note: note.trim(),
          expectedVersion: Number(claim.version),
          idempotencyKey: `review:${decision}:${claim.id}:v${claim.version}:${Date.now()}`
        })
      });
      const updated = res.claim;
      const statusLabel = CLAIM_STATUS_META[updated.status]?.label || updated.status;
      setNotice(
        `${updated.claimNumber}: ${APPROVAL_DECISION_LABELS[decision] || decision} -> ${statusLabel}.`
      );
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(claim.id);
        return next;
      });
      await loadQueue();
      onQueueChanged?.();
      if (detail?.claim?.id === claim.id) {
        await openDetail(claim.id);
      }
      if (
        decision === 'approved' &&
        canGenerateStatements &&
        (updated.status === 'payable' || updated.status === 'approved')
      ) {
        setStatementContext({
          title: `Download Bank Transfer Statement PDF — ${updated.claimNumber}`,
          subtitle:
            updated.status === 'payable'
              ? `${updated.claimNumber} cleared all Constitutional Payability Gates and is ready for EFT disbursement.`
              : `${updated.claimNumber} is initial-approved and awaiting remaining Payability Gate items (listed under Excluded Claims & Reasons on the PDF).`,
          claimIds: [updated.id]
        });
      }
      return true;
    } catch (err) {
      const msg = err?.message || 'Could not record review decision.';
      if (detail?.claim?.id === claim.id) setDetailError(msg);
      else setError(msg);
      return false;
    } finally {
      setBusyAction(false);
    }
  }

  async function executeBulkReview({ decision, note = '' }) {
    if (selectedEntries.length === 0) return false;
    setBusyAction(true);
    setError('');
    setNotice('');
    setBulkReport(null);
    try {
      const payloadItems = selectedEntries.map((entry) => ({
        claimId: entry.claim.id,
        expectedVersion: Number(entry.claim.version)
      }));
      const claimNumberById = new Map(
        selectedEntries.map((entry) => [entry.claim.id, entry.claim.claimNumber])
      );
      const res = await api('approvals/bulk', {
        method: 'POST',
        body: JSON.stringify({
          items: payloadItems,
          decision,
          note: note.trim(),
          idempotencyKey: `bulk:${decision}:${Date.now()}`
        })
      });
      setBulkReport({
        decision,
        succeededCount: res.succeededCount || 0,
        failedCount: res.failedCount || 0,
        succeeded: Array.isArray(res.succeeded) ? res.succeeded : [],
        failed: (Array.isArray(res.failed) ? res.failed : []).map((f) => ({
          ...f,
          claimNumber: claimNumberById.get(f.claimId) || f.claimId
        }))
      });
      const succeededIds = new Set((res.succeeded || []).map((s) => s.claimId));
      setSelectedIds((prev) => new Set([...prev].filter((id) => !succeededIds.has(id))));
      await loadQueue();
      onQueueChanged?.();
      if (decision === 'approved' && canGenerateStatements && (res.succeeded || []).length > 0) {
        const approvedBatchIds = res.succeeded
          .filter((s) => s.status === 'payable' || s.status === 'approved')
          .map((s) => s.claimId);
        if (approvedBatchIds.length > 0) {
          setStatementContext({
            title: `Download Bank Transfer Statement PDF (${approvedBatchIds.length} Approved ${approvedBatchIds.length === 1 ? 'Claim' : 'Claims'})`,
            subtitle:
              'Immediate post-approval statement for your bulk Office-Bearer approval batch (includes payable EFT rows and any gated/acquittal exclusions).',
            claimIds: approvedBatchIds
          });
        }
      }
      return true;
    } catch (err) {
      setError(err?.message || 'Bulk review request failed.');
      return false;
    } finally {
      setBusyAction(false);
    }
  }

  function openReasonModal({ mode, decision, claim = null }) {
    setReasonModal({ mode, decision, claim });
    setModalNote('');
    setModalError('');
  }

  async function submitReasonModal(e) {
    e.preventDefault();
    if (!reasonModal || busyAction) return;
    const trimmed = modalNote.trim();
    const requiresReason =
      reasonModal.decision === 'returned' || reasonModal.decision === 'rejected';
    if (requiresReason && !trimmed) {
      setModalError(
        reasonModal.decision === 'returned'
          ? 'Enter a clear return reason so the claimant knows what to fix.'
          : 'Enter a rejection reason for the immutable financial audit trail.'
      );
      return;
    }
    setModalError('');
    const ok =
      reasonModal.mode === 'bulk'
        ? await executeBulkReview({ decision: reasonModal.decision, note: trimmed })
        : await executeSingleReview({
            claim: reasonModal.claim,
            decision: reasonModal.decision,
            note: trimmed
          });
    if (ok) {
      setReasonModal(null);
      setModalNote('');
    }
  }

  async function handleSaveConstitutionalEvidence(e) {
    e.preventDefault();
    if (!detail?.claim?.id || savingEvidence) return;
    setSavingEvidence(true);
    setDetailError('');
    setNotice('');

    try {
      let currentExpectedVersion = Number(detail.claim.version);
      let uploadedAttachmentId = null;

      if (evidenceFile) {
        const uploadRes = await uploadExpenseDocument({
          getIdToken,
          claimId: detail.claim.id,
          file: evidenceFile,
          kind: 'constitutional_evidence',
          idempotencyKey: `const-doc:${detail.claim.id}:${Date.now()}`
        });
        uploadedAttachmentId = uploadRes.attachment?.id || null;
        if (Number.isInteger(uploadRes.claimVersion)) {
          currentExpectedVersion = uploadRes.claimVersion;
        } else {
          currentExpectedVersion += 1;
        }
      }

      const res = await api(`approvals/${detail.claim.id}/constitutional`, {
        method: 'POST',
        body: JSON.stringify({
          coAuthoriseExpenditure: Boolean(coAuthExp),
          coAuthorisePayment: Boolean(coAuthPay),
          ecMinutesRef: ecMinutesRef.trim() || null,
          ecMeetingDate: ecMeetingDate.trim() || null,
          attachmentId: uploadedAttachmentId,
          note: constitutionalNote.trim(),
          expectedVersion: currentExpectedVersion,
          idempotencyKey: `const:${detail.claim.id}:v${currentExpectedVersion}:${Date.now()}`
        })
      });

      setNotice(
        res.promotedToPayable
          ? `${res.claim.claimNumber}: Constitutional evidence recorded — all Payability Gates satisfied (promoted to Payable).`
          : `${res.claim.claimNumber}: Constitutional authorisation evidence recorded.`
      );
      await Promise.all([loadQueue(), openDetail(detail.claim.id)]);
      onQueueChanged?.();
      if (
        canGenerateStatements &&
        (res.promotedToPayable ||
          res.claim?.status === 'payable' ||
          res.claim?.status === 'approved')
      ) {
        setStatementContext({
          title: res.promotedToPayable
            ? `Payability Gate Cleared — ${res.claim.claimNumber} Transfer Statement`
            : `Constitutional Evidence Recorded — ${res.claim.claimNumber} Transfer Statement`,
          subtitle: res.promotedToPayable
            ? `${res.claim.claimNumber} is now Payable Ready. Download or preview the restricted Bank Transfer Statement PDF below.`
            : `${res.claim.claimNumber} constitutional evidence updated. Review remaining gate status or download the current statement snapshot.`,
          claimIds: [res.claim.id]
        });
      }
    } catch (err) {
      setDetailError(err?.message || 'Could not record constitutional evidence.');
    } finally {
      setSavingEvidence(false);
    }
  }

  const currentViewMeta =
    APPROVAL_QUEUE_VIEWS.find((v) => v.id === view) || APPROVAL_QUEUE_VIEWS[0];
  const bands = Array.isArray(activePolicy?.bands)
    ? activePolicy.bands
    : DEFAULT_APPROVAL_POLICY_CLIENT.bands;

  return (
    <div className="expenses-panel" role="tabpanel">
      <div className="expenses-panel-head">
        <div>
          <h2>Pending Approvals &amp; Constitutional Gate</h2>
          <p>
            Portfolio Manager endorsements, single &amp; bulk Office-Bearer approvals, inline
            receipt/Certificate inspection, and Two-Step Constitutional Authorisation recording.
          </p>
        </div>
        <div className="expenses-row-actions">
          <span className="expenses-badge is-uat">
            <Scale size={12} aria-hidden="true" /> Policy v{activePolicy?.policyVersion ?? 1}
          </span>
          {canGenerateStatements && (
            <button
              type="button"
              className="expenses-btn-sm"
              disabled={loading || busyAction}
              onClick={() =>
                setStatementContext({
                  title:
                    selectedEntries.length > 0
                      ? `Bank Transfer Statement PDF (${selectedEntries.length} Selected)`
                      : 'Bank Transfer Statement PDF (Payable & Approved Queue)',
                  subtitle:
                    'Generate an unmasked A4 vector Bank Transfer Statement PDF showing verified payable EFT rows and Excluded Claims & Reasons.',
                  claimIds:
                    selectedEntries.length > 0 ? selectedEntries.map((e) => e.claim.id) : null,
                  portfolioId: selectedEntries.length > 0 ? null : portfolioFilter || null,
                  settlementMode: selectedEntries.length > 0 ? null : modeFilter || null
                })
              }
            >
              <Download size={14} aria-hidden="true" /> Bank Transfer Statement…
            </button>
          )}
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadQueue()}
            disabled={loading || busyAction}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      {isReadOnlyAuditor && (
        <div className="expenses-policy-callout" role="status">
          <Eye size={16} aria-hidden="true" />
          <div>
            <strong>Read-only audit view.</strong> You can inspect all claims, receipts,
            Certificates of Expense, approval provenance, and Constitutional Gate checklists across
            portfolios without modifying financial records.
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
          <span>{notice}</span>
        </div>
      )}

      {bulkReport && (
        <div
          className={bulkReport.failedCount > 0 ? 'expenses-alert' : 'expenses-notice'}
          role="status"
        >
          <div style={{ width: '100%' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap'
              }}
            >
              <strong>
                Bulk {APPROVAL_DECISION_LABELS[bulkReport.decision] || bulkReport.decision}:{' '}
                {bulkReport.succeededCount} succeeded
                {bulkReport.failedCount > 0 ? ` · ${bulkReport.failedCount} skipped/blocked` : ''}
              </strong>
              <button type="button" className="expenses-btn-sm" onClick={() => setBulkReport(null)}>
                Dismiss
              </button>
            </div>
            {bulkReport.succeeded.length > 0 && (
              <div style={{ fontSize: '13px', marginTop: '6px' }}>
                Updated:{' '}
                {bulkReport.succeeded
                  .map(
                    (s) =>
                      `${s.claimNumber} (${CLAIM_STATUS_META[s.status]?.shortLabel || CLAIM_STATUS_META[s.status]?.label || s.status})`
                  )
                  .join(', ')}
              </div>
            )}
            {bulkReport.failed.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: '18px', fontSize: '13px' }}>
                {bulkReport.failed.map((f) => (
                  <li key={f.claimId}>
                    <strong>{f.claimNumber}</strong>: {f.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="expenses-subtabs" role="group" aria-label="Approval queue views">
        {APPROVAL_QUEUE_VIEWS.map((v) => {
          const count = counts[v.countKey] ?? 0;
          const active = view === v.id;
          return (
            <button
              key={v.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setView(v.id);
                setSelectedIds(new Set());
              }}
            >
              <span>{v.label}</span>
              <span className={`expenses-badge ${active ? 'is-active' : 'is-inactive'}`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <div className="expenses-toolbar">
        <input
          type="search"
          aria-label="Search approval queue"
          placeholder="Search claim #, summary, claimant, supplier, or EC minutes ref…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {visiblePortfolios.length > 0 && (
          <select
            aria-label="Filter by portfolio"
            value={portfolioFilter}
            onChange={(e) => setPortfolioFilter(e.target.value)}
          >
            <option value="">All authorised portfolios</option>
            {visiblePortfolios.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || p.id}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Filter by policy amount band"
          value={bandFilter}
          onChange={(e) => setBandFilter(e.target.value)}
        >
          <option value="">All policy bands</option>
          {bands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by settlement mode"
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

      {!isReadOnlyAuditor && selectedEntries.length > 0 && (
        <div className="expenses-bulk-bar" role="region" aria-label="Bulk review actions">
          <div>
            <strong>
              <CheckSquare size={15} aria-hidden="true" />
              {selectedEntries.length} {selectedEntries.length === 1 ? 'claim' : 'claims'} selected
            </strong>{' '}
            <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
              ({formatAudCents(selectedTotalCents)} total · isolated per-item safety)
            </span>
          </div>
          <div className="expenses-row-actions">
            {canEndorseAny && (
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={busyAction}
                onClick={() => executeBulkReview({ decision: 'portfolio_endorsed' })}
              >
                <ThumbsUp size={14} aria-hidden="true" /> Endorse Selected
              </button>
            )}
            {canApproveAny && (
              <button
                type="button"
                className="btn"
                disabled={busyAction}
                onClick={() => executeBulkReview({ decision: 'approved' })}
              >
                <CheckCircle2 size={15} aria-hidden="true" /> Approve Selected
              </button>
            )}
            {(canApproveAny || canEndorseAny) && (
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={busyAction}
                onClick={() => openReasonModal({ mode: 'bulk', decision: 'returned' })}
              >
                <Undo2 size={14} aria-hidden="true" /> Return Selected…
              </button>
            )}
            {canApproveAny && (
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={busyAction}
                onClick={() => openReasonModal({ mode: 'bulk', decision: 'rejected' })}
              >
                <XCircle size={14} aria-hidden="true" /> Reject Selected…
              </button>
            )}
            <button
              type="button"
              className="expenses-btn-sm"
              disabled={busyAction}
              onClick={() => setSelectedIds(new Set())}
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading Pending Approvals queue…
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="expenses-empty">{currentViewMeta.emptyText}</div>
      ) : (
        <div className="expenses-table-wrap">
          <table className="expenses-table">
            <thead>
              <tr>
                {!isReadOnlyAuditor && (
                  <th style={{ width: '36px' }}>
                    <input
                      type="checkbox"
                      aria-label="Select all actionable claims"
                      disabled={selectableRows.length === 0}
                      checked={
                        selectableRows.length > 0 &&
                        selectableRows.every((r) => selectedIds.has(r.claim.id))
                      }
                      onChange={toggleSelectAll}
                    />
                  </th>
                )}
                <th>Claim # &amp; Claimant</th>
                <th>Summary, Portfolio &amp; Band</th>
                <th>Total (AUD)</th>
                <th>Status &amp; Constitutional Gate</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map(
                ({
                  claim,
                  policyGate,
                  actorPermissions,
                  duplicateInvoices = [],
                  budgetIndicators = []
                }) => {
                  const st = CLAIM_STATUS_META[claim.status] || {
                    label: claim.status,
                    tone: 'inactive'
                  };
                  const mode =
                    SETTLEMENT_MODE_META[claim.settlementMode]?.short || claim.settlementMode;
                  const pg = policyGate?.payabilityGate;
                  const expAuth = pg?.expenditureAuthorisation;
                  const payAuth = pg?.paymentAuthorisation;
                  const payeeCheck = pg?.payeeVerified;
                  const isSelectable = Boolean(
                    actorPermissions?.canEndorse ||
                    actorPermissions?.canApprove ||
                    actorPermissions?.canReturn ||
                    actorPermissions?.canReject
                  );

                  return (
                    <tr key={claim.id}>
                      {!isReadOnlyAuditor && (
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${claim.claimNumber}`}
                            disabled={!isSelectable || busyAction}
                            checked={selectedIds.has(claim.id)}
                            onChange={() => toggleRowSelection(claim.id)}
                          />
                        </td>
                      )}
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <strong>{claim.claimNumber}</strong>
                        <div className="expenses-person-email">{claim.incurredDate}</div>
                        <div className="expenses-person-email" style={{ marginTop: '3px' }}>
                          {claim.claimantDisplayName || claim.claimantEmail}
                        </div>
                        {actorPermissions?.isSelfClaim && (
                          <span
                            className="expenses-badge is-sod"
                            style={{ marginTop: '4px' }}
                            title="Anti-self-approval: you cannot endorse, approve, or co-authorise your own claim."
                          >
                            <ShieldAlert size={11} aria-hidden="true" /> Own claim
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="expenses-person-name">{claim.description}</span>
                        <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                          <span className="expenses-badge">
                            {portfolioMap.get(claim.portfolioId) || claim.portfolioId}
                          </span>
                          <span className="expenses-badge">{mode}</span>
                          {policyGate?.matchedBand?.label && (
                            <span className="expenses-badge is-inactive">
                              {policyGate.matchedBand.label}
                            </span>
                          )}
                          {Number(claim.attachmentCount || 0) > 0 && (
                            <span className="expenses-badge is-active">
                              <Paperclip size={11} aria-hidden="true" /> {claim.attachmentCount}{' '}
                              {claim.attachmentCount === 1 ? 'file' : 'files'}
                            </span>
                          )}
                          {claim.approvalSummary?.endorsedByEmail && (
                            <span className="expenses-badge is-active">
                              <ThumbsUp size={11} aria-hidden="true" /> Endorsed (
                              {claim.approvalSummary.endorsedByEmail})
                            </span>
                          )}
                          {duplicateInvoices.length > 0 && (
                            <span
                              className="expenses-badge is-uat"
                              title={`Matching supplier invoice on: ${duplicateInvoices.map((d) => d.claimNumber).join(', ')}`}
                            >
                              <AlertTriangle size={11} aria-hidden="true" /> Possible duplicate
                              invoice ({duplicateInvoices.length})
                            </span>
                          )}
                          {claim.purchaseRequestId &&
                            claim.purchaseRequestEstimatedCents != null &&
                            claim.totalAmountCents > claim.purchaseRequestEstimatedCents && (
                              <span
                                className="expenses-badge is-uat"
                                title={`Converted from PR ${claim.purchaseRequestId} (estimate ${formatAudCents(claim.purchaseRequestEstimatedCents)})`}
                              >
                                <AlertTriangle size={11} aria-hidden="true" /> Exceeds PR estimate
                                by{' '}
                                {formatAudCents(
                                  claim.totalAmountCents - claim.purchaseRequestEstimatedCents
                                )}
                              </span>
                            )}
                          {budgetIndicators.map((ind) => {
                            const tone =
                              ind.alertLevel === 'over'
                                ? 'suspended'
                                : ind.alertLevel === 'warning'
                                  ? 'uat'
                                  : 'active';
                            const scopeLabel =
                              ind.scope === 'annual'
                                ? 'Annual'
                                : ind.scope === 'portfolio'
                                  ? 'Portfolio'
                                  : 'Event';
                            return (
                              <span
                                key={ind.budgetId}
                                className={`expenses-badge is-${tone}`}
                                title={`${scopeLabel} budget (${ind.financialYear}): ${formatAudCents(ind.totalUtilisedCents)} of ${formatAudCents(ind.allocatedAmountCents)} utilised (advisory)`}
                              >
                                {scopeLabel} budget: {ind.utilisationPct}%
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                        <strong>{formatAudCents(claim.totalAmountCents)}</strong>
                        <div className="expenses-person-email">
                          GST {formatAudCents(claim.totalGstCents)}
                        </div>
                      </td>
                      <td>
                        <div className="expenses-pill-row">
                          <span className={`expenses-badge is-${st.tone}`}>{st.label}</span>
                          {pg?.payableReady && (
                            <span className="expenses-badge is-active">
                              <ShieldCheck size={11} aria-hidden="true" /> Gate Ready
                            </span>
                          )}
                        </div>
                        <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                          <span
                            className={`expenses-badge is-${payeeCheck?.satisfied ? 'active' : 'uat'}`}
                          >
                            {!payeeCheck?.required
                              ? 'Bank: N/A'
                              : payeeCheck?.satisfied
                                ? 'Bank Verified'
                                : 'Bank Pending'}
                          </span>
                          <span
                            className={`expenses-badge is-${expAuth?.satisfied ? 'active' : 'uat'}`}
                          >
                            {expAuth?.type === 'ec_resolution'
                              ? expAuth?.satisfied
                                ? `EC Minutes: ${expAuth.ecMinutesRef || 'Recorded'}`
                                : 'EC Minutes: Required'
                              : expAuth?.satisfied
                                ? '2nd Officer: Recorded'
                                : '2nd Officer: Required'}
                          </span>
                          {payAuth?.required && (
                            <span
                              className={`expenses-badge is-${payAuth?.satisfied ? 'active' : 'uat'}`}
                            >
                              Dual Pay: {payAuth.satisfied ? 'Recorded' : 'Required'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="expenses-row-actions">
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => openDetail(claim.id)}
                          >
                            <Eye size={14} aria-hidden="true" /> Inspect
                          </button>
                          {actorPermissions?.canEndorse && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              disabled={busyAction}
                              onClick={() =>
                                executeSingleReview({ claim, decision: 'portfolio_endorsed' })
                              }
                            >
                              <ThumbsUp size={14} aria-hidden="true" /> Endorse
                            </button>
                          )}
                          {actorPermissions?.canApprove && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              disabled={busyAction}
                              onClick={() => executeSingleReview({ claim, decision: 'approved' })}
                            >
                              <CheckCircle2 size={14} aria-hidden="true" /> Approve
                            </button>
                          )}
                          {actorPermissions?.canReturn && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              disabled={busyAction}
                              onClick={() =>
                                openReasonModal({ mode: 'single', decision: 'returned', claim })
                              }
                            >
                              <Undo2 size={14} aria-hidden="true" /> Return
                            </button>
                          )}
                          {actorPermissions?.canReject && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              disabled={busyAction}
                              onClick={() =>
                                openReasonModal({ mode: 'single', decision: 'rejected', claim })
                              }
                            >
                              <XCircle size={14} aria-hidden="true" /> Reject
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                }
              )}
            </tbody>
          </table>
        </div>
      )}

      {reasonModal && (
        <div
          className="expenses-modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busyAction) setReasonModal(null);
          }}
        >
          <form
            className="expenses-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approval-reason-modal-title"
            onSubmit={submitReasonModal}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: '10px'
              }}
            >
              <div>
                <h3 id="approval-reason-modal-title" style={{ margin: '0 0 4px' }}>
                  {reasonModal.decision === 'returned'
                    ? reasonModal.mode === 'bulk'
                      ? `Return ${selectedEntries.length} Selected Claims for Correction`
                      : `Return ${reasonModal.claim?.claimNumber} for Correction`
                    : reasonModal.mode === 'bulk'
                      ? `Reject ${selectedEntries.length} Selected Claims`
                      : `Reject ${reasonModal.claim?.claimNumber}`}
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                  {reasonModal.decision === 'returned'
                    ? 'The claimant will receive this reason in-app and via email so they can amend and resubmit.'
                    : 'Rejected claims are closed permanently under 7-year statutory audit retention.'}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={busyAction}
                onClick={() => setReasonModal(null)}
                aria-label="Close modal"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {modalError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>{modalError}</span>
              </div>
            )}

            <div className="expenses-field">
              <label htmlFor="approval-reason-textarea">
                {reasonModal.decision === 'returned'
                  ? 'Return-for-Correction Reason (required)'
                  : 'Rejection Reason (required)'}
              </label>
              <textarea
                id="approval-reason-textarea"
                rows={4}
                maxLength={500}
                required
                placeholder={
                  reasonModal.decision === 'returned'
                    ? 'e.g. Please attach the supplier tax invoice showing GST or update the line item total.'
                    : 'e.g. Expenditure outside approved MWA operational scope.'
                }
                value={modalNote}
                onChange={(e) => setModalNote(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn alt"
                disabled={busyAction}
                onClick={() => setReasonModal(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn" disabled={busyAction}>
                {busyAction
                  ? 'Saving…'
                  : reasonModal.decision === 'returned'
                    ? 'Confirm Return for Correction'
                    : 'Confirm Rejection'}
              </button>
            </div>
          </form>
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
            aria-labelledby="pending-approval-drawer-title"
          >
            <div className="expenses-drawer-head">
              <div>
                <h2 id="pending-approval-drawer-title">
                  {detail.claim?.claimNumber || 'Review Claim'}
                </h2>
                <p>
                  {detail.claim?.claimantDisplayName
                    ? `${detail.claim.claimantDisplayName} (${detail.claim.claimantEmail})`
                    : detail.claim?.claimantEmail || ''}{' '}
                  · v{detail.claim?.version ?? 1} · {detail.claim?.financialYear || ''}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={closeDetail}
                aria-label="Close approval review drawer"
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
                Loading claim evidence, policy gate, and audit timeline…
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
                  {detail.policyGate?.matchedBand?.label && (
                    <span className="expenses-badge is-inactive">
                      {detail.policyGate.matchedBand.label}
                    </span>
                  )}
                </div>

                {detail.claim.returnReason && (
                  <div className="expenses-alert" role="status" style={{ margin: 0 }}>
                    <span>
                      <strong>Returned reason:</strong> {detail.claim.returnReason}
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

                {Array.isArray(detail.duplicateInvoices) && detail.duplicateInvoices.length > 0 && (
                  <div
                    className="expenses-alert"
                    role="alert"
                    style={{
                      margin: 0,
                      background: '#fffbeb',
                      borderColor: '#f59e0b',
                      color: '#92400e',
                      display: 'grid',
                      gap: '6px'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontWeight: 700
                      }}
                    >
                      <AlertTriangle size={16} aria-hidden="true" />
                      <span>
                        Possible Duplicate Supplier Invoice ({detail.duplicateInvoices.length}{' '}
                        matching {detail.duplicateInvoices.length === 1 ? 'claim' : 'claims'})
                      </span>
                    </div>
                    <div style={{ fontSize: '13px' }}>
                      Supplier{' '}
                      <strong>{detail.claim.supplierName || detail.claim.supplierId}</strong> with
                      invoice <strong>{detail.claim.invoiceNumber}</strong> also appears on:
                      <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                        {detail.duplicateInvoices.map((dup) => (
                          <li key={dup.claimId}>
                            <strong>{dup.claimNumber}</strong> · {dup.incurredDate} ·{' '}
                            {formatAudCents(dup.totalAmountCents)} · {dup.status}
                            {dup.claimantEmail ? ` (${dup.claimantEmail})` : ''}
                          </li>
                        ))}
                      </ul>
                      {detail.claim.duplicateInvoiceAcknowledged && (
                        <div style={{ marginTop: '6px', fontWeight: 600 }}>
                          Claimant acknowledged this duplicate warning upon submission.
                        </div>
                      )}
                    </div>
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
                </div>

                {/* Officer Review Decision Card */}
                {!isReadOnlyAuditor &&
                  ['submitted', 'under_portfolio_review', 'pending_approval'].includes(
                    detail.claim.status
                  ) && (
                    <div className="expenses-gate-card">
                      <strong style={{ fontSize: '14px' }}>
                        Officer Review &amp; Initial Approval
                      </strong>
                      {detail.actorPermissions?.isSelfClaim ? (
                        <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                          <ShieldAlert size={14} aria-hidden="true" />
                          <strong>Anti-self-approval safeguard active:</strong> another authorised
                          Office Bearer or Portfolio Manager must review your claim.
                        </p>
                      ) : detail.actorPermissions?.alreadyApprovedByActor ? (
                        <div style={{ fontSize: '13px', color: 'var(--muted)' }}>
                          You have already recorded your Office Bearer approval on this claim.
                          Awaiting remaining required Office Bearer approval.
                        </div>
                      ) : (
                        <>
                          <div className="expenses-field">
                            <label htmlFor="drawer-review-note">
                              Review / Endorsement / Approval Note (optional for Endorse/Approve)
                            </label>
                            <input
                              id="drawer-review-note"
                              type="text"
                              maxLength={500}
                              placeholder="Optional governance note recorded in financeAudit"
                              value={reviewNote}
                              onChange={(e) => setReviewNote(e.target.value)}
                            />
                          </div>
                          <div className="expenses-row-actions">
                            {detail.actorPermissions?.canEndorse && (
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                disabled={busyAction}
                                onClick={() =>
                                  executeSingleReview({
                                    claim: detail.claim,
                                    decision: 'portfolio_endorsed',
                                    note: reviewNote
                                  })
                                }
                              >
                                <ThumbsUp size={14} aria-hidden="true" /> Endorse Portfolio
                              </button>
                            )}
                            {detail.actorPermissions?.canApprove && (
                              <button
                                type="button"
                                className="btn"
                                disabled={busyAction}
                                onClick={() =>
                                  executeSingleReview({
                                    claim: detail.claim,
                                    decision: 'approved',
                                    note: reviewNote
                                  })
                                }
                              >
                                <CheckCircle2 size={15} aria-hidden="true" /> Approve Claim
                              </button>
                            )}
                            {detail.actorPermissions?.canReturn && (
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                disabled={busyAction}
                                onClick={() =>
                                  openReasonModal({
                                    mode: 'single',
                                    decision: 'returned',
                                    claim: detail.claim
                                  })
                                }
                              >
                                <Undo2 size={14} aria-hidden="true" /> Return for Correction…
                              </button>
                            )}
                            {detail.actorPermissions?.canReject && (
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                disabled={busyAction}
                                onClick={() =>
                                  openReasonModal({
                                    mode: 'single',
                                    decision: 'rejected',
                                    claim: detail.claim
                                  })
                                }
                              >
                                <XCircle size={14} aria-hidden="true" /> Reject…
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                {/* Two-Step Constitutional Gate & Evidence Recording Card */}
                {detail.policyGate && (
                  <div className="expenses-gate-card">
                    <div className="expenses-activity-head">
                      <strong style={{ fontSize: '14px' }}>
                        <Scale size={15} aria-hidden="true" />
                        Two-Step Constitutional Payability Gate (Policy v
                        {detail.policyGate.policyVersion})
                      </strong>
                      <span
                        className={`expenses-badge is-${detail.policyGate.payabilityGate?.payableReady ? 'active' : 'uat'}`}
                      >
                        {detail.policyGate.payabilityGate?.payableReady
                          ? 'Payable Ready'
                          : 'Gate Pending'}
                      </span>
                    </div>

                    <ul className="expenses-policy-gate-list">
                      <li>
                        <strong>1. Payee Bank Verification:</strong>{' '}
                        {detail.policyGate.payabilityGate?.payeeVerified?.reason}
                      </li>
                      <li>
                        <strong>2. Constitutional Expenditure Auth:</strong>{' '}
                        {detail.policyGate.payabilityGate?.expenditureAuthorisation?.reason}
                      </li>
                      <li>
                        <strong>3. Payment Authority:</strong>{' '}
                        {detail.policyGate.payabilityGate?.paymentAuthorisation?.reason}
                      </li>
                    </ul>

                    {!detail.policyGate.payabilityGate?.payeeVerified?.satisfied &&
                      detail.policyGate.payabilityGate?.payeeVerified?.required &&
                      onOpenPayeeVerification && (
                        <div>
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => {
                              closeDetail();
                              onOpenPayeeVerification();
                            }}
                          >
                            <ShieldCheck size={14} aria-hidden="true" /> Open Payee Bank
                            Verification Queue
                          </button>
                        </div>
                      )}

                    {canGenerateStatements &&
                      ['approved', 'payable', 'partially_paid'].includes(detail.claim.status) && (
                        <div>
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() =>
                              setStatementContext({
                                title: `Bank Transfer Statement PDF — ${detail.claim.claimNumber}`,
                                subtitle:
                                  'Generate a restricted vector Bank Transfer Statement PDF for this claim (or download the full payable queue).',
                                claimIds: [detail.claim.id]
                              })
                            }
                          >
                            <Download size={14} aria-hidden="true" /> Download Bank Transfer
                            Statement PDF…
                          </button>
                        </div>
                      )}

                    {!isReadOnlyAuditor &&
                      [
                        'submitted',
                        'under_portfolio_review',
                        'pending_approval',
                        'approved',
                        'payable'
                      ].includes(detail.claim.status) && (
                        <>
                          {detail.actorPermissions?.coAuthoriseBlockedReason ===
                            'distinct-office-bearer-required' && (
                            <p
                              style={{
                                margin: 0,
                                fontSize: '12px',
                                color: 'var(--muted)',
                                padding: '8px 10px',
                                borderRadius: '8px',
                                background: 'var(--surface)',
                                border: '1px solid var(--line)'
                              }}
                            >
                              <AlertTriangle size={13} aria-hidden="true" />
                              <strong>Dual-control rule:</strong> You recorded the 1st Office Bearer
                              approval. A second, distinct Office Bearer must sign in to record 2nd
                              Office Bearer / Dual-Payment co-authorisation.
                            </p>
                          )}

                          {(detail.actorPermissions?.canCoAuthorise ||
                            detail.actorPermissions?.canRecordEcEvidence) && (
                            <form
                              onSubmit={handleSaveConstitutionalEvidence}
                              style={{
                                display: 'grid',
                                gap: '10px',
                                borderTop: '1px solid var(--line)',
                                paddingTop: '10px'
                              }}
                            >
                              <strong style={{ fontSize: '13px' }}>
                                <FileCheck2 size={14} aria-hidden="true" />
                                Record Constitutional Authorisation &amp; EC Evidence
                              </strong>

                              {detail.actorPermissions?.canCoAuthorise &&
                                detail.policyGate.payabilityGate?.expenditureAuthorisation?.type ===
                                  'two_office_bearers' &&
                                !detail.policyGate.payabilityGate?.expenditureAuthorisation
                                  ?.satisfied && (
                                  <label className="expenses-check-row">
                                    <input
                                      type="checkbox"
                                      checked={coAuthExp}
                                      onChange={(e) => setCoAuthExp(e.target.checked)}
                                    />
                                    <span>
                                      Co-authorise expenditure as 2nd distinct Office Bearer
                                      <small>
                                        Satisfies Two Office Bearers constitutional rule up to{' '}
                                        {formatAudCents(
                                          detail.policyGate.payabilityGate.expenditureAuthorisation
                                            .thresholdCents
                                        )}
                                        .
                                      </small>
                                    </span>
                                  </label>
                                )}

                              {detail.actorPermissions?.canCoAuthorise &&
                                detail.policyGate.payabilityGate?.paymentAuthorisation?.required &&
                                !detail.policyGate.payabilityGate?.paymentAuthorisation
                                  ?.satisfied && (
                                  <label className="expenses-check-row">
                                    <input
                                      type="checkbox"
                                      checked={coAuthPay}
                                      onChange={(e) => setCoAuthPay(e.target.checked)}
                                    />
                                    <span>
                                      Co-authorise Dual-Signatory / Electronic Payment Authority
                                      <small>
                                        Required for payouts above{' '}
                                        {formatAudCents(
                                          detail.policyGate.payabilityGate.paymentAuthorisation
                                            .thresholdCents
                                        )}
                                        .
                                      </small>
                                    </span>
                                  </label>
                                )}

                              {detail.actorPermissions?.canRecordEcEvidence && (
                                <>
                                  <div className="expenses-field">
                                    <label htmlFor="ec-minutes-ref-input">
                                      EC Resolution / Minutes Reference
                                      {detail.policyGate.payabilityGate?.expenditureAuthorisation
                                        ?.type === 'ec_resolution'
                                        ? ' (required for EC band)'
                                        : ' (optional)'}
                                    </label>
                                    <input
                                      id="ec-minutes-ref-input"
                                      type="text"
                                      maxLength={200}
                                      placeholder="e.g. EC Meeting #14 — Resolution 2026-12-04/B"
                                      value={ecMinutesRef}
                                      onChange={(e) => setEcMinutesRef(e.target.value)}
                                    />
                                  </div>
                                  <div className="expenses-field">
                                    <label htmlFor="ec-meeting-date-input">
                                      EC Meeting Date (optional)
                                    </label>
                                    <input
                                      id="ec-meeting-date-input"
                                      type="date"
                                      value={ecMeetingDate}
                                      onChange={(e) => setEcMeetingDate(e.target.value)}
                                    />
                                  </div>
                                  {getIdToken && (
                                    <div className="expenses-field">
                                      <label htmlFor="constitutional-evidence-file">
                                        Attach Signed EC Minutes / Co-Authorisation Extract
                                        (PDF/Image, optional — stored in Private R2)
                                      </label>
                                      <input
                                        id="constitutional-evidence-file"
                                        type="file"
                                        accept="application/pdf,image/*,.pdf,.heic,.heif"
                                        onChange={(e) =>
                                          setEvidenceFile(e.target.files?.[0] || null)
                                        }
                                      />
                                      {evidenceFile && (
                                        <span className="expenses-field-hint">
                                          Selected: {evidenceFile.name} (
                                          {formatFileBytes(evidenceFile.size)})
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </>
                              )}

                              <div className="expenses-field">
                                <label htmlFor="constitutional-note-input">
                                  Governance Audit Note (optional)
                                </label>
                                <input
                                  id="constitutional-note-input"
                                  type="text"
                                  maxLength={300}
                                  placeholder="Optional context recorded in immutable financeAudit"
                                  value={constitutionalNote}
                                  onChange={(e) => setConstitutionalNote(e.target.value)}
                                />
                              </div>

                              <div>
                                <button type="submit" className="btn" disabled={savingEvidence}>
                                  <Upload size={15} aria-hidden="true" />{' '}
                                  {savingEvidence
                                    ? 'Recording Evidence…'
                                    : 'Save Constitutional Evidence'}
                                </button>
                              </div>
                            </form>
                          )}
                        </>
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
                      <Paperclip size={15} aria-hidden="true" /> Receipts, Certificates &amp;
                      Constitutional Evidence
                    </h3>
                    {(detail.attachments || []).length > 0 && (
                      <span className="expenses-badge is-inactive">
                        <Lock size={11} aria-hidden="true" /> 7-yr statutory retention
                      </span>
                    )}
                  </div>
                  {(detail.attachments || []).length === 0 ? (
                    <p style={{ color: 'var(--muted)', fontSize: '13px', margin: 0 }}>
                      No attachments recorded on this claim.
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
                                  <span
                                    className={`expenses-badge ${att.kind === 'constitutional_evidence' ? 'is-active' : ''}`}
                                  >
                                    {kindLabel}
                                  </span>
                                  <span className="expenses-badge is-inactive">
                                    {formatFileBytes(att.sizeBytes)}
                                  </span>
                                  {isSuperseded && (
                                    <span className="expenses-badge is-inactive">
                                      Superseded (Retained)
                                    </span>
                                  )}
                                  {att.hasPreview && (
                                    <span className="expenses-badge is-uat">HEIC WebP Preview</span>
                                  )}
                                </div>
                              </div>
                              <div className="expenses-row-actions">
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() => setViewerAttachment(att)}
                                >
                                  <Eye size={14} aria-hidden="true" /> Preview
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
                                  <Download size={14} aria-hidden="true" /> Download
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {(detail.approvalActions || []).length > 0 && (
                  <div>
                    <h3 style={{ margin: '0 0 8px', fontSize: '1rem' }}>
                      <ShieldCheck size={15} aria-hidden="true" /> Officer Review &amp;
                      Constitutional Provenance
                    </h3>
                    <div className="expenses-activity-list">
                      {detail.approvalActions.map((act) => (
                        <div key={act.id} className="expenses-activity-card">
                          <div className="expenses-activity-head">
                            <div className="expenses-pill-row" style={{ margin: 0 }}>
                              <span className="expenses-badge is-active">
                                {APPROVAL_DECISION_LABELS[act.decision] || act.decision}
                              </span>
                              <span className="expenses-badge is-inactive">
                                {act.actorRole} · Policy v{act.policyVersion}
                              </span>
                            </div>
                            <span className="expenses-activity-time">
                              {formatSydneyDateTime(act.createdAt)}
                            </span>
                          </div>
                          <div className="expenses-activity-meta">
                            By <strong>{act.actorEmail}</strong>
                            {act.constitutionalRef ? ` · Ref: ${act.constitutionalRef}` : ''}
                            {act.note ? ` · ${act.note}` : ''}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: '1rem' }}>
                    <Mail size={15} aria-hidden="true" /> Email Notification Delivery
                  </h3>
                  {(detail.notifications || []).length === 0 ? (
                    <p style={{ color: 'var(--muted)', fontSize: '13px', margin: 0 }}>
                      No email notifications recorded for this claim yet.
                    </p>
                  ) : (
                    <div className="expenses-activity-list">
                      {(detail.notifications || []).map((notif) => {
                        const meta = NOTIFICATION_DELIVERY_META[notif.deliveryStatus] || {
                          label: notif.deliveryLabel || 'Queued',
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
                              </div>
                              <span className="expenses-activity-time">
                                {formatSydneyDateTime(
                                  notif.sentAt || notif.completedAt || notif.createdAt
                                )}
                              </span>
                            </div>
                            <div className="expenses-activity-meta">
                              To <strong>{notif.recipientEmail}</strong>
                              {notif.redirectedTo ? ` (UAT -> ${notif.redirectedTo})` : ''}
                            </div>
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
              </>
            )}
          </aside>
        </div>
      )}

      {statementContext && (
        <ExpensesTransferStatementModal
          api={api}
          getIdToken={getIdToken}
          principal={principal}
          context={statementContext}
          onClose={() => setStatementContext(null)}
          onPreviewPdf={(pdfItem) => setViewerEphemeralPdf(pdfItem)}
          onOpenPayments={onOpenPayments}
          onOpenPayeeVerification={onOpenPayeeVerification}
        />
      )}

      {viewerAttachment && (
        <ExpensesEvidenceViewer
          item={{ type: 'stored', attachment: viewerAttachment }}
          getIdToken={getIdToken}
          onClose={() => setViewerAttachment(null)}
        />
      )}

      {viewerEphemeralPdf && (
        <ExpensesEvidenceViewer
          item={viewerEphemeralPdf}
          getIdToken={getIdToken}
          onClose={() => setViewerEphemeralPdf(null)}
        />
      )}
    </div>
  );
}
