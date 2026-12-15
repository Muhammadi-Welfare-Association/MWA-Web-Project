const test = require('node:test'),
  assert = require('node:assert/strict'),
  F = require('./membership-application-form');
const now = Date.parse('2026-12-15T01:00:00Z');
const valid = (change = {}) => ({
  address: { street: '1 Synthetic St', suburb: 'Kemps Creek', postcode: '2178' },
  age: 30,
  nswResidentSince: '2020-01-01',
  previousMember: false,
  expelled: false,
  organisations: [],
  declarations: Object.fromEntries(F.DECLARATIONS.map((key) => [key, true])),
  signedName: 'Synthetic Person',
  ...change
});
test('a complete form is normalised and unknown or irrelevant answers are dropped', () => {
  const form = F.clean(
    valid({ lapseReason: 'ignored', expulsionReason: 'ignored', approved: true }),
    now
  );
  assert.equal(form.signedDate, '2026-12-15');
  assert.equal(form.lapseReason, '');
  assert.equal(form.expulsionReason, '');
  assert.equal(form.approved, undefined);
  assert.equal(form.address.state, 'NSW');
});
test('clause 3.1 age and six-month residence limits use Sydney dates', () => {
  assert.equal(F.sixMonthsBefore('2026-12-15'), '2026-06-15');
  assert.equal(F.sixMonthsBefore('2026-08-31'), '2026-02-28');
  assert.equal(F.sixMonthsBefore('2026-03-10'), '2025-09-10');
  assert.ok(F.clean(valid({ age: 18, nswResidentSince: '2026-06-15' }), now));
  for (const change of [
    { age: 17 },
    { age: '30' },
    { age: 18.5 },
    { age: 121 },
    { nswResidentSince: '2026-06-16' },
    { nswResidentSince: '2027-01-01' },
    { nswResidentSince: '' }
  ])
    assert.throws(() => F.clean(valid(change), now), { status: 400 });
});
test('missing answers, reasons, declarations and signature are refused', () => {
  for (const change of [
    { address: {} },
    { address: { street: '1 A St', suburb: 'X', postcode: '21' } },
    { previousMember: undefined },
    { previousMember: true },
    { previousMember: true, lapseReason: 'Moved', previousFromYear: 2010, previousToYear: 2005 },
    { previousMember: true, lapseReason: 'Moved', previousToYear: 2027 },
    { expelled: 'no' },
    { expelled: true, expulsionReason: ' ' },
    { organisations: [{ name: '' }] },
    { organisations: [null] },
    { organisations: Array(4).fill({ name: 'Org' }) },
    { alternateEmail: 'not-an-email' },
    { homePhone: 'call me' },
    { signedName: '' },
    { declarations: {} },
    ...F.DECLARATIONS.map((key) => ({
      declarations: { ...valid().declarations, [key]: false }
    }))
  ])
    assert.throws(() => F.clean(valid(change), now), { status: 400 }, JSON.stringify(change));
  assert.throws(() => F.clean(null, now), { status: 400 });
  const history = F.clean(
    valid({
      previousMember: true,
      lapseReason: 'Moved\ninterstate',
      previousFromYear: 2001,
      expelled: true,
      expulsionReason: 'Dispute',
      organisations: [{ name: 'Synthetic Centre', joined: '2015' }]
    }),
    now
  );
  assert.equal(history.previousFromYear, 2001);
  assert.equal(history.organisations[0].membershipNumber, '');
});
