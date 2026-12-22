'use strict';
const crypto = require('node:crypto');
const fail = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};
function email(value) {
  const clean = String(value || '')
    .trim()
    .toLowerCase();
  if (clean.length > 254 || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(clean))
    fail('Enter a valid email address.');
  return clean;
}
function phone(value) {
  let clean = String(value || '')
    .trim()
    .replace(/[ ()-]/g, '');
  if (/^04\d{8}$/.test(clean)) clean = '+61' + clean.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(clean))
    fail('Enter a mobile number such as 0412 345 678 or +61 412 345 678.');
  return clean;
}
function contact(method, value) {
  if (method === 'email') return email(value);
  if (method === 'mobile') return phone(value);
  fail('Choose email or mobile verification.');
}
function hmac(secret, purpose, value) {
  if (typeof secret !== 'string' || secret.length < 32)
    throw Object.assign(new Error('Competition verification is not configured.'), { status: 503 });
  return crypto
    .createHmac('sha256', secret)
    .update('competition-entry\0' + purpose + '\0' + value)
    .digest('hex');
}
function codeVerifier(secret, challengeId, code) {
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(challengeId) || !/^\d{6}$/.test(code))
    fail('Enter the six-digit verification code.');
  return hmac(secret, 'code', challengeId + '\0' + code);
}
function equal(left, right) {
  const a = Buffer.from(String(left || ''), 'hex'),
    b = Buffer.from(String(right || ''), 'hex');
  return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
}
function sessionHash(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(value))
    fail('Refresh the competition page before verification.');
  return crypto.createHash('sha256').update(value).digest('hex');
}
function participantId(secret, competitionId, method, selectedContact) {
  return hmac(secret, 'participant', competitionId + '\0' + method + '\0' + selectedContact);
}
function challengeValid(
  challenge,
  { competitionId, phase, method, selectedContact, sessionIdHash, now = Date.now() }
) {
  return (
    !!challenge &&
    challenge.purpose === 'competition-entry' &&
    challenge.competitionId === competitionId &&
    challenge.phase === phase &&
    challenge.method === method &&
    challenge.contact === selectedContact &&
    challenge.sessionIdHash === sessionIdHash &&
    challenge.status === 'verified' &&
    Number(challenge.expiresAt) > now
  );
}
function phaseOpen(competition, phase, now = Date.now()) {
  if (
    !competition ||
    competition.publicVisibility !== true ||
    !['registration', 'submission'].includes(phase)
  )
    return false;
  if (
    (competition.config?.fees?.registration || 0) > 0 ||
    (competition.config?.fees?.entry || 0) > 0
  )
    return false;
  const status = phase === 'registration' ? 'registration-open' : 'submission-open',
    schedule = competition.config?.schedule || {};
  const openAt = phase === 'registration' ? schedule.registrationOpen : schedule.submissionOpen,
    closeAt = phase === 'registration' ? schedule.registrationClose : schedule.submissionClose;
  return (
    competition.status === status &&
    (!openAt || Date.parse(openAt) <= now) &&
    (!closeAt || now < Date.parse(closeAt))
  );
}
module.exports = {
  email,
  phone,
  contact,
  hmac,
  codeVerifier,
  equal,
  sessionHash,
  participantId,
  challengeValid,
  phaseOpen
};
