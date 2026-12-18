import test from 'node:test';
import assert from 'node:assert/strict';
import { applyToAll, clashDecision, clashKind, clashOptions } from './seriesClashChoices.mjs';

const clash = (extra = {}) => ({
  id: 'old',
  title: 'Dua e Nudba',
  overlap: 'time',
  canMerge: true,
  replaceBlocker: '',
  ...extra
});
const date = (index, conflicts) => ({ index, hasConflict: conflicts.length > 0, conflicts });

test('offers merge, keep both, replace and skip, in that order', () => {
  const options = clashOptions(date(1, [clash()]));
  assert.deepEqual(
    options.map((o) => [o.action, o.disabled]),
    [
      ['merge', false],
      ['keep', false],
      ['replace', false],
      ['skip', false]
    ]
  );
  assert.match(options[0].label, /Merge with “Dua e Nudba”/);
  assert.match(options[1].detail, /pending/);
});

test('a buffer-only clash keeps both events approved', () => {
  const d = date(1, [clash({ overlap: 'buffer' })]);
  assert.equal(clashKind(d), 'buffer');
  assert.match(clashOptions(d)[1].detail, /both events are approved/);
});

test('merge and replace are disabled with a reason when not allowed', () => {
  const two = date(1, [
    clash(),
    clash({ id: 'b', title: 'Majlis', replaceBlocker: 'it is a combined programme' })
  ]);
  const [merge, , replace] = clashOptions(two);
  assert.equal(merge.disabled, true);
  assert.match(merge.reason, /more than one event/);
  assert.equal(replace.disabled, true);
  assert.match(replace.reason, /“Majlis” can’t be deleted because it is a combined programme/);
});

test('decisions carry the ids the server re-checks', () => {
  const d = date(3, [clash(), clash({ id: 'b' })]);
  assert.deepEqual(clashDecision(d, 'replace'), { action: 'replace', conflictIds: ['old', 'b'] });
  assert.deepEqual(clashDecision(date(3, [clash()]), 'merge'), {
    action: 'merge',
    conflictId: 'old'
  });
  assert.deepEqual(clashDecision(d, 'keep'), { action: 'keep' });
});

test('apply to all skips dates where the action is not allowed', () => {
  const dates = [date(1, []), date(2, [clash()]), date(3, [clash({ canMerge: false })])];
  const { choices, applied } = applyToAll(dates, 'merge', { 3: { action: 'skip' } });
  assert.equal(applied, 1);
  assert.deepEqual(choices, { 2: { action: 'merge', conflictId: 'old' }, 3: { action: 'skip' } });
});

test('a buffer clash in a linked venue area keeps the new event pending (#275)', () => {
  const d = date(1, [clash({ overlap: 'area' })]);
  assert.equal(clashKind(d), 'area');
  assert.match(clashOptions(d)[1].detail, /linked venue area.*pending/);
  assert.equal(
    clashKind(date(2, [clash({ overlap: 'area' }), clash({ overlap: 'time' })])),
    'time'
  );
});
