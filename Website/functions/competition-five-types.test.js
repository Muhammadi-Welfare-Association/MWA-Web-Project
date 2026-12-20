'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Model = require('./competition-model'),
  Life = require('./competition-lifecycle'),
  Quiz = require('./competition-quiz'),
  Eligibility = require('./competition-eligibility');
const now = Date.parse('2026-12-20T01:00:00Z'),
  opens = '2026-12-19T00:00:00Z',
  closes = '2027-01-19T00:00:00Z';
function config(name, type, method, overrides = {}) {
  return Model.cleanConfig({
    name,
    type,
    method,
    description: 'Synthetic acceptance competition',
    instructions: 'Synthetic instructions',
    contactEmail: 'admin@muhammadiwelfare.org.au',
    terms: 'Synthetic terms',
    schedule: {
      registrationOpen: opens,
      registrationClose: closes,
      submissionOpen: opens,
      submissionClose: closes
    },
    stages: [
      'draft',
      method === 'in-person' ? 'registration-open' : 'submission-open',
      method === 'in-person' ? 'registration-closed' : 'submission-closed',
      'eligibility-review',
      'completed'
    ],
    ...overrides
  });
}
function form(phase, fields = []) {
  return { competitionPhase: phase, published: true, expiresAt: closes, fields };
}
test('five independent competition configurations represent distinct opening and eligibility journeys', () => {
  const logo = Model.cleanConfig(require('./fixtures/logo-design-2026-2027.draft.json'));
  assert.equal(Life.publishReadiness(logo, [], now), 'coming-soon');
  const quran = config('Quran Recitation', 'quran-recitation', 'in-person', {
    categories: [
      {
        id: 'children',
        name: 'Under 12',
        eligibilityOverride: { minAge: 0, maxAge: 11 },
        participantLimit: 40
      },
      { id: 'adults', name: 'Adults', eligibilityOverride: { minAge: 18 }, participantLimit: 80 }
    ],
    eligibility: { maxEntries: 1, guardianConsent: true }
  });
  assert.equal(Life.publishReadiness(quran, [form('registration')], now), 'registration-open');
  assert.equal(
    Eligibility.validate(quran, { categoryId: 'adults', dateOfBirth: '1990-01-01' }, now)
      .categoryId,
    'adults'
  );
  assert.throws(
    () => Eligibility.validate(quran, { categoryId: 'children', dateOfBirth: '1990-01-01' }, now),
    /age/
  );
  const photo = config('Community Photography', 'photography', 'online-submission', {
    voting: { enabled: true, method: 'one-per-person', limit: 1, verification: true },
    scoring: { judging: 70, voting: 30, automatic: 0, winnerCount: 1 }
  });
  assert.equal(Life.publishReadiness(photo, [form('submission')], now), 'submission-open');
  const quiz = config('Islamic Knowledge Quiz', 'islamic-knowledge', 'online-assessment', {
    assessment: { method: 'automatic-quiz' },
    scoring: { judging: 0, voting: 0, automatic: 100 },
    quiz: {
      timeLimitMinutes: 15,
      questions: [{ id: 'q1', fieldId: 'q1', answer: 'Makkah', points: 2 }]
    }
  });
  const quizForm = form('submission', [
    { id: 'q1', type: 'radio', required: true, options: ['Makkah', 'Madinah'] }
  ]);
  assert.equal(Life.publishReadiness(quiz, [quizForm], now), 'submission-open');
  assert.equal(Quiz.score(quiz, quizForm, { q1: 'Makkah' }), 100);
  assert.equal(Quiz.score(quiz, quizForm, { q1: 'Madinah' }), 0);
  const art = config('Children’s Art Competition', 'art', 'online-submission', {
    eligibility: { maxAge: 17, guardianConsent: true, maxEntries: 1 }
  });
  assert.equal(Life.publishReadiness(art, [form('submission')], now), 'submission-open');
  assert.throws(
    () =>
      Eligibility.validate(
        art,
        { dateOfBirth: '2017-06-01', guardianEmail: 'guardian@example.org' },
        now
      ),
    /guardian/
  );
  assert.equal(
    Eligibility.validate(
      art,
      {
        dateOfBirth: '2017-06-01',
        guardianName: 'Parent Example',
        guardianEmail: 'guardian@example.org',
        guardianConsent: true
      },
      now
    ).minor,
    true
  );
  assert.equal(new Set([logo, quran, photo, quiz, art].map((item) => item.type)).size, 5);
});
