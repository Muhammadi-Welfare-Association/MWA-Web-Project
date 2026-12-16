import React, { useEffect, useRef, useState } from 'react';
import MembershipStripeExcessReview from './MembershipStripeExcessReview.jsx';
import MembershipDuplicateReceipt from './MembershipDuplicateReceipt.jsx';
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100);
function ReturnForm({ item, request, enabled, onDenied }) {
  const [fields, setFields] = useState({
      amount: '',
      reason: '',
      returnedOn: '',
      returnReference: '',
      sourceReference: '',
      authorityReference: '',
      notes: ''
    }),
    [review, setReview] = useState(null),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [result, setResult] = useState(null),
    [denied, setDenied] = useState(false),
    live = useRef(true),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  function change(k, value) {
    setFields((old) => ({ ...old, [k]: value }));
    setReview(null);
    setConfirmed(false);
    retry.current = null;
    setError('');
  }
  function failure(e) {
    if (!live.current) return;
    setError(e.message);
    if ([401, 403].includes(e.status)) {
      setDenied(true);
      onDenied();
      setReview(null);
      setResult(null);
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
      const value = await request('/payments/excess-return-preview', {
        referenceId: item.referenceId,
        ...fields
      });
      if (live.current) {
        setReview(value);
        setConfirmed(false);
        retry.current = null;
      }
    } catch (e) {
      failure(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function record() {
    if (!confirmed || !review || !enabled || !review.enabled) return;
    setBusy(true);
    setError('');
    const body = {
        referenceId: item.referenceId,
        ...fields,
        reviewToken: review.reviewToken,
        confirmed: true,
        originalPayerVerified: true,
        unallocatedFundsVerified: true,
        paymentReturned: true
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      const value = await request('/payments/excess-return-record', {
        ...body,
        operationId: retry.current.id
      });
      if (live.current) {
        setResult(value);
        setReview(null);
        setConfirmed(false);
      }
    } catch (e) {
      failure(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  if (denied)
    return <p role="alert">Your financial access changed. Refresh the membership console.</p>;
  if (result)
    return (
      <div role="status">
        <p>
          Verified return recorded: {money(result.amountCents)}. Remaining unused funds:{' '}
          {money(result.remainingExcessCents)}.
        </p>
        <p>
          No money was transferred by this screen. Membership fees, status and original receipts
          were preserved.
        </p>
        <p>Return audit reference: {result.returnId}</p>
      </div>
    );
  return (
    <details>
      <summary>Review a completed excess return</summary>
      <p>
        Record a return of a cash, EFTPOS or bank transfer payment only after independently
        verifying the actual payment back to the original payer and MWA payment authority. Check
        existing MWA accounts for any other commitments. This screen does not transfer money.
      </p>
      <form onSubmit={preview}>
        <fieldset disabled={busy}>
          <legend>Independent return evidence</legend>
          <label>
            Reason
            <select
              required
              value={fields.reason}
              onChange={(e) => change('reason', e.target.value)}
            >
              <option value="">Choose a reason</option>
              <option value="duplicate">Verified duplicate payment</option>
              <option value="overpayment">Verified overpayment</option>
            </select>
          </label>
          <label>
            Amount actually returned (AUD)
            <input
              required
              inputMode="decimal"
              value={fields.amount}
              onChange={(e) => change('amount', e.target.value)}
            />
          </label>
          <label>
            Actual return date
            <input
              required
              type="date"
              value={fields.returnedOn}
              onChange={(e) => change('returnedOn', e.target.value)}
            />
          </label>
          {[
            ['returnReference', 'Return transaction or receipt reference', 160],
            ['sourceReference', 'Accounts evidence reference', 500],
            ['authorityReference', 'Payment authority or delegation reference', 500],
            ['notes', 'Reconciliation explanation', 1000]
          ].map(([key, label, max]) => (
            <label key={key}>
              {label}
              <input
                required
                value={fields[key]}
                maxLength={max}
                onChange={(e) => change(key, e.target.value)}
              />
            </label>
          ))}
          <p>
            Use evidence references; do not enter bank account numbers, card details or identity
            documents.
          </p>
          <button>Preview verified excess return</button>
        </fieldset>
      </form>
      {review && (
        <div>
          <p>
            Received: {money(review.sourceTotalCents)}. Allocated to dues:{' '}
            {money(review.allocatedCents)}. Previously returned: {money(review.returnedExcessCents)}
            . Unallocated for membership dues: {money(review.availableCents)}.
          </p>
          <p>
            This return: {money(review.amountCents)}. Remaining excess:{' '}
            {money(review.remainingExcessCents)}.
          </p>
          {(!enabled || !review.enabled) && <p>Return recording is not enabled.</p>}
          <label>
            <span>
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{' '}
              I verified the completed return to the original payer, supporting accounts evidence
              and MWA payment authority. I reconciled the existing MWA accounts and these funds are
              not committed to any other charge or purpose. No required membership fee is being
              refunded or waived.
            </span>
          </label>
          <button
            type="button"
            disabled={busy || !confirmed || !enabled || !review.enabled}
            onClick={record}
          >
            Record verified return
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
export default function MembershipExcessReturns({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0),
    [busy, setBusy] = useState(false),
    epoch = useRef(0);
  useEffect(() => {
    const generation = epoch,
      version = ++generation.current,
      control = new AbortController();
    setData(null);
    setError('');
    setBusy(false);
    request('/payments/excess-returns', null, control.signal)
      .then((v) => {
        if (epoch.current === version) setData(v);
      })
      .catch((e) => {
        if (epoch.current === version && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      generation.current++;
      control.abort();
    };
  }, [request, reload]);
  async function more() {
    const version = epoch.current;
    setBusy(true);
    try {
      const value = await request(
        '/payments/excess-returns?after=' + encodeURIComponent(data.next)
      );
      if (epoch.current === version)
        setData((old) => ({ ...value, items: [...old.items, ...value.items] }));
    } catch (e) {
      if (epoch.current === version) {
        setError(e.message);
        if ([401, 403].includes(e.status)) setData(null);
      }
    } finally {
      if (epoch.current === version) setBusy(false);
    }
  }
  return (
    <section className="membership-excess-returns">
      <h3>Duplicate payments and excess returns</h3>
      <p>
        Only verified unused receipt funds may be returned. Required annual fees stay allocated. No
        automatic donation, future-year credit or processing-fee deduction.
      </p>
      <button type="button" onClick={() => setReload((n) => n + 1)}>
        Refresh excess receipt review
      </button>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading receipt review…</p>}
      {data && (
        <>
          {!data.enabled && <p>Verified return recording is not enabled yet.</p>}
          <MembershipStripeExcessReview
            key={'stripe-review:' + reload}
            request={request}
            enabled={data.stripeReviewEnabled === true}
            onDenied={() => {
              setData(null);
              setError('Your financial access changed. Refresh the membership console.');
            }}
          />
          <MembershipDuplicateReceipt
            key={'duplicate:' + reload}
            request={request}
            enabled={data.certificationEnabled === true}
            onDenied={() => {
              setData(null);
              setError('Your financial access changed. Refresh the membership console.');
            }}
            onCertified={(item) =>
              setData((old) =>
                old
                  ? {
                      ...old,
                      items: [item, ...old.items.filter((p) => p.referenceId !== item.referenceId)]
                    }
                  : old
              )
            }
          />
          {!data.items.length && (
            <p>No unused receipt funds on this page. Other receipts may need financial review.</p>
          )}
          {data.items.map((item) => (
            <article key={item.referenceId}>
              <p>Original payment reference ID: {item.referenceId}</p>
              {item.reviewRequired ? (
                <p>Assisted financial review required: {item.reason}</p>
              ) : (
                <>
                  <p>
                    {item.method.toUpperCase()} receipt: {item.reference}. Unallocated for
                    membership dues: {money(item.availableCents)}.
                  </p>
                  {item.providerOnly ? (
                    <p>
                      Completed {item.mode === 'test' ? 'test' : 'live'} provider return recorded.
                      Case: {item.caseId}. This is a historical financial record; no manual return
                      is available.
                    </p>
                  ) : item.availableCents > 0 ? (
                    <ReturnForm
                      key={item.referenceId + ':' + item.returnedExcessCents}
                      item={item}
                      request={request}
                      enabled={data.enabled}
                      onDenied={() => {
                        setData(null);
                        setError('Your financial access changed. Refresh the membership console.');
                      }}
                    />
                  ) : (
                    <p>Verified excess was fully returned. No further return is available.</p>
                  )}
                </>
              )}
            </article>
          ))}
          {data.next && (
            <button type="button" disabled={busy} onClick={more}>
              Review more receipts
            </button>
          )}
        </>
      )}
    </section>
  );
}
