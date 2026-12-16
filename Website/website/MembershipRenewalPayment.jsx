import React, { useEffect, useState } from 'react';
import MembershipPayment from './MembershipPayment.jsx';
const money = (c) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
export default function MembershipRenewalPayment({ data, onUpdated }) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    const until = Date.parse(data?.quoteValidUntil);
    if (!Number.isFinite(until)) return;
    const expire = () => {
      setExpired(true);
    };
    const delay = until - Date.now();
    if (delay <= 0) {
      expire();
      return;
    }
    const timer = setTimeout(expire, Math.min(delay, 2147483647));
    return () => clearTimeout(timer);
  }, [data]);
  if (!data) return null;
  if (data.status === 'review-required')
    return (
      <section aria-label="Annual renewal payment">
        <h3>Annual renewal needs review</h3>
        <p>
          Please contact the Membership Secretary or Treasurer to reconcile your renewal record
          before paying again.
        </p>
      </section>
    );
  return (
    <section aria-label="Annual renewal payment">
      <h3>Annual renewal · {data.period.label}</h3>
      <p>
        Period: {data.period.startDate} to {data.period.endDate}. Annual fee:{' '}
        {money(data.annualFeeCents)}. No joining fee applies.
      </p>
      {data.status === 'paid-ahead' ? (
        <>
          <p>Your renewal payment is verified. The renewed period begins on {data.startsOn}.</p>
          <p>Your current membership year, original joining date and tenure are unchanged.</p>
        </>
      ) : (
        <>
          <p>
            Your issued annual renewal is awaiting verified payment. Payment before the new period
            begins will take effect from {data.startsOn}.
          </p>
          {Number.isSafeInteger(data.principalDueCents) && (
            <>
              <p>
                Annual membership fee received: {money(data.principalPaidCents)}. Annual fee
                remaining: {money(data.principalDueCents)}.
              </p>
              <p>
                Late fee remaining: {money(data.lateFeeDueCents)}. EC-waived late fee:{' '}
                {money(data.waivedLateFeeCents)}. Total remaining dues: {money(data.totalCents)}.
              </p>
              {data.quoteAsOf && (
                <p>
                  Calculated as at {data.quoteAsOf} (Sydney). Daily fees stop when the annual
                  membership fee is fully received, or at cessation. Full financial clearance
                  requires the late fee to be paid or EC-waived.
                </p>
              )}
            </>
          )}
          {expired ? (
            <>
              <p role="status">This daily fee quote has expired. Refresh the dues before paying.</p>
              <button type="button" onClick={onUpdated}>
                Refresh renewal dues
              </button>
            </>
          ) : (
            <MembershipPayment
              methods={data.methods}
              onUpdated={onUpdated}
              namespace="/renewal/payment"
              renewal
            />
          )}
        </>
      )}
    </section>
  );
}
