const test = require('node:test'),
  assert = require('node:assert/strict');
const bookingVerification = require('./bookingVerification');
const { createBookingSubmissionService, AUTH_RATE_LIMIT_MAX } = require('./bookingSubmission');

function fixture(overlaps = [], { now = () => Date.parse('2026-12-10T03:00:00Z') } = {}) {
  const records = new Map(),
    messages = [];
  let serial = 0;
  const ref = (path) => ({
    id: path.split('/').at(-1),
    path,
    get: async () => ({ exists: records.has(path), data: () => records.get(path) })
  });
  const db = {
    collection: (name) => ({ doc: (id) => ref(name + '/' + (id || 'row' + ++serial)) }),
    runTransaction: async (fn) => {
      const pending = [];
      const tx = {
        get: (r) => r.get(),
        create: (r, value) => pending.push(() => records.set(r.path, value)),
        set: (r, value) => pending.push(() => records.set(r.path, value)),
        update: (r, value) =>
          pending.push(() => records.set(r.path, { ...records.get(r.path), ...value }))
      };
      await fn(tx);
      pending.forEach((apply) => apply());
    }
  };
  const service = createBookingSubmissionService({
    db,
    now,
    FieldValue: { serverTimestamp: () => new Date(now()).toISOString() },
    Timestamp: { fromMillis: (x) => x },
    HttpsError: class extends Error {
      constructor(code, message) {
        super(message);
        this.code = code;
      }
    },
    bookingVerification,
    prepareBookingPayload: async (data) => ({
      prepared: data,
      venue: { name: 'Hall' },
      department: { name: 'Events Booking' },
      overrides: []
    }),
    findOverlaps: async () => overlaps,
    resolveBufferHours: () => 0,
    refreshConflictNeighborhood: async () => {},
    issueLink: async () => ({}),
    sendAll: async (list) => messages.push(...list.filter(Boolean)),
    notify: {
      submissionRequester: (saved) => ({ type: 'pending', to: saved.contactEmail }),
      submissionAdmin: (saved) => ({
        type: 'approval-request',
        contactEmail: saved.contactEmail,
        contactPhone: saved.contactPhone
      }),
      decisionRequester: (saved) => ({ type: 'confirmed', to: saved.contactEmail })
    },
    hijriInfoFor: () => null,
    dateKeyOf: () => '',
    logger: { error: () => {} },
    sanitizeVisibility: () => null,
    auditEntry: (x) => x
  });
  return { service, records, messages };
}

const payload = {
  title: 'Synthetic booking',
  venueId: 'hall',
  startAt: '2027-01-01T01:00:00Z',
  endAt: '2027-01-01T02:00:00Z',
  contactEmail: 'synthetic@example.org'
};

test('Authorised admin booking is confirmed without entering public approval queue', async () => {
  const f = fixture(),
    result = await f.service(payload, { isAdmin: true, uid: 'admin', email: 'admin@example.org' });
  assert.equal(result.status, 'confirmed');
  assert.equal(f.records.get('events/' + result.id).status, 'confirmed');
  assert.deepEqual(f.messages, [{ type: 'confirmed', to: 'synthetic@example.org' }]);
});

test('Signed-in non-admin remains pending, cannot request confirmed status, and server overwrites spoofed contactEmail', async () => {
  const f = fixture();
  const result = await f.service(
    {
      ...payload,
      status: 'confirmed',
      contactEmail: 'victim@example.org',
      submissionKey: 'key_member_submission_0001'
    },
    {
      isAdmin: false,
      authenticated: true,
      authMethod: 'email',
      uid: 'member',
      email: 'member@example.org'
    }
  );
  assert.equal(result.status, 'pending');
  const saved = f.records.get('events/' + result.id);
  assert.equal(saved.contactEmail, 'member@example.org');
  assert.equal(saved.contactEmailVerified, true);
  assert.equal(saved.contactVerification?.method, 'auth-email');
  assert.deepEqual(f.messages, [
    { type: 'pending', to: 'member@example.org' },
    { type: 'approval-request', contactEmail: 'member@example.org', contactPhone: undefined }
  ]);
});

