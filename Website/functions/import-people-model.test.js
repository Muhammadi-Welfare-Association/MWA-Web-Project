const test = require('node:test'),
  assert = require('node:assert/strict'),
  P = require('./import-people-model');
const today = '2026-12-17',
  row = (n, extra = {}) => ({
    worksheetRow: n + 1,
    oldId: 'OLD-' + n,
    firstName: 'Ali',
    lastName: 'Example',
    email: 'ali@example.invalid',
    mobile: '0412 345 678',
    joinDate: '2016-01-01',
    lastFeePaid: '2019-08-15',
    ...extra
  });
test('status follows the membership year, July grace, suspension and lapse', () => {
  assert.equal(P.status('', today), 'review-required');
  assert.equal(P.status('2026-07-01', today), 'active');
  assert.equal(P.status('2025-07-10', today), 'lapsed');
  assert.equal(P.status('2025-07-10', '2026-07-20'), 'active-fee-due');
  assert.equal(P.status('2025-07-10', '2026-08-01'), 'suspended');
  assert.equal(P.status('2025-07-10', '2026-09-30'), 'suspended');
  assert.equal(P.status('2025-07-10', '2026-10-01'), 'lapsed');
  assert.equal(P.status('2026-06-30', '2026-06-30'), 'active');
  assert.equal(P.status('2019-08-15', today), 'lapsed');
});
test('the agreed example: two old IDs, one person, lapsed, numbered by first joining', () => {
  const result = P.plan(
    [
      row(1),
      row(2, { joinDate: '2024-03-01', lastFeePaid: '2025-07-05' }),
      row(3, {
        firstName: 'Zara',
        lastName: 'Another',
        email: '',
        mobile: '',
        joinDate: '2010-05-05',
        lastFeePaid: '2026-07-02'
      })
    ],
    { today }
  );
  assert.equal(result.ready, true);
  assert.deepEqual(
    result.people.map((p) => [p.legacyIds, p.firstJoined, p.status]),
    [
      [['OLD-3'], '2010-05-05', 'active'],
      [['OLD-1', 'OLD-2'], '2016-01-01', 'lapsed']
    ]
  );
  assert.equal(result.people[1].lastFeePaid, '2025-07-05');
  const rows = P.rows(result.people, 7);
  assert.deepEqual(
    rows.map((r) => [r.membershipNumber, r.membershipStatus, r.legacyIds.length]),
    [
      ['MWA-0007', 'active', 1],
      ['MWA-0008', 'former', 2]
    ]
  );
  assert.equal(rows[0].paymentStatus, 'unknown');
  assert.equal(rows[0].periodStart, '');
});
test('all three matching merges; one or two is a conflict for an officer; none is separate', () => {
  const rows = [
    row(1),
    // Same name and email, different mobile: a conflict.
    row(2, { mobile: '0499 999 999' }),
    // Only the mobile matches, written differently: a conflict.
    row(3, {
      firstName: 'Bilal',
      lastName: 'Other',
      email: 'b@example.invalid',
      mobile: '+61412345678'
    }),
    // Nothing matches.
    row(4, {
      firstName: 'Sara',
      lastName: 'Else',
      email: 's@example.invalid',
      mobile: '0400 000 001'
    }),
    // A blank email means all three cannot match: a conflict, not a merge.
    row(5, { email: '' }),
    // Case, spacing and accents are ignored.
    row(6, { firstName: ' ALI ', lastName: 'Exámple' })
  ];
  const first = P.plan(rows, { today });
  assert.equal(first.ready, false);
  assert.deepEqual(first.people.find((p) => p.legacyIds.includes('OLD-1')).legacyIds, [
    'OLD-1',
    'OLD-6'
  ]);
  const pairs = first.conflicts.map((c) => [c.id, c.matches]);
  assert.deepEqual(
    pairs.find(([id]) => id === 'OLD-1|OLD-2'),
    ['OLD-1|OLD-2', ['name', 'email']]
  );
  assert.deepEqual(
    pairs.find(([id]) => id === 'OLD-1|OLD-3'),
    ['OLD-1|OLD-3', ['mobile']]
  );
  assert.ok(pairs.some(([id]) => id === 'OLD-1|OLD-5'));
  assert.ok(!first.conflicts.some((c) => c.oldIds.includes('OLD-4')));
  const decisions = Object.fromEntries(first.conflicts.map((c) => [c.id, 'separate']));
  decisions['OLD-1|OLD-2'] = 'merge';
  const held = P.plan(rows, { today, decisions });
  // Separated people still share Ali's mobile: someone must keep it before numbering.
  assert.equal(held.ready, false);
  assert.deepEqual(
    held.shared.map((x) => x.field),
    ['mobile']
  );
  const keepers = { [held.shared[0].id]: 'OLD-1' },
    second = P.plan(rows, { today, decisions, keepers });
  assert.equal(second.ready, true);
  assert.deepEqual(second.people.find((p) => p.legacyIds.includes('OLD-1')).legacyIds.sort(), [
    'OLD-1',
    'OLD-2',
    'OLD-6'
  ]);
  assert.equal(second.counts.people, 4);
});
test('problems block the import and are listed together', () => {
  const result = P.plan(
    [
      row(1, { oldId: 'EXAMPLE-0012' }),
      row(2, { joinDate: '', email: 'not-an-email' }),
      row(3, { oldId: 'OLD-4' }),
      row(4),
      row(5, { lastFeePaid: '2015-01-01' }),
      row(6, { category: 'Life' })
    ],
    { today }
  );
  assert.equal(result.ready, false);
  const issues = Object.fromEntries(result.errors.map((e) => [e.worksheetRow, e.issues.join(' ')]));
  assert.match(issues[2], /example row/);
  assert.match(issues[3], /Joining date is required.*Email/);
  assert.match(issues[5], /appears on more than one row/);
  assert.match(issues[6], /before the joining date/);
  assert.match(issues[7], /Ordinary or Honorary/);
});
test('officer corrections change the status, and April to June payments are listed', () => {
  const rows = [row(1, { lastFeePaid: '2026-05-10' })],
    flagged = P.plan(rows, { today });
  assert.deepEqual(flagged.people[0].flags, ['paid-april-to-june']);
  assert.equal(flagged.people[0].status, 'lapsed');
  const fixed = P.plan(rows, {
    today,
    corrections: {
      'OLD-1': { lastFeePaid: '2026-07-10', reason: 'Bank record found', byName: 'S' }
    }
  });
  assert.equal(fixed.people[0].status, 'active');
  assert.equal(fixed.people[0].corrected.reason, 'Bank record found');
  const set = P.plan(rows, {
    today,
    corrections: { 'OLD-1': { status: 'suspended', reason: 'x' } }
  });
  assert.equal(set.people[0].status, 'suspended');
});
test('separate people sharing a contact need an officer to choose who keeps it', () => {
  const rows = [row(1), row(2, { firstName: 'Fatima', mobile: '0400 000 002' })],
    first = P.plan(rows, { today, decisions: { 'OLD-1|OLD-2': 'separate' } });
  assert.equal(first.ready, false);
  assert.deepEqual(
    first.shared.map((x) => [x.field, x.keeper, x.people.map((p) => p.oldId)]),
    [['email', null, ['OLD-1', 'OLD-2']]]
  );
  const id = first.shared[0].id,
    second = P.plan(rows, {
      today,
      decisions: { 'OLD-1|OLD-2': 'separate' },
      keepers: { [id]: 'OLD-2' }
    });
  assert.equal(second.ready, true);
  assert.equal(second.people.find((p) => p.key === 'OLD-1').email, '');
  assert.equal(second.people.find((p) => p.key === 'OLD-2').email, 'ali@example.invalid');
  // Merged people share nothing with themselves.
  assert.equal(P.plan(rows, { today, decisions: { 'OLD-1|OLD-2': 'merge' } }).shared.length, 0);
});
