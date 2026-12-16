import React from 'react';
const date = (value) =>
  new Date(value + 'T12:00:00Z').toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Australia/Sydney'
  });
export default function MembershipRenewal({ data }) {
  if (!data) return null;
  if (data.status === 'fee-exempt')
    return (
      <section className="membership-renewal" aria-label="Annual membership renewal">
        <h3>Annual renewal</h3>
        <p>Honorary membership is fee-exempt. No Ordinary annual renewal fee applies.</p>
      </section>
    );
  return (
    <section className="membership-renewal" aria-label="Annual membership renewal">
      <h3>Annual renewal · {data.period?.label}</h3>
      {data.opensOn && (
        <p>
          Renewals for the year starting {date(data.period.startDate)} open on {date(data.opensOn)},{' '}
          {data.openingDaysBeforeYearEnd} calendar days before the current financial year ends.
        </p>
      )}
      {data.status === 'scheduled' && (
        <p>
          {data.daysUntilOpen} {data.daysUntilOpen === 1 ? 'day' : 'days'} until renewal opens.
        </p>
      )}
      {data.status === 'open' && (
        <p>
          The renewal window is open. Payment instructions will be shown here after your renewal has
          been issued.
        </p>
      )}
      {data.status === 'issued-awaiting-payment' && (
        <p>
          Your annual renewal bill has been issued for the period shown. Payment is awaiting
          verification. Please contact MWA about payment arrangements; avoid paying twice if a
          receipt is already being reconciled.
        </p>
      )}
      {data.status === 'current-year-review-required' && (
        <p>
          Your current year's payment needs review. Please contact the Membership Secretary before
          arranging next year's renewal.
        </p>
      )}
      {data.status === 'next-period-review-required' && (
        <p>
          A record for next year's membership already exists. Please check it with the office before
          making another payment.
        </p>
      )}
      {Number.isSafeInteger(data.annualFeeCents) && (
        <p>
          {data.issued
            ? 'Issued annual renewal fee: '
            : 'Annual fee preview for this renewal year: '}
          {new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(
            data.annualFeeCents / 100
          )}
          . No joining fee applies to renewal.
        </p>
      )}
      {data.asOf && !data.issued && (
        <p>
          Fee policy checked on{' '}
          {new Date(data.asOf).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney' })}. The
          fee is confirmed when your renewal is issued.
        </p>
      )}
      <p>
        Early renewal does not change the current membership year, verified payments or eligibility.
      </p>
    </section>
  );
}
