const test = require('node:test'),
  assert = require('node:assert/strict'),
  D = require('./community-directory-model');
const id = (n) => 'p' + n;
const person = (n, profile = {}) => ({
  id: id(n),
  revision: 1,
  profile: { firstName: 'Person', lastName: String(n), suburb: 'Kemps Creek', ...profile }
});
function build() {
  const people = [
    {
      ...person(1, {
        firstName: 'Fatima',
        email: 'fatima@example.invalid',
        mobile: '+61400000001'
      }),
      // Proved for an earlier number, which the office has since corrected.
      formVerified: {
        email: { value: 'fatima@example.invalid' },
        mobile: { value: '+61400000002' }
      }
    },
    person(2, { suburb: 'Austral' }),
    person(3, { suburb: ' austral ' }),
    person(4),
    person(5),
    { ...person(6), mergedInto: id(1) }
  ];
  const sources = [
    { personId: id(1), tag: 'niaz-sponsor', date: '2026-11-01' },
    { personId: id(1), tag: 'event-contact', date: '2023-01-10' },
    { personId: id(2), tag: 'form-respondent', date: '2024-03-01' },
    { personId: id(3), tag: 'niaz-applicant', date: null }
  ];
  const memberships = new Map([
    [id(1), [{ id: 'm1', status: 'active', joinedAt: '2020-07-01T00:00:00Z', paid: true }]],
    [id(2), [{ id: 'm2', status: 'suspended', joinedAt: '2019-02-01' }]],
    [id(4), [{ id: 'm4', status: 'ceased', joinedAt: '2010-01-01' }]],
    [id(5), [{ id: 'm5', status: 'active', syntheticTestActivation: true, paid: true }]]
  ]);
  const applications = new Map([
    [id(3), [{ state: 'submitted', submittedAt: '2026-12-01T01:00:00Z' }]],
    [id(4), [{ state: 'rejected', submittedAt: '2011-01-01T01:00:00Z' }]]
  ]);
  return D.facts({
    people,
    sources,
    accounts: new Set([id(2)]),
    memberships,
    applications,
    financial: (m) => m.paid === true
  });
}
const all = D.access([
  'membership-community',
  'membership-admin',
  'niaz',
  'events-bookings',
  'form-insights-people'
]);
const today = '2026-12-18';
test('tags and the one membership tag per person come from linked records', () => {
  const rows = build().map((p) => D.project(p, all)),
    by = Object.fromEntries(rows.map((r) => [r.personId, r]));
  assert.equal(rows.length, 5, 'merged people are not counted');
  assert.deepEqual(by.p1.verified, { email: true, mobile: false });
  assert.deepEqual(by.p2.verified, { email: false, mobile: false });
  assert.deepEqual(by.p1.engagement, ['niaz-sponsor', 'event-contact']);
  assert.equal(by.p1.membership, 'financial');
  assert.equal(by.p1.firstActivity, '2020-07-01');
  assert.equal(by.p1.lastActivity, '2026-11-01');
  assert.deepEqual(by.p2.engagement, ['form-respondent', 'website-user']);
  assert.equal(by.p2.membership, 'member');
  assert.equal(by.p3.membership, 'applicant');
  assert.equal(by.p3.lastActivity, '2026-12-01');
  assert.equal(by.p4.membership, 'former');
  // A synthetic test membership is ignored entirely.
  assert.equal(by.p5.membership, 'never');
  assert.equal(by.p5.lastActivity, null);
});
test('membership counts add up to the matching total; engagement counts can overlap', () => {
  const rows = build().map((p) => D.project(p, all)),
    out = D.view(rows, D.clean({}, all), all, { today });
  assert.equal(out.summary.total, 5);
  assert.equal(
    Object.values(out.summary.membership).reduce((a, b) => a + b, 0),
    out.summary.total
  );
  assert.equal(out.summary.engagement['niaz-sponsor'], 1);
  assert.deepEqual(out.options.suburbs, ['Austral', 'Kemps Creek']);
});
test('filters combine with each other and with search', () => {
  const rows = build().map((p) => D.project(p, all)),
    pick = (v) => D.view(rows, D.clean(v, all), all, { today }).items.map((r) => r.personId);
  assert.deepEqual(pick({ suburb: 'AUSTRAL' }), ['p2', 'p3']);
  assert.deepEqual(pick({ tags: ['niaz-sponsor', 'event-contact'] }), ['p1']);
  assert.deepEqual(pick({ membership: 'former' }), ['p4']);
  assert.deepEqual(pick({ activity: '12-months' }), ['p1', 'p3']);
  assert.deepEqual(pick({ activity: '2-years' }), ['p1', 'p3']);
  assert.deepEqual(pick({ activity: 'none-2-years' }), ['p2', 'p4']);
  assert.deepEqual(pick({ activity: 'none' }), ['p5']);
  assert.deepEqual(pick({ q: 'fatima' }), ['p1']);
  assert.deepEqual(pick({ q: 'fatima@example.invalid', membership: 'member' }), []);
  assert.throws(() => D.clean({ membership: 'gold' }, all), { status: 400 });
  assert.throws(() => D.clean({ activity: 'soon' }, all), { status: 400 });
});
test('a tag the officer cannot see is left out of rows, dates, filters and counts', () => {
  const seen = D.access(['membership-community']),
    rows = build().map((p) => D.project(p, seen)),
    out = D.view(rows, D.clean({}, seen), seen, { today }),
    p1 = out.items.find((r) => r.personId === 'p1');
  assert.deepEqual(seen.engagement, ['website-user']);
  assert.deepEqual(p1.engagement, []);
  assert.equal(p1.membership, null);
  // Niaz, event and membership dates are all hidden, so nothing is shown.
  assert.equal(p1.lastActivity, null);
  assert.equal(out.summary.membership, null);
  assert.deepEqual(Object.keys(out.summary.engagement), ['website-user']);
  assert.deepEqual(out.options.membership, []);
  assert.throws(() => D.clean({ tags: ['niaz-sponsor'] }, seen), { status: 400 });
  assert.throws(() => D.clean({ membership: 'financial' }, seen), { status: 400 });
  assert.doesNotMatch(JSON.stringify(out), /niaz|event-contact|financial|former/);
});
test('pages hold 50 people and counts cover every match', () => {
  const people = Array.from({ length: 120 }, (_, n) => person(String(n).padStart(3, '0')));
  const rows = D.facts({
    people,
    sources: [],
    accounts: new Set(),
    memberships: new Map(),
    applications: new Map(),
    financial: () => false
  }).map((p) => D.project(p, all));
  const first = D.view(rows, D.clean({}, all), all, { today });
  assert.equal(first.items.length, 50);
  assert.equal(first.summary.total, 120);
  const second = D.view(rows, D.clean({ after: first.next }, all), all, { today });
  assert.equal(second.items[0].personId, 'p050');
});
test('dates are read from text, Firestore timestamps and Dates as Sydney days', () => {
  assert.equal(D.when('2026-07-01'), '2026-07-01');
  assert.equal(D.when('2026-06-30T15:00:00Z'), '2026-07-01');
  assert.equal(D.when({ toMillis: () => Date.parse('2026-06-30T15:00:00Z') }), '2026-07-01');
  assert.equal(D.when(new Date('2026-06-30T13:00:00Z')), '2026-06-30');
  assert.equal(D.when('not a date'), null);
  assert.equal(D.when(null), null);
});
