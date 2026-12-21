'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const V = require('./competition-verification');
const secret = 'b'.repeat(48);
function fixture() {
  const records = new Map([
    [
      'competitions/contest',
      {
        publicVisibility: true,
        status: 'submission-open',
        config: {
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
        create: (r, value) => {
          if (records.has(r.path)) throw Error('duplicate');
          records.set(r.path, value);
        },
        update: (r, value) => records.set(r.path, { ...records.get(r.path), ...value })
      })
  };
  return { db, records };
}
test('email challenge is scoped, rate limited and requires the correct code', async () => {
  const { db, records } = fixture(),
    sent = [];
  const input = {
    competitionId: 'contest',
    phase: 'submission',
    method: 'email',
    contact: 'Visitor@Example.com',
    sessionId: 'abcdefghijklmnop'
  };
  const challenge = await V.start(db, input, 'test-ip', secret, async (mail) => sent.push(mail));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'visitor@example.com');
  assert.equal(
    records.get('_competitionVerificationChallenges/' + challenge.challengeId).codeVerifier.length,
    64
  );
  await assert.rejects(
    V.confirmEmail(
      db,
      { challengeId: challenge.challengeId, sessionId: 'other-session-value', code: '123456' },
      secret
    ),
    (error) => error.status === 410
  );
  await assert.rejects(
    V.confirmEmail(
      db,
      { challengeId: challenge.challengeId, sessionId: input.sessionId, code: '000000' },
      secret
    ),
    (error) => error.status === 400
  );
  const code = sent[0].body.match(/code is (\d{6})/)[1];
  assert.deepEqual(
    await V.confirmEmail(
      db,
      { challengeId: challenge.challengeId, sessionId: input.sessionId, code },
      secret
    ),
    { verified: true, challengeId: challenge.challengeId }
  );
  assert.equal(
    records.get('_competitionVerificationChallenges/' + challenge.challengeId).codeVerifier,
    null
  );
  await V.start(db, input, 'test-ip', secret, async () => {});
  await V.start(db, input, 'test-ip', secret, async () => {});
  await assert.rejects(
    V.start(db, input, 'test-ip', secret, async () => {}),
    (error) => error.status === 429
  );
});
test('local 04 mobile matches a fresh Firebase Phone Auth identity', async () => {
  const { db } = fixture(),
    input = {
      competitionId: 'contest',
      phase: 'submission',
      method: 'mobile',
      contact: '0412 345 678',
      sessionId: 'abcdefghijklmnop'
    };
  const challenge = await V.start(db, input, 'mobile-ip', secret, async () => {
    throw Error('should not email');
  });
  const getAuth = () => ({
    verifyIdToken: async () => ({
      phone_number: '+61412345678',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'phone' }
    })
  });
  assert.deepEqual(
    await V.confirmMobile(
      db,
      { challengeId: challenge.challengeId, sessionId: input.sessionId, idToken: 'fixture' },
      getAuth
    ),
    { verified: true, challengeId: challenge.challengeId }
  );
});
test('drafts and paid competitions cannot start contact verification', async () => {
  const { db, records } = fixture(),
    input = {
      competitionId: 'contest',
      phase: 'submission',
      method: 'email',
      contact: 'visitor@example.com',
      sessionId: 'abcdefghijklmnop'
    };
  records.get('competitions/contest').publicVisibility = false;
  await assert.rejects(
    V.start(db, input, 'ip', secret, async () => {}),
    (error) => error.status === 410
  );
  records.get('competitions/contest').publicVisibility = true;
  records.get('competitions/contest').config.fees.entry = 10;
  await assert.rejects(
    V.start(db, input, 'ip', secret, async () => {}),
    (error) => error.status === 410
  );
});
