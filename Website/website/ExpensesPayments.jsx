import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  PlusCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react';
import {
  CLAIM_STATUS_META,
  PAYMENT_STATUS_META,
  PAYMENT_SUBVIEWS,
  SETTLEMENT_MODE_META,
  canGenerateUnmaskedTransferStatement,
  canInitiatePayments,
  centsToDollarInput,
  formatActivityActionLabel,
  formatAudCents,
  formatSydneyDateTime,
  parseAudDollarsToCents,
  todaySydneyIsoDate
} from './expenses-model.mjs';
import { requestTransferStatementPdf, triggerBlobDownload } from './expenses-documents-client.mjs';
import ExpensesEvidenceViewer from './ExpensesEvidenceViewer.jsx';

export default function ExpensesPayments({
  api,
  getIdToken,
  principal,
  portfolios = [],
  onOpenPayeeVerification = null,
  onOpenApprovals = null,
  onPaymentsChanged = null
}) {
  const canPay = canInitiatePayments(principal);
  const canGenerate = canGenerateUnmaskedTransferStatement(principal);
  const canAudit = Boolean(principal?.capabilities?.includes('audit.read'));
  const isReadOnlyAuditor = !canPay && !canGenerate;
  const isReadOnlyOfficeBearer = !canPay && canGenerate;

  const [subView, setSubView] = useState('ready_to_pay');
  const [portfolioFilter, setPortfolioFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('');

  const [workspace, setWorkspace] = useState(null);
  const [auditItems, setAuditItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyMode, setBusyMode] = useState('');
  const [statementNote, setStatementNote] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [viewerItem, setViewerItem] = useState(null);

  // Record Manual Payment drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerKind, setDrawerKind] = useState('eft_payout'); // 'eft_payout' | 'acquittal'
  const [paymentMode, setPaymentMode] = useState('paid'); // 'paid' | 'initiated'
  const [paymentDate, setPaymentDate] = useState(() => todaySydneyIsoDate());
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [allocRows, setAllocRows] = useState([]);
  const [autoMatchTotal, setAutoMatchTotal] = useState(true);
  const [customTotalInput, setCustomTotalInput] = useState('0.00');
  const [addClaimCandidateId, setAddClaimCandidateId] = useState('');
  const [drawerError, setDrawerError] = useState('');
  const [drawerSubmitting, setDrawerSubmitting] = useState(false);

  // Reverse Payment modal state
  const [reversingPayment, setReversingPayment] = useState(null);
  const [reversalReason, setReversalReason] = useState('');
  const [reversalError, setReversalError] = useState('');
  const [reversalBusy, setReversalBusy] = useState(false);
  const [markingPaidId, setMarkingPaidId] = useState('');

  // Cursor-based Payment History pagination state (#291)
  const [loadedPayments, setLoadedPayments] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMorePayments, setHasMorePayments] = useState(false);
  const [totalPaymentCount, setTotalPaymentCount] = useState(0);
  const [loadingMorePayments, setLoadingMorePayments] = useState(false);
  const loadGenerationRef = useRef(0);

  const loadWorkspace = useCallback(async () => {
    const gen = ++loadGenerationRef.current;
    setLoading(true);
    setLoadingMorePayments(false);
    setError('');
    try {
      const params = new URLSearchParams();
      if (portfolioFilter) params.set('portfolioId', portfolioFilter);
      if (modeFilter) params.set('settlementMode', modeFilter);
      if (paymentStatusFilter) params.set('paymentStatus', paymentStatusFilter);
      params.set('limit', '50');
      const qs = params.toString();

      const requests = [api(`payments${qs ? '?' + qs : ''}`)];
      if (canAudit) {
        requests.push(
          api('audit?entityType=payments&limit=15').catch(() => ({ items: [] })),
          api('audit?entityType=transferStatements&limit=10').catch(() => ({ items: [] }))
        );
      }
      const [wsRes, payAuditRes, stmtAuditRes] = await Promise.all(requests);
      if (gen !== loadGenerationRef.current) return;
      setWorkspace(wsRes || null);
      const firstPage = Array.isArray(wsRes?.payments) ? wsRes.payments : [];
      const paging = wsRes?.pagination || {};
      setLoadedPayments(firstPage);
      setNextCursor(paging.nextCursor || null);
      setHasMorePayments(Boolean(paging.hasMore));
      setTotalPaymentCount(Number(paging.totalCount ?? firstPage.length));

      if (canAudit) {
        const merged = [...(payAuditRes?.items || []), ...(stmtAuditRes?.items || [])];
        merged.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
        setAuditItems(merged.slice(0, 20));
      }

      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set([
          ...(wsRes?.payableItems || []).map((x) => x.claim.id),
          ...(wsRes?.acquittalItems || []).map((x) => x.claim.id),
          ...(wsRes?.gatedExcludedItems || wsRes?.excludedItems || []).map((x) => x.claim.id)
        ]);
        return new Set([...prev].filter((id) => valid.has(id)));
      });
    } catch (err) {
      if (gen !== loadGenerationRef.current) return;
      setError(err?.message || 'Could not load Payments & Bank Transfer Statements workspace.');
    } finally {
      if (gen === loadGenerationRef.current) {
        setLoading(false);
      }
    }
  }, [api, portfolioFilter, modeFilter, paymentStatusFilter, canAudit]);

  const handleLoadMorePayments = useCallback(async () => {
    if (!nextCursor || loadingMorePayments) return;
    const gen = loadGenerationRef.current;
    setLoadingMorePayments(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (portfolioFilter) params.set('portfolioId', portfolioFilter);
      if (modeFilter) params.set('settlementMode', modeFilter);
      if (paymentStatusFilter) params.set('paymentStatus', paymentStatusFilter);
      params.set('limit', '50');
      params.set('cursor', nextCursor);
      params.set('historyOnly', 'true');
      const res = await api(`payments?${params.toString()}`);
      if (gen !== loadGenerationRef.current) return;
      const nextPage = Array.isArray(res?.payments) ? res.payments : [];
      const paging = res?.pagination || {};
      setLoadedPayments((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const merged = [...prev];
        for (const item of nextPage) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      setNextCursor(paging.nextCursor || null);
      setHasMorePayments(Boolean(paging.hasMore));
      if (paging.totalCount !== null && paging.totalCount !== undefined) {
        setTotalPaymentCount(Number(paging.totalCount));
      }
    } catch (err) {
      if (gen !== loadGenerationRef.current) return;
      setError(err?.message || 'Could not load additional payment history records.');
    } finally {
      if (gen === loadGenerationRef.current) {
        setLoadingMorePayments(false);
      }
    }
  }, [api, portfolioFilter, modeFilter, paymentStatusFilter, nextCursor, loadingMorePayments]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key !== 'Escape') return;
      if (reversingPayment && !reversalBusy) {
        setReversingPayment(null);
        setReversalError('');
      } else if (drawerOpen && !drawerSubmitting) {
        setDrawerOpen(false);
        setDrawerError('');
      }
    }
    if (typeof window !== 'undefined' && (drawerOpen || reversingPayment)) {
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    return undefined;
  }, [drawerOpen, drawerSubmitting, reversingPayment, reversalBusy]);

  const payableItems = useMemo(() => workspace?.payableItems || [], [workspace]);
  const payeeGroups = useMemo(() => workspace?.payeeGroups || [], [workspace]);
  const acquittalItems = useMemo(() => workspace?.acquittalItems || [], [workspace]);
  const excludedItems = useMemo(
    () => workspace?.gatedExcludedItems || workspace?.excludedItems || [],
    [workspace]
  );
  const payments = loadedPayments;

  const kpis = useMemo(() => {
    if (workspace?.kpis) return workspace.kpis;
    const totals = workspace?.totals || {};
    return {
      readyEftCents: Number(totals.totalPayableCents || 0),
      readyEftClaimCount: Number(totals.payableClaimCount || 0),
      readyEftPayeeCount: Number(totals.payablePayeeCount || 0),
      readyAcquittalCents: 0,
      readyAcquittalClaimCount: 0,
      gatedClaimCount: Number(totals.excludedClaimCount || 0),
      gatedCents: Number(totals.totalExcludedCents || 0),
      initiatedPaymentCount: 0,
      initiatedCents: 0,
      allocatedPaymentCount: 0,
      disbursedCents: 0,
      reversedPaymentCount: 0
    };
  }, [workspace]);

  const statementEvaluatedCount = Number(
    workspace?.statementPreview?.totals?.evaluatedClaimCount ??
      workspace?.totals?.evaluatedClaimCount ??
      payableItems.length + acquittalItems.length + excludedItems.length
  );

  const selectedPayableItems = useMemo(
    () => payableItems.filter((item) => selectedIds.has(item.claim.id)),
    [payableItems, selectedIds]
  );
  const selectedAcquittalItems = useMemo(
    () => acquittalItems.filter((item) => selectedIds.has(item.claim.id)),
    [acquittalItems, selectedIds]
  );

  const selectedPayableCents = useMemo(() => {
    if (selectedIds.size === 0) return kpis.readyEftCents;
    return selectedPayableItems.reduce(
      (acc, item) => acc + Number(item.outstandingAmountCents || 0),
      0
    );
  }, [selectedIds, selectedPayableItems, kpis.readyEftCents]);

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
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const x of payableItems) next.delete(x.claim.id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const x of payableItems) {
          if (next.size < 100) next.add(x.claim.id);
        }
        return next;
      });
    }
  }

  function buildAllocRowFromCandidate(item) {
    const remaining = Number(item.outstandingAmountCents || 0);
    return {
      claimId: item.claim.id,
      claimNumber: item.claim.claimNumber,
      description: item.claim.description,
      settlementMode: item.claim.settlementMode,
      portfolioName: item.portfolioName || item.claim.portfolioId,
      payeeDisplayLabel:
        item.payeeDisplayLabel ||
        item.claim.supplierName ||
        item.claim.claimantDisplayName ||
        item.claim.claimantEmail,
      maskedBsb: item.maskedBsb || '',
      maskedAccountNumber: item.maskedAccountNumber || '',
      totalAmountCents: Number(item.claim.totalAmountCents || 0),
      paidAmountCents: Number(item.claim.paidAmountCents || 0),
      outstandingAmountCents: remaining,
      expectedVersion: Number(item.claim.version || 1),
      amountInput: centsToDollarInput(remaining)
    };
  }

  function openPaymentDrawer({
    kind = 'eft_payout',
    candidates = [],
    suggestedReference = '',
    defaultMode = 'paid'
  }) {
    if (!canPay) return;
    const pool = kind === 'acquittal' ? acquittalItems : payableItems;
    const seedList = candidates.length > 0 ? candidates : pool.slice(0, 1);
    if (seedList.length === 0) return;

    const rows = seedList.map((item) => buildAllocRowFromCandidate(item));
    const sumCents = rows.reduce((sum, r) => sum + r.outstandingAmountCents, 0);

    let fallbackRef = suggestedReference;
    if (!fallbackRef && rows.length === 1) {
      const compact = String(rows[0].claimNumber || '').replace(
        /^EXP-FY(\d{4})-(\d{2})-/,
        'EXP$1-$2-'
      );
      fallbackRef = (kind === 'acquittal' ? `ACQ ${compact}` : `MWA ${compact}`).slice(0, 18);
    } else if (!fallbackRef && rows.length > 1) {
      fallbackRef = kind === 'acquittal' ? 'MWA ACQ BATCH' : 'MWA EFT BATCH';
    }

    setDrawerKind(kind);
    setPaymentMode(defaultMode);
    setPaymentDate(todaySydneyIsoDate());
    setPaymentReference(fallbackRef);
    setPaymentNote('');
    setAllocRows(rows);
    setAutoMatchTotal(true);
    setCustomTotalInput(centsToDollarInput(sumCents));
    setAddClaimCandidateId('');
    setDrawerError('');
    setDrawerOpen(true);
  }

  function openPayeeGroupDrawer(group) {
    const groupClaimIdSet = new Set(group.claimNumbers || []);
    const matched = payableItems.filter(
      (item) => item.payeeId === group.payeeId || groupClaimIdSet.has(item.claim.claimNumber)
    );
    openPaymentDrawer({
      kind: 'eft_payout',
      candidates: matched,
      suggestedReference: group.suggestedBankReference || '',
      defaultMode: 'paid'
    });
  }

  const drawerCandidatePool = drawerKind === 'acquittal' ? acquittalItems : payableItems;
  const availableToAdd = useMemo(() => {
    const existing = new Set(allocRows.map((r) => r.claimId));
    return drawerCandidatePool.filter((item) => !existing.has(item.claim.id));
  }, [drawerCandidatePool, allocRows]);

  const parsedAllocations = useMemo(
    () =>
      allocRows.map((row) => {
        const cents = parseAudDollarsToCents(row.amountInput);
        let rowError = '';
        if (cents === null || cents <= 0) {
          rowError = 'Enter a positive AUD amount.';
        } else if (cents > row.outstandingAmountCents) {
          rowError = `Exceeds remaining payable balance (${formatAudCents(row.outstandingAmountCents)}).`;
        }
        return {
          ...row,
          parsedCents: cents,
          rowError
        };
      }),
    [allocRows]
  );

  const allocatedSumCents = useMemo(
    () =>
      parsedAllocations.reduce(
        (sum, r) =>
          sum + (Number.isSafeInteger(r.parsedCents) && r.parsedCents > 0 ? r.parsedCents : 0),
        0
      ),
    [parsedAllocations]
  );

  const resolvedTotalPaymentCents = useMemo(() => {
    if (autoMatchTotal) return allocatedSumCents;
    return parseAudDollarsToCents(customTotalInput);
  }, [autoMatchTotal, allocatedSumCents, customTotalInput]);

  const unallocatedRemainderCents = useMemo(() => {
    if (!Number.isSafeInteger(resolvedTotalPaymentCents)) return 0;
    return resolvedTotalPaymentCents - allocatedSumCents;
  }, [resolvedTotalPaymentCents, allocatedSumCents]);

  function handleAllocAmountChange(claimId, value) {
    setAllocRows((prev) =>
      prev.map((r) => (r.claimId === claimId ? { ...r, amountInput: value } : r))
    );
  }

  function handleSetFullBalance(claimId) {
    setAllocRows((prev) =>
      prev.map((r) =>
        r.claimId === claimId
          ? { ...r, amountInput: centsToDollarInput(r.outstandingAmountCents) }
          : r
      )
    );
  }

  function handleRemoveAllocRow(claimId) {
    setAllocRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.claimId !== claimId)));
  }

  function handleAddCandidateClaim() {
    if (!addClaimCandidateId) return;
    const found = availableToAdd.find((x) => x.claim.id === addClaimCandidateId);
    if (!found) return;
    setAllocRows((prev) => [...prev, buildAllocRowFromCandidate(found)]);
    setAddClaimCandidateId('');
  }

  async function handleSubmitPayment(e) {
    e.preventDefault();
    if (!canPay || drawerSubmitting) return;

    const cleanRef = paymentReference.trim();
    if (!cleanRef) {
      setDrawerError('Enter a bank transfer or voucher reference.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
      setDrawerError('Select a valid payment date (YYYY-MM-DD).');
      return;
    }
    if (parsedAllocations.length === 0) {
      setDrawerError('Add at least one payable claim to allocate.');
      return;
    }
    const invalidRow = parsedAllocations.find((r) => Boolean(r.rowError));
    if (invalidRow) {
      setDrawerError(`${invalidRow.claimNumber}: ${invalidRow.rowError}`);
      return;
    }
    if (!Number.isSafeInteger(resolvedTotalPaymentCents) || resolvedTotalPaymentCents <= 0) {
      setDrawerError('Total Payment Amount must be a valid positive AUD amount.');
      return;
    }
    if (allocatedSumCents > resolvedTotalPaymentCents) {
      setDrawerError(
        `Allocated claims (${formatAudCents(allocatedSumCents)}) cannot exceed Total Payment Amount (${formatAudCents(resolvedTotalPaymentCents)}).`
      );
      return;
    }

    setDrawerSubmitting(true);
    setDrawerError('');
    setError('');
    setNotice('');
    try {
      const res = await api('payments', {
        method: 'POST',
        body: JSON.stringify({
          mode: paymentMode,
          paymentDate,
          paymentReference: cleanRef,
          totalAmountCents: resolvedTotalPaymentCents,
          allocations: parsedAllocations.map((r) => ({
            claimId: r.claimId,
            amountCents: r.parsedCents,
            expectedVersion: r.expectedVersion
          })),
          note: paymentNote.trim(),
          idempotencyKey:
            `pay:${paymentMode}:${Date.now()}:${parsedAllocations.map((r) => r.claimId).join(',')}`.slice(
              0,
              120
            )
        })
      });

      const payNum = res.payment?.paymentNumber || res.payment?.id || 'Payment';
      const statusSummary = (res.claims || [])
        .map((c) => `${c.claimNumber} → ${CLAIM_STATUS_META[c.status]?.label || c.status}`)
        .join(', ');
      setNotice(
        `Recorded ${payNum} (${formatAudCents(res.payment?.totalAmountCents ?? resolvedTotalPaymentCents)}, Ref: ${cleanRef}). ${statusSummary}`
      );
      setDrawerOpen(false);
      setSelectedIds(new Set());
      onPaymentsChanged?.();
      await loadWorkspace();
    } catch (err) {
      setDrawerError(err?.message || 'Could not record manual payment.');
    } finally {
      setDrawerSubmitting(false);
    }
  }

  async function handleMarkPaymentPaid(payment) {
    if (!canPay || markingPaidId) return;
    setMarkingPaidId(payment.id);
    setError('');
    setNotice('');
    try {
      const res = await api(`payments/${payment.id}/mark-paid`, {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: Number(payment.version || 1),
          idempotencyKey: `markpaid:${payment.id}:v${payment.version || 1}:${Date.now()}`
        })
      });
      setNotice(
        `Marked ${res.payment?.paymentNumber || payment.paymentNumber} as Paid / Disbursed (${(res.claims || []).length} ${(res.claims || []).length === 1 ? 'claim' : 'claims'} updated).`
      );
      onPaymentsChanged?.();
      await loadWorkspace();
    } catch (err) {
      setError(err?.message || 'Could not mark payment as paid.');
    } finally {
      setMarkingPaidId('');
    }
  }

  async function handleConfirmReverse(e) {
    e.preventDefault();
    if (!canPay || !reversingPayment || reversalBusy) return;
    const cleanReason = reversalReason.trim();
    if (!cleanReason) {
      setReversalError('A reversal reason is mandatory for the financeAudit trail.');
      return;
    }

    setReversalBusy(true);
    setReversalError('');
    setError('');
    setNotice('');
    try {
      const res = await api(`payments/${reversingPayment.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({
          reversalReason: cleanReason,
          expectedVersion: Number(reversingPayment.version || 1),
          idempotencyKey: `revpay:${reversingPayment.id}:v${reversingPayment.version || 1}:${Date.now()}`
        })
      });
      const revertedSummary = (res.claims || [])
        .map((c) => `${c.claimNumber} → ${CLAIM_STATUS_META[c.status]?.label || c.status}`)
        .join(', ');
      setNotice(
        `Reversed ${res.payment?.paymentNumber || reversingPayment.paymentNumber} non-destructively. ${revertedSummary}`
      );
      setReversingPayment(null);
      setReversalReason('');
      onPaymentsChanged?.();
      await loadWorkspace();
    } catch (err) {
      setReversalError(err?.message || 'Could not reverse payment.');
    } finally {
      setReversalBusy(false);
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

  const canGenerateNow = canGenerate && statementEvaluatedCount > 0;

  const filteredPayments = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return payments.filter((p) => {
      if (paymentStatusFilter && p.status !== paymentStatusFilter) return false;
      if (q) {
        const hay = [
          p.paymentNumber,
          p.paymentReference,
          p.payeeDisplayLabel,
          p.initiatedByEmail,
          p.note,
          ...(p.claimNumbers || [])
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [payments, paymentStatusFilter, historySearch]);

  return (
    <>
      <div className="expenses-panel" role="tabpanel">
        <div className="expenses-panel-head">
          <div>
            <h2>Payments &amp; Restricted Bank Transfer Statements</h2>
            <p>
              Generate server-side vector Bank Transfer Statement PDFs, record manual EFT or
              petty-cash payouts across single or multiple payable claims, and reverse erroneous
              entries non-destructively with full <code>financeAudit</code> traceability.
            </p>
          </div>
          <div className="expenses-row-actions">
            {canPay ? (
              <span className="expenses-badge is-active">
                <CreditCard size={12} aria-hidden="true" /> Treasurer Payment &amp; Statement Access
              </span>
            ) : canGenerate ? (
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
            {canPay && (payableItems.length > 0 || acquittalItems.length > 0) && (
              <button
                type="button"
                className="btn"
                disabled={loading || Boolean(busyMode)}
                onClick={() => {
                  if (selectedPayableItems.length > 0) {
                    openPaymentDrawer({
                      kind: 'eft_payout',
                      candidates: selectedPayableItems
                    });
                  } else if (selectedAcquittalItems.length > 0) {
                    openPaymentDrawer({
                      kind: 'acquittal',
                      candidates: selectedAcquittalItems
                    });
                  } else if (payableItems.length > 0) {
                    openPaymentDrawer({
                      kind: 'eft_payout',
                      candidates: [payableItems[0]]
                    });
                  } else {
                    openPaymentDrawer({
                      kind: 'acquittal',
                      candidates: [acquittalItems[0]]
                    });
                  }
                }}
              >
                <PlusCircle size={15} aria-hidden="true" /> Record Manual Payment
              </button>
            )}
          </div>
        </div>

        {isReadOnlyAuditor && (
          <div className="expenses-policy-callout" role="status">
            <Eye size={16} aria-hidden="true" />
            <div>
              <strong>Read-only masked oversight.</strong> Unmasked Bank Transfer Statement PDFs are
              restricted strictly to <strong>Treasurer</strong>, <strong>President</strong>, and{' '}
              <strong>Secretary</strong> (<code>transfer_statements.generate_unmasked</code>), and
              manual payment mutations are restricted to <strong>Treasurer</strong> (
              <code>payments.initiate</code>). You can inspect the masked payable schedule, payment
              register, and immutable <code>financeAudit</code> log below.
            </div>
          </div>
        )}

        {isReadOnlyOfficeBearer && (
          <div className="expenses-policy-callout" role="status">
            <Lock size={16} aria-hidden="true" />
            <div>
              <strong>Office-Bearer Statement &amp; Oversight Access.</strong> You can generate
              restricted Bank Transfer Statement PDFs and inspect all recorded payouts and
              allocations below. Manual payment initiation and reversals are restricted to{' '}
              <strong>Treasurer</strong> (<code>payments.initiate</code>).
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
              <CheckCircle2 size={15} aria-hidden="true" />
              {notice}
            </span>
          </div>
        )}

        <div className="expenses-stats" aria-label="Payments workspace KPIs">
          <div className="expenses-stat">
            <span>Ready to Pay (EFT)</span>
            <strong>{formatAudCents(kpis.readyEftCents)}</strong>
            <span style={{ marginTop: '4px', marginBottom: 0 }}>
              {kpis.readyEftClaimCount} {kpis.readyEftClaimCount === 1 ? 'claim' : 'claims'} ·{' '}
              {kpis.readyEftPayeeCount} verified{' '}
              {kpis.readyEftPayeeCount === 1 ? 'payee' : 'payees'}
            </span>
          </div>
          {kpis.readyAcquittalClaimCount > 0 && (
            <div className="expenses-stat">
              <span>Acquittals Ready</span>
              <strong>{formatAudCents(kpis.readyAcquittalCents)}</strong>
              <span style={{ marginTop: '4px', marginBottom: 0 }}>
                {kpis.readyAcquittalClaimCount} card / petty-cash{' '}
                {kpis.readyAcquittalClaimCount === 1 ? 'acquittal' : 'acquittals'}
              </span>
            </div>
          )}
          <div className="expenses-stat">
            <span>Payment Initiated</span>
            <strong>{formatAudCents(kpis.initiatedCents)}</strong>
            <span style={{ marginTop: '4px', marginBottom: 0 }}>
              {kpis.initiatedPaymentCount} {kpis.initiatedPaymentCount === 1 ? 'entry' : 'entries'}{' '}
              awaiting confirmation
            </span>
          </div>
          <div className="expenses-stat">
            <span>Paid / Disbursed</span>
            <strong>{formatAudCents(kpis.disbursedCents)}</strong>
            <span style={{ marginTop: '4px', marginBottom: 0 }}>
              {kpis.allocatedPaymentCount} settled{' '}
              {kpis.allocatedPaymentCount === 1 ? 'payment' : 'payments'}
            </span>
          </div>
          <div className="expenses-stat">
            <span>Excluded / Gated Claims</span>
            <strong>{kpis.gatedClaimCount}</strong>
            <span style={{ marginTop: '4px', marginBottom: 0 }}>
              {formatAudCents(kpis.gatedCents)} blocked by gate
            </span>
          </div>
        </div>

        <div className="expenses-subtabs" role="group" aria-label="Payments workspace views">
          {PAYMENT_SUBVIEWS.map((view) => (
            <button
              key={view.id}
              type="button"
              aria-pressed={subView === view.id}
              onClick={() => setSubView(view.id)}
            >
              {view.id === 'ready_to_pay' ? (
                <CheckSquare size={15} aria-hidden="true" />
              ) : (
                <History size={15} aria-hidden="true" />
              )}
              <span>{view.label}</span>
              <span className="expenses-badge">
                {view.id === 'ready_to_pay'
                  ? kpis.readyEftClaimCount + kpis.readyAcquittalClaimCount
                  : Math.max(totalPaymentCount, payments.length)}
              </span>
            </button>
          ))}
        </div>

        {subView === 'ready_to_pay' ? (
          <>
            <div className="expenses-toolbar">
              {portfolios.length > 0 && (
                <select
                  aria-label="Filter payable queue by portfolio"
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
                aria-label="Filter payable queue by settlement mode"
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
                Loading Ready-to-Pay EFT schedule &amp; Constitutional Gate exclusions…
              </div>
            ) : (
              <>
                {(canPay || canGenerate) && selectedIds.size > 0 && (
                  <div
                    className="expenses-bulk-bar"
                    role="region"
                    aria-label="Selected payable claims"
                  >
                    <div>
                      <strong>
                        <CheckSquare size={15} aria-hidden="true" />
                        {selectedIds.size} {selectedIds.size === 1 ? 'claim' : 'claims'} selected
                      </strong>{' '}
                      <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                        ({formatAudCents(selectedPayableCents)} payable EFT subtotal)
                      </span>
                    </div>
                    <div className="expenses-row-actions">
                      {canPay &&
                        selectedPayableItems.length > 0 &&
                        selectedAcquittalItems.length === 0 && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              openPaymentDrawer({
                                kind: 'eft_payout',
                                candidates: selectedPayableItems
                              })
                            }
                          >
                            <CreditCard size={15} aria-hidden="true" /> Record EFT for Selected (
                            {selectedPayableItems.length})
                          </button>
                        )}
                      {canPay &&
                        selectedAcquittalItems.length > 0 &&
                        selectedPayableItems.length === 0 && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              openPaymentDrawer({
                                kind: 'acquittal',
                                candidates: selectedAcquittalItems
                              })
                            }
                          >
                            <CreditCard size={15} aria-hidden="true" /> Record Acquittal for
                            Selected ({selectedAcquittalItems.length})
                          </button>
                        )}
                      {canPay &&
                        selectedPayableItems.length > 0 &&
                        selectedAcquittalItems.length > 0 && (
                          <span className="expenses-badge is-uat">
                            Select EFT claims and Acquittal claims separately to record payment
                          </span>
                        )}
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        onClick={() => setSelectedIds(new Set())}
                      >
                        Clear Selection
                      </button>
                    </div>
                  </div>
                )}

                <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>
                  1. Consolidated EFT Schedule by Verified Payee (Masked UI · Unmasked in Server
                  PDF)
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
                          {canPay && <th>Action</th>}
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
                            <td className="expenses-person-email">
                              {g.verifiedByEmail || 'Verified'}
                            </td>
                            <td
                              style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
                            >
                              <strong>{formatAudCents(g.totalPayableCents)}</strong>
                            </td>
                            {canPay && (
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() => openPayeeGroupDrawer(g)}
                                >
                                  <CreditCard size={14} aria-hidden="true" /> Record Payee EFT
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {payableItems.length > 0 && (
                  <>
                    <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>
                      2. Itemised Payable &amp; Partially-Paid EFT Claims ({payableItems.length})
                    </h3>
                    <div className="expenses-table-wrap" style={{ marginBottom: '20px' }}>
                      <table className="expenses-table">
                        <thead>
                          <tr>
                            {(canPay || canGenerate) && (
                              <th style={{ width: '36px' }}>
                                <input
                                  type="checkbox"
                                  aria-label="Select all payable EFT claims"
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
                            <th>Remaining Payable (AUD)</th>
                            {canPay && <th>Action</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {payableItems.map((item) => {
                            const isPartial = Number(item.claim.paidAmountCents || 0) > 0;
                            return (
                              <tr key={item.claim.id}>
                                {(canPay || canGenerate) && (
                                  <td>
                                    <input
                                      type="checkbox"
                                      aria-label={`Select ${item.claim.claimNumber}`}
                                      checked={selectedIds.has(item.claim.id)}
                                      onChange={() => toggleClaimSelection(item.claim.id)}
                                    />
                                  </td>
                                )}
                                <td style={{ whiteSpace: 'nowrap' }}>
                                  <strong>{item.claim.claimNumber}</strong>
                                  <div className="expenses-person-email">
                                    {item.claim.incurredDate}
                                  </div>
                                  {isPartial && (
                                    <div style={{ marginTop: '4px' }}>
                                      <span className="expenses-badge is-uat">Partially Paid</span>
                                    </div>
                                  )}
                                </td>
                                <td>
                                  <span className="expenses-person-name">
                                    {item.claim.description}
                                  </span>
                                  <div className="expenses-pill-row" style={{ marginTop: '4px' }}>
                                    <span className="expenses-badge">{item.portfolioName}</span>
                                    <span className="expenses-badge">
                                      {SETTLEMENT_MODE_META[item.claim.settlementMode]?.short ||
                                        item.claim.settlementMode}
                                    </span>
                                    <span className="expenses-badge is-active">
                                      {item.maskedBsb}
                                    </span>
                                  </div>
                                </td>
                                <td style={{ fontSize: '13px', color: 'var(--muted)' }}>
                                  {item.provenanceSummary}
                                </td>
                                <td
                                  style={{
                                    whiteSpace: 'nowrap',
                                    fontVariantNumeric: 'tabular-nums'
                                  }}
                                >
                                  <strong>{formatAudCents(item.outstandingAmountCents)}</strong>
                                  {isPartial && (
                                    <div className="expenses-person-email">
                                      Paid {formatAudCents(item.claim.paidAmountCents)} of{' '}
                                      {formatAudCents(item.claim.totalAmountCents)}
                                    </div>
                                  )}
                                </td>
                                {canPay && (
                                  <td style={{ whiteSpace: 'nowrap' }}>
                                    <button
                                      type="button"
                                      className="expenses-btn-sm"
                                      onClick={() =>
                                        openPaymentDrawer({
                                          kind: 'eft_payout',
                                          candidates: [item]
                                        })
                                      }
                                    >
                                      <CreditCard size={14} aria-hidden="true" /> Record EFT
                                    </button>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {acquittalItems.length > 0 && (
                  <>
                    <h3 style={{ margin: '0 0 8px', fontSize: '1.05rem' }}>
                      {payableItems.length > 0 ? '3.' : '2.'} Gate-Cleared Acquittals Ready to
                      Record ({acquittalItems.length})
                    </h3>
                    <p style={{ margin: '0 0 10px', fontSize: '13px', color: 'var(--muted)' }}>
                      Already paid via MWA card or petty cash and constitutionally authorised — no
                      EFT bank transfer is sent. Record the card or petty-cash voucher reference to
                      close these claims as <strong>Paid</strong> for M4 bank statement matching.
                    </p>
                    <div className="expenses-table-wrap" style={{ marginBottom: '20px' }}>
                      <table className="expenses-table">
                        <thead>
                          <tr>
                            {(canPay || canGenerate) && <th style={{ width: '36px' }} />}
                            <th>Claim # &amp; Date</th>
                            <th>Claimant / Vendor &amp; Portfolio</th>
                            <th>Payment Source Note</th>
                            <th>Remaining Acquittal (AUD)</th>
                            {canPay && <th>Action</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {acquittalItems.map((item) => (
                            <tr key={item.claim.id}>
                              {(canPay || canGenerate) && (
                                <td>
                                  <input
                                    type="checkbox"
                                    aria-label={`Select acquittal ${item.claim.claimNumber}`}
                                    checked={selectedIds.has(item.claim.id)}
                                    onChange={() => toggleClaimSelection(item.claim.id)}
                                  />
                                </td>
                              )}
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <strong>{item.claim.claimNumber}</strong>
                                <div className="expenses-person-email">
                                  {item.claim.incurredDate}
                                </div>
                              </td>
                              <td>
                                <span className="expenses-person-name">
                                  {item.claim.description}
                                </span>
                                <div className="expenses-pill-row" style={{ marginTop: '4px' }}>
                                  <span className="expenses-badge">{item.portfolioName}</span>
                                  <span className="expenses-badge is-uat">Acquittal (No EFT)</span>
                                </div>
                              </td>
                              <td className="expenses-person-email">
                                {item.paymentMethodNote || 'MWA Card / Petty Cash'}
                              </td>
                              <td
                                style={{
                                  whiteSpace: 'nowrap',
                                  fontVariantNumeric: 'tabular-nums'
                                }}
                              >
                                <strong>{formatAudCents(item.outstandingAmountCents)}</strong>
                              </td>
                              {canPay && (
                                <td style={{ whiteSpace: 'nowrap' }}>
                                  <button
                                    type="button"
                                    className="expenses-btn-sm"
                                    onClick={() =>
                                      openPaymentDrawer({
                                        kind: 'acquittal',
                                        candidates: [item]
                                      })
                                    }
                                  >
                                    <CheckCircle2 size={14} aria-hidden="true" /> Record Acquittal
                                  </button>
                                </td>
                              )}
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
                    <AlertTriangle size={15} aria-hidden="true" />
                    Excluded / Gate-Blocked Claims ({excludedItems.length})
                  </h3>
                  {excludedItems.some((x) =>
                    (x.reasons || []).some((r) =>
                      r.toLowerCase().includes('payee bank verification')
                    )
                  ) &&
                    onOpenPayeeVerification && (
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        onClick={onOpenPayeeVerification}
                      >
                        <ShieldCheck size={14} aria-hidden="true" /> Open Payee Bank Verification
                        Queue
                      </button>
                    )}
                </div>

                {excludedItems.length === 0 ? (
                  <div className="expenses-empty" style={{ padding: '20px 16px' }}>
                    No approved claims are currently blocked on Payee Bank Verification or
                    Constitutional Evidence.
                  </div>
                ) : (
                  <div className="expenses-table-wrap">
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
                              <td
                                style={{
                                  whiteSpace: 'nowrap',
                                  fontVariantNumeric: 'tabular-nums'
                                }}
                              >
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
              </>
            )}
          </>
        ) : (
          <>
            <div className="expenses-toolbar">
              <input
                type="search"
                aria-label="Search payment history by reference, payment number, payee, or claim"
                placeholder="Search payment #, bank reference, payee, or claim #…"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
              />
              <select
                aria-label="Filter payment history by status"
                value={paymentStatusFilter}
                onChange={(e) => setPaymentStatusFilter(e.target.value)}
              >
                <option value="">All payment statuses</option>
                {Object.entries(PAYMENT_STATUS_META).map(([key, meta]) => (
                  <option key={key} value={key}>
                    {meta.label}
                  </option>
                ))}
              </select>
              {(portfolioFilter || modeFilter) && (
                <div className="expenses-pill-row" style={{ margin: 0 }}>
                  {portfolioFilter && (
                    <span className="expenses-badge is-uat">
                      Portfolio:{' '}
                      {portfolios.find((p) => p.id === portfolioFilter)?.name || portfolioFilter}
                    </span>
                  )}
                  {modeFilter && (
                    <span className="expenses-badge is-uat">
                      Mode: {SETTLEMENT_MODE_META[modeFilter]?.short || modeFilter}
                    </span>
                  )}
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => {
                      setPortfolioFilter('');
                      setModeFilter('');
                    }}
                  >
                    Clear scope filters
                  </button>
                </div>
              )}
            </div>

            {loading ? (
              <div className="expenses-empty" role="status">
                Loading Payment History &amp; immutable audit log…
              </div>
            ) : filteredPayments.length === 0 ? (
              <div className="expenses-empty" style={{ padding: '24px 16px' }}>
                <div>
                  {payments.length === 0
                    ? 'No manual payments or acquittals have been recorded yet in this environment.'
                    : hasMorePayments
                      ? `No matches in the ${payments.length} loaded payment(s) of ${Math.max(totalPaymentCount, payments.length)} total. Load more payments to search older history.`
                      : 'No payment records match your current search or status filter.'}
                </div>
                {hasMorePayments && nextCursor && (
                  <div style={{ marginTop: '12px' }}>
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      disabled={loadingMorePayments}
                      onClick={() => handleLoadMorePayments()}
                    >
                      {loadingMorePayments ? 'Loading more payments…' : 'Load more payments'}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="expenses-table-wrap" style={{ marginBottom: '22px' }}>
                <table className="expenses-table">
                  <thead>
                    <tr>
                      <th>Payment # &amp; Date</th>
                      <th>Bank / Voucher Reference</th>
                      <th>Payee &amp; Allocated Claims</th>
                      <th>Allocated / Total (AUD)</th>
                      <th>Status &amp; Audit</th>
                      {canPay && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPayments.map((p) => {
                      const st = PAYMENT_STATUS_META[p.status] || {
                        label: p.status,
                        tone: 'inactive'
                      };
                      const canMarkPaid = canPay && p.status === 'initiated';
                      const canReverse =
                        canPay && (p.status === 'initiated' || p.status === 'allocated');
                      return (
                        <tr key={p.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <strong>{p.paymentNumber}</strong>
                            <div className="expenses-person-email">{p.paymentDate}</div>
                            <div className="expenses-person-email">v{p.version}</div>
                          </td>
                          <td>
                            <code>{p.paymentReference}</code>
                            <div className="expenses-pill-row" style={{ marginTop: '4px' }}>
                              <span className="expenses-badge">
                                {p.settlementKind === 'acquittal'
                                  ? 'Acquittal / Petty Cash'
                                  : 'EFT Payout'}
                              </span>
                            </div>
                            {p.note && (
                              <div
                                className="expenses-person-email"
                                style={{ marginTop: '4px', maxWidth: '28ch' }}
                              >
                                {p.note}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className="expenses-person-name">{p.payeeDisplayLabel}</span>
                            {p.maskedBsb && (
                              <div className="expenses-person-email">
                                BSB <code>{p.maskedBsb}</code> · Acct{' '}
                                <code>{p.maskedAccountNumber}</code>
                              </div>
                            )}
                            <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                              {(p.allocations || []).map((al) => (
                                <span
                                  key={al.id}
                                  className={`expenses-badge${al.status === 'reversed' ? ' is-inactive' : ''}`}
                                >
                                  {al.claimNumber || al.expenseId}: {formatAudCents(al.amountCents)}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                            <strong>{formatAudCents(p.totalAmountCents)}</strong>
                            <div className="expenses-person-email">
                              Allocated {formatAudCents(p.allocatedAmountCents)}
                            </div>
                            {Number(p.unallocatedAmountCents || 0) > 0 && (
                              <div style={{ marginTop: '4px' }}>
                                <span className="expenses-badge is-uat">
                                  Unallocated / Fee: {formatAudCents(p.unallocatedAmountCents)}
                                </span>
                              </div>
                            )}
                          </td>
                          <td>
                            <span className={`expenses-badge is-${st.tone}`}>{st.label}</span>
                            {p.containsSelfClaim && (
                              <div style={{ marginTop: '4px' }}>
                                <span
                                  className="expenses-badge is-uat"
                                  title="Includes Treasurer's own reimbursement claim after independent Office Bearer approval and dual-control payee verification."
                                >
                                  Own Claim (Independently Approved)
                                </span>
                              </div>
                            )}
                            <div className="expenses-person-email" style={{ marginTop: '4px' }}>
                              By {p.initiatedByEmail}
                            </div>
                            {p.reversalReason && (
                              <div className="expenses-activity-note" style={{ marginTop: '6px' }}>
                                Reversed: {p.reversalReason}
                              </div>
                            )}
                          </td>
                          {canPay && (
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <div className="expenses-row-actions">
                                {canMarkPaid && (
                                  <button
                                    type="button"
                                    className="expenses-btn-sm"
                                    disabled={markingPaidId === p.id}
                                    onClick={() => handleMarkPaymentPaid(p)}
                                  >
                                    <CheckCircle2 size={14} aria-hidden="true" />{' '}
                                    {markingPaidId === p.id ? 'Updating…' : 'Mark Paid'}
                                  </button>
                                )}
                                {canReverse && (
                                  <button
                                    type="button"
                                    className="expenses-btn-sm"
                                    disabled={Boolean(markingPaidId)}
                                    onClick={() => {
                                      setReversingPayment(p);
                                      setReversalReason('');
                                      setReversalError('');
                                    }}
                                  >
                                    <RotateCcw size={14} aria-hidden="true" /> Reverse
                                  </button>
                                )}
                                {p.status === 'reconciled' && (
                                  <span className="expenses-person-email">
                                    Unlink in Bank Reconciliation to reverse
                                  </span>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    marginTop: '10px'
                  }}
                >
                  <span className="expenses-person-email">
                    Showing {filteredPayments.length} of{' '}
                    {Math.max(totalPaymentCount, payments.length)}{' '}
                    {Math.max(totalPaymentCount, payments.length) === 1 ? 'payment' : 'payments'}
                    {payments.length < totalPaymentCount ? ` (${payments.length} loaded)` : ''}
                  </span>
                  {hasMorePayments && nextCursor && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      disabled={loadingMorePayments}
                      onClick={() => handleLoadMorePayments()}
                    >
                      {loadingMorePayments ? 'Loading more payments…' : 'Load more payments'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {canAudit && (
              <div style={{ marginTop: '16px' }}>
                <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>
                  <History size={15} aria-hidden="true" />
                  Immutable Payments &amp; Statement Audit Log (<code>financeAudit</code>)
                </h3>
                {auditItems.length === 0 ? (
                  <div className="expenses-empty" style={{ padding: '18px 16px' }}>
                    No payment or Bank Transfer Statement audit entries recorded yet.
                  </div>
                ) : (
                  <div className="expenses-activity-list">
                    {auditItems.map((entry) => (
                      <div key={entry.id} className="expenses-activity-card">
                        <div className="expenses-activity-head">
                          <div className="expenses-pill-row" style={{ margin: 0 }}>
                            <span className="expenses-badge is-active">
                              <FileText size={11} aria-hidden="true" />{' '}
                              {entry.after?.paymentNumber || entry.entityId}
                            </span>
                            <span className="expenses-badge">
                              {formatActivityActionLabel(entry.action)}
                            </span>
                            {typeof entry.after?.totalAmountCents === 'number' && (
                              <span className="expenses-badge">
                                {formatAudCents(entry.after.totalAmountCents)}
                              </span>
                            )}
                            {typeof entry.after?.payableClaimCount === 'number' && (
                              <span className="expenses-badge">
                                {entry.after.payableClaimCount} payable (
                                {formatAudCents(entry.after.totalPayableCents || 0)})
                              </span>
                            )}
                          </div>
                          <span className="expenses-activity-time">
                            {formatSydneyDateTime(entry.timestamp)}
                          </span>
                        </div>
                        <div className="expenses-activity-meta">
                          By <strong>{entry.actorEmail}</strong>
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

      {drawerOpen && canPay && (
        <div
          className="expenses-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !drawerSubmitting) {
              setDrawerOpen(false);
              setDrawerError('');
            }
          }}
        >
          <aside
            className="expenses-drawer is-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="record-manual-payment-title"
          >
            <div className="expenses-drawer-head">
              <div>
                <div className="expenses-pill-row" style={{ marginBottom: '6px' }}>
                  <span className="expenses-badge is-active">
                    <CreditCard size={12} aria-hidden="true" />{' '}
                    {drawerKind === 'acquittal'
                      ? 'Acquittal / Petty Cash Close-Out'
                      : 'Manual EFT Payout'}
                  </span>
                  <span className="expenses-badge">Treasurer Only</span>
                </div>
                <h2 id="record-manual-payment-title">
                  {drawerKind === 'acquittal'
                    ? 'Record Card / Petty-Cash Acquittal'
                    : 'Record Manual Payment'}
                </h2>
                <p>
                  {drawerKind === 'acquittal'
                    ? 'Link a card receipt or petty-cash voucher reference across one or more constitutionally authorised acquittal claims.'
                    : 'Allocate a CBA NetBank / CommBiz EFT transfer across one or multiple gate-cleared payable claims (full or partial payment).'}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={drawerSubmitting}
                onClick={() => {
                  setDrawerOpen(false);
                  setDrawerError('');
                }}
                aria-label="Close Record Manual Payment drawer"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {drawerError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>{drawerError}</span>
              </div>
            )}

            <form
              onSubmit={handleSubmitPayment}
              style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: '1 1 auto' }}
            >
              <fieldset className="expenses-fieldset">
                <legend>Disbursement Stage</legend>
                <label
                  className={`expenses-mode-card expenses-check-row${paymentMode === 'paid' ? ' is-active' : ''}`}
                >
                  <input
                    type="radio"
                    name="paymentMode"
                    value="paid"
                    checked={paymentMode === 'paid'}
                    onChange={() => setPaymentMode('paid')}
                  />
                  <div>
                    <strong>Paid / Disbursed</strong>
                    <small>
                      Transfer executed in CBA NetBank / CommBiz (or petty-cash settled). Marks
                      fully covered claims <code>Paid</code> and queues claimant notification.
                    </small>
                  </div>
                </label>
                <label
                  className={`expenses-mode-card expenses-check-row${paymentMode === 'initiated' ? ' is-active' : ''}`}
                >
                  <input
                    type="radio"
                    name="paymentMode"
                    value="initiated"
                    checked={paymentMode === 'initiated'}
                    onChange={() => setPaymentMode('initiated')}
                  />
                  <div>
                    <strong>Payment Initiated (Awaiting Bank Release)</strong>
                    <small>
                      Entered in CommBiz awaiting second bank signatory. Transitions full claims to{' '}
                      <code>Payment Initiated</code> while locking allocated cents against double
                      payout.
                    </small>
                  </div>
                </label>
              </fieldset>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: '12px'
                }}
              >
                <div className="expenses-field">
                  <label htmlFor="manual-payment-ref">
                    {drawerKind === 'acquittal'
                      ? 'Card / Petty-Cash Reference *'
                      : 'Bank Transfer / EFT Reference *'}
                  </label>
                  <input
                    id="manual-payment-ref"
                    type="text"
                    required
                    maxLength={80}
                    placeholder="e.g. MWA EXP2026-27-0001 or CommBiz #88412"
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                  />
                </div>
                <div className="expenses-field">
                  <label htmlFor="manual-payment-date">Payment Date (Australia/Sydney) *</label>
                  <input
                    id="manual-payment-date"
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="expenses-field">
                <label>Claim Allocations ({parsedAllocations.length})</label>
                <div className="expenses-alloc-list">
                  {parsedAllocations.map((row) => (
                    <div key={row.claimId} className="expenses-alloc-card">
                      <div className="expenses-alloc-row">
                        <div>
                          <strong>{row.claimNumber}</strong>{' '}
                          <span className="expenses-badge">{row.portfolioName}</span>
                          <div className="expenses-person-email">{row.description}</div>
                          <div className="expenses-person-email">
                            Payee: <strong>{row.payeeDisplayLabel}</strong>
                            {row.maskedBsb
                              ? ` · BSB ${row.maskedBsb} · Acct ${row.maskedAccountNumber}`
                              : ''}
                          </div>
                        </div>
                        {parsedAllocations.length > 1 && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => handleRemoveAllocRow(row.claimId)}
                            aria-label={`Remove ${row.claimNumber} from payment`}
                          >
                            <Trash2 size={14} aria-hidden="true" /> Remove
                          </button>
                        )}
                      </div>

                      <div className="expenses-alloc-row">
                        <div className="expenses-person-email">
                          Remaining payable:{' '}
                          <strong>{formatAudCents(row.outstandingAmountCents)}</strong>
                          {row.paidAmountCents > 0
                            ? ` (Total ${formatAudCents(row.totalAmountCents)} · Paid ${formatAudCents(row.paidAmountCents)})`
                            : ''}
                        </div>
                        <div className="expenses-alloc-amount-box">
                          {row.parsedCents !== row.outstandingAmountCents && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              onClick={() => handleSetFullBalance(row.claimId)}
                            >
                              Full ({formatAudCents(row.outstandingAmountCents)})
                            </button>
                          )}
                          <label
                            htmlFor={`alloc-input-${row.claimId}`}
                            style={{ fontSize: '12px', color: 'var(--muted)' }}
                          >
                            AUD $
                          </label>
                          <input
                            id={`alloc-input-${row.claimId}`}
                            type="text"
                            inputMode="decimal"
                            aria-label={`Allocation amount in AUD for ${row.claimNumber}`}
                            value={row.amountInput}
                            onChange={(e) => handleAllocAmountChange(row.claimId, e.target.value)}
                          />
                        </div>
                      </div>
                      {row.rowError && (
                        <div
                          role="alert"
                          style={{ fontSize: '12px', color: '#b77930', fontWeight: 600 }}
                        >
                          {row.rowError}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {availableToAdd.length > 0 && (
                  <div className="expenses-row-actions" style={{ marginTop: '6px' }}>
                    <select
                      aria-label="Add another payable claim to this payment"
                      value={addClaimCandidateId}
                      onChange={(e) => setAddClaimCandidateId(e.target.value)}
                      style={{ flex: '1 1 240px', minWidth: 0 }}
                    >
                      <option value="">+ Add another ready-to-pay claim…</option>
                      {availableToAdd.map((item) => (
                        <option key={item.claim.id} value={item.claim.id}>
                          {item.claim.claimNumber} — {item.payeeDisplayLabel} (
                          {formatAudCents(item.outstandingAmountCents)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      disabled={!addClaimCandidateId}
                      onClick={handleAddCandidateClaim}
                    >
                      <PlusCircle size={14} aria-hidden="true" /> Add Claim
                    </button>
                  </div>
                )}
              </div>

              <div className="expenses-payment-summary-box">
                <div className="expenses-alloc-row">
                  <span>Sum of Claim Allocations</span>
                  <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {formatAudCents(allocatedSumCents)}
                  </strong>
                </div>

                <label className="expenses-check-row" style={{ fontSize: '13px' }}>
                  <input
                    type="checkbox"
                    checked={autoMatchTotal}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoMatchTotal(next);
                      if (next) {
                        setCustomTotalInput(centsToDollarInput(allocatedSumCents));
                      } else {
                        setCustomTotalInput(centsToDollarInput(allocatedSumCents));
                      }
                    }}
                  />
                  <span>
                    Total Payment Amount matches sum of claim allocations (
                    {formatAudCents(allocatedSumCents)})
                  </span>
                </label>

                {!autoMatchTotal && (
                  <div className="expenses-field">
                    <label htmlFor="manual-payment-custom-total">
                      Custom Total Payment Amount (AUD $ — must be &gt;= allocated claims)
                    </label>
                    <input
                      id="manual-payment-custom-total"
                      type="text"
                      inputMode="decimal"
                      value={customTotalInput}
                      onChange={(e) => setCustomTotalInput(e.target.value)}
                    />
                  </div>
                )}

                {unallocatedRemainderCents > 0 && (
                  <div className="expenses-alloc-row" style={{ fontSize: '13px' }}>
                    <span>Unallocated / Bank Fee Remainder</span>
                    <span className="expenses-badge is-uat">
                      {formatAudCents(unallocatedRemainderCents)}
                    </span>
                  </div>
                )}
                {unallocatedRemainderCents < 0 && (
                  <div role="alert" style={{ fontSize: '12px', color: '#b77930', fontWeight: 600 }}>
                    Allocated claims exceed Total Payment Amount by{' '}
                    {formatAudCents(Math.abs(unallocatedRemainderCents))}.
                  </div>
                )}
              </div>

              <div className="expenses-field">
                <label htmlFor="manual-payment-note">
                  Audit / Reconciliation Note (optional — recorded in <code>financeAudit</code>)
                </label>
                <input
                  id="manual-payment-note"
                  type="text"
                  maxLength={500}
                  placeholder="Optional note for Auditor or bank reconciliation…"
                  value={paymentNote}
                  onChange={(e) => setPaymentNote(e.target.value)}
                />
              </div>

              <div className="expenses-drawer-actions">
                <button
                  type="button"
                  className="btn alt"
                  disabled={drawerSubmitting}
                  onClick={() => {
                    setDrawerOpen(false);
                    setDrawerError('');
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="btn" disabled={drawerSubmitting}>
                  <CheckCircle2 size={15} aria-hidden="true" />{' '}
                  {drawerSubmitting
                    ? 'Recording…'
                    : paymentMode === 'initiated'
                      ? `Record Payment Initiated (${formatAudCents(Number.isSafeInteger(resolvedTotalPaymentCents) ? resolvedTotalPaymentCents : allocatedSumCents)})`
                      : `Record Paid (${formatAudCents(Number.isSafeInteger(resolvedTotalPaymentCents) ? resolvedTotalPaymentCents : allocatedSumCents)})`}
                </button>
              </div>
            </form>
          </aside>
        </div>
      )}

      {reversingPayment && canPay && (
        <div
          className="expenses-modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !reversalBusy) {
              setReversingPayment(null);
              setReversalError('');
            }
          }}
        >
          <div
            className="expenses-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reverse-payment-modal-title"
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
                <span className="expenses-badge is-suspended">Non-Destructive Reversal</span>
                <h3 id="reverse-payment-modal-title" style={{ margin: '8px 0 4px' }}>
                  Reverse {reversingPayment.paymentNumber}
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)', lineHeight: 1.45 }}>
                  Reversing marks this payment and its allocations as <code>reversed</code> (zero
                  records deleted) and recalculates affected claims back to <code>Payable</code> or{' '}
                  <code>Partially Paid</code>.
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={reversalBusy}
                onClick={() => {
                  setReversingPayment(null);
                  setReversalError('');
                }}
                aria-label="Close Reverse Payment modal"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {reversalError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>{reversalError}</span>
              </div>
            )}

            <div className="expenses-activity-card">
              <div>
                <strong>{reversingPayment.paymentNumber}</strong> · Ref{' '}
                <code>{reversingPayment.paymentReference}</code> ·{' '}
                <strong>{formatAudCents(reversingPayment.totalAmountCents)}</strong>
              </div>
              <div className="expenses-person-email" style={{ marginTop: '4px' }}>
                Payee: {reversingPayment.payeeDisplayLabel} · Date: {reversingPayment.paymentDate}
              </div>
              <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                {(reversingPayment.allocations || []).map((al) => (
                  <span key={al.id} className="expenses-badge">
                    {al.claimNumber || al.expenseId}: {formatAudCents(al.amountCents)}
                  </span>
                ))}
              </div>
            </div>

            <form onSubmit={handleConfirmReverse} style={{ display: 'grid', gap: '12px' }}>
              <div className="expenses-field">
                <label htmlFor="reverse-payment-reason">
                  Mandatory Reversal Reason * (recorded in <code>financeAudit</code>)
                </label>
                <textarea
                  id="reverse-payment-reason"
                  rows={3}
                  required
                  maxLength={500}
                  placeholder="e.g. Entered wrong NetBank reference / duplicate batch entry"
                  value={reversalReason}
                  onChange={(e) => setReversalReason(e.target.value)}
                />
              </div>
              <div
                className="expenses-row-actions"
                style={{ justifyContent: 'flex-end', paddingTop: '6px' }}
              >
                <button
                  type="button"
                  className="btn alt"
                  disabled={reversalBusy}
                  onClick={() => {
                    setReversingPayment(null);
                    setReversalError('');
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="btn" disabled={reversalBusy}>
                  <RotateCcw size={15} aria-hidden="true" />{' '}
                  {reversalBusy ? 'Reversing…' : 'Confirm Payment Reversal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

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
