'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const M = require('./competition-model'),
  L = require('./competition-lifecycle'),
  Quiz = require('./competition-quiz');
const now = Date.parse('2026-11-30T00:00:00Z');
function config() {
  return M.cleanConfig({
    name: 'Knowledge Quiz',
    type: 'islamic-knowledge',
    method: 'online-assessment',
    description: 'Community quiz',
    instructions: 'Answer each question.',
    contactEmail: 'admin@muhammadiwelfare.org.au',
    terms: 'Quiz terms',
    stages: [
      'draft',
      'coming-soon',
      'submission-open',
      'submission-closed',
      'eligibility-review',
      'awaiting-approval',
      'results-published',
      'completed'
    ],
    schedule: { submissionOpen: '2026-11-01T00:00:00Z', submissionClose: '2027-01-01T00:00:00Z' },
    assessment: { method: 'automatic-quiz' },
    scoring: { judging: 0, voting: 0, automatic: 100 },
    quiz: {
      questions: [
        { id: 'q1', fieldId: 'q1', answer: 'A', points: 2 },
        { id: 'q2', fieldId: 'q2', answer: 'C', points: 1 }
      ]
    }
  });
}
const form = {
  competitionPhase: 'submission',
  published: true,
  expiresAt: '2027-01-01T00:00:00Z',
  fields: [
    { id: 'q1', type: 'radio', required: true, options: ['A', 'B'] },
    { id: 'q2', type: 'select', required: true, options: ['C', 'D'] }
  ]
};
test('published shared Form Builder choices match private answer keys before quiz opens', () => {
  const c = config();
  assert.doesNotThrow(() => L.entryReadiness(c, 'submission-open', [form], now));
  assert.throws(
    () =>
      L.entryReadiness(
        c,
        'submission-open',
        [{ ...form, fields: [{ ...form.fields[0], options: ['B', 'C'] }, form.fields[1]] }],
        now
      ),
    /answer/
  );
  assert.equal(Quiz.score(c, form, { q1: 'A', q2: 'D' }), 66.666667);
  assert.equal(Quiz.score(c, form, { q1: 'B', q2: 'D' }), 0);
  assert.equal(
    L.advance(c, 'eligibility-review', 'awaiting-approval', [], { now }).to,
    'awaiting-approval'
  );
});
test('duplicate score keys and incomplete automatic weighting are rejected', () => {
  assert.throws(
    () =>
      M.cleanConfig({
        ...config(),
        quiz: {
          questions: [
            { id: 'a', fieldId: 'q1', answer: 'A', points: 1 },
            { id: 'b', fieldId: 'q1', answer: 'A', points: 1 }
          ]
        }
      }),
    /scored once/
  );
  assert.throws(
    () =>
      L.entryReadiness(
        { ...config(), scoring: { judging: 10, voting: 0, automatic: 90 } },
        'submission-open',
        [form],
        now
      ),
    /100% automatic/
  );
});
