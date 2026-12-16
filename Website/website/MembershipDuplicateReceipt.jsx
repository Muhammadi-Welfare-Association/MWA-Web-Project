import React, { useEffect, useRef, useState } from 'react';
import { PaymentMethodOptions } from './MembershipPaymentMethods.jsx';
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100);
export default function MembershipDuplicateReceipt({ request, enabled, onCertified, onDenied }) {
  const [fields, setFields] = useState({
      primaryMethod: '',
      primaryReference: '',
      method: '',
      reference: '',
      sourceTotal: '',
      receivedDate: '',
      sourceReference: '',
      authorityReference: '',
      notes: ''
    }),
    [review, setReview] = useState(null),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [result, setResult] = useState(null),
    live = useRef(true),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  function change(key, value) {
    setFields((old) => ({ ...old, [key]: value }));
    setReview(null);
    setConfirmed(false);
    setError('');
    retry.current = null;
  }
  function fail(e) {
    if (!live.current) return;
    setError(e.message);
    if ([401, 403].includes(e.status)) {
      setReview(null);
      setResult(null);
      onDenied();
    } else if (e.status === 409) {
      setReview(null);
      setConfirmed(false);
      retry.current = null;
    }
  }
  async function preview(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const value = await request('/payments/duplicate-receipt-preview', fields);
      if (live.current) {
        setReview(value);
        setConfirmed(false);
        retry.current = null;
      }
    } catch (e) {
      fail(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function certify() {
    if (!review || !confirmed || !enabled || !review.enabled) return;
    setBusy(true);
    setError('');
    const body = {
        ...fields,
        reviewToken: review.reviewToken,
        confirmed: true,
        fundsReceivedVerified: true,
        originalPayerVerified: true,
        duplicatePurposeVerified: true
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      const value = await request('/payments/duplicate-receipt-certify', {
        ...body,
        operationId: retry.current.id
      });
      if (live.current) {
        setResult(value);
        setReview(null);
        setConfirmed(false);
        onCertified(value);
      }
    } catch (e) {
      fail(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <details>
      <summary>Verify a separately received duplicate receipt</summary>
      <p>
        Use this only when a second cash, EFTPOS or bank transfer receipt was actually received and
        the original membership payment and actual dues are independently verified. This records
        received funds; it does not transfer money or allocate another fee.
      </p>
      {!enabled && <p>Duplicate receipt certification is not enabled.</p>}
      {result ? (
        <div role="status">
          <p>
            Duplicate receipt certified. Received: {money(result.sourceTotalCents)}. Current unused
            balance: {money(result.availableCents)}.
          </p>
          <p>
            Receipt reference ID: {result.referenceId}. Review its completed return separately
            below.
          </p>
        </div>
      ) : (
        <>
          <form onSubmit={preview}>
            <fieldset disabled={busy}>
              <legend>Separate physical receipt and original paid source</legend>
              {[
                ['primaryMethod', 'Original paid receipt method'],
                ['method', 'Duplicate receipt method']
              ].map(([key, label]) => (
                <label key={key}>
                  {label}
                  <select
                    aria-label={label}
                    required
                    value={fields[key]}
                    onChange={(e) => change(key, e.target.value)}
                  >
                    <option value="">Choose the actual method</option>
                    <PaymentMethodOptions />
                  </select>
                </label>
              ))}
              {[
                ['primaryReference', 'Original paid receipt reference', 160],
                ['reference', 'Separate duplicate receipt reference', 160],
                ['sourceTotal', 'Duplicate amount actually received (AUD)', 32],
                ['sourceReference', 'Received-funds evidence reference', 500],
                ['authorityReference', 'Receipt verification authority reference', 500],
                ['notes', 'Duplicate reconciliation explanation', 1000]
              ].map(([key, label, max]) => (
                <label key={key}>
                  {label}
                  <input
                    required
                    value={fields[key]}
                    maxLength={max}
                    inputMode={key === 'sourceTotal' ? 'decimal' : undefined}
                    onChange={(e) => change(key, e.target.value)}
                  />
                </label>
              ))}
              <label>
                Duplicate receipt date
                <input
                  type="date"
                  required
                  value={fields.receivedDate}
                  onChange={(e) => change('receivedDate', e.target.value)}
                />
              </label>
              <p>
                Use existing accounts references. Do not enter bank/card details or identity
                documents.
              </p>
              <button>Preview duplicate receipt certification</button>
            </fieldset>
          </form>
          {review && (
            <div>
              <p>
                Original receipt: {review.primaryReference}. Allocated to verified dues:{' '}
                {money(review.primaryAllocatedCents)}.
              </p>
              <p>
                Separate duplicate received: {money(review.totalCents)}. New fee allocation:{' '}
                {money(review.feeAllocationCents)}. Funds remain reserved for return.
              </p>
              {(!enabled || !review.enabled) && (
                <p>
                  Certification is disabled until both manual receipt verification and excess-return
                  recording are enabled.
                </p>
              )}
              <label>
                <span>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{' '}
                  I independently verified actual receipt of these separate duplicate funds, the
                  original payer, supporting accounts evidence and verification authority. These
                  funds are not committed to another MWA charge or purpose. No payment, donation or
                  future-year credit is being created.
                </span>
              </label>
              <button
                type="button"
                disabled={busy || !confirmed || !enabled || !review.enabled}
                onClick={certify}
              >
                Certify received duplicate
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
