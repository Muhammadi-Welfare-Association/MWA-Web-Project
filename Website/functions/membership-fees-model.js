'use strict';
const Policy = require('./membership-policy.json'),
  M = require('./community-identity');
function sydneyDate(now = Date.now()) {
  const p = new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now),
    get = (t) => p.find((x) => x.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function period(year) {
  if (!Number.isInteger(year) || year < Policy.baseline.effectiveFromYear || year > 9998)
    M.fail(400, 'Choose a supported financial year; historical periods require review.');
  return {
    startYear: year,
    label: `${year}-${year + 1}`,
    startDate: `${year}-07-01`,
    endDate: `${year + 1}-06-30`,
    renewalPaymentDeadlineDate: `${year}-06-30`,
    timeZone: 'Australia/Sydney'
  };
}
function currentYear(now = Date.now()) {
  const [year, month] = sydneyDate(now).split('-').map(Number);
  return month >= 7 ? year : year - 1;
}
function amount(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(?:\.\d{1,2})?$/.test(value.trim()))
    M.fail(400, 'Enter a non-negative AUD amount with at most two decimal places.');
  const [d, c = ''] = value.trim().split('.');
  return Number(d) * 100 + Number(c.padEnd(2, '0'));
}
function clean(input, { now = Date.now() } = {}) {
  const year = input?.effectiveFromYear;
  period(year);
  if (year <= currentYear(now))
    M.fail(
      409,
      'Fee changes must start in a future financial year. Existing charges cannot be rewritten.'
    );
  if (
    !M.validId(input?.requestId) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0 ||
    typeof input.joiningFeeEnabled !== 'boolean'
  )
    M.fail(400, 'Reload fee settings and choose a valid change.');
  if (
    input.authorityAttested !== true ||
    typeof input.approvalReference !== 'string' ||
    !input.approvalReference.trim() ||
    input.approvalReference.length > 500 ||
    typeof input.notes !== 'string' ||
    input.notes.length > 1200
  )
    M.fail(400, 'Confirm approved MWA authority and record its reference and a short note.');
  const lateFeeNoticeInput = require('./membership-late-notice').input(input, { now });
  return {
    ...(lateFeeNoticeInput ? { lateFeeNoticeInput } : {}),
    ...(input.dailyLateFee === undefined ? {} : { dailyLateFeeCents: amount(input.dailyLateFee) }),
    ...(input.openingDaysBeforeYearEnd === undefined
      ? {}
      : {
          openingDaysBeforeYearEnd: require('./membership-renewal-model').openingDays(
            input.openingDaysBeforeYearEnd
          )
        }),
    effectiveFromYear: year,
    annualFeeCents: amount(input.annualFee),
    joiningFeeEnabled: input.joiningFeeEnabled,
    joiningFeeCents: input.joiningFeeEnabled ? amount(input.joiningFee) : 0,
    approvalReference: input.approvalReference.trim(),
    notes: input.notes.trim(),
    authorityAttested: true,
    currency: 'AUD'
  };
}
function select(year, schedules = []) {
  period(year);
  const choices = [Policy.baseline, ...schedules]
    .filter((v) => v.effectiveFromYear <= year)
    .sort((a, b) => b.effectiveFromYear - a.effectiveFromYear);
  if (!choices.length) M.fail(409, 'No approved fee schedule applies.');
  return choices[0];
}
function quote(category, year, purpose, schedules = []) {
  const item = Policy.categories.find((c) => c.id === category);
  if (!item || !['new-member', 'renewal'].includes(purpose))
    M.fail(400, 'Choose an existing category and fee purpose.');
  const selected = select(year, schedules),
    annual = item.annualFeeExempt ? 0 : selected.annualFeeCents,
    joining =
      purpose === 'new-member' && !item.joiningFeeExempt && selected.joiningFeeEnabled
        ? selected.joiningFeeCents
        : 0;
  return {
    category,
    purpose,
    currency: 'AUD',
    period: period(year),
    feeVersionId: selected.versionId,
    annualFeeCents: annual,
    joiningFeeCents: joining,
    totalCents: annual + joining,
    feeExempt: item.annualFeeExempt,
    admissionRequired:
      item.admission === 'award-only'
        ? 'verified-honorary-award'
        : 'ordinary-application-and-approval',
    financialEligibilityGranted: false
  };
}
module.exports = { Policy, sydneyDate, currentYear, period, amount, clean, select, quote };
