'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const E = require('./competition-eligibility');
const V = require('./competition-verification');
const config = {
  timezone: 'Australia/Sydney',
  eligibility: { guardianConsent: true, minAge: null, maxAge: null }
};
const now = Date.parse('2026-11-30T02:00:00Z');
test('Sydney birthday boundaries and invalid dates are enforced', () => {
  assert.equal(E.ageOn('2008-11-30', 'Australia/Sydney', now), 18);
  assert.equal(E.ageOn('2008-12-01', 'Australia/Sydney', now), 17);
  for (const date of ['2026-02-29', '2026-13-01', '2027-01-01', '1800-01-01', ''])
    assert.throws(() => E.ageOn(date, 'Australia/Sydney', now));
});
test('minor entry requires explicit guardian details; adults do not', () => {
  assert.deepEqual(E.validate(config, { dateOfBirth: '2008-11-30' }, now), {
    dateOfBirth: '2008-11-30',
    age: 18,
    minor: false
  });
  assert.throws(() => E.validate(config, { dateOfBirth: '2010-11-30' }, now));
  assert.deepEqual(
    E.validate(
      config,
      {
        dateOfBirth: '2010-11-30',
        guardianName: 'Parent',
        guardianEmail: 'PARENT@example.org',
        guardianConsent: true
      },
      now
    ),
    {
      dateOfBirth: '2010-11-30',
      age: 16,
      minor: true,
      guardianName: 'Parent',
      guardianEmail: 'parent@example.org',
      guardianConsent: true
    }
  );
  assert.throws(
    () =>
      E.validate({ ...config, eligibility: { minAge: 18 } }, { dateOfBirth: '2010-11-30' }, now),
    /age requirements/
  );
  assert.throws(
    () =>
      E.validate({ ...config, eligibility: { maxAge: 16 } }, { dateOfBirth: '2008-11-30' }, now),
    /age requirements/
  );
});
test('guardian proof matches competition, phase, email, session and expiry', () => {
  const proof = {
    purpose: 'competition-guardian',
    competitionId: 'abc',
    phase: 'submission',
    method: 'email',
    contact: 'parent@example.org',
    sessionIdHash: 'hash',
    status: 'verified',
    expiresAt: now + 1000
  };
  const context = {
    competitionId: 'abc',
    phase: 'submission',
    email: 'parent@example.org',
    sessionIdHash: 'hash',
    now
  };
  assert.equal(E.challengeValid(proof, context), true);
  for (const value of [
    { email: 'other@example.org' },
    { competitionId: 'other' },
    { phase: 'registration' },
    { sessionIdHash: 'other' },
    { now: now + 1001 }
  ])
    assert.equal(E.challengeValid(proof, { ...context, ...value }), false);
});
function fixture() {
  const records = new Map([
    [
      'competitions/contest',
      {
        publicVisibility: true,
        status: 'submission-open',
        config: {
          eligibility: { guardianConsent: true },
          fees: { entry: 0, registration: 0 },
          schedule: {
            submissionOpen: '2026-01-01T00:00:00.000Z',
            submissionClose: '2099-01-01T00:00:00.000Z'
          }
        }
      }
    ]
  ]);
  const snap = (path) => ({ exists: records.has(path), data: () => records.get(path) });
  const ref = (path) => ({
    path,
    id: path.split('/').at(-1),
    get: async () => snap(path),
    update: async (value) => records.set(path, { ...records.get(path), ...value })
  });
  const db = {
    doc: ref,
    runTransaction: async (work) =>
      work({
        get: async (r) => snap(r.path),
        set: (r, value) => records.set(r.path, value),
        create: (r, value) => records.set(r.path, value),
        update: (r, value) => records.set(r.path, { ...records.get(r.path), ...value })
      })
  };
  return { db, records };
}
test('appointed-judge exclusion requires email before starting verification', async () => {
  const { db, records } = fixture();
  records.get('competitions/contest').config.eligibility.excludeAssignedJudges = true;
  await assert.rejects(
    V.start(
      db,
      {
        competitionId: 'contest',
        phase: 'submission',
        method: 'mobile',
        contact: '0412345678',
        sessionId: 'abcdefghijklmnop'
      },
      'test-ip',
      'b'.repeat(48),
      async () => {}
    ),
    (error) => error.status === 403 && /email/.test(error.message)
  );
  assert.equal(
    [...records.keys()].some((key) => key.startsWith('_competitionVerificationLimits/')),
    false
  );
});
test('guardian email challenge requires the correct code and clears its verifier', async () => {
  const { db, records } = fixture(),
    messages = [];
  const input = {
    competitionId: 'contest',
    phase: 'submission',
    email: 'Parent@Example.org',
    sessionId: 'abcdefghijklmnop'
  };
  const challenge = await V.startGuardian(db, input, 'test-ip', 'b'.repeat(48), async (message) =>
    messages.push(message)
  );
  assert.equal(messages[0].to, 'parent@example.org');
  const code = messages[0].body.match(/code: (\d{6})/)[1];
  await assert.rejects(
    V.confirmGuardian(
      db,
      { challengeId: challenge.challengeId, sessionId: input.sessionId, code: '000000' },
      'b'.repeat(48)
    )
  );
  assert.deepEqual(
    await V.confirmGuardian(
      db,
      { challengeId: challenge.challengeId, sessionId: input.sessionId, code },
      'b'.repeat(48)
    ),
    { verified: true, challengeId: challenge.challengeId }
  );
  assert.equal(
    records.get('_competitionGuardianChallenges/' + challenge.challengeId).codeVerifier,
    null
  );
});

test('category age bounds are enforced by the server using the selected category', () => {
  const contest = {
    timezone: 'Australia/Sydney',
    eligibility: { guardianConsent: false },
    categories: [
      { id: 'under12', name: 'Under 12', eligibilityOverride: { minAge: 0, maxAge: 11 } },
      { id: 'teens', name: 'Teens', eligibilityOverride: { minAge: 12, maxAge: 17 } }
    ]
  };
  assert.throws(
    () => E.validate(contest, { dateOfBirth: '2016-01-01' }, now),
    /Choose a competition category/
  );
  assert.deepEqual(E.validate(contest, { categoryId: 'under12', dateOfBirth: '2016-01-01' }, now), {
    categoryId: 'under12',
    dateOfBirth: '2016-01-01',
    age: 10,
    minor: true
  });
  assert.throws(
    () => E.validate(contest, { categoryId: 'teens', dateOfBirth: '2016-01-01' }, now),
    /age requirements/
  );
  assert.throws(
    () => E.validate(contest, { categoryId: 'unknown', dateOfBirth: '2016-01-01' }, now),
    /Choose a competition category/
  );
});
