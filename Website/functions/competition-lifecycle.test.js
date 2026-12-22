'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const M = require('./competition-model');
const L = require('./competition-lifecycle');
const base = () =>
  M.cleanConfig({
    name: 'Community Photo Competition',
    type: 'photography',
    method: 'online-submission',
    description: 'A community photo challenge.',
    instructions: 'Submit one original photograph.',
    contactEmail: 'admin@muhammadiwelfare.org.au',
    terms: 'Entrants agree to the published rules.',
    stages: [
      'draft',
      'coming-soon',
      'submission-open',
      'submission-closed',
      'eligibility-review',
      'completed'
    ],
    schedule: {
      submissionOpen: '2026-11-01T00:00:00.000Z',
      submissionClose: '2027-01-01T00:00:00.000Z'
    }
  });
const form = () => ({
  competitionPhase: 'submission',
  published: true,
  expiresAt: '2027-01-01T00:00:00.000Z',
  fields: [{ id: 'photo', type: 'image' }]
});
const now = Date.parse('2026-11-30T00:00:00.000Z');
test('public publication starts only at the configured safe stage', () => {
  assert.equal(L.publishReadiness(base(), [], now), 'coming-soon');
  const direct = M.cleanConfig({
    ...base(),
    stages: ['draft', 'submission-open', 'submission-closed', 'completed']
  });
  assert.throws(() => L.publishReadiness(direct, [], now), /linked Form Builder/);
  assert.equal(L.publishReadiness(direct, [form()], now), 'submission-open');
  assert.throws(() => L.publishReadiness({ ...base(), terms: '' }, [], now), /terms/);
});
test('entry readiness rejects paid, member-only and team entries while allowing supported age rules', () => {
  assert.doesNotThrow(() => L.entryReadiness(base(), 'submission-open', [form()], now));
  assert.throws(
    () =>
      L.entryReadiness(
        { ...base(), fees: { ...base().fees, entry: 5 } },
        'submission-open',
        [form()],
        now
      ),
    /Paid/
  );
  assert.throws(
    () =>
      L.entryReadiness(
        { ...base(), eligibility: { ...base().eligibility, audience: 'members' } },
        'submission-open',
        [form()],
        now
      ),
    /Membership/
  );
  assert.throws(() => L.entryReadiness(base(), 'submission-open', [], now), /linked Form Builder/);
  const minors = { ...base(), eligibility: { ...base().eligibility, guardianConsent: true } };
  assert.doesNotThrow(() => L.entryReadiness(minors, 'submission-open', [form()], now));
  assert.throws(
    () =>
      L.entryReadiness(
        { ...base(), eligibility: { ...base().eligibility, teamMode: 'team' } },
        'submission-open',
        [form()],
        now
      ),
    /Team registration/
  );
  assert.doesNotThrow(() =>
    L.entryReadiness(
      { ...base(), eligibility: { ...base().eligibility, minAge: 18 } },
      'submission-open',
      [form()],
      now
    )
  );
});
test('stage movement follows configured order and stops before unfinished assessment', () => {
  assert.equal(
    L.advance(base(), 'coming-soon', 'submission-open', [form()], { now }).to,
    'submission-open'
  );
  assert.equal(
    L.advance(base(), 'submission-open', 'submission-closed', [], { now }).to,
    'submission-closed'
  );
  assert.equal(
    L.advance(base(), 'submission-closed', 'eligibility-review', [], { now }).to,
    'eligibility-review'
  );
  assert.throws(
    () => L.advance(base(), 'eligibility-review', 'initial-judging', [], { now }),
    /configured/
  );
  const cancellable = { ...base(), stages: [...base().stages, 'cancelled'] };
  assert.throws(
    () => L.advance(cancellable, 'coming-soon', 'cancelled', [], { now }),
    /cancellation reason/
  );
  assert.equal(
    L.advance(cancellable, 'coming-soon', 'cancelled', [], { reason: 'Withdrawn', now }).to,
    'cancelled'
  );
});

