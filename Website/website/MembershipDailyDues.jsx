import MembershipHistoricalLateSettlement from './MembershipHistoricalLateSettlement.jsx';
import React, { useEffect, useRef, useState } from 'react';
const money = (n) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100);
function LateFeeWaiver({ periodId, request, onSaved, onDenied }) {
  const [quote, setQuote] = useState(null),
    [amount, setAmount] = useState(''),
    [reference, setReference] = useState(''),
    [notes, setNotes] = useState(''),
    [approved, setApproved] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    retry = useRef(null),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function preview() {
    setBusy(true);
    setError('');
    setQuote(null);
    setApproved(false);
    try {
      const v = await request('/payments/late-fee-waiver-preview', { periodId });
      if (!mounted.current) return;
      setQuote(v);
      setAmount(((v.quote.waivedLateFeeCents || 0) / 100).toFixed(2));
    } catch (e) {
      if (mounted.current) {
        setError(e.message);
        if ([401, 403].includes(e.status)) {
          setQuote(null);
          onDenied();
        }
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = {
          periodId,
          sourceHash: quote.sourceHash,
          waivedLateFee: amount,
          ecApproved: approved,
          ecApprovalReference: reference,
          notes
        },
        fingerprint = JSON.stringify(body);
      if (retry.current?.fingerprint !== fingerprint)
        retry.current = { fingerprint, id: crypto.randomUUID() };
      await request('/payments/late-fee-waiver', { ...body, operationId: retry.current.id });
      if (!mounted.current) return;
      setQuote(null);
      onSaved();
    } catch (e) {
      if (mounted.current) {
        setError(e.message);
        if ([401, 403].includes(e.status)) {
          setQuote(null);
          onDenied();
        }
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <details>
      <summary>Record EC-approved late-fee waiver</summary>
      <p>
        Annual membership fees cannot be waived. Record the total approved waiver for this period,
        its EC reference and reason. Paid late fees require separate refund review.
      </p>
      <button type="button" disabled={busy} onClick={preview}>
        Review waiver limits
      </button>
      {quote && (
        <form onSubmit={save}>
          <fieldset disabled={busy || !quote.enabled}>
            <legend>EC waiver evidence</legend>
            <p>
              Maximum unpaid late fee that may be waived: {money(quote.quote.maximumECWaiverCents)}.
            </p>
            <label>
              Total EC-approved late-fee waiver · AUD
              <input
                required
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setApproved(false);
                }}
              />
            </label>
            <label>
              EC approval reference
              <input
                required
                maxLength={500}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  setApproved(false);
                }}
              />
            </label>
            <label>
              Reason and evidence
              <textarea
                required
                maxLength={1200}
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                  setApproved(false);
                }}
              />
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  required
                  checked={approved}
                  onChange={(e) => setApproved(e.target.checked)}
                />{' '}
                I checked EC approval for this late-fee-only waiver.
              </span>
            </label>
            <button disabled={!approved}>Save EC waiver</button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
export default function MembershipDailyDues({ request }) {
  const [data, setData] = useState(null),
    [member, setMember] = useState(''),
    [result, setResult] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true),
    epoch = useRef(0);
  useEffect(() => {
    live.current = true;
    const c = new AbortController(),
      n = ++epoch.current;
    request('/payments/daily-dues-members', null, c.signal)
      .then((v) => {
        if (live.current && n === epoch.current) setData(v);
      })
      .catch((e) => {
        if (live.current && n === epoch.current && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      live.current = false;
      c.abort();
    };
  }, [request]);
  function accessChanged() {
    epoch.current++;
    setData(null);
    setResult(null);
    setMember('');
    setBusy(false);
    setError('Your financial access changed. Refresh the membership console.');
  }
  async function load(e) {
    e?.preventDefault();
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const v = await request(
        '/payments/daily-dues-preview?membershipId=' + encodeURIComponent(member)
      );
      if (live.current && n === epoch.current) setResult(v);
    } catch (e) {
      if (live.current && n === epoch.current) setError(e.message);
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  async function more() {
    const n = epoch.current;
    setBusy(true);
    setError('');
    try {
      const v = await request(
        '/payments/daily-dues-members?after=' + encodeURIComponent(data.next)
      );
      if (live.current && n === epoch.current)
        setData((old) => (old ? { ...v, items: [...old.items, ...v.items] } : old));
    } catch (e) {
      if (live.current && n === epoch.current) setError(e.message);
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  return (
    <section>
      <h3>Daily late-fee and dues preview</h3>
      <p>
        July is the grace period. Daily late fees start on 1 August, using the approved rate for the
        original renewal bill. Accrual stops at cessation; the accrued debt remains payable. A
        preview does not collect payment or change a bill.
      </p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <form onSubmit={load}>
            <label>
              Member
              <select
                aria-label="Member for daily dues"
                required
                value={member}
                onChange={(e) => {
                  epoch.current++;
                  setMember(e.target.value);
                  setResult(null);
                  setBusy(false);
                }}
              >
                <option value="">Choose a member</option>
                {data.items.map((m) => (
                  <option key={m.membershipId} value={m.membershipId}>
                    {m.name} · {m.membershipNumber} · {m.status}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy}>Calculate recorded dues</button>
          </form>
          {data.next && (
            <button type="button" disabled={busy} onClick={more}>
              Load more members
            </button>
          )}
        </>
      )}
      {busy && <p role="status">Calculating dues…</p>}
      {result && (
        <>
          <p>
            Calculated as at {result.asOfDate} (Sydney). No late fee applies to the July grace
            period.
          </p>
          {result.items.map((p) =>
            p.state === 'calculated' ? (
              <article key={p.periodId}>
                <h4>{p.periodLabel}</h4>
                <p>
                  Outstanding membership fee: {money(p.principalCents)}. Daily late fee:{' '}
                  {money(p.dailyRateCents)} × {p.chargeableDays} days ={' '}
                  {money(p.grossLateFeeCents ?? p.lateFeeCents)}.
                </p>
                <p>
                  Late fee paid: {money(p.lateFeePaidCents || 0)}. EC-waived:{' '}
                  {money(p.waivedLateFeeCents || 0)}. Remaining late fee: {money(p.lateFeeCents)}.
                </p>
                {p.chargeableDays > 0 ? (
                  <p>
                    Chargeable days: {p.firstChargeDate} through {p.assessedThrough}. Accrual ends
                    no later than 30 September.
                  </p>
                ) : (
                  <p>No chargeable days after the July grace period.</p>
                )}
                <p>Total dues: {money(p.totalDueCents)}.</p>
                {p.historicalLateOnly && (
                  <MembershipHistoricalLateSettlement
                    key={
                      'historical:' +
                      p.periodId +
                      ':' +
                      p.totalDueCents +
                      ':' +
                      p.waivedLateFeeCents
                    }
                    periodId={p.periodId}
                    request={request}
                    enabled={result.historicalLateEnabled === true}
                    onDenied={accessChanged}
                    onSaved={() => load()}
                  />
                )}
                {result.collectionEnabled && (
                  <LateFeeWaiver
                    key={result.asOfDate + ':' + p.totalDueCents + ':' + p.waivedLateFeeCents}
                    periodId={p.periodId}
                    request={request}
                    onSaved={() => load()}
                    onDenied={accessChanged}
                  />
                )}
              </article>
            ) : (
              <p key={p.periodId} role="status">
                {p.periodLabel || 'Recorded period'}: Original fee or receipt evidence needs review.
              </p>
            )
          )}
          {result.complete ? (
            <p>Total recorded dues: {money(result.totalDueCents)}.</p>
          ) : (
            <p>A complete payable total is unavailable until the held periods are reviewed.</p>
          )}
          {!result.collectionEnabled && (
            <p>
              Nonzero daily late-fee collection is not enabled yet. Reconcile the approved
              assessment before taking payment.
            </p>
          )}
        </>
      )}
    </section>
  );
}
