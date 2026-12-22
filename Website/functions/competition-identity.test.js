'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const I = require('./competition-identity');
const secret = 'a'.repeat(48);
test('Australian local mobile and international form identify the same contact', () => {
  assert.equal(I.phone('0412 345 678'), '+61412345678');
  assert.equal(I.phone('+61 412 345 678'), '+61412345678');
  assert.equal(
    I.participantId(secret, 'competition', 'mobile', I.phone('0412 345 678')),
    I.participantId(secret, 'competition', 'mobile', I.phone('+61 412 345 678'))
  );
  assert.equal(I.email('  Visitor@Example.COM '), 'visitor@example.com');
});
test('verification code and challenge are scoped to competition, contact and browser session', () => {
  const id = 'A'.repeat(43),
    code = '123456',
    verifier = I.codeVerifier(secret, id, code);
  assert.equal(I.equal(verifier, I.codeVerifier(secret, id, code)), true);
  assert.equal(I.equal(verifier, I.codeVerifier(secret, id, '123457')), false);
  const proof = {
    competitionId: 'one',
    phase: 'submission',
    method: 'email',
    selectedContact: 'visitor@example.com',
    sessionIdHash: I.sessionHash('abcdefghijklmnop')
  };
  const challenge = {
    purpose: 'competition-entry',
    competitionId: 'one',
    phase: 'submission',
    method: 'email',
    contact: 'visitor@example.com',
    sessionIdHash: proof.sessionIdHash,
    status: 'verified',
    expiresAt: Date.now() + 60000
  };
  assert.equal(I.challengeValid(challenge, proof), true);
  assert.equal(I.challengeValid(challenge, { ...proof, competitionId: 'two' }), false);
  assert.equal(I.challengeValid(challenge, { ...proof, phase: 'registration' }), false);
  assert.equal(
    I.challengeValid(challenge, { ...proof, sessionIdHash: I.sessionHash('different-session') }),
    false
  );
  assert.equal(I.challengeValid({ ...challenge, status: 'consumed' }, proof), false);
});
test('only published free competitions in the correct active stage accept entries', () => {
  const competition = {
    publicVisibility: true,
    status: 'submission-open',
    config: {
      fees: { entry: 0, registration: 0 },
      schedule: {
        submissionOpen: '2026-01-01T00:00:00.000Z',
        submissionClose: '2099-01-01T00:00:00.000Z'
      }
    }
  };
  assert.equal(I.phaseOpen(competition, 'submission'), true);
  assert.equal(I.phaseOpen(competition, 'registration'), false);
  assert.equal(I.phaseOpen({ ...competition, publicVisibility: false }, 'submission'), false);
  assert.equal(
    I.phaseOpen(
      { ...competition, config: { ...competition.config, fees: { entry: 5 } } },
      'submission'
    ),
    false
  );
});
