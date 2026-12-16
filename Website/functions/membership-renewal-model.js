'use strict';
const Fee = require('./membership-fees-model'),
  M = require('./community-identity');
function openingDays(value = Fee.Policy.renewal.openingDaysBeforeYearEnd) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 365)
    M.fail(400, 'Choose 0 to 365 calendar days before financial-year end.');
  return value;
}
function window(year, days) {
  const period = Fee.period(year),
    lead = openingDays(days),
    end = period.renewalPaymentDeadlineDate,
    date = new Date(end + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - lead);
  return {
    targetYear: year,
    period,
    openingDaysBeforeYearEnd: lead,
    opensOn: date.toISOString().slice(0, 10),
    renewalDueOn: end,
    timeZone: 'Australia/Sydney'
  };
}
function projection(
  quote,
  { now = Date.now(), financialCurrent = false, existingNextPeriod = false } = {}
) {
  const today = Fee.sydneyDate(now),
    w = quote.window,
    opens = Date.parse(w.opensOn + 'T12:00:00Z'),
    current = Date.parse(today + 'T12:00:00Z');
  return {
    asOf: new Date(now).toISOString(),
    ...w,
    status: existingNextPeriod
      ? 'next-period-review-required'
      : !financialCurrent
        ? 'current-year-review-required'
        : today < w.opensOn
          ? 'scheduled'
          : 'open',
    daysUntilOpen: Math.max(0, Math.round((opens - current) / 86400000)),
    annualFeeCents: quote.fee.annualFeeCents,
    currency: 'AUD',
    feeVersionId: quote.fee.feeVersionId,
    paymentAvailable: false,
    financialEligibilityGranted: false
  };
}
module.exports = { openingDays, window, projection };
