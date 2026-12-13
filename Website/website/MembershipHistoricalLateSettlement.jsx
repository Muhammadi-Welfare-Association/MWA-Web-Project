import React, { useEffect, useRef, useState } from 'react';
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100);
export default function MembershipHistoricalLateSettlement({
  periodId,
  request,
  enabled,
  onDenied,
  onSaved
}) {
  const [fields, setFields] = useState({
      mode: 'receipt',
      method: 'cash',
      reference: '',
      sourceTotal: '',
      allocation: '',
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
    operation = useRef(null),
    live = useRef(true);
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
    operation.current = null;
  }
  function body() {
    if (!operation.current) operation.current = crypto.randomUUID();
    return {
      periodId,
      operationId: operation.current,
      receipts:
        fields.mode === 'waiver'
          ? []
          : [
              Object.fromEntries(
                ['method', 'reference', 'sourceTotal', 'allocation', 'receivedDate'].map((k) => [
                  k,
                  fields[k]
                ])
              )
            ],
      ...Object.fromEntries(
        ['sourceReference', 'authorityReference', 'notes'].map((k) => [k, fields[k]])
      )
    };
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
      operation.current = null;
    }
  }
  async function preview(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const value = await request('/payments/historical-late-preview', body());
      if (live.current) {
        setReview(value);
        setConfirmed(false);
      }
    } catch (e) {
      fail(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function record() {
    if (!review || !confirmed || !enabled || !review.enabled) return;
    setBusy(true);
    setError('');
    try {
      const value = await request('/payments/historical-late-record', {
        ...body(),
        reviewToken: review.reviewToken,
        confirmed: true,
        fundsVerified: true,
        unallocatedFundsVerified: true,
        paymentAuthorityVerified: true
      });
      if (live.current) {
        setResult(value);
        setReview(null);
        setConfirmed(false);
      }
    } catch (e) {
      fail(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <details className="membership-historical">
      <summary>Reconcile past late-fee balance</summary>
      <p>
        The annual principal must already have been received before cessation. This settles only the
        past financial balance. Current-year membership, renewal or reinstatement requires separate
        review.
      </p>
      {!enabled && <p>Historical late-only reconciliation is not enabled.</p>}
      {result ? (
        <div role="status">
          <p>
            Past financial reconciliation recorded: {money(result.amountCents)}.{' '}
            {result.fullySettled
              ? 'Recorded as a full settlement.'
              : 'Recorded as a partial settlement. Refresh dues for the current balance.'}
          </p>
          <p>
            Current membership status, original principal, receipt date, standing history and
            account were preserved. No membership was activated.
          </p>
          <p>Financial decision: {result.decisionId}</p>
          <button type="button" onClick={onSaved}>
            Refresh recorded dues
          </button>
        </div>
      ) : (
        <>
          <form onSubmit={preview}>
            <fieldset disabled={busy}>
              <legend>Past financial evidence</legend>
              <label>
                Reconciliation method
                <select value={fields.mode} onChange={(e) => change('mode', e.target.value)}>
                  <option value="receipt">Record an actual late-fee receipt</option>
                  <option value="waiver">Finalise an existing paid or EC-waived balance</option>
                </select>
              </label>
              {fields.mode === 'receipt' && (
                <>
                  <label>
                    Historical receipt method
                    <select
                      value={fields.method}
                      onChange={(e) => change('method', e.target.value)}
                    >
                      <option value="cash">Cash</option>
                      <option value="eftpos">EFTPOS</option>
                    </select>
                  </label>
                  {[
                    ['reference', 'Historical receipt reference', 160],
                    ['sourceTotal', 'Historical receipt total (AUD)', 32],
                    ['allocation', 'Allocate to past late fee (AUD)', 32]
                  ].map(([key, label, max]) => (
                    <label key={key}>
                      {label}
                      <input
                        required
                        maxLength={max}
                        inputMode={key === 'reference' ? undefined : 'decimal'}
                        value={fields[key]}
                        onChange={(e) => change(key, e.target.value)}
                      />
                    </label>
                  ))}
                  <label>
                    Historical receipt date
                    <input
                      required
                      type="date"
                      value={fields.receivedDate}
                      onChange={(e) => change('receivedDate', e.target.value)}
                    />
                  </label>
                </>
              )}
              {[
                ['sourceReference', 'Historical accounts evidence'],
                ['authorityReference', 'Historical reconciliation authority'],
                ['notes', 'Historical late-fee explanation']
              ].map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    required
                    maxLength={500}
                    value={fields[key]}
                    onChange={(e) => change(key, e.target.value)}
                  />
                </label>
              ))}
              <p>
                Use existing accounts references. Do not enter bank/card details or identity
                documents. This form cannot waive any fee; an EC late-fee waiver must already be
                recorded.
              </p>
              <button>Preview past late-fee reconciliation</button>
            </fieldset>
          </form>
          {review && (
            <div>
              <p>
                Original principal received: {money(review.principalPaidCents)} on{' '}
                {review.principalPaidOn}. Past late fee before this record:{' '}
                {money(review.lateFeeDueCents)}.
              </p>
              <p>
                New verified allocation: {money(review.amountCents)}. Remaining past late fee:{' '}
                {money(review.remainingCents)}. EC-waived: {money(review.waivedLateFeeCents)}.
              </p>
              <label>
                <span>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{' '}
                  I verified the actual received funds or existing EC waiver, independent accounts
                  evidence, unallocated source funds and existing reconciliation authority. Only
                  this past financial balance will change.
                </span>
              </label>
              <button
                type="button"
                disabled={busy || !confirmed || !enabled || !review.enabled}
                onClick={record}
              >
                Record past late-fee reconciliation
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
