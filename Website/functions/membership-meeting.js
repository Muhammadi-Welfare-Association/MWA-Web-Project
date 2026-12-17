'use strict';
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
function sydneyToday(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now),
    get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function validDate(value, now = Date.now()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    value <= sydneyToday(now)
  );
}
function complete(meeting) {
  return (
    !!meeting &&
    meeting.status === 'completed' &&
    meeting.method === 'in-person' &&
    meeting.attested === true &&
    validId(meeting.recordedBy) &&
    validDate(meeting.meetingDate) &&
    Number.isSafeInteger(meeting.revision) &&
    meeting.revision > 0 &&
    typeof meeting.recordedAt === 'string' &&
    Number.isFinite(Date.parse(meeting.recordedAt)) &&
    typeof meeting.notes === 'string' &&
    !!meeting.notes.trim()
  );
}
// A personal meeting is needed only when the applicant did not name two referees, or a nominee was
// refused, removed or replaced. The stored flag is sticky: re-verifying a refused nominee never clears it.
function required(app) {
  if (typeof app?.meetingRequired === 'boolean') return app.meetingRequired;
  const referrals = app?.referrals || [];
  return (
    referrals.length !== 2 ||
    referrals.some(
      (r) =>
        !r.referrerMembershipId ||
        r.nominationSource !== 'applicant' ||
        r.verificationStatus === 'not_verified'
    )
  );
}
/** How many more referees the applicant must find. A refused referee never counts. */
function refereesNeeded(app) {
  const kept = (app?.referrals || []).filter(
    (r) => r.referrerMembershipId && r.verificationStatus !== 'not_verified'
  );
  // Two honorary referees are not enough: one must be an Ordinary member.
  if (kept.length >= 2) return kept.some((r) => r.referrerCategorySnapshot === 'ordinary') ? 0 : 1;
  return 2 - kept.length;
}
const satisfied = (app) => !required(app) || complete(app.secretaryMeeting);
// Referee evidence is tied to the meeting it followed, or to null when no meeting took place.
const evidenceRevision = (meeting) => (complete(meeting) ? meeting.revision : null);
function nextState(referrals, meeting, meetingRequired = true) {
  if (meetingRequired && !complete(meeting))
    return referrals.filter((r) => r.referrerMembershipId).length < 2
      ? 'referral_assistance_required'
      : 'in_person_review_required';
  if (
    referrals.length === 2 &&
    referrals.every((r) => r.referrerMembershipId) &&
    !referrals.some((r) => r.referrerCategorySnapshot === 'ordinary')
  )
    return 'referral_correction_required';
  if (
    referrals.length === 2 &&
    new Set(referrals.map((r) => r.slot)).size === 2 &&
    referrals.every((r) => [1, 2].includes(r.slot)) &&
    new Set(referrals.map((r) => r.referrerMembershipId)).size === 2 &&
    new Set(referrals.map((r) => r.referrerPersonId)).size === 2 &&
    referrals.every(
      (r) =>
        r.referrerMembershipId &&
        r.referrerPersonId &&
        ['ordinary', 'honorary'].includes(r.referrerCategorySnapshot) &&
        r.referrerNameSnapshot &&
        r.verificationStatus === 'verified' &&
        r.eligibilityAttested === true &&
        (r.meetingRevision ?? null) === evidenceRevision(meeting)
    )
  )
    return 'ready_for_approval';
  if (referrals.some((r) => r.verificationStatus === 'not_verified'))
    return 'referral_correction_required';
  return referrals.filter((r) => r.referrerMembershipId).length < 2
    ? 'referral_assistance_required'
    : 'pending_referral_verification';
}
module.exports = {
  complete,
  required,
  refereesNeeded,
  satisfied,
  evidenceRevision,
  nextState,
  validDate,
  sydneyToday
};
