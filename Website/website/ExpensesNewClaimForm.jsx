import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Download,
  Eye,
  FileText,
  Paperclip,
  Plus,
  Save,
  Send,
  ShieldAlert,
  Trash2,
  Upload
} from 'lucide-react';
import {
  ALLOWED_UPLOAD_MIMES,
  ATTACHMENT_KIND_META,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_UPLOAD_POLICY,
  SETTLEMENT_MODE_META,
  centsToInputString,
  computeGst10Cents,
  formatAudCents,
  formatFileBytes,
  inferClientMimeType,
  parseAudDollarsToCents
} from './expenses-model.mjs';
import {
  removeExpenseDocument,
  triggerAuthenticatedDownload,
  uploadExpenseDocument
} from './expenses-documents-client.mjs';
import ExpensesEvidenceViewer from './ExpensesEvidenceViewer.jsx';

const SELECTABLE_ATTACHMENT_KINDS = Object.entries(ATTACHMENT_KIND_META).filter(
  ([, meta]) => meta.userSelectable
);

function todaySydneyIso() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function makeEmptyLine(categories) {
  return {
    key: `li_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    category: categories[0] || 'Other',
    description: '',
    amount: '',
    includesGst: true,
    manualGst: false,
    gstAmount: ''
  };
}

function makeIdempotencyKey(prefix) {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

export default function ExpensesNewClaimForm({
  api,
  getIdToken = null,
  portfolios = [],
  categories = DEFAULT_EXPENSE_CATEGORIES,
  displayName = '',
  initialClaim = null,
  initialLineItems = null,
  initialAttachments = null,
  onSaved,
  onCancelEdit,
  onOpenBankDetails
}) {
  const safeCategories = categories.length ? categories : DEFAULT_EXPENSE_CATEGORIES;

  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  const [events, setEvents] = useState([]);
  const [ownPayeeStatus, setOwnPayeeStatus] = useState(null);

  // Track claim identity/version locally so partial upload recovery never duplicates drafts.
  const [workingClaim, setWorkingClaim] = useState(initialClaim || null);

  const [settlementMode, setSettlementMode] = useState(
    initialClaim?.settlementMode || 'personal_reimbursement'
  );
  const [portfolioId, setPortfolioId] = useState(
    initialClaim?.portfolioId || portfolios[0]?.id || ''
  );
  const [eventId, setEventId] = useState(initialClaim?.eventId || '');
  const [incurredDate, setIncurredDate] = useState(initialClaim?.incurredDate || todaySydneyIso());
  const [description, setDescription] = useState(initialClaim?.description || '');
  const [supplierName, setSupplierName] = useState(initialClaim?.supplierName || '');
  const [invoiceNumber, setInvoiceNumber] = useState(initialClaim?.invoiceNumber || '');
  const [paymentMethodNote, setPaymentMethodNote] = useState(initialClaim?.paymentMethodNote || '');
  const [lines, setLines] = useState(() => {
    if (Array.isArray(initialLineItems) && initialLineItems.length > 0) {
      return initialLineItems.map((li, idx) => {
        const autoGst = computeGst10Cents(li.amountCents);
        const matchesAuto = li.gstCents === autoGst && li.gstCents > 0;
        return {
          key: li.id || `edit_${idx}`,
          persistedId: li.id || '',
          category: li.category || safeCategories[0],
          description: li.description || '',
          amount: centsToInputString(li.amountCents),
          includesGst: li.gstCents > 0,
          manualGst: li.gstCents > 0 && !matchesAuto,
          gstAmount: li.gstCents > 0 ? centsToInputString(li.gstCents) : '0.00'
        };
      });
    }
    return [makeEmptyLine(safeCategories)];
  });

  const [storedAttachments, setStoredAttachments] = useState(() =>
    Array.isArray(initialAttachments) ? initialAttachments : []
  );
  const [queuedFiles, setQueuedFiles] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [viewerItem, setViewerItem] = useState(null);
  const [removingAttId, setRemovingAttId] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!portfolioId && portfolios.length > 0) {
      setPortfolioId(portfolios[0].id);
    }
  }, [portfolios, portfolioId]);

  useEffect(() => {
    let cancelled = false;
    api('events')
      .then((d) => {
        if (!cancelled && Array.isArray(d.items)) setEvents(d.items);
      })
      .catch(() => {});
    api('payees/me')
      .then((d) => {
        if (!cancelled) {
          setOwnPayeeStatus(d.item?.verificationStatus || 'missing');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  const sortedEvents = useMemo(() => {
    if (!portfolioId) return events;
    return [...events].sort((a, b) => {
      const am = a.departmentId === portfolioId ? 0 : 1;
      const bm = b.departmentId === portfolioId ? 0 : 1;
      if (am !== bm) return am - bm;
      return (b.startDate || '').localeCompare(a.startDate || '');
    });
  }, [events, portfolioId]);

  const computedLines = useMemo(() => {
    let totalAmountCents = 0;
    let totalGstCents = 0;
    const rows = lines.map((line) => {
      const amountCents = parseAudDollarsToCents(line.amount);
      let gstCents = 0;
      if (amountCents !== null) {
        if (line.manualGst) {
          gstCents = parseAudDollarsToCents(line.gstAmount) ?? 0;
        } else if (line.includesGst) {
          gstCents = computeGst10Cents(amountCents);
        }
        totalAmountCents += amountCents;
        totalGstCents += gstCents;
      }
      return { ...line, amountCents, gstCents };
    });
    return { rows, totalAmountCents, totalGstCents };
  }, [lines]);

  const quotaStats = useMemo(() => {
    const activeStored = storedAttachments.filter((a) => (a.status || 'active') === 'active');
    const storedBytes = activeStored.reduce((acc, a) => acc + Number(a.sizeBytes || 0), 0);
    const queuedBytes = queuedFiles.reduce((acc, q) => acc + Number(q.file?.size || 0), 0);
    return {
      activeCount: activeStored.length + queuedFiles.length,
      activeBytes: storedBytes + queuedBytes,
      storedActiveCount: activeStored.length
    };
  }, [storedAttachments, queuedFiles]);

  function updateLine(key, patch) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function addLine() {
    setLines((prev) => [...prev, makeEmptyLine(safeCategories)]);
  }

  function removeLine(key) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));
    setQueuedFiles((prev) => prev.map((q) => (q.lineKey === key ? { ...q, lineKey: '' } : q)));
  }

  function stageIncomingFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;
    setError('');

    const defaultKind = settlementMode === 'direct_supplier_invoice' ? 'tax_invoice' : 'receipt';
    let nextCount = quotaStats.activeCount;
    let nextBytes = quotaStats.activeBytes;
    const additions = [];

    for (const file of incoming) {
      if (!file || file.size <= 0) {
        setError(`"${file?.name || 'File'}" is empty. Choose a valid PDF or receipt photo.`);
        return;
      }
      if (file.size > DEFAULT_UPLOAD_POLICY.maxFileBytes) {
        setError(
          `"${file.name}" (${formatFileBytes(file.size)}) exceeds the ${formatFileBytes(DEFAULT_UPLOAD_POLICY.maxFileBytes)} per-file limit.`
        );
        return;
      }
      const mime = inferClientMimeType(file);
      if (!ALLOWED_UPLOAD_MIMES.includes(mime)) {
        setError(
          `"${file.name}" is not a supported format. Upload a PDF, JPEG, PNG, WebP, or HEIC/HEIF receipt.`
        );
        return;
      }
      if (nextCount + 1 > DEFAULT_UPLOAD_POLICY.maxFilesPerClaim) {
        setError(
          `A claim can include at most ${DEFAULT_UPLOAD_POLICY.maxFilesPerClaim} active attachments.`
        );
        return;
      }
      if (nextBytes + file.size > DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim) {
        setError(
          `Adding "${file.name}" would exceed the ${formatFileBytes(DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim)} per-claim limit.`
        );
        return;
      }
      nextCount += 1;
      nextBytes += file.size;
      additions.push({
        key: `qf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        mimeType: mime,
        kind: defaultKind,
        lineKey: ''
      });
    }

    setQueuedFiles((prev) => [...prev, ...additions]);
  }

  function updateQueuedFile(key, patch) {
    setQueuedFiles((prev) => prev.map((q) => (q.key === key ? { ...q, ...patch } : q)));
  }

  function removeQueuedFile(key) {
    setQueuedFiles((prev) => prev.filter((q) => q.key !== key));
  }

  async function handleRemoveStoredAttachment(att) {
    if (!att?.id || removingAttId || saving) return;
    setRemovingAttId(att.id);
    setError('');
    setNotice('');
    try {
      const res = await removeExpenseDocument({
        getIdToken,
        attachmentId: att.id,
        reason:
          workingClaim?.status === 'returned_for_correction'
            ? 'Replaced during returned-claim correction'
            : 'Removed from draft before submission',
        expectedClaimVersion: workingClaim?.version ? Number(workingClaim.version) : null
      });
      if (res.outcome === 'superseded' && res.attachment) {
        setStoredAttachments((prev) =>
          prev.map((item) => (item.id === att.id ? res.attachment : item))
        );
        setNotice(
          `Marked "${att.originalFileName}" as superseded (original retained in R2 for statutory audit).`
        );
      } else {
        setStoredAttachments((prev) => prev.filter((item) => item.id !== att.id));
        setNotice(`Removed draft attachment "${att.originalFileName}".`);
      }
      if (res.claimVersion) {
        setWorkingClaim((prev) =>
          prev
            ? {
                ...prev,
                version: res.claimVersion,
                attachmentCount: res.attachmentCount ?? prev.attachmentCount
              }
            : prev
        );
      }
    } catch (err) {
      setError(err?.message || 'Could not remove attachment.');
    } finally {
      setRemovingAttId('');
    }
  }

  async function submitWithMode(mode) {
    if (saving) return;
    setError('');
    setNotice('');

    if (!portfolioId) {
      setError('Please select a portfolio.');
      return;
    }
    if (!description.trim()) {
      setError('Please enter a short claim summary.');
      return;
    }

    const payloadLines = [];
    for (let i = 0; i < computedLines.rows.length; i += 1) {
      const row = computedLines.rows[i];
      if (!row.description.trim()) {
        setError(`Line item ${i + 1} needs a description.`);
        return;
      }
      if (row.amountCents === null || row.amountCents <= 0) {
        setError(`Line item ${i + 1} needs a valid AUD amount greater than $0.00.`);
        return;
      }
      if (row.gstCents < 0 || row.gstCents > row.amountCents) {
        setError(`Line item ${i + 1} GST cannot exceed the line amount.`);
        return;
      }
      payloadLines.push({
        category: row.category,
        description: row.description.trim(),
        amountCents: row.amountCents,
        gstCents: row.gstCents,
        incurredDate,
        portfolioId,
        eventId: eventId || null
      });
    }

    setSaving(true);
    setUploadProgressText('');
    try {
      let currentClaim = workingClaim;
      let savedLineItems = [];
      let finalResult = null;

      const hasPendingUploads = queuedFiles.length > 0;
      const isReturnedClaim = currentClaim?.status === 'returned_for_correction';

      // Step 1: If there are queued files and the claim does not yet exist (or is an unsubmitted draft),
      // save/update the draft first so attachments upload against a persisted claimId and lineItemIds
      // before transitioning to `submitted`. (For `returned_for_correction`, upload directly against
      // `currentClaim.id` first, then resubmit with updated fields.)
      if (hasPendingUploads && !isReturnedClaim) {
        const draftRes = await api('claims', {
          method: 'POST',
          body: JSON.stringify({
            claimId: currentClaim?.id || null,
            mode: 'draft',
            settlementMode,
            portfolioId,
            eventId: eventId || null,
            description: description.trim(),
            incurredDate,
            invoiceNumber: invoiceNumber.trim() || null,
            supplierName: supplierName.trim(),
            paymentMethodNote: paymentMethodNote.trim(),
            lineItems: payloadLines,
            displayName,
            expectedVersion: currentClaim ? Number(currentClaim.version) : null,
            idempotencyKey: makeIdempotencyKey('claim-stage-draft')
          })
        });
        currentClaim = draftRes.claim;
        savedLineItems = Array.isArray(draftRes.lineItems) ? draftRes.lineItems : [];
        setWorkingClaim(currentClaim);
        finalResult = draftRes;
      }

      // Step 2: Upload each queued document sequentially to private R2 via `expensesDocumentsApi`.
      if (hasPendingUploads) {
        const queueSnapshot = [...queuedFiles];
        for (let idx = 0; idx < queueSnapshot.length; idx += 1) {
          const entry = queueSnapshot[idx];
          setUploadProgressText(
            `Uploading receipt ${idx + 1} of ${queueSnapshot.length} (${entry.file.name})…`
          );

          let resolvedLineItemId = '';
          if (entry.lineKey) {
            const lineIdx = lines.findIndex((l) => l.key === entry.lineKey);
            if (lineIdx >= 0) {
              resolvedLineItemId =
                savedLineItems[lineIdx]?.id ||
                lines[lineIdx]?.persistedId ||
                `${currentClaim.id}_li_${String(lineIdx + 1).padStart(2, '0')}`;
            }
          }

          const upRes = await uploadExpenseDocument({
            getIdToken,
            claimId: currentClaim.id,
            file: entry.file,
            kind: entry.kind,
            lineItemId: resolvedLineItemId,
            idempotencyKey: makeIdempotencyKey(`att-up-${idx}`)
          });

          if (upRes.attachment) {
            setStoredAttachments((prev) => [...prev, upRes.attachment]);
          }
          setQueuedFiles((prev) => prev.filter((q) => q.key !== entry.key));
          currentClaim = {
            ...currentClaim,
            version: upRes.claimVersion ?? currentClaim.version,
            attachmentCount: upRes.attachmentCount ?? currentClaim.attachmentCount
          };
          setWorkingClaim(currentClaim);
        }
        setUploadProgressText('');
      }

      // Step 3: Perform the final claim save/submit if needed (always when mode === 'submit',
      // when editing a returned claim, or when there were no queued uploads).
      if (!hasPendingUploads || mode === 'submit' || isReturnedClaim) {
        const isResubmit =
          currentClaim?.id &&
          currentClaim.status === 'returned_for_correction' &&
          mode === 'submit';
        const endpoint = isResubmit ? `claims/${currentClaim.id}/resubmit` : 'claims';
        finalResult = await api(endpoint, {
          method: 'POST',
          body: JSON.stringify({
            claimId: currentClaim?.id || null,
            mode,
            settlementMode,
            portfolioId,
            eventId: eventId || null,
            description: description.trim(),
            incurredDate,
            invoiceNumber: invoiceNumber.trim() || null,
            supplierName: supplierName.trim(),
            paymentMethodNote: paymentMethodNote.trim(),
            lineItems: payloadLines,
            displayName,
            expectedVersion: currentClaim ? Number(currentClaim.version) : null,
            idempotencyKey: makeIdempotencyKey(`claim-${mode}`)
          })
        });
        currentClaim = finalResult.claim;
        setWorkingClaim(currentClaim);
      }

      setNotice(
        mode === 'draft'
          ? `Saved draft ${currentClaim?.claimNumber || ''} (${formatAudCents(currentClaim?.totalAmountCents ?? 0)}).`
          : `Submitted claim ${currentClaim?.claimNumber || ''} (${formatAudCents(currentClaim?.totalAmountCents ?? 0)}).`
      );
      if (!initialClaim) {
        setWorkingClaim(null);
        setDescription('');
        setSupplierName('');
        setInvoiceNumber('');
        setPaymentMethodNote('');
        setEventId('');
        setLines([makeEmptyLine(safeCategories)]);
        setStoredAttachments([]);
        setQueuedFiles([]);
      }
      onSaved?.(finalResult || { claim: currentClaim, lineItems: savedLineItems }, mode);
    } catch (err) {
      setUploadProgressText('');
      setError(err?.message || 'Could not save expense claim.');
    } finally {
      setSaving(false);
    }
  }

  const isEditing = Boolean(workingClaim?.id);

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>
            {isEditing ? `Edit Claim ${workingClaim.claimNumber || ''}` : 'New Expense Claim'}
          </h2>
          <p>
            Choose a settlement mode, add one or more AUD line items, attach receipts or tax
            invoices (PDF, photo, or mobile camera HEIC), and save as draft or submit for review.
          </p>
        </div>
        {isEditing && onCancelEdit && (
          <button type="button" className="expenses-btn-sm" onClick={onCancelEdit}>
            Cancel edit
          </button>
        )}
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

      {settlementMode === 'personal_reimbursement' &&
        ownPayeeStatus &&
        ownPayeeStatus !== 'verified' && (
          <div className="expenses-notice" role="status">
            <span>
              <ShieldAlert size={15} aria-hidden="true" style={{ verticalAlign: '-2px' }} />{' '}
              <strong>Bank verification reminder:</strong> Your reimbursement bank details are{' '}
              <strong>
                {ownPayeeStatus === 'missing'
                  ? 'not submitted yet'
                  : ownPayeeStatus === 'suspended'
                    ? 'suspended / needs correction'
                    : 'pending verification'}
              </strong>
              . You can still submit this claim now; verified bank details will be required before
              payout.
            </span>
            {onOpenBankDetails && (
              <button type="button" className="expenses-btn-sm" onClick={onOpenBankDetails}>
                Open Payee Bank Details
              </button>
            )}
          </div>
        )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitWithMode('submit');
        }}
        style={{ display: 'grid', gap: '18px' }}
      >
        <fieldset className="expenses-fieldset">
          <legend>1. Settlement Mode</legend>
          <div className="expenses-placeholder-grid" style={{ marginTop: 0 }}>
            {Object.entries(SETTLEMENT_MODE_META).map(([modeKey, meta]) => {
              const active = settlementMode === modeKey;
              return (
                <label
                  key={modeKey}
                  className={`expenses-check-row expenses-mode-card${active ? ' is-active' : ''}`}
                >
                  <input
                    type="radio"
                    name="settlementMode"
                    value={modeKey}
                    checked={active}
                    onChange={() => setSettlementMode(modeKey)}
                  />
                  <span>
                    <strong>{meta.label}</strong>
                    <small>{meta.description}</small>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '12px'
          }}
        >
          <div className="expenses-field">
            <label htmlFor="claim-portfolio">MWA Portfolio</label>
            <select
              id="claim-portfolio"
              required
              value={portfolioId}
              onChange={(e) => setPortfolioId(e.target.value)}
            >
              <option value="">Select a portfolio…</option>
              {portfolios.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="expenses-field">
            <label htmlFor="claim-event">Linked Calendar Event (optional)</label>
            <select id="claim-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
              <option value="">Not linked to a specific event</option>
              {sortedEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.startDate ? `${ev.startDate} — ` : ''}
                  {ev.title}
                </option>
              ))}
            </select>
          </div>

          <div className="expenses-field">
            <label htmlFor="claim-date">Expense Date</label>
            <input
              id="claim-date"
              type="date"
              required
              value={incurredDate}
              onChange={(e) => setIncurredDate(e.target.value)}
            />
          </div>
        </div>

        <div className="expenses-field">
          <label htmlFor="claim-description">Claim Summary / Purpose</label>
          <textarea
            id="claim-description"
            rows={2}
            required
            maxLength={1000}
            placeholder="e.g. Catering supplies and paper goods for Community Iftar Night"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        {settlementMode === 'direct_supplier_invoice' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '12px'
            }}
          >
            <div className="expenses-field">
              <label htmlFor="claim-supplier-name">Supplier / Vendor Name</label>
              <input
                id="claim-supplier-name"
                type="text"
                maxLength={140}
                placeholder="e.g. Sydney Catering Co Pty Ltd"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
              />
            </div>
            <div className="expenses-field">
              <label htmlFor="claim-invoice-number">Supplier Invoice Number</label>
              <input
                id="claim-invoice-number"
                type="text"
                maxLength={120}
                placeholder="e.g. INV-2026-0412"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
              />
            </div>
          </div>
        )}

        {settlementMode === 'already_paid_acquittal' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '12px'
            }}
          >
            <div className="expenses-field">
              <label htmlFor="claim-payment-method">How Was It Paid?</label>
              <input
                id="claim-payment-method"
                type="text"
                maxLength={140}
                placeholder="e.g. MWA Debit Card or Petty Cash Tin"
                value={paymentMethodNote}
                onChange={(e) => setPaymentMethodNote(e.target.value)}
              />
            </div>
            <div className="expenses-field">
              <label htmlFor="claim-acquittal-ref">Receipt / Reference Number (optional)</label>
              <input
                id="claim-acquittal-ref"
                type="text"
                maxLength={120}
                placeholder="e.g. POS-88412"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
              />
            </div>
          </div>
        )}

        <fieldset className="expenses-fieldset">
          <legend>2. Line Items (AUD)</legend>
          <div style={{ display: 'grid', gap: '12px' }}>
            {computedLines.rows.map((line, index) => (
              <div
                key={line.key}
                style={{
                  border: '1px solid var(--line)',
                  borderRadius: '12px',
                  padding: '12px',
                  background: 'var(--paper)',
                  display: 'grid',
                  gap: '10px'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <strong style={{ fontSize: '13px' }}>Line item {index + 1}</strong>
                  {lines.length > 1 && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      onClick={() => removeLine(line.key)}
                    >
                      <Trash2 size={14} aria-hidden="true" /> Remove
                    </button>
                  )}
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: '10px'
                  }}
                >
                  <div className="expenses-field">
                    <label htmlFor={`li-cat-${line.key}`}>Category</label>
                    <select
                      id={`li-cat-${line.key}`}
                      value={line.category}
                      onChange={(e) => updateLine(line.key, { category: e.target.value })}
                    >
                      {safeCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="expenses-field">
                    <label htmlFor={`li-desc-${line.key}`}>Description</label>
                    <input
                      id={`li-desc-${line.key}`}
                      type="text"
                      required
                      maxLength={500}
                      placeholder="Item or service purchased"
                      value={line.description}
                      onChange={(e) => updateLine(line.key, { description: e.target.value })}
                    />
                  </div>

                  <div className="expenses-field">
                    <label htmlFor={`li-amt-${line.key}`}>Amount (AUD, incl. GST)</label>
                    <input
                      id={`li-amt-${line.key}`}
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="0.00"
                      value={line.amount}
                      onChange={(e) => updateLine(line.key, { amount: e.target.value })}
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '14px',
                    fontSize: '13px'
                  }}
                >
                  <label className="expenses-check-row" style={{ alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={line.includesGst && !line.manualGst}
                      onChange={(e) =>
                        updateLine(line.key, {
                          includesGst: e.target.checked,
                          manualGst: false
                        })
                      }
                    />
                    <span>Includes 10% Australian GST (auto 1/11th)</span>
                  </label>

                  <label className="expenses-check-row" style={{ alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={line.manualGst}
                      onChange={(e) =>
                        updateLine(line.key, {
                          manualGst: e.target.checked,
                          gstAmount: e.target.checked ? centsToInputString(line.gstCents) : '0.00'
                        })
                      }
                    />
                    <span>Custom GST amount</span>
                  </label>

                  {line.manualGst ? (
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`Line item ${index + 1} custom GST AUD`}
                      placeholder="0.00"
                      style={{ width: '110px' }}
                      value={line.gstAmount}
                      onChange={(e) => updateLine(line.key, { gstAmount: e.target.value })}
                    />
                  ) : (
                    <span style={{ color: 'var(--muted)' }}>
                      GST: <strong>{formatAudCents(line.gstCents)}</strong>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: '6px' }}>
            <button type="button" className="expenses-btn-sm" onClick={addLine}>
              <Plus size={15} aria-hidden="true" /> Add another line item
            </button>
          </div>
        </fieldset>

        <fieldset className="expenses-fieldset">
          <legend>3. Receipts &amp; Supporting Documents (Private R2)</legend>

          <div
            className={`expenses-dropzone${dragOver ? ' is-dragover' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              stageIncomingFiles(e.dataTransfer?.files);
            }}
          >
            <div>
              <strong style={{ fontSize: '14px' }}>
                Drag &amp; drop tax invoices or receipt photos here
              </strong>
              <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                Supports untouched <strong>PDF</strong>, <strong>JPEG</strong>, <strong>PNG</strong>
                , <strong>WebP</strong>, and iPhone <strong>HEIC / HEIF</strong> (auto WebP
                preview). Up to 10 MB per file · 10 files / 25 MB per claim.
              </div>
            </div>

            <div className="expenses-dropzone-actions">
              <input
                ref={fileInputRef}
                id="claim-receipt-file-input"
                type="file"
                multiple
                accept="image/*,application/pdf,.heic,.heif,.pdf"
                className="expenses-file-input-hidden"
                onChange={(e) => {
                  stageIncomingFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={cameraInputRef}
                id="claim-receipt-camera-input"
                type="file"
                accept="image/*"
                capture="environment"
                className="expenses-file-input-hidden"
                onChange={(e) => {
                  stageIncomingFiles(e.target.files);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                className="expenses-btn-sm"
                disabled={saving}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} aria-hidden="true" /> Choose PDF or Image
              </button>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={saving}
                onClick={() => cameraInputRef.current?.click()}
              >
                <Camera size={15} aria-hidden="true" /> Take Receipt Photo
              </button>
            </div>
          </div>

          <div className="expenses-quota-bar" aria-live="polite">
            <span>
              <Paperclip size={13} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Active
              evidence: <strong>{quotaStats.activeCount}</strong> /{' '}
              {DEFAULT_UPLOAD_POLICY.maxFilesPerClaim} files ·{' '}
              <strong>{formatFileBytes(quotaStats.activeBytes)}</strong> /{' '}
              {formatFileBytes(DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim)}
            </span>
            <span>
              {quotaStats.activeCount === 0
                ? 'No receipt attached yet (3-variant No-Receipt Declarations arrive in VS-5)'
                : 'Stored in isolated private R2 bucket'}
            </span>
          </div>

          {uploadProgressText && (
            <div className="expenses-notice" role="status" style={{ marginBottom: 0 }}>
              <span>{uploadProgressText}</span>
            </div>
          )}

          {(storedAttachments.length > 0 || queuedFiles.length > 0) && (
            <div className="expenses-attachment-list">
              {storedAttachments.map((att) => {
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
                          <FileText
                            size={14}
                            aria-hidden="true"
                            style={{ verticalAlign: '-2px', marginRight: '5px' }}
                          />
                          {att.originalFileName}
                        </strong>
                        <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                          <span
                            className={`expenses-badge ${isSuperseded ? 'is-inactive' : 'is-active'}`}
                          >
                            {isSuperseded ? 'Superseded (Retained)' : 'Stored in R2'}
                          </span>
                          <span className="expenses-badge">{kindLabel}</span>
                          <span className="expenses-badge is-inactive">
                            {formatFileBytes(att.sizeBytes)}
                          </span>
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
                      </div>

                      <div className="expenses-row-actions">
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() => setViewerItem({ type: 'stored', attachment: att })}
                        >
                          <Eye size={14} aria-hidden="true" /> Preview
                        </button>
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() =>
                            triggerAuthenticatedDownload({ getIdToken, attachment: att }).catch(
                              (err) => setError(err?.message || 'Could not download file.')
                            )
                          }
                        >
                          <Download size={14} aria-hidden="true" /> Original
                        </button>
                        {!isSuperseded && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={removingAttId === att.id || saving}
                            onClick={() => handleRemoveStoredAttachment(att)}
                          >
                            <Trash2 size={14} aria-hidden="true" />{' '}
                            {removingAttId === att.id
                              ? 'Updating…'
                              : workingClaim?.status === 'returned_for_correction'
                                ? 'Supersede'
                                : 'Remove'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {queuedFiles.map((q) => (
                <div key={q.key} className="expenses-attachment-card">
                  <div className="expenses-attachment-top">
                    <div>
                      <strong style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>
                        <FileText
                          size={14}
                          aria-hidden="true"
                          style={{ verticalAlign: '-2px', marginRight: '5px' }}
                        />
                        {q.file.name}
                      </strong>
                      <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                        <span className="expenses-badge is-uat">Queued to upload</span>
                        <span className="expenses-badge is-inactive">
                          {formatFileBytes(q.file.size)}
                        </span>
                        <span className="expenses-badge is-inactive">{q.mimeType}</span>
                      </div>
                    </div>

                    <div className="expenses-row-actions">
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        onClick={() =>
                          setViewerItem({ type: 'staged', file: q.file, kind: q.kind })
                        }
                      >
                        <Eye size={14} aria-hidden="true" /> Preview
                      </button>
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        disabled={saving}
                        onClick={() => removeQueuedFile(q.key)}
                      >
                        <Trash2 size={14} aria-hidden="true" /> Remove
                      </button>
                    </div>
                  </div>

                  <div className="expenses-attachment-controls">
                    <div className="expenses-field">
                      <label htmlFor={`att-kind-${q.key}`}>Document Type</label>
                      <select
                        id={`att-kind-${q.key}`}
                        value={q.kind}
                        onChange={(e) => updateQueuedFile(q.key, { kind: e.target.value })}
                      >
                        {SELECTABLE_ATTACHMENT_KINDS.map(([k, meta]) => (
                          <option key={k} value={k}>
                            {meta.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="expenses-field">
                      <label htmlFor={`att-line-${q.key}`}>Applies To</label>
                      <select
                        id={`att-line-${q.key}`}
                        value={q.lineKey}
                        onChange={(e) => updateQueuedFile(q.key, { lineKey: e.target.value })}
                      >
                        <option value="">Whole claim</option>
                        {lines.map((l, idx) => (
                          <option key={l.key} value={l.key}>
                            Line item {idx + 1}
                            {l.description ? ` — ${l.description.slice(0, 32)}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </fieldset>

        <div className="expenses-stats" aria-label="Claim totals">
          <div className="expenses-stat">
            <span>Line items</span>
            <strong>{lines.length}</strong>
          </div>
          <div className="expenses-stat">
            <span>Receipts / Files</span>
            <strong>{quotaStats.activeCount}</strong>
          </div>
          <div className="expenses-stat">
            <span>Total GST (AUD)</span>
            <strong>{formatAudCents(computedLines.totalGstCents)}</strong>
          </div>
          <div className="expenses-stat">
            <span>Total Claim Amount (AUD)</span>
            <strong>{formatAudCents(computedLines.totalAmountCents)}</strong>
          </div>
        </div>

        <div className="expenses-row-actions">
          <button
            type="button"
            className="btn alt"
            disabled={saving}
            onClick={() => submitWithMode('draft')}
          >
            <Save size={16} aria-hidden="true" /> {saving ? 'Saving…' : 'Save draft'}
          </button>
          <button type="submit" className="btn" disabled={saving} aria-busy={saving}>
            <Send size={16} aria-hidden="true" />{' '}
            {saving
              ? 'Submitting…'
              : workingClaim?.status === 'returned_for_correction'
                ? 'Resubmit claim'
                : 'Submit claim'}
          </button>
        </div>
      </form>

      {viewerItem && (
        <ExpensesEvidenceViewer
          item={viewerItem}
          getIdToken={getIdToken}
          onClose={() => setViewerItem(null)}
        />
      )}
    </div>
  );
}
