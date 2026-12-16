'use strict';
const Fees = require('./membership-fees-model'),
  M = require('./community-identity');
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function day(value) {
  if (validDate(value)) return value;
  const n = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(n) ? Fees.sydneyDate(n) : null;
}
function anniversary(value, years) {
  if (!validDate(value)) return null;
  const [y, m, d] = value.split('-').map(Number),
    target = y + years;
  if (target > 9999) return null;
  return new Date(Date.UTC(target, m - 1, d, 12)).toISOString().slice(0, 10);
}
function remaining(today, target) {
  if (!validDate(today) || !validDate(target) || target <= today) return null;
  const [y, m, d] = today.split('-').map(Number),
    [ty, tm] = target.split('-').map(Number);
  let months = (ty - y) * 12 + tm - m;
  const anchor = (n) => {
    const base = new Date(Date.UTC(y, m - 1 + n, 1, 12)),
      last = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0, 12)).getUTCDate();
    base.setUTCDate(Math.min(d, last));
    return base;
  };
  let date = anchor(months);
  if (date.toISOString().slice(0, 10) > target) date = anchor(--months);
  return {
    months,
    days: Math.round((Date.parse(target + 'T12:00:00Z') - date.getTime()) / 86400000)
  };
}
function endOfSydneyDay(now) {
  const today = Fees.sydneyDate(now);
  let low = now,
    high = now + 36 * 3600000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (Fees.sydneyDate(mid) > today) high = mid;
    else low = mid + 1;
  }
  return new Date(low).toISOString();
}
const tag = (status, reason, extra = {}) => ({ status, reason, ...extra });
function assessment({
  record,
  decision,
  admitted,
  financialCurrent,
  review,
  sourceDigest,
  identityHold = false,
  knownMoneyDue = false,
  ledgerUnverified = false,
  standingHistoryUnverified = false,
  now = Date.now()
}) {
  const today = Fees.sydneyDate(now),
    result = {
      asOf: new Date(now).toISOString(),
      validUntil: null,
      voting: tag('review_required', 'review-required'),
      ecElectionVoting: tag('review_required', 'review-required'),
      officeHolding: tag('review_required', 'review-required')
    };
  if (
    !admitted ||
    !['ordinary', 'honorary'].includes(record?.category) ||
    !['approved', 'active'].includes(record?.status)
  ) {
    result.voting = result.officeHolding = tag('not_eligible', 'not-an-admitted-member');
  } else if (record.category === 'honorary') {
    result.voting = result.officeHolding = tag('not_eligible', 'honorary-membership');
  } else if (standingHistoryUnverified) {
    result.voting = result.officeHolding = tag(
      'review_required',
      'standing-history-review-required'
    );
  } else if (identityHold) {
    result.voting = result.officeHolding = tag('review_required', 'identity-review-required');
  } else {
    const dateProof =
      !!review &&
      M.validId(review.reviewedBy) &&
      Number.isFinite(Date.parse(review.reviewedAt)) &&
      Date.parse(review.reviewedAt) <= now &&
      review.ordinaryTenureVerified === true &&
      validDate(review.ordinaryMemberSince) &&
      review.ordinaryMemberSince <= today &&
      (!day(record.joinedAt) || day(record.joinedAt) === review.ordinaryMemberSince) &&
      review.membershipId === record.id &&
      review.personId === record.personId &&
      review.admissionDecisionId === record.admissionDecisionId;
    const valid =
      dateProof &&
      typeof sourceDigest === 'string' &&
      Fees.sydneyDate(Date.parse(review.reviewedAt)) === today &&
      typeof review.allMoneyDuePaid === 'boolean' &&
      typeof review.goodStandingConfirmed === 'boolean' &&
      review.sourceDigest === sourceDigest &&
      review.asOfDate === today &&
      Date.parse(review.validUntil) > now;
    const automaticStart =
      decision?.admissionType === 'ordinary-payment-activation' &&
      day(record.joinedAt) === day(decision.createdAt)
        ? day(decision.createdAt)
        : decision?.admissionType === 'ordinary-renewal-payment' &&
            M.validId(decision.originalAdmissionDecisionId) &&
            day(record.joinedAt) === day(decision.ordinaryTenureStart)
          ? day(decision.ordinaryTenureStart)
          : null;
    const reinstated = ['ordinary-reinstatement', 'ordinary-renewal-payment'].includes(
      decision?.admissionType
    )
      ? day(record.reinstatedAt)
      : null;
    const start = dateProof ? review.ordinaryMemberSince : automaticStart;
    const voteDate = anniversary(start, 1),
      continuousVoteDate = anniversary(reinstated, 1);
    if (reinstated && (!continuousVoteDate || today < continuousVoteDate))
      result.voting = tag('review_required', 'reinstatement-voting-tenure-unresolved');
    else if (voteDate && today < voteDate)
      result.voting = tag('not_yet_eligible', 'twelve-month-wait', { eligibleFrom: voteDate });
    else if (!valid || !validDate(start))
      result.voting = tag('review_required', 'verified-tenure-and-dues-review-required');
    else if (!review.allMoneyDuePaid || knownMoneyDue)
      result.voting = tag('not_eligible', 'money-due-unpaid');
    else if (!financialCurrent || ledgerUnverified)
      result.voting = tag('review_required', 'current-payment-evidence-required');
    else result.voting = tag('eligible', 'twelve-months-and-all-dues-paid');
    const officeFloor = reinstated || start,
      continuousStart =
        dateProof &&
        review.goodStandingConfirmed &&
        validDate(review.goodStandingSince) &&
        (!officeFloor || review.goodStandingSince >= officeFloor)
          ? review.goodStandingSince
          : officeFloor,
      officeEarliest = anniversary(continuousStart, 2);
    if (officeEarliest && today < officeEarliest)
      result.officeHolding = tag('not_yet_eligible', 'two-consecutive-years-required', {
        eligibleFrom: officeEarliest
      });
    else if (
      !valid ||
      !review.ordinaryTenureVerified ||
      !validDate(start) ||
      !review.goodStandingConfirmed ||
      !validDate(review.goodStandingSince)
    )
      result.officeHolding = tag('review_required', 'continuous-good-standing-review-required');
    else if (officeFloor && review.goodStandingSince < officeFloor)
      result.officeHolding = tag('review_required', 'continuous-tenure-evidence-conflict');
    else {
      const from = anniversary(review.goodStandingSince, 2);
      if (!from || today < from)
        result.officeHolding = tag(
          'not_yet_eligible',
          'two-consecutive-years-required',
          from ? { eligibleFrom: from } : {}
        );
      else if (!review.allMoneyDuePaid || knownMoneyDue)
        result.officeHolding = tag('not_eligible', 'money-due-unpaid');
      else if (!financialCurrent || ledgerUnverified)
        result.officeHolding = tag('review_required', 'current-payment-evidence-required');
      else
        result.officeHolding = tag('eligible', 'two-consecutive-years-good-standing-and-financial');
    }
    if (valid) {
      result.validUntil = review.validUntil;
      result.reviewedAt = review.reviewedAt;
    }
  }
  for (const key of ['voting', 'officeHolding']) {
    const value = result[key];
    if (value.eligibleFrom) value.tenureRemaining = remaining(today, value.eligibleFrom);
  }
  result.ecElectionVoting = { ...result.voting };
  result.refreshAfter = endOfSydneyDay(now);
  return result;
}
module.exports = { assessment, day, validDate, anniversary, remaining, endOfSydneyDay };
