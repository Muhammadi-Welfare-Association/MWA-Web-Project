'use strict';
const I = require('./competition-identity');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
function needsAge(config) {
  const e = config?.eligibility || {};
  return (
    e.minAge != null ||
    e.maxAge != null ||
    e.guardianConsent === true ||
    (config?.categories || []).some(
      (row) => row.eligibilityOverride?.minAge != null || row.eligibilityOverride?.maxAge != null
    )
  );
}
function ageOn(date, timezone = 'Australia/Sydney', now = Date.now()) {
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date + 'T00:00:00Z')) ||
    new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
  )
    fail(400, 'Enter a valid date of birth.');
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
      .formatToParts(new Date(now))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value])
  );
  const current = parts.year + '-' + parts.month + '-' + parts.day;
  const years =
    Number(parts.year) - Number(date.slice(0, 4)) - (current.slice(5) < date.slice(5) ? 1 : 0);
  if (date > current || years > 120) fail(400, 'Check the date of birth.');
  return years;
}
function validate(config, input, now = Date.now()) {
  const categories = config?.categories || [],
    chosen = categories.find((row) => row.id === input?.categoryId) || null;
  if (categories.length && !chosen) fail(400, 'Choose a competition category.');
  if (!categories.length && input?.categoryId) fail(400, 'This competition has no categories.');
  if (chosen?.eligibilityOverride?.membersOnly)
    fail(409, 'Member-only category verification is not ready.');
  if (!needsAge(config)) return chosen ? { categoryId: chosen.id } : null;
  const e = config.eligibility || {},
    age = ageOn(input?.dateOfBirth, config.timezone || 'Australia/Sydney', now);
  const min = chosen?.eligibilityOverride?.minAge ?? e.minAge,
    max = chosen?.eligibilityOverride?.maxAge ?? e.maxAge;
  if ((min != null && age < min) || (max != null && age > max))
    fail(403, 'This entry does not meet the selected category age requirements.');
  const shared = {
    ...(chosen ? { categoryId: chosen.id } : {}),
    dateOfBirth: input.dateOfBirth,
    age,
    minor: age < 18
  };
  if (!(e.guardianConsent && age < 18)) return shared;
  const guardianName = String(input?.guardianName || '').trim(),
    guardianEmail = I.email(input?.guardianEmail);
  if (!guardianName || guardianName.length > 160 || input?.guardianConsent !== true)
    fail(400, 'A guardian name and explicit consent are required.');
  return { ...shared, guardianName, guardianEmail, guardianConsent: true };
}
function challengeValid(
  challenge,
  { competitionId, phase, email, sessionIdHash, now = Date.now() }
) {
  return (
    !!challenge &&
    challenge.purpose === 'competition-guardian' &&
    challenge.competitionId === competitionId &&
    challenge.phase === phase &&
    challenge.method === 'email' &&
    challenge.contact === email &&
    challenge.sessionIdHash === sessionIdHash &&
    challenge.status === 'verified' &&
    Number(challenge.expiresAt) > now
  );
}
module.exports = { needsAge, ageOn, validate, challengeValid };
