'use strict';
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model'),
  Schema = require('./membership-import-schema.json');
function row(input) {
  const profile = M.cleanProfile(input),
    membershipNumber = M.text(input.membershipNumber, 'membership number', 80),
    migrationReference = M.text(input.migrationReference, 'migration reference', 160),
    membershipId = M.text(input.membershipId, 'membership ID', 128),
    category = M.text(input.membershipCategory, 'membership category', 40),
    joinDate = M.text(input.joinDate, 'joining date', 10),
    recordedStatus = M.text(input.membershipStatus, 'membership status', 40) || 'review-required',
    paymentStatus = M.text(input.paymentStatus, 'payment status', 40) || 'unknown',
    periodStart = M.text(input.periodStart, 'period start', 10),
    periodEnd = M.text(input.periodEnd, 'period end', 10);
  if (!membershipNumber || !migrationReference)
    M.fail(400, 'Membership number and stable migration reference are required.');
  if (
    (membershipId && !M.validId(membershipId)) ||
    (category && !Schema.categories.includes(category)) ||
    !Schema.statuses.includes(recordedStatus) ||
    !Schema.paymentStatuses.includes(paymentStatus)
  )
    M.fail(400, 'Use the documented membership category, status and payment-status values.');
  if (
    (joinDate &&
      (!Dates.validDate(joinDate) ||
        joinDate > require('./membership-fees-model').sydneyDate(Date.now()))) ||
    !!periodStart !== !!periodEnd ||
    (periodStart &&
      (!Dates.validDate(periodStart) || !Dates.validDate(periodEnd) || periodStart > periodEnd))
  )
    M.fail(400, 'Use real YYYY-MM-DD dates and a complete ordered period range.');
  for (const field of ['alternatePhone', 'address', 'state', 'postcode'])
    profile[field] = M.text(
      input[field],
      field,
      field === 'address' ? 254 : field === 'alternatePhone' ? 40 : field === 'postcode' ? 20 : 80
    );
  if (profile.alternatePhone && !/^\+?[\d\s().-]{6,40}$/.test(profile.alternatePhone))
    M.fail(400, 'Choose a valid alternate phone. It will remain unverified.');
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > 1200 || M.hasControl(notes, true))
    M.fail(400, 'Historical notes must be text up to 1,200 characters.');
  // Old member IDs, from the old-records template only (#260).
  const legacyIds = input.legacyIds;
  if (
    legacyIds !== undefined &&
    (!Array.isArray(legacyIds) ||
      !legacyIds.length ||
      legacyIds.length > 20 ||
      legacyIds.some((v) => typeof v !== 'string' || !v || v.length > 40))
  )
    M.fail(400, 'Old member IDs need review.');
  return {
    ...(legacyIds ? { legacyIds: [...legacyIds] } : {}),
    profile,
    membershipNumber,
    migrationReference,
    membershipId,
    category,
    joinDate,
    recordedStatus,
    paymentStatus,
    periodStart,
    periodEnd,
    notes
  };
}
function financial(rows) {
  return rows.some(
    (r) =>
      !!r.periodStart ||
      !!r.periodEnd ||
      (!!r.paymentStatus && r.paymentStatus.trim() !== 'unknown')
  );
}
function repeated(rows, value) {
  return (
    rows.filter((r) => r.migrationReference?.trim() === value.migrationReference).length !== 1 ||
    rows.filter((r) => r.membershipNumber?.trim() === value.membershipNumber).length !== 1 ||
    (!!value.membershipId &&
      rows.filter((r) => r.membershipId?.trim() === value.membershipId).length !== 1)
  );
}
function additions(existing, incoming, { owned = false } = {}) {
  const result = { ...existing },
    filled = [],
    retained = [];
  for (const [field, value] of Object.entries(incoming)) {
    if (!value) continue;
    if (existing[field]) {
      if (existing[field] !== value) retained.push(field);
    } else if (!owned) {
      result[field] = value;
      filled.push(field);
    } else retained.push(field);
  }
  return { profile: result, filled, retained };
}
module.exports = { row, financial, repeated, additions };
