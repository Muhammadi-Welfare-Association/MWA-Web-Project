'use strict';
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model');
const amount = (v) => {
  if (!Number.isSafeInteger(v) || v < 0) M.fail(409, 'Late-fee amounts need financial review.');
  return v;
};
function firstChargeDate(year) {
  if (!Number.isInteger(year) || year < 1 || year > 9998)
    M.fail(409, 'The overdue financial year needs review.');
  return String(year).padStart(4, '0') + '-08-01';
}
function calculate({
  year,
  asOfDate,
  dailyRateCents,
  principalCents,
  waivedLateFeeCents = 0,
  stopBeforeDate = null
}) {
  const from = firstChargeDate(year);
  if (!Dates.validDate(asOfDate) || (stopBeforeDate !== null && !Dates.validDate(stopBeforeDate)))
    M.fail(409, 'The late-fee calculation dates need review.');
  amount(principalCents);
  amount(dailyRateCents);
  amount(waivedLateFeeCents);
  const cap = String(year).padStart(4, '0') + '-10-01',
    stop = stopBeforeDate && stopBeforeDate < cap ? stopBeforeDate : cap,
    day = (s) => Date.parse(s + 'T12:00:00Z') / 86400000,
    through =
      stop <= asOfDate ? new Date((day(stop) - 1) * 86400000).toISOString().slice(0, 10) : asOfDate,
    chargeableDays = principalCents > 0 ? Math.max(0, Math.round(day(through) - day(from)) + 1) : 0,
    grossLateFeeCents = amount(dailyRateCents * chargeableDays);
  if (waivedLateFeeCents > grossLateFeeCents)
    M.fail(400, 'Only the assessed late fee may be waived; membership principal cannot be waived.');
  const lateFeeCents = grossLateFeeCents - waivedLateFeeCents;
  return {
    calculation: 'daily-after-july-grace-v1',
    currency: 'AUD',
    firstChargeDate: from,
    asOfDate,
    assessedThrough: through,
    chargeableDays,
    dailyRateCents,
    principalCents,
    grossLateFeeCents,
    waivedLateFeeCents,
    lateFeeCents,
    totalDueCents: amount(principalCents + lateFeeCents)
  };
}
module.exports = { calculate, firstChargeDate };
