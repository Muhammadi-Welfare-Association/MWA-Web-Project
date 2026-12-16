const test = require('node:test'),
  assert = require('node:assert/strict'),
  L = require('./membership-late-fees-model');
const q = (value) =>
  L.calculate({
    year: 2027,
    asOfDate: '2027-08-01',
    dailyRateCents: 125,
    principalCents: 14000,
    ...value
  });
test('July grace is never charged and the first chargeable day is 1 August', () => {
  for (const asOfDate of ['2027-04-01', '2027-07-01', '2027-07-31'])
    assert.equal(q({ asOfDate }).lateFeeCents, 0);
  assert.equal(q({}).chargeableDays, 1);
  assert.equal(q({}).totalDueCents, 14125);
  assert.equal(q({ asOfDate: '2027-08-31' }).lateFeeCents, 3875);
  assert.equal(q({ asOfDate: '2027-09-30' }).chargeableDays, 61);
  assert.equal(q({ dailyRateCents: 0 }).totalDueCents, 14000);
  assert.equal(q({ principalCents: 0 }).chargeableDays, 0);
});
test('calendar days handle Sydney DST, leap days and optional explicit cessation boundaries without inventing policy', () => {
  assert.equal(q({ asOfDate: '2027-10-04' }).chargeableDays, 61);
  assert.equal(q({ asOfDate: '2027-12-01', stopBeforeDate: '2027-10-01' }).chargeableDays, 61);
  const leap = L.calculate({
    year: 2027,
    asOfDate: '2028-03-01',
    dailyRateCents: 1,
    principalCents: 1
  });
  assert.equal(leap.chargeableDays, 61);
  assert.equal(q({ asOfDate: '2027-08-01', stopBeforeDate: '2027-08-01' }).lateFeeCents, 0);
});
test('only assessed late fees may be waived; principal, invalid dates and integer overflow are protected', () => {
  const v = q({ waivedLateFeeCents: 125 });
  assert.equal(v.totalDueCents, 14000);
  assert.equal(v.principalCents, 14000);
  assert.throws(() => q({ waivedLateFeeCents: 126 }), { status: 400 });
  for (const dailyRateCents of [-1, 0.1, NaN, Number.MAX_SAFE_INTEGER])
    assert.throws(() => q({ dailyRateCents, asOfDate: '2027-08-31' }), { status: 409 });
  assert.throws(() => q({ asOfDate: '2027-02-30' }), { status: 409 });
});
