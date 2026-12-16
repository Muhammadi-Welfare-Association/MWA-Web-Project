'use strict';
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model');
function deadline(year) {
  Fee.period(year);
  return year + '-02-01';
}
function input(value, { now = Date.now() } = {}) {
  if (
    value.lateFeeNoticeOn === undefined &&
    value.lateFeeNoticeReference === undefined &&
    value.lateFeeNoticeVerified === undefined
  )
    return null;
  if (
    value.lateFeeNoticeVerified !== true ||
    !Dates.validDate(value.lateFeeNoticeOn) ||
    value.lateFeeNoticeOn > Fee.sydneyDate(now) ||
    typeof value.lateFeeNoticeReference !== 'string' ||
    !value.lateFeeNoticeReference.trim() ||
    value.lateFeeNoticeReference.length > 500
  )
    M.fail(
      400,
      'Verify the actual member notice date and its evidence reference. Saving a setting does not send notice.'
    );
  return {
    notifiedOn: value.lateFeeNoticeOn,
    sourceReference: value.lateFeeNoticeReference.trim()
  };
}
function validate(notice, { dailyRateCents, year, now = Date.now() } = {}) {
  if (dailyRateCents === 0) return null;
  if (
    !Number.isSafeInteger(dailyRateCents) ||
    dailyRateCents < 0 ||
    !notice ||
    notice.minimumCalendarMonths !== 6 ||
    notice.dailyRateCents !== dailyRateCents ||
    !Number.isInteger(notice.firstApplicableYear) ||
    notice.firstApplicableYear > year ||
    !Dates.validDate(notice.notifiedOn) ||
    notice.notifiedOn > deadline(notice.firstApplicableYear) ||
    notice.notifiedOn > Fee.sydneyDate(now) ||
    typeof notice.sourceReference !== 'string' ||
    !notice.sourceReference.trim() ||
    notice.sourceReference.length > 500 ||
    !M.validId(notice.verifiedBy) ||
    !Number.isFinite(Date.parse(notice.verifiedAt)) ||
    Date.parse(notice.verifiedAt) > now + 60000
  )
    M.fail(
      409,
      'A nonzero daily rate requires verified member notice at least six calendar months before 1 August. Review the notice evidence.'
    );
  return notice;
}
function record(value, { dailyRateCents, year, actorUid, now = Date.now() } = {}) {
  if (!value)
    M.fail(409, 'Record verified six-month member notice before enabling a nonzero daily rate.');
  const notice = {
    ...value,
    dailyRateCents,
    firstApplicableYear: year,
    minimumCalendarMonths: 6,
    verifiedBy: actorUid,
    verifiedAt: new Date(now).toISOString()
  };
  return validate(notice, { dailyRateCents, year, now });
}
module.exports = { deadline, input, validate, record };
