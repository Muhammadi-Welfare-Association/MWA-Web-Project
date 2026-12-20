'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { transition, calculate } = require('./competition-engine');
const M = require('./competition-model');
const logo = M.cleanConfig(require('./fixtures/logo-design-2026-2027.draft.json'));
const marks = (judgeId, n) => ({
  judgeId,
  final: true,
  criteria: Object.fromEntries(logo.assessment.criteria.map((c) => [c.id, n]))
});
test('configured stages advance in order, require approval and retain cancellation reason', () => {
  assert.deepEqual(transition(logo, 'draft', 'coming-soon'), {
    from: 'draft',
    to: 'coming-soon',
    reason: ''
  });
  assert.throws(() => transition(logo, 'draft', 'submission-open'), /current stage/);
  assert.throws(() => transition(logo, 'awaiting-approval', 'results-published'), /approval/);
  assert.equal(
    transition(logo, 'awaiting-approval', 'results-published', { approved: true }).to,
    'results-published'
  );
  assert.throws(() => transition(logo, 'draft', 'cancelled'), /reason/);
  assert.equal(
    transition(logo, 'draft', 'cancelled', { reason: 'Event withdrawn' }).reason,
    'Event withdrawn'
  );
});
test('competitions with voting blend judged scores and verified votes without publishing', () => {
  const r = calculate(
    {
      ...logo,
      voting: { ...logo.voting, enabled: true },
      scoring: { ...logo.scoring, judging: 70, voting: 30 }
    },
    [
      { id: 'a', eligible: true, assessments: [marks('judge-a', 80)], votes: 20 },
      { id: 'b', eligible: true, assessments: [marks('judge-a', 70)], votes: 40 }
    ],
    { calculatedAt: '2027-02-20T00:00:00.000Z' }
  );
  assert.equal(r.rows[0].entryId, 'b');
  assert.equal(r.rows[0].total, 79);
  assert.equal(r.rows[1].total, 71);
  assert.equal(r.approvalRequired, true);
  assert.equal(r.digest.length, 64);
});
test('scoring rejects duplicate judges, ineligible entries and invalid weights', () => {
  assert.throws(
    () =>
      calculate(logo, [
        { id: 'a', eligible: true, assessments: [marks('same', 80), marks('same', 90)], votes: 1 }
      ]),
    /once/
  );
  assert.throws(
    () => calculate(logo, [{ id: 'a', eligible: false, assessments: [marks('j', 80)], votes: 1 }]),
    /eligible/
  );
  assert.throws(
    () =>
      calculate({ ...logo, scoring: { ...logo.scoring, voting: 29 } }, [
        { id: 'a', eligible: true, assessments: [marks('j', 80)], votes: 1 }
      ]),
    /100%/
  );
});
