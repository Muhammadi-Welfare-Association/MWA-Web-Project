const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('./bookingVerification');

const booking = {
  title: 'Community event',
  departmentId: 'events',
  venueId: 'hall',
  startAt: '2027-01-02T03:00:00Z',
  endAt: '2027-01-02T04:00:00Z',
  dateBasis: 'g',
  contactName: ' Visitor ',
  contactEmail: ' VISITOR@example.org ',
  contactPhone: '+61 412 345 678',
  notes: ' details '
};

test('canonical booking payload normalizes and bounds only persisted fields', () => {
  const value = V.canonicalBookingPayload({ ...booking, ignored: 'not persisted' });
  assert.equal(value.contactName, 'Visitor');
  assert.equal(value.contactEmail, 'visitor@example.org');
  assert.equal(value.contactPhone, '+61 412 345 678');
  assert.equal(value.startAt, '2027-01-02T03:00:00.000Z');
  assert.equal(value.ignored, undefined);
  assert.notEqual(
    V.payloadDigest(value),
    V.payloadDigest(V.canonicalBookingPayload({ ...booking, notes: 'changed' }))
  );
  assert.throws(() => V.canonicalBookingPayload({ ...booking, title: 'x'.repeat(201) }));
  assert.throws(() => V.canonicalBookingPayload({ ...booking, endAt: '2027-01-02T02:00:00Z' }));
  assert.throws(() =>
    V.canonicalBookingPayload({
      ...booking,
      dateBasis: 'h',
      hijriDate: { day: 31, month: 1, year: 1448 }
    })
  );
});

test('email and mobile verification use the selected saved contact', () => {
  assert.equal(V.selectedContact('email', booking), 'visitor@example.org');
  assert.equal(V.selectedContact('mobile', booking), '+61412345678');
  assert.equal(
    V.selectedContact('mobile', V.canonicalBookingPayload({ ...booking, contactEmail: '' })),
    '+61412345678'
  );
  assert.throws(() =>
    V.selectedContact('email', V.canonicalBookingPayload({ ...booking, contactEmail: '' }))
  );
  assert.throws(() => V.selectedContact('sms', booking));
  assert.equal(
    V.selectedContact('mobile', { ...booking, contactPhone: '0412 345 678' }),
    '+61412345678'
  );
  assert.throws(() => V.normalizePhone('041234567'));
  assert.throws(() => V.normalizePhone('04123456789'));
});

test('email codes are unpredictable six-digit values and stored as keyed verifiers', () => {
  const id = V.newChallengeId(),
    code = V.newEmailCode(),
    secret = 'x'.repeat(40);
  assert.match(id, /^[A-Za-z0-9_-]{40,50}$/);
  assert.match(code, /^\d{6}$/);
  const verifier = V.codeVerifier(secret, id, code);
  assert.notEqual(verifier, code);
  assert.equal(V.equalVerifier(verifier, V.codeVerifier(secret, id, code)), true);
  assert.equal(V.equalVerifier(verifier, V.codeVerifier(secret, id, '000000')), false);
  assert.throws(() => V.codeVerifier('short', id, code), /not configured/);
});

test('rate-limit identifiers are keyed, scoped and do not expose contact values', () => {
  const secret = 'x'.repeat(40);
  const first = V.rateLimitId(secret, 'contact', ' Visitor@Example.org ');
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, V.rateLimitId(secret, 'contact', 'visitor@example.org'));
  assert.notEqual(first, V.rateLimitId('y'.repeat(40), 'contact', 'visitor@example.org'));
  assert.notEqual(first, V.rateLimitId(secret, 'ip', 'visitor@example.org'));
  assert.equal(first.includes('visitor'), false);
  assert.throws(() => V.rateLimitId('short', 'contact', 'visitor@example.org'), /not configured/);
});

test('booking proof requires the same purpose, method, contact, payload, session and unexpired challenge', () => {
  const secret = 'x'.repeat(40),
    payload = V.canonicalBookingPayload(booking),
    now = 1000000;
  const challenge = {
    purpose: 'public-booking',
    method: 'email',
    contact: 'visitor@example.org',
    payloadDigest: V.payloadDigest(payload),
    sessionIdHash: 'session-hash',
    expiresAt: now + 1000,
    status: 'verified'
  };
  const proof = {
    method: 'email',
    contact: 'visitor@example.org',
    payload,
    sessionIdHash: 'session-hash',
    now
  };
  assert.equal(V.isVerifiedChallenge(challenge, proof), true);
  assert.equal(V.isVerifiedChallenge({ ...challenge, status: 'consumed' }, proof), false);
  assert.equal(V.isVerifiedChallenge(challenge, { ...proof, method: 'mobile' }), false);
  assert.equal(
    V.isVerifiedChallenge(challenge, { ...proof, contact: 'attacker@example.org' }),
    false
  );
  assert.equal(
    V.isVerifiedChallenge(challenge, { ...proof, payload: { ...payload, notes: 'changed' } }),
    false
  );
  assert.equal(
    V.isVerifiedChallenge(challenge, { ...proof, sessionIdHash: 'other-session' }),
    false
  );
  assert.equal(V.isVerifiedChallenge(challenge, { ...proof, now: now + 1000 }), false);
});

