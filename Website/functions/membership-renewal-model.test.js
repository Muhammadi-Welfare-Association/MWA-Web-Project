const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./membership-renewal-model'),
  F = require('./membership-fees-model');
test('renewal opens exactly 90 calendar days before 30 June across leap years and Sydney midnight', () => {
  for (const year of [2026, 2027, 2028, 2029]) {
    const w = R.window(year);
    assert.equal(w.opensOn, year + '-04-01');
    assert.equal((Date.parse(w.renewalDueOn) - Date.parse(w.opensOn)) / 86400000, 90);
    assert.equal(w.period.startDate, year + '-07-01');
  }
  const quote = { window: R.window(2027), fee: F.quote('ordinary', 2027, 'renewal') };
  assert.equal(
    R.projection(quote, { now: Date.parse('2027-03-31T12:59:59Z'), financialCurrent: true }).status,
    'scheduled'
  );
  assert.equal(
    R.projection(quote, { now: Date.parse('2027-03-31T13:00:00Z'), financialCurrent: true }).status,
    'open'
  );
  assert.equal(
    R.projection(quote, { now: Date.parse('2027-04-01T00:00:00Z'), financialCurrent: true })
      .annualFeeCents,
    14000
  );
});
test('opening lead time is validated, quotes never grant payment/benefits and current/next-year exceptions stay held', () => {
  for (const bad of [-1, 366, 90.5, '90', null])
    assert.throws(() => R.openingDays(bad), { status: 400 });
  assert.equal(R.window(2027, 0).opensOn, '2027-06-30');
  assert.equal(R.window(2027, 30).opensOn, '2027-05-31');
  const q = { window: R.window(2027), fee: F.quote('ordinary', 2027, 'renewal') };
  assert.equal(R.projection(q).status, 'current-year-review-required');
  assert.equal(
    R.projection(q, { financialCurrent: true, existingNextPeriod: true }).status,
    'next-period-review-required'
  );
  assert.equal(R.projection(q, { financialCurrent: true }).paymentAvailable, false);
  assert.equal(R.projection(q, { financialCurrent: true }).financialEligibilityGranted, false);
});
