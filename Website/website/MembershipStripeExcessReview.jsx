import React, { useEffect, useRef, useState } from 'react';
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100);
export default function MembershipStripeExcessReview({ request, enabled, onDenied }) {
  const [applicationId, setApplicationId] = useState(''),
    [result, setResult] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function inspect(e) {
    e.preventDefault();
    if (!enabled) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const value = await request('/payments/stripe-excess-inspect', { applicationId });
      if (live.current) setResult(value);
    } catch (e) {
      if (live.current) {
        setError(e.message);
        if ([401, 403].includes(e.status)) onDenied();
      }
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <details>
      <summary>Inspect a completed Stripe duplicate return</summary>
      <p>
        Read-only review of a completed provider refund. The original membership fee must already be
        independently paid. This screen does not request or record a refund.
      </p>
      {!enabled && <p>Stripe return inspection is not enabled.</p>}
      <form onSubmit={inspect}>
        <fieldset disabled={busy || !enabled}>
          <label>
            Paid application reference
            <input
              required
              maxLength={160}
              value={applicationId}
              onChange={(e) => {
                setApplicationId(e.target.value);
                setResult(null);
                setError('');
              }}
            />
          </label>
          <button>Inspect provider return evidence</button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div role="status">
          <p>
            {result.mode === 'test'
              ? 'Stripe test evidence — no live return verified.'
              : 'Stripe live provider evidence.'}
          </p>
          <p>
            Provider returned: {money(result.returnedCents)} of separate duplicate funds received:{' '}
            {money(result.sourceTotalCents)}.
          </p>
          <p>
            The provider evidence was inspected only. No return record or membership change was
            made. Complete independent accounts and payment-authority reconciliation before
            recording any return.
          </p>
          <ul>
            {result.refunds.map((item) => (
              <li key={item.refundId}>
                {money(item.amountCents)} returned {item.returnedAt}: {item.status}
              </li>
            ))}
          </ul>
          <details>
            <summary>Provider audit references</summary>
            <p>
              Session: {result.sessionId}. Charge: {result.chargeId}. Payment: {result.reference}.
            </p>
            {result.refunds.map((item) => (
              <p key={item.refundId}>Refund: {item.refundId}</p>
            ))}
          </details>
        </div>
      )}
    </details>
  );
}
