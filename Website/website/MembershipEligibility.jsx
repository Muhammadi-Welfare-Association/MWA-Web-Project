import React, { useEffect, useState } from 'react';
const titles = {
  voting: 'Eligible to vote',
  ecElectionVoting: 'Eligible to vote in EC elections',
  officeHolding: 'Eligible to hold office'
};
const reasons = {
  'standing-history-review-required': 'Recorded suspensions or membership gaps need review.',
  'twelve-month-wait': 'Requires 12 months of Ordinary membership.',
  'two-consecutive-years-required':
    'Requires two consecutive years of Ordinary membership in good standing.',
  'money-due-unpaid': 'Money due to MWA remains unpaid.',
  'current-payment-evidence-required': 'Current financial eligibility needs verification.',
  'verified-tenure-and-dues-review-required':
    'Membership tenure and all money due need a verified review.',
  'continuous-good-standing-review-required':
    'Continuous membership in good standing needs a verified review.',
  'identity-review-required': 'An identity review is pending.',
  'continuous-tenure-evidence-conflict': 'Membership history needs review.',
  'reinstatement-voting-tenure-unresolved':
    'Voting tenure after reinstatement needs an MWA ruling.',
  'honorary-membership': 'Honorary members cannot vote or hold office.',
  'not-an-admitted-member': 'Approved current membership is required.',
  'review-required': 'Eligibility needs a verified review.'
};
export default function MembershipEligibility({ data, onRefresh, viewer = 'member' }) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    let timer;
    function check() {
      if (data?.validUntil && Date.parse(data.validUntil) <= Date.now()) setExpired(true);
      onRefresh?.();
    }
    const refresh = data?.refreshAfter || data?.validUntil;
    if (refresh) timer = setTimeout(check, Math.max(0, Date.parse(refresh) - Date.now() + 20));
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [data?.validUntil, data?.refreshAfter, onRefresh]);
  const entries = Object.entries(titles),
    countdown = (value) => {
      const r = value?.tenureRemaining;
      if (
        !r ||
        !Number.isInteger(r.months) ||
        !Number.isInteger(r.days) ||
        r.months < 0 ||
        r.days < 0
      )
        return null;
      return [
        r.months ? `${r.months} month${r.months === 1 ? '' : 's'}` : '',
        r.days ? `${r.days} day${r.days === 1 ? '' : 's'}` : ''
      ]
        .filter(Boolean)
        .join(' ');
    };
  return (
    <section
      className="membership-eligibility"
      aria-label={viewer === 'officer' ? 'Member eligibility' : 'Your membership eligibility'}
    >
      <h3>{viewer === 'officer' ? 'Member eligibility' : 'Your eligibility'}</h3>
      <ul>
        {entries.map(([key, title]) => {
          const value =
              expired || !data
                ? { status: 'review_required', reason: 'review-required' }
                : data[key] || { status: 'review_required', reason: 'review-required' },
            state = ['eligible', 'not_eligible', 'not_yet_eligible', 'review_required'].includes(
              value.status
            )
              ? value.status
              : 'review_required';
          return (
            <li key={key}>
              <span className="membership-eligibility-tag" data-state={state}>
                {state === 'eligible'
                  ? title
                  : state === 'not_yet_eligible'
                    ? 'Not yet ' + title.charAt(0).toLowerCase() + title.slice(1)
                    : state === 'not_eligible'
                      ? 'Not ' + title.charAt(0).toLowerCase() + title.slice(1)
                      : title + ' · review required'}
              </span>
              {state === 'not_yet_eligible' && countdown(value) && (
                <p className="membership-eligibility-countdown">
                  {countdown(value)} remaining to meet the{' '}
                  {key === 'officeHolding' ? 'office-holding' : 'voting'} tenure requirement.
                </p>
              )}
              {state !== 'eligible' && (
                <p>
                  {reasons[value.reason] || 'Eligibility needs review.'}
                  {value.eligibleFrom && ` Earliest date: ${value.eligibleFrom}.`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p>
        AGM/general-meeting and EC-election voting use the same 12-month and all-dues-paid rule.
        Office eligibility requires two consecutive years in good standing and financial membership.
      </p>
      {data?.reviewedAt && (
        <p>
          Reviewed:{' '}
          {new Date(data.reviewedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}{' '}
          (Sydney).
        </p>
      )}
      <p>
        These tags report membership criteria as at the latest check. Election, nomination and
        office-appointment checks still apply; eligibility must be checked on the relevant date.
      </p>
      {expired && (
        <p role="status">The eligibility review has expired. Refresh your membership status.</p>
      )}
    </section>
  );
}