test('Phone-authenticated non-admin binds verified phone and suppresses outbound requester email to unverified contactEmail', async () => {
  const f = fixture();
  const result = await f.service(
    {
      ...payload,
      contactEmail: 'unverified-victim@example.org',
      contactPhone: '0400000000',
      submissionKey: 'key_phone_submission_0001'
    },
    {
      isAdmin: false,
      authenticated: true,
      authMethod: 'phone',
      uid: 'phone-user',
      phone: '+61412345678'
    }
  );
  assert.equal(result.status, 'pending');
  const saved = f.records.get('events/' + result.id);
  assert.equal(saved.contactPhone, '+61412345678');
  assert.equal(saved.contactPhoneVerified, true);
  assert.equal(saved.contactEmailVerified, false);
  assert.equal(saved.contactVerification?.method, 'auth-phone');
  // Admin still receives the approval request, but NO outbound email is sent to unverified-victim@example.org.
  assert.deepEqual(f.messages, [
    {
      type: 'approval-request',
      contactEmail: 'unverified-victim@example.org',
      contactPhone: '+61412345678'
    }
  ]);
});

test('Non-admin authenticated submissions enforce idempotency via submissionKey and 5-min fallback without burning rate limit', async () => {
  const f = fixture();
  const caller = {
    isAdmin: false,
    authenticated: true,
    authMethod: 'email',
    uid: 'member-idem',
    email: 'idem@example.org'
  };
  const first = await f.service({ ...payload, submissionKey: 'idem_key_1234567890' }, caller);
  const replay = await f.service({ ...payload, submissionKey: 'idem_key_1234567890' }, caller);
  assert.equal(replay.id, first.id);
  assert.equal(replay.replayed, true);
  // Reusing the same submissionKey with changed booking details must fail closed.
  await assert.rejects(
    f.service(
      { ...payload, title: 'Mutated booking', submissionKey: 'idem_key_1234567890' },
      caller
    ),
    (err) => err.code === 'failed-precondition'
  );
  // Omitting submissionKey uses the 5-minute uid+payloadDigest fallback.
  const noKey1 = await f.service({ ...payload, title: 'Fallback booking' }, caller);
  const noKey2 = await f.service({ ...payload, title: 'Fallback booking' }, caller);
  assert.equal(noKey2.id, noKey1.id);
  assert.equal(noKey2.replayed, true);
});

test('Non-admin authenticated submissions enforce 5 per 15 minutes rate limit per UID and per verified contact', async () => {
  const f = fixture();
  const caller = {
    isAdmin: false,
    authenticated: true,
    authMethod: 'email',
    uid: 'member-rl',
    email: 'rl@example.org'
  };
  for (let i = 0; i < AUTH_RATE_LIMIT_MAX; i++) {
    const res = await f.service(
      { ...payload, title: 'Booking ' + i, submissionKey: 'rl_submission_key_000' + i },
      caller
    );
    assert.equal(res.status, 'pending');
  }
  await assert.rejects(
    f.service(
      { ...payload, title: 'Booking overflow', submissionKey: 'rl_submission_key_9999' },
      caller
    ),
    (err) => err.code === 'resource-exhausted'
  );
  // Different UID sharing the same verified contact is also rate-limited.
  await assert.rejects(
    f.service(
      { ...payload, title: 'Booking contact overflow', submissionKey: 'rl_submission_key_8888' },
      { ...caller, uid: 'other-uid' }
    ),
    (err) => err.code === 'resource-exhausted'
  );
});

test('Admin confirmation cannot bypass an existing venue clash', async () => {
  const f = fixture([{ id: 'existing' }]);
  await assert.rejects(f.service(payload, { isAdmin: true }), /overlapping/);
  assert.equal(f.records.size, 0);
  assert.equal(f.messages.length, 0);
});
