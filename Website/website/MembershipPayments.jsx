import React, { useEffect, useRef, useState } from 'react';
import MembershipExcessReturns from './MembershipExcessReturns.jsx';
import MembershipDailyDues from './MembershipDailyDues.jsx';
import MembershipFeeReview from './MembershipFeeReview.jsx';
import MembershipRenewals from './MembershipRenewals.jsx';
import MembershipRenewalReceipts from './MembershipRenewalReceipts.jsx';
import { PaymentMethodOptions, BankTransferHelp } from './MembershipPaymentMethods.jsx';
const money = (c) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
const receipt = (amount) => ({
  method: 'cash',
  reference: '',
  receivedDate: '',
  sourceTotal: amount,
  allocation: amount
});
export function ManualPayment({
  item,
  request,
  onSaved,
  enabled,
  feeReviewEnabled,
  path = '/payments'
}) {
  const amount = (item.feeSnapshot.totalCents / 100).toFixed(2),
    [rows, setRows] = useState(() => (item.feeSnapshot.totalCents === 0 ? [] : [receipt(amount)])),
    [attested, setAttested] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [preview, setPreview] = useState(null),
    retry = useRef(null);
  const blocked =
    item.stripeStatus && !['closed-unpaid', 'expired-unpaid'].includes(item.stripeStatus);
  function change(index, key, value) {
    setPreview(null);
    setAttested(false);
    setRows((old) => old.map((r, i) => (i === index ? { ...r, [key]: value } : r)));
  }
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const value = {
          applicationId: item.applicationId,
          revision: item.revision,
          receipts: rows,
          paymentVerified: attested,
          ...(preview ? { previewHash: preview.previewHash } : {})
        },
        fingerprint = JSON.stringify(value);
      if (retry.current?.fingerprint !== fingerprint)
        retry.current = { fingerprint, id: crypto.randomUUID() };
      await request(path + '/verify-manual', { ...value, requestId: retry.current.id });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function calculate() {
    setBusy(true);
    setError('');
    setAttested(false);
    setPreview(null);
    try {
      setPreview(
        await request(path + '/manual-preview', {
          applicationId: item.applicationId,
          revision: item.revision,
          receipts: rows
        })
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function close() {
    setBusy(true);
    setError('');
    try {
      await request(path + '/close-stripe', { applicationId: item.applicationId });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>
        {item.name || item.applicationId} · {money(item.feeSnapshot.totalCents)}
      </summary>
      {item.renewal ? (
        <p>
          Annual renewal · {item.feeSnapshot.period.label}. Annual{' '}
          {money(item.originalAnnualFeeCents ?? item.feeSnapshot.annualFeeCents)}; no joining fee.
          Early payment takes effect from {item.feeSnapshot.period.startDate}.
        </p>
      ) : item.reinstatement ? (
        <p>
          Reinstatement dues must be paid in full. Membership remains ceased until an authorised
          office bearer approves reinstatement.
        </p>
      ) : (
        <p>
          EC-approved Ordinary membership · {item.feeSnapshot.period.label}. Annual{' '}
          {money(item.feeSnapshot.annualFeeCents)}; joining{' '}
          {money(item.feeSnapshot.joiningFeeCents)}.
        </p>
      )}
      {blocked && (
        <>
          <p>
            Stripe status: {item.stripeStatus}. Reconcile and close an unpaid checkout before
            recording another payment.
          </p>
          <button disabled={busy} onClick={close} type="button">
            Reconcile Stripe before manual payment
          </button>
        </>
      )}
      {!item.renewal && item.feeReviewRequired && (
        <MembershipFeeReview
          item={item}
          request={request}
          onSaved={onSaved}
          enabled={feeReviewEnabled}
          blocked={!!blocked}
        />
      )}
      {item.paymentReviewRequired && (
        <p>
          Financial or reinstatement review is required before this bill can be paid. Contact the
          authorised membership financial officers.
        </p>
      )}
      {!enabled && <p>Manual payment verification is not enabled yet.</p>}
      <form onSubmit={save}>
        <fieldset
          disabled={
            busy || !enabled || !!blocked || item.feeReviewRequired || item.paymentReviewRequired
          }
        >
          <legend>Verify existing cash, EFTPOS or bank transfer receipts</legend>
          <p>
            Use existing accounts or receipt references. Do not enter card details.{' '}
            {item.dailyWorkflowEnabled
              ? 'Preview receipt dates and amounts before saving. Annual membership principal is allocated first. Partial receipts leave the remaining dues unpaid.'
              : 'Allocations must equal the full approved fee.'}{' '}
            No extra amount becomes a donation.
          </p>
          <BankTransferHelp />
          {rows.map((r, i) => (
            <fieldset key={i}>
              <legend>Receipt {i + 1}</legend>
              <div className="membership-fields">
                <label>
                  Method
                  <select value={r.method} onChange={(e) => change(i, 'method', e.target.value)}>
                    <PaymentMethodOptions />
                  </select>
                </label>
                <label>
                  Existing receipt/accounts reference
                  <input
                    required
                    maxLength={160}
                    value={r.reference}
                    onChange={(e) => change(i, 'reference', e.target.value)}
                  />
                </label>
                <label>
                  Date received
                  <input
                    type="date"
                    required
                    value={r.receivedDate}
                    onChange={(e) => change(i, 'receivedDate', e.target.value)}
                  />
                </label>
                <label>
                  Full verified receipt total · AUD
                  <input
                    required
                    inputMode="decimal"
                    value={r.sourceTotal}
                    onChange={(e) => change(i, 'sourceTotal', e.target.value)}
                  />
                </label>
                <label>
                  Amount allocated to this member · AUD
                  <input
                    required
                    inputMode="decimal"
                    value={r.allocation}
                    onChange={(e) => change(i, 'allocation', e.target.value)}
                  />
                </label>
              </div>
              {rows.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setRows((old) => old.filter((_, j) => i !== j));
                    setAttested(false);
                    setPreview(null);
                  }}
                >
                  Remove receipt
                </button>
              )}
            </fieldset>
          ))}
          {rows.length < 10 && (
            <button
              type="button"
              onClick={() => {
                setRows((old) => [...old, receipt('')]);
                setAttested(false);
                setPreview(null);
              }}
            >
              Add another receipt
            </button>
          )}
          {item.dailyWorkflowEnabled && (
            <>
              <button type="button" onClick={calculate}>
                Preview receipt allocation
              </button>
              {preview && (
                <div role="status">
                  <p>
                    Receipts: {money(preview.receiptCents)}. Late fee after waiver:{' '}
                    {money(preview.lateFeeCents)}. EC-waived: {money(preview.waivedLateFeeCents)}.
                    Remaining dues: {money(preview.remainingCents)}.
                  </p>
                  {preview.principalPaidOn && (
                    <p>
                      Annual membership principal fully received on {preview.principalPaidOn}; daily
                      accrual stops on that date, or earlier at cessation.
                    </p>
                  )}
                  <p>
                    {preview.fullyPaidAfter
                      ? 'These receipts clear the calculated dues.'
                      : 'These receipts are a partial payment. Full financial clearance waits until remaining dues are paid or late fees are EC-waived.'}
                  </p>
                </div>
              )}
            </>
          )}
          <label>
            <span>
              <input
                required
                type="checkbox"
                checked={attested}
                onChange={(e) => setAttested(e.target.checked)}
              />{' '}
              {item.dailyWorkflowEnabled
                ? 'I checked MWA receipt evidence and confirm these allocations and actual receipt dates. Any remaining dues are still unpaid.'
                : item.renewal
                  ? 'I checked MWA receipt evidence and confirm the full annual renewal fee was received. Early payment takes effect from the new period start.'
                  : item.reinstatement
                    ? "I checked the payment against MWA's accounts/receipt evidence and confirm these reinstatement dues were received. This does not approve reinstatement."
                    : "I checked the payment against MWA's accounts/receipt evidence and confirm these allocations have been received and may activate this approved membership."}
            </span>
          </label>
          <button disabled={!attested || (item.dailyWorkflowEnabled && !preview)}>
            {item.renewal
              ? 'Verify annual renewal payment'
              : item.reinstatement
                ? 'Verify reinstatement dues payment'
                : 'Verify payment and activate membership'}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
export default function MembershipPayments({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    setData(null);
    setError('');
    request('/payments', null, abort.signal)
      .then((v) => {
        if (active) setData(v);
      })
      .catch((e) => {
        if (active && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      active = false;
      abort.abort();
    };
  }, [request, reload]);
  async function more() {
    try {
      const value = await request('/payments?after=' + encodeURIComponent(data.next));
      setData((old) => ({ ...value, items: [...old.items, ...value.items] }));
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <section>
      <h2>Membership payments</h2>
      <p>
        The President, Secretary and Treasurer can verify received payments and activate approved
        memberships. Super Admin also has access. EC approval must be recorded first.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading payments…</p>}
      {data && (
        <>
          <button type="button" onClick={() => setReload((n) => n + 1)}>
            Refresh payments
          </button>
          {!data.items.length && <p>No approved applications awaiting payment.</p>}
          {data.items.map((item) => (
            <ManualPayment
              key={item.applicationId + ':' + item.revision + ':' + item.stripeStatus}
              item={item}
              request={request}
              enabled={data.manualEnabled}
              feeReviewEnabled={data.feeReviewEnabled}
              onSaved={() => setReload((n) => n + 1)}
            />
          ))}
          {data.next && (
            <button type="button" onClick={more}>
              Load more payments
            </button>
          )}
        </>
      )}
      <MembershipExcessReturns request={request} />
      <MembershipDailyDues request={request} />
      <MembershipRenewals request={request} />
      <MembershipRenewalReceipts request={request} ManualPayment={ManualPayment} />
    </section>
  );
}
