'use strict';
const Schedule = require('./notification-schedule'),
  Fees = require('./membership-fees-model'),
  E = require('./membership-payment-evidence');
function eligibility(member, period, billing, { now = Date.now() } = {}) {
  if (!member || member.category !== 'ordinary' || !['active', 'approved'].includes(member.status))
    return { eligible: false, reason: 'not-current-ordinary' };
  if (
    !period ||
    period.membershipId !== member.membershipId ||
    period.personId !== member.personId ||
    period.feeSnapshot?.purpose !== 'renewal' ||
    period.financialReviewRequired === true
  )
    return { eligible: false, reason: 'financial-review-required' };
  if (
    !Number.isSafeInteger(period.expectedCents) ||
    period.expectedCents <= 0 ||
    !Number.isSafeInteger(period.verifiedPaidCents) ||
    period.verifiedPaidCents < 0 ||
    period.verifiedPaidCents > period.expectedCents
  )
    return { eligible: false, reason: 'financial-review-required' };
  if (period.verifiedPaidCents === period.expectedCents) return { eligible: false, reason: 'paid' };
  const fee = period.feeSnapshot;
  let p;
  try {
    p = Fees.period(fee.period?.startYear);
  } catch {
    return { eligible: false, reason: 'billing-proof-required' };
  }
  if (
    billing?.state !== 'fee-issued' ||
    billing.category !== 'ordinary' ||
    billing.membershipId !== member.membershipId ||
    billing.personId !== member.personId ||
    billing.periodId !== period.periodId ||
    E.hash(billing.feeSnapshot) !== E.hash(fee) ||
    fee.currency !== 'AUD' ||
    fee.joiningFeeCents !== 0 ||
    fee.totalCents !== fee.annualFeeCents ||
    fee.totalCents !== period.expectedCents ||
    period.startDate !== p.startDate ||
    period.endDate !== p.endDate
  )
    return { eligible: false, reason: 'billing-proof-required' };
  return {
    eligible: true,
    anchors: { 'renewal-due': p.renewalPaymentDeadlineDate, 'grace-end': p.startYear + '-07-31' },
    period: p
  };
}
function candidates(member, period, billing, rules, { now = Date.now(), opensOn } = {}) {
  // Synthetic pre-launch test bills never generate member reminders.
  if (period?.syntheticTestBilling || billing?.syntheticTestBilling)
    return { items: [], reason: 'synthetic-test' };
  const result = eligibility(member, period, billing, { now });
  if (!result.eligible) return { items: [], reason: result.reason };
  const today = Schedule.local(now).date;
  if (!Schedule.date(opensOn) || today < opensOn) return { items: [], reason: 'renewal-not-open' };
  const due = rules.filter(({ definition, rule }) =>
    Schedule.due(rule, result.anchors[definition.anchor], { now })
  );
  if (!due.length) return { items: [], reason: 'not-due' };
  // A member/period/channel/day has one reminder even if configured repeats overlap.
  const selected = due.sort((a, b) => a.definition.id.localeCompare(b.definition.id))[0];
  return {
    items: [
      {
        notificationId: selected.definition.id,
        policyRevision: selected.rule.revision,
        membershipId: member.membershipId,
        personId: member.personId,
        periodId: period.periodId,
        occurrenceOn: today,
        channel: 'email'
      }
    ],
    reason: 'due'
  };
}
module.exports = { eligibility, candidates };
