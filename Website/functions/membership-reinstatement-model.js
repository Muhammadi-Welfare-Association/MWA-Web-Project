'use strict';
const M = require('./community-identity');
function explanation(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2400)
    M.fail(400, 'Explain the lapse and your request for reinstatement (up to 2,400 characters).');
  return value.trim();
}
function amount(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    M.fail(409, 'Recorded dues need financial review.');
  return value;
}
function total(
  lines,
  { lateFeeCents = 0, waivedLateFeeCents = 0, membershipWaiverCents = 0 } = {}
) {
  if (membershipWaiverCents !== 0) M.fail(400, 'Membership fees cannot be waived.');
  const membershipFeeCents = lines.reduce((sum, line) => {
    const expected = amount(line.expectedCents),
      paid = amount(line.verifiedPaidCents);
    if (paid > expected) M.fail(409, 'Recorded credits need reconciliation.');
    return amount(sum + expected - paid);
  }, 0);
  amount(lateFeeCents);
  amount(waivedLateFeeCents);
  if (waivedLateFeeCents > lateFeeCents) M.fail(400, 'Only the assessed late fee can be waived.');
  return {
    currency: 'AUD',
    membershipFeeCents,
    lateFeeCents,
    waivedLateFeeCents,
    totalCents: amount(membershipFeeCents + lateFeeCents - waivedLateFeeCents)
  };
}
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function cessation(member, decision, previous, memberId, today) {
  return (
    member?.category === 'ordinary' &&
    member.status === 'ceased' &&
    decision?.state === 'ceased' &&
    decision.reason === 'annual-fee-nonpayment' &&
    decision.membershipId === memberId &&
    decision.personId === member.personId &&
    decision.category === 'ordinary' &&
    M.validId(decision.previousAdmissionDecisionId) &&
    M.validId(decision.overduePeriodId) &&
    validDate(decision.effectiveDate) &&
    decision.effectiveDate <= today &&
    previous?.state === 'approved' &&
    previous.category === 'ordinary' &&
    previous.membershipId === memberId &&
    previous.personId === member.personId
  );
}
module.exports = { explanation, total, cessation };
