const crypto = require('node:crypto');

const METHODS = new Set(['email', 'mobile']);
const string = (value, max, label, required = false) => {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (
    (required && !normalized) ||
    normalized.length > max ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(normalized)
  )
    throw new Error(`Check ${label}.`);
  return normalized;
};

function normalizeEmail(value) {
  const email = string(value, 254, 'contact email', true).toLowerCase();
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email))
    throw new Error('Enter a valid contact email.');
  return email;
}

function normalizePhone(value) {
  let phone = string(value, 24, 'mobile number', true).replace(/[ ()-]/g, '');
  if (/^04\d{8}$/.test(phone)) phone = '+61' + phone.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(phone))
    throw new Error('Enter a mobile number such as 0412 345 678 or +61 412 345 678.');
  return phone;
}

function selectedContact(method, data) {
  if (!METHODS.has(method)) throw new Error('Choose email or mobile verification.');
  return method === 'email' ? normalizeEmail(data.contactEmail) : normalizePhone(data.contactPhone);
}

const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

function parseIsoTimestamp(value, label) {
  const raw = string(value, 40, label, true);
  const match = ISO_TIMESTAMP_RE.exec(raw);
  if (!match) throw new Error('Check the booking date and time.');
  const [, y, m, d, hh, mm, ss, , tz] = match;
  const year = Number(y),
    month = Number(m),
    day = Number(d),
    hour = Number(hh),
    minute = Number(mm),
    second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
    throw new Error('Check the booking date and time.');
  if (tz !== 'Z') {
    const tzHour = Number(tz.slice(1, 3));
    const tzMin = Number(tz.slice(4, 6));
    if (tzHour > 23 || tzMin > 59) throw new Error('Check the booking date and time.');
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  )
    throw new Error('Check the booking date and time.');
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) throw new Error('Check the booking date and time.');
  return parsed;
}

function canonicalBookingPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Booking details are required.');
  const start = parseIsoTimestamp(data.startAt, 'start time');
  const end = parseIsoTimestamp(data.endAt, 'end time');
  if (end <= start) throw new Error('Check the booking date and time.');
  const basis = data.dateBasis === 'h' || data.dateBasis === 'hijri' ? 'h' : 'g';
  const hijri =
    data.hijriDate && typeof data.hijriDate === 'object' && !Array.isArray(data.hijriDate)
      ? {
          day: Number(data.hijriDate.day),
          month: Number(data.hijriDate.month),
          year: Number(data.hijriDate.year)
        }
      : null;
  if (
    basis === 'h' &&
    (!hijri ||
      !Number.isInteger(hijri.day) ||
      hijri.day < 1 ||
      hijri.day > 30 ||
      !Number.isInteger(hijri.month) ||
      hijri.month < 1 ||
      hijri.month > 12 ||
      !Number.isInteger(hijri.year) ||
      hijri.year < 1300 ||
      hijri.year > 1600)
  )
    throw new Error('Check the Hijri date.');
  const prayer = (value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? { key: string(value.key, 30, 'prayer', true), offset: Number(value.offset) || 0 }
      : null;
  if (
    data.contactEmail !== undefined &&
    data.contactEmail !== null &&
    typeof data.contactEmail !== 'string'
  )
    throw new Error('contact email must be text.');
  const contactEmail =
    typeof data.contactEmail === 'string' && data.contactEmail.trim()
      ? normalizeEmail(data.contactEmail)
      : '';
  return {
    title: string(data.title, 200, 'title', true),
    departmentId: string(data.departmentId, 200, 'booking type', true),
    venueId: string(data.venueId, 200, 'venue', true),
    audience: require('./audience').normalizeAudience(data.audience),
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    dateBasis: basis,
    hijriDate: basis === 'h' ? hijri : null,
    timeMode: ['allDay', 'allNight'].includes(data.timeMode) ? data.timeMode : 'custom',
    speakerName: string(data.speakerName || '', 200, 'speaker name'),
    programDetails: string(data.programDetails || '', 2000, 'program details'),
    startPrayer: prayer(data.startPrayer),
    endPrayer: prayer(data.endPrayer),
    contactName: string(data.contactName, 200, 'contact name', true),
    contactEmail,
    contactPhone: string(data.contactPhone || '', 50, 'contact phone'),
    notes: string(data.notes || '', 2000, 'notes'),
    visibility: data.visibility === 'private' ? 'private' : 'public',
    // Optional membership consent box (#282): only an explicit tick of the current wording.
    ...(data.membershipConsent === true &&
    data.consentVersion === require('./membership-consent.json').version
      ? { membershipConsent: true, consentVersion: data.consentVersion }
      : {})
  };
}