test('judging and voting stages require approved work and a verified voting window', () => {
  const config = M.cleanConfig({
    ...base(),
    stages: [
      'draft',
      'coming-soon',
      'submission-open',
      'submission-closed',
      'eligibility-review',
      'initial-judging',
      'shortlisting',
      'community-voting',
      'final-judging',
      'awaiting-approval',
      'completed'
    ],
    voting: { enabled: true, method: 'one-per-person', limit: 1, verification: true },
    scoring: { judging: 70, voting: 30, automatic: 0, winnerCount: 1 },
    schedule: {
      ...base().schedule,
      votingOpen: '2026-11-01T00:00:00.000Z',
      votingClose: '2027-01-01T00:00:00.000Z'
    }
  });
  assert.throws(
    () => L.advance(config, 'eligibility-review', 'initial-judging', [], { now }),
    /anonymous judging packet/
  );
  assert.equal(
    L.advance(config, 'eligibility-review', 'initial-judging', [], { now, approvedPackets: 1 }).to,
    'initial-judging'
  );
  assert.throws(
    () => L.advance(config, 'initial-judging', 'shortlisting', [], { now }),
    /final judge assessment/
  );
  assert.equal(
    L.advance(config, 'initial-judging', 'shortlisting', [], { now, finalScores: 1 }).to,
    'shortlisting'
  );
  assert.equal(
    L.advance(config, 'shortlisting', 'community-voting', [], { now, approvedPackets: 1 }).to,
    'community-voting'
  );
  assert.throws(() => L.advance(config, 'awaiting-approval', 'completed', [], { now }), /approval/);
});

test('free in-person and hybrid registration reuse verified linked forms', () => {
  const registration = M.cleanConfig({
    ...base(),
    method: 'in-person',
    stages: ['draft', 'registration-open', 'registration-closed', 'completed'],
    schedule: {
      registrationOpen: '2026-11-01T00:00:00.000Z',
      registrationClose: '2027-01-01T00:00:00.000Z'
    }
  });
  const linked = { ...form(), competitionPhase: 'registration' };
  assert.doesNotThrow(() => L.entryReadiness(registration, 'registration-open', [linked], now));
  assert.throws(
    () => L.entryReadiness(registration, 'submission-open', [form()], now),
    /participation method/
  );
  const hybrid = M.cleanConfig({ ...registration, method: 'hybrid' });
  assert.doesNotThrow(() => L.entryReadiness(hybrid, 'registration-open', [linked], now));
  const quiz = M.cleanConfig({ ...registration, method: 'online-assessment' });
  assert.throws(
    () => L.entryReadiness(quiz, 'registration-open', [linked], now),
    /participation method/
  );
});

test('coming-soon publication requires dates for every configured public entry and voting window', () => {
  const withoutOpen = { ...base(), schedule: { submissionClose: base().schedule.submissionClose } };
  assert.throws(
    () => L.publishReadiness(withoutOpen, [], now),
    /future closing date for submissions/
  );
  const withVoting = { ...base(), stages: [...base().stages, 'community-voting'] };
  assert.throws(
    () => L.publishReadiness(withVoting, [], now),
    /future closing date for community voting/
  );
  assert.equal(
    L.publishReadiness(
      {
        ...withVoting,
        schedule: {
          ...base().schedule,
          votingOpen: '2027-01-03T00:00:00Z',
          votingClose: '2027-01-10T00:00:00Z'
        }
      },
      [],
      now
    ),
    'coming-soon'
  );
});

test('Logo draft opens on the requested Sydney date and proceeds without a voting stage', () => {
  const config = M.cleanConfig(require('./fixtures/logo-design-2026-2027.draft.json'));
  assert.equal(config.schedule.submissionOpen, '2026-12-22T22:00:00.000Z');
  assert.equal(config.voting.enabled, false);
  assert.equal(config.stages.includes('community-voting'), false);
  assert.deepEqual([config.scoring.judging, config.scoring.voting], [100, 0]);
  assert.equal(L.publishReadiness(config, [], Date.parse('2026-12-20T00:00:00Z')), 'coming-soon');
});

test('Logo draft has one judging round with no shortlisting or final judging stage', () => {
  const config = M.cleanConfig(require('./fixtures/logo-design-2026-2027.draft.json'));
  assert.deepEqual(config.stages, [
    'draft',
    'coming-soon',
    'submission-open',
    'submission-closed',
    'eligibility-review',
    'initial-judging',
    'awaiting-approval',
    'results-published',
    'award-distribution',
    'completed',
    'archived',
    'cancelled'
  ]);
  const now = Date.parse('2027-02-20T00:00:00Z');
  assert.throws(
    () => L.advance(config, 'initial-judging', 'awaiting-approval', [], { now }),
    /final judge assessment/
  );
  assert.equal(
    L.advance(config, 'initial-judging', 'awaiting-approval', [], { now, finalScores: 1 }).to,
    'awaiting-approval'
  );
  assert.throws(
    () => L.advance(config, 'initial-judging', 'shortlisting', [], { now, finalScores: 1 }),
    /configured next stage/
  );
});
