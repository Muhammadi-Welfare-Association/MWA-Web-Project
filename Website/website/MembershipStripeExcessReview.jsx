import React, { useEffect, useRef, useState } from 'react';
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100);
export default function MembershipStripeExcessReview({ request, enabled, onDenied }) {
  const [applicationId, setApplicationId] = useState(''),
    [result, setResult] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [recordFields, setRecordFields] = useState({
      sourceReference: '',
      authorityReference: '',
      notes: ''
    }),
    [confirmed, setConfirmed] = useState(false),
    [recordResult, setRecordResult] = useState(null),
    retry = useRef(null),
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
    setConfirmed(false);
    setRecordResult(null);
    retry.current = null;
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
  async function record(e) {
    e.preventDefault();
    if (!result || !enabled || !result.recordEnabled || result.recorded || !confirmed) return;
    setBusy(true);
    setError('');
    const body = {
        applicationId,
        reviewToken: result.reviewToken,
        ...recordFields,
        confirmed: true,
        originalPayerVerified: true,
        unallocatedFundsVerified: true,
        paymentAuthorityVerified: true
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      const value = await request('/payments/stripe-excess-record', {
        ...body,
        operationId: retry.current.id
      });
      if (live.current) {
        setRecordResult(value);
        setResult((old) => ({ ...old, recorded: true, caseId: value.caseId }));
        setConfirmed(false);
      }
    } catch (e) {
      if (live.current) {
        setError(e.message);
        if ([401, 403].includes(e.status)) {
          setResult(null);
          setRecordResult(null);
          onDenied();
        } else if (e.status === 409) {
          setResult(null);
          setConfirmed(false);
          retry.current = null;
        }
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
        independently paid. Inspection does not request or record a refund. Completed full duplicate
        returns may be recorded separately when enabled and independently reconciled.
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
                setRecordResult(null);
                setConfirmed(false);
                retry.current = null;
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
            {result.recorded
              ? 'A completed provider return record exists. Membership fees and standing were preserved.'
              : 'The provider evidence was inspected only. No return record or membership change was made. Complete independent accounts and payment-authority reconciliation before recording any return.'}
          </p>
          {recordResult && (
            <p>
              Completed {recordResult.mode === 'test' ? 'test evidence' : 'provider return'} record
              saved. Case: {recordResult.caseId}. No money was transferred by this screen.
            </p>
          )}
          {result.recorded && <p>Recorded case: {result.caseId}</p>}
          {!result.recorded && result.returnedCents !== result.sourceTotalCents && (
            <p>
              Partial returns remain under provider reconciliation until all duplicate funds have
              been successfully returned.
            </p>
          )}
          {!result.recorded &&
            result.returnedCents === result.sourceTotalCents &&
            !result.recordEnabled && <p>Completed provider return recording is not enabled.</p>}
          {!result.recorded &&
            result.returnedCents === result.sourceTotalCents &&
            result.recordEnabled && (
              <form onSubmit={record}>
                <fieldset disabled={busy}>
                  <legend>Independent accounts reconciliation</legend>
                  {[
                    ['sourceReference', 'Provider return accounts evidence'],
                    ['authorityReference', 'Provider return payment authority'],
                    ['notes', 'Provider duplicate reconciliation explanation']
                  ].map(([key, label]) => (
                    <label key={key}>
                      {label}
                      <input
                        required
                        maxLength={500}
                        value={recordFields[key]}
                        onChange={(e) => {
                          setRecordFields((old) => ({ ...old, [key]: e.target.value }));
                          setConfirmed(false);
                          retry.current = null;
                        }}
                      />
                    </label>
                  ))}
                  <label>
                    <span>
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />{' '}
                      I verified the completed return to the original payer, independent accounts
                      evidence and existing payment authority. These duplicate funds are not
                      committed to any other MWA charge or purpose. The valid membership fee stays
                      paid.
                    </span>
                  </label>
                  <button disabled={busy || !confirmed}>Record completed provider return</button>
                </fieldset>
              </form>
            )}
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