function canonicalizeBookingUpdate(
  before,
  patch,
  { programFields, applyPrayerTimes, sanitizeTimeMode, sanitizeVisibility }
) {
  if (!before || typeof before !== 'object' || Array.isArray(before))
    throw new Error('Existing booking is required.');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    throw new Error('Booking patch is required.');

  const resolvedTimeMode =
    patch.timeMode !== undefined
      ? sanitizeTimeMode(patch.timeMode)
      : sanitizeTimeMode(before.timeMode);
  const merged = {
    ...before,
    ...patch,
    title: patch.title ?? before.title,
    departmentId: patch.departmentId ?? before.departmentId,
    venueId: patch.venueId ?? before.venueId,
    startAt: patch.startAt ?? before.startAt,
    endAt: patch.endAt ?? before.endAt,
    contactName: patch.contactName ?? before.contactName,
    contactEmail: patch.contactEmail ?? before.contactEmail,
    contactPhone: patch.contactPhone ?? before.contactPhone,
    notes: patch.notes ?? before.notes,
    timeMode: resolvedTimeMode
  };
  const canonical = canonicalBookingPayload(merged);
  const program = programFields(
    { ...before, ...patch, ...canonical },
    patch.timeMode !== undefined ? resolvedTimeMode : before.timeMode
  );
  const resolvedDates = applyPrayerTimes(
    { startAt: canonical.startAt, endAt: canonical.endAt },
    program
  );
  if (!(new Date(resolvedDates.startAt) < new Date(resolvedDates.endAt))) {
    throw new Error('End time must be after start time.');
  }
  const finalCanonical = canonicalBookingPayload({
    ...canonical,
    ...resolvedDates,
    ...program
  });
  const update = {
    title: finalCanonical.title,
    departmentId: finalCanonical.departmentId,
    venueId: finalCanonical.venueId,
    audience: finalCanonical.audience,
    startAt: finalCanonical.startAt,
    endAt: finalCanonical.endAt,
    contactName: finalCanonical.contactName,
    contactEmail: finalCanonical.contactEmail,
    contactPhone: finalCanonical.contactPhone,
    notes: finalCanonical.notes,
    speakerName: finalCanonical.speakerName,
    programDetails: finalCanonical.programDetails,
    startPrayer: finalCanonical.startPrayer,
    endPrayer: finalCanonical.endPrayer
  };
  if (patch.timeMode !== undefined) update.timeMode = finalCanonical.timeMode;
  const explicitVisibility = sanitizeVisibility(patch.visibility);
  if (explicitVisibility) update.visibility = explicitVisibility;
  return { update, program, canonical: finalCanonical };
}

function payloadDigest(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function newChallengeId() {
  return crypto.randomBytes(32).toString('base64url');
}
function newEmailCode() {
  return String(crypto.randomInt(100000, 1000000));
}
function codeVerifier(secret, challengeId, code) {
  if (typeof secret !== 'string' || secret.length < 32)
    throw new Error('Email verification is not configured.');
  return crypto
    .createHmac('sha256', secret)
    .update(`public-booking\0${challengeId}\0${code}`)
    .digest('hex');
}
function equalVerifier(left, right) {
  const a = Buffer.from(String(left || ''), 'hex'),
    b = Buffer.from(String(right || ''), 'hex');
  return a.length === b.length && a.length === 32 && crypto.timingSafeEqual(a, b);
}
function timestampMillis(value) {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : NaN;
}
function isVerifiedChallenge(
  challenge,
  { method, contact, payload, sessionIdHash, now = Date.now() }
) {
  return (
    !!challenge &&
    challenge.purpose === 'public-booking' &&
    challenge.status === 'verified' &&
    METHODS.has(challenge.method) &&
    challenge.method === method &&
    challenge.contact === contact &&
    challenge.sessionIdHash === sessionIdHash &&
    timestampMillis(challenge.expiresAt) > now &&
    (challenge.scope === 'contact' || challenge.payloadDigest === payloadDigest(payload))
  );
}
function canReplay(record, { sessionIdHash, payload, now = Date.now() }) {
  return (
    !!record &&
    typeof record.eventId === 'string' &&
    record.eventId.length > 0 &&
    record.sessionIdHash === sessionIdHash &&
    timestampMillis(record.expiresAt) > now &&
    record.payloadDigest === payloadDigest(payload)
  );
}
function rateLimitId(secret, kind, value) {
  if (typeof secret !== 'string' || secret.length < 32)
    throw new Error('Booking verification is not configured.');
  return crypto
    .createHmac('sha256', secret)
    .update(`booking-rate\0${kind}\0${String(value).trim().toLowerCase()}`)
    .digest('hex');
}

function maskContact(method, value) {
  if (method === 'email') {
    const [local, domain] = value.split('@');
    return `${local.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(8, local.length - 1)))}@${domain}`;
  }
  return `${value.slice(0, 4)}${'•'.repeat(Math.max(0, value.length - 8))}${value.slice(-4)}`;
}

module.exports = {
  METHODS,
  normalizeEmail,
  normalizePhone,
  selectedContact,
  parseIsoTimestamp,
  canonicalBookingPayload,
  canonicalizeBookingUpdate,
  payloadDigest,
  newChallengeId,
  newEmailCode,
  codeVerifier,
  equalVerifier,
  isVerifiedChallenge,
  canReplay,
  rateLimitId,
  maskContact
};
