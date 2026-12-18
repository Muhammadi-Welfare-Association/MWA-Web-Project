const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canMergeOccurrence,
  clashOverlap,
  overlapsInTime,
  replaceBlocker,
  planRecurringConflicts
} = require('./recurringConflictPlan');
const event = { index: 2, startAt: '2027-03-10T08:00:00Z', endAt: '2027-03-10T10:00:00Z' };
const other = {
  id: 'old',
  title: 'Existing Majlis',
  startAt: '2027-03-10T09:00:00Z',
  endAt: '2027-03-10T11:00:00Z',
  venueId: 'main',
  departmentName: 'MWA Programs',
  status: 'confirmed'
};
const refs = [{ id: 'new-1' }, { id: 'new-2' }];
const occurrences = [
  { ...event, index: 1, startAt: '2027-03-09T08:00:00Z', endAt: '2027-03-09T10:00:00Z' },
  event
];
const overlaps = {
  details: new Map([
    ['new-1', []],
    ['new-2', [other]]
  ])
};
test('requires an explicit choice for every conflicting occurrence', () => {
  assert.throws(
    () => planRecurringConflicts(occurrences, refs, overlaps, [], 'main', 'MWA Programs'),
    /Choose how/
  );
  assert.deepEqual(
    planRecurringConflicts(
      occurrences,
      refs,
      overlaps,
      [{ index: 2, action: 'skip' }],
      'main',
      'MWA Programs'
    ).map((row) => row.action),
    ['create', 'skip']
  );
});
test('merge choice requires one current, overlapping MWA programme in the same venue', () => {
  assert.equal(canMergeOccurrence(event, other, 'main', 'MWA Programs'), true);
  assert.deepEqual(
    planRecurringConflicts(
      occurrences,
      refs,
      overlaps,
      [{ index: 2, action: 'merge', conflictId: 'old' }],
      'main',
      'MWA Programs'
    ).map((row) => row.action),
    ['create', 'merge']
  );
  assert.throws(
    () =>
      planRecurringConflicts(
        occurrences,
        refs,
        overlaps,
        [{ index: 2, action: 'merge', conflictId: 'different' }],
        'main',
        'MWA Programs'
      ),
    /cannot be merged/
  );
  assert.equal(
    canMergeOccurrence(event, { ...other, venueId: 'shed' }, 'main', 'MWA Programs'),
    false
  );
  assert.equal(
    canMergeOccurrence(
      event,
      { ...other, startAt: '2027-03-10T11:00:00Z' },
      'main',
      'MWA Programs'
    ),
    false
  );
});
test('the older review choice keeps both dates, with the new one pending', () => {
  const differentVenue = { ...other, venueId: 'shed' };
  const scope = {
    details: new Map([
      ['new-1', []],
      ['new-2', [differentVenue]]
    ])
  };
  assert.deepEqual(
    planRecurringConflicts(
      occurrences,
      refs,
      scope,
      [{ index: 2, action: 'review' }],
      'main',
      'MWA Programs'
    ).map((row) => [row.action, row.status]),
    [
      ['create', 'confirmed'],
      ['keep', 'pending']
    ]
  );
});
test('rejects stale choices and a series that would create nothing', () => {
  assert.throws(
    () =>
      planRecurringConflicts(
        occurrences,
        refs,
        overlaps,
        [
          { index: 1, action: 'skip' },
          { index: 2, action: 'skip' }
        ],
        'main',
        'MWA Programs'
      ),
    /conflicts changed/
  );
  const all = {
    details: new Map([
      ['new-1', [other]],
      ['new-2', [other]]
    ])
  };
  assert.throws(
    () =>
      planRecurringConflicts(
        occurrences,
        refs,
        all,
        [
          { index: 1, action: 'skip' },
          { index: 2, action: 'skip' }
        ],
        'main',
        'MWA Programs'
      ),
    /at least one/
  );
});

const NOW = '2027-01-01T00:00:00Z';
const plan = (details, decisions) =>
  planRecurringConflicts(
    occurrences,
    refs,
    {
      details: new Map([
        ['new-1', []],
        ['new-2', details]
      ])
    },
    decisions,
    'main',
    'MWA Programs',
    NOW
  );

test('keep both: confirmed for a buffer-only clash, pending when the times overlap', () => {
  const buffer = { ...other, startAt: '2027-03-10T10:30:00Z', endAt: '2027-03-10T11:30:00Z' };
  assert.equal(overlapsInTime(event, buffer), false);
  assert.equal(overlapsInTime(event, other), true);
  const [, kept] = plan([buffer], [{ index: 2, action: 'keep' }]);
  assert.deepEqual(
    [kept.action, kept.status, kept.waivedConflictIds],
    ['keep', 'confirmed', ['old']]
  );
  const [, clash] = plan([buffer, { ...other, id: 'old2' }], [{ index: 2, action: 'keep' }]);
  assert.deepEqual([clash.status, clash.waivedConflictIds], ['pending', []]);
});

test('replace removes every clashing event and creates the date confirmed', () => {
  const second = { ...other, id: 'old2' };
  const [, row] = plan(
    [other, second],
    [{ index: 2, action: 'replace', conflictIds: ['old2', 'old'] }]
  );
  assert.deepEqual(
    [row.action, row.status, row.removeIds],
    ['replace', 'confirmed', ['old', 'old2']]
  );
  assert.throws(
    () => plan([other, second], [{ index: 2, action: 'replace', conflictIds: ['old'] }]),
    /changed/
  );
  assert.throws(
    () =>
      plan(
        [{ ...other, hasMergeHistory: true }],
        [{ index: 2, action: 'replace', conflictIds: ['old'] }]
      ),
    /merge history/
  );
  assert.throws(
    () =>
      plan(
        [{ ...other, startAt: '2026-12-01T00:00:00Z' }],
        [{ index: 2, action: 'replace', conflictIds: ['old'] }]
      ),
    /already started/
  );
  assert.equal(replaceBlocker(other, NOW), '');
});

test('an event cannot be merged on one date and replaced on another', () => {
  const both = {
    details: new Map([
      ['new-1', [other]],
      ['new-2', [other]]
    ])
  };
  const first = {
    ...occurrences[0],
    startAt: '2027-03-10T09:30:00Z',
    endAt: '2027-03-10T10:30:00Z'
  };
  assert.throws(
    () =>
      planRecurringConflicts(
        [first, event],
        refs,
        both,
        [
          { index: 1, action: 'merge', conflictId: 'old' },
          { index: 2, action: 'replace', conflictIds: ['old'] }
        ],
        'main',
        'MWA Programs',
        NOW
      ),
    /both merged and replaced/
  );
});

test('keep both follows the linked-venue buffer rule (#275)', () => {
  const buffer = { ...other, startAt: '2027-03-10T10:30:00Z', endAt: '2027-03-10T11:30:00Z' };
  const linked = { ...buffer, id: 'hall', venueId: 'hall' };
  assert.equal(clashOverlap(event, buffer, 'main'), 'buffer');
  assert.equal(clashOverlap(event, linked, 'main'), 'area');
  assert.equal(clashOverlap(event, other, 'main'), 'time');
  const [, row] = plan([linked], [{ index: 2, action: 'keep' }]);
  assert.deepEqual([row.status, row.waivedConflictIds], ['pending', []]);
  const [, mixed] = plan([buffer, linked], [{ index: 2, action: 'keep' }]);
  assert.equal(mixed.status, 'pending');
});