test('lost-response replay is limited to the original session, payload and idempotency lifetime', () => {
  const payload = V.canonicalBookingPayload(booking),
    now = 1000000;
  const record = {
    eventId: 'created-event',
    sessionIdHash: 'session-hash',
    payloadDigest: V.payloadDigest(payload),
    expiresAt: now + 1000
  };
  const replay = { sessionIdHash: 'session-hash', payload, now };
  assert.equal(V.canReplay(record, replay), true);
  assert.equal(V.canReplay(record, { ...replay, sessionIdHash: 'other-session' }), false);
  assert.equal(
    V.canReplay(record, { ...replay, payload: { ...payload, notes: 'changed' } }),
    false
  );
  assert.equal(V.canReplay(record, { ...replay, now: now + 1000 }), false);
});

test('contact-first challenge permits booking edits but never another contact, session or expired proof', () => {
  const now = Date.now(),
    payload = V.canonicalBookingPayload(booking);
  const challenge = {
    purpose: 'public-booking',
    scope: 'contact',
    method: 'email',
    contact: payload.contactEmail,
    sessionIdHash: 'session',
    status: 'verified',
    expiresAt: now + 60000
  };
  const args = {
    method: 'email',
    contact: payload.contactEmail,
    payload,
    sessionIdHash: 'session',
    now
  };
  assert.equal(V.isVerifiedChallenge(challenge, args), true);
  assert.equal(
    V.isVerifiedChallenge(challenge, {
      ...args,
      payload: { ...payload, title: 'Different event' }
    }),
    true
  );
  assert.equal(V.isVerifiedChallenge(challenge, { ...args, contact: 'other@example.org' }), false);
  assert.equal(V.isVerifiedChallenge(challenge, { ...args, sessionIdHash: 'other' }), false);
  assert.equal(V.isVerifiedChallenge(challenge, { ...args, now: now + 60001 }), false);
  assert.equal(V.isVerifiedChallenge({ ...challenge, status: 'consumed' }, args), false);
});
test('authenticated bypass requires a verified non-anonymous server identity and fresh phone auth_time', () => {
  const {
    authenticatedBookingIdentity: valid,
    resolveAuthenticatedBookingIdentity: resolve,
    MAX_PHONE_AUTH_AGE_SEC
  } = require('./bookingIdentity');
  const nowMs = Date.parse('2026-12-10T03:00:00Z'),
    nowSec = Math.floor(nowMs / 1000);
  assert.equal(valid(null, { nowMs }), false);
  assert.equal(
    valid({ uid: 'x', token: { email_verified: false, email: 'user@example.org' } }, { nowMs }),
    false
  );
  assert.equal(
    valid(
      {
        uid: 'x',
        token: {
          email_verified: true,
          email: 'user@example.org',
          firebase: { sign_in_provider: 'anonymous' }
        }
      },
      { nowMs }
    ),
    false
  );
  assert.deepEqual(
    resolve(
      {
        uid: 'volunteer',
        token: {
          email_verified: true,
          email: ' Volunteer@Example.ORG ',
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      { nowMs }
    ),
    {
      authenticated: true,
      method: 'email',
      uid: 'volunteer',
      email: 'volunteer@example.org',
      phone: ''
    }
  );
  assert.deepEqual(
    resolve(
      {
        uid: 'x',
        token: {
          phone_number: '+61412345678',
          auth_time: nowSec - 60,
          firebase: { sign_in_provider: 'phone' }
        }
      },
      { nowMs }
    ),
    {
      authenticated: true,
      method: 'phone',
      uid: 'x',
      email: '',
      phone: '+61412345678'
    }
  );
  assert.equal(
    valid(
      {
        uid: 'x',
        token: {
          phone_number: '+61412345678',
          auth_time: nowSec - MAX_PHONE_AUTH_AGE_SEC - 1,
          firebase: { sign_in_provider: 'phone' }
        }
      },
      { nowMs }
    ),
    false
  );
  assert.equal(
    valid(
      {
        uid: 'x',
        token: { phone_number: '+61412345678', firebase: { sign_in_provider: 'phone' } }
      },
      { nowMs }
    ),
    false
  );
});

test('audience defaults to family, persists each choice and binds the verification digest', () => {
  const base = V.canonicalBookingPayload(booking);
  assert.equal(base.audience, 'family');
  for (const audience of ['family', 'gents', 'ladies', 'kids'])
    assert.equal(V.canonicalBookingPayload({ ...booking, audience }).audience, audience);
  assert.notEqual(
    V.payloadDigest(base),
    V.payloadDigest(V.canonicalBookingPayload({ ...booking, audience: 'ladies' }))
  );
  for (const audience of ['mixed', 'admin', {}, 42])
    assert.throws(() => V.canonicalBookingPayload({ ...booking, audience }));
});

test('canonicalBookingPayload enforces strict ISO-8601 timestamps and rejects malformed or impossible dates', () => {
  const offsetBooking = V.canonicalBookingPayload({
    ...booking,
    startAt: '2027-01-02T14:00:00+11:00',
    endAt: '2027-01-02T15:30:00.500+11:00'
  });
  assert.equal(offsetBooking.startAt, '2027-01-02T03:00:00.000Z');
  assert.equal(offsetBooking.endAt, '2027-01-02T04:30:00.500Z');

  for (const badDate of [
    '2027/01/02',
    'May 1, 2027',
    '2027-01-02',
    '2027-01-02T03:00:00',
    '2027-02-30T03:00:00Z',
    '2027-01-02T25:00:00Z',
    '2027-01-02T03:00:00+25:00',
    'not-a-date',
    ''
  ]) {
    assert.throws(
      () => V.canonicalBookingPayload({ ...booking, startAt: badDate }),
      /date and time|start time/i,
      `Expected startAt=${badDate} to be rejected`
    );
    assert.throws(
      () => V.canonicalBookingPayload({ ...booking, endAt: badDate }),
      /date and time|end time/i,
      `Expected endAt=${badDate} to be rejected`
    );
  }
});

test('canonicalizeBookingUpdate validates merged fields, preserves visibility and dateBasis, and rejects invalid patches', () => {
  const deps = {
    sanitizeTimeMode: (v) => (['allDay', 'allNight'].includes(v) ? v : 'custom'),
    sanitizeVisibility: (v) => (v === 'public' || v === 'private' ? v : null),
    programFields: (data) => ({
      audience: require('./audience').normalizeAudience(data.audience),
      speakerName: data.speakerName ? String(data.speakerName).slice(0, 200) : '',
      programDetails: data.programDetails ? String(data.programDetails).slice(0, 2000) : '',
      startPrayer: data.startPrayer || null,
      endPrayer: data.endPrayer || null
    }),
    applyPrayerTimes: (dates) => dates
  };
  const before = {
    ...booking,
    startAt: '2027-01-02T03:00:00.000Z',
    endAt: '2027-01-02T04:00:00.000Z',
    dateBasis: 'gregorian',
    visibility: 'private',
    audience: 'family'
  };

  // Valid partial edit normalizes values and leaves visibility/dateBasis untouched when omitted
  const { update } = V.canonicalizeBookingUpdate(
    before,
    {
      title: '  Updated Community Event  ',
      startAt: '2027-01-02T14:00:00+11:00',
      endAt: '2027-01-02T16:00:00+11:00',
      contactEmail: '  ADMIN@example.org '
    },
    deps
  );
  assert.equal(update.title, 'Updated Community Event');
  assert.equal(update.startAt, '2027-01-02T03:00:00.000Z');
  assert.equal(update.endAt, '2027-01-02T05:00:00.000Z');
  assert.equal(update.contactEmail, 'admin@example.org');
  assert.equal(
    'visibility' in update,
    false,
    'Omitted visibility must not overwrite private event'
  );
  assert.equal('dateBasis' in update, false, 'dateBasis remains managed by sourceDateUpdate');
  assert.equal('hijriDate' in update, false, 'hijriDate remains managed by sourceDateUpdate');

  // Explicit visibility change is included
  const { update: visUpdate } = V.canonicalizeBookingUpdate(before, { visibility: 'public' }, deps);
  assert.equal(visUpdate.visibility, 'public');

  // Rejects non-ISO dates, reversed range, oversized fields, control characters, and invalid email
  assert.throws(() => V.canonicalizeBookingUpdate(before, { startAt: 'May 1, 2027' }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, { endAt: '2027-01-02T02:00:00Z' }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, { title: 'x'.repeat(201) }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, { notes: 'y'.repeat(2001) }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, { speakerName: 'z'.repeat(201) }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, { title: 'Bad\x00Title' }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, { contactEmail: 'not-an-email' }, deps));
  assert.throws(() => V.canonicalizeBookingUpdate(before, [], deps));
});

test('only an explicit membership consent tick of the current wording survives canonicalisation', () => {
  const { version } = require('./membership-consent.json');
  const ticked = V.canonicalBookingPayload({
    ...booking,
    membershipConsent: true,
    consentVersion: version
  });
  assert.equal(ticked.membershipConsent, true);
  // Re-validating the prepared payload keeps the tick.
  assert.equal(V.canonicalBookingPayload(ticked).membershipConsent, true);
  for (const extra of [
    {},
    { membershipConsent: 'yes', consentVersion: version },
    { membershipConsent: true, consentVersion: 'old' }
  ])
    assert.equal('membershipConsent' in V.canonicalBookingPayload({ ...booking, ...extra }), false);
});
