import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Save, Send, ShieldAlert, Trash2 } from 'lucide-react';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  SETTLEMENT_MODE_META,
  centsToInputString,
  computeGst10Cents,
  formatAudCents,
  parseAudDollarsToCents
} from './expenses-model.mjs';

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
  portfolios = [],
  categories = DEFAULT_EXPENSE_CATEGORIES,
  displayName = '',
  initialClaim = null,
  initialLineItems = null,
  onSaved,
  onCancelEdit,
  onOpenBankDetails
}) {
  const safeCategories = categories.length ? categories : DEFAULT_EXPENSE_CATEGORIES;

  const [events, setEvents] = useState([]);
  const [ownPayeeStatus, setOwnPayeeStatus] = useState(null);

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

  function updateLine(key, patch) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function addLine() {
    setLines((prev) => [...prev, makeEmptyLine(safeCategories)]);
  }

  function removeLine(key) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));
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
    try {
      const isResubmit =
        initialClaim?.id && initialClaim.status === 'returned_for_correction' && mode === 'submit';
      const endpoint = isResubmit ? `claims/${initialClaim.id}/resubmit` : 'claims';
      const result = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          claimId: initialClaim?.id || null,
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
          expectedVersion: initialClaim ? Number(initialClaim.version) : null,
          idempotencyKey: makeIdempotencyKey(`claim-${mode}`)
        })
      });

      const savedClaim = result.claim;
      setNotice(
        mode === 'draft'
          ? `Saved draft ${savedClaim?.claimNumber || ''} (${formatAudCents(savedClaim?.totalAmountCents ?? 0)}).`
          : `Submitted claim ${savedClaim?.claimNumber || ''} (${formatAudCents(savedClaim?.totalAmountCents ?? 0)}).`
      );
      if (!initialClaim) {
        setDescription('');
        setSupplierName('');
        setInvoiceNumber('');
        setPaymentMethodNote('');
        setEventId('');
        setLines([makeEmptyLine(safeCategories)]);
      }
      onSaved?.(result, mode);
    } catch (err) {
      setError(err?.message || 'Could not save expense claim.');
    } finally {
      setSaving(false);
    }
  }

  const isEditing = Boolean(initialClaim?.id);

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>{isEditing ? `Edit Claim ${initialClaim.claimNumber}` : 'New Expense Claim'}</h2>
          <p>
            Choose a settlement mode, add one or more AUD line items, and save as draft or submit
            for review. All currency totals use exact integer cents.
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
                  className="expenses-check-row"
                  style={{
                    border: active ? '2px solid var(--primary)' : '1px solid var(--line)',
                    borderRadius: '12px',
                    padding: '12px',
                    background: active
                      ? 'color-mix(in srgb, var(--primary) 8%, var(--surface))'
                      : 'var(--paper)'
                  }}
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

        <div className="expenses-stats" aria-label="Claim totals">
          <div className="expenses-stat">
            <span>Line items</span>
            <strong>{lines.length}</strong>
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
              : initialClaim?.status === 'returned_for_correction'
                ? 'Resubmit claim'
                : 'Submit claim'}
          </button>
        </div>
      </form>
    </div>
  );
}
