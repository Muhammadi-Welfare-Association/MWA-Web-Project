const test = require('node:test'),
  assert = require('node:assert/strict'),
  N = require('./membership-late-notice');
const now = Date.parse('2027-06-01T01:00:00Z'),
  options = { dailyRateCents: 100, year: 2027, actorUid: 'treasurer', now },
  body = {
    lateFeeNoticeOn: '2027-02-01',
    lateFeeNoticeReference: 'Checked member notice evidence',
    lateFeeNoticeVerified: true
  };
test('six calendar months before 1 August means notice by 1 February, including leap-year financial periods', () => {
  assert.equal(N.deadline(2027), '2027-02-01');
  assert.equal(N.deadline(2028), '2028-02-01');
  const v = N.record(N.input(body, { now }), options);
  assert.equal(v.minimumCalendarMonths, 6);
  assert.equal(N.validate(v, { ...options, year: 2028 }), v);
  assert.throws(
    () => N.record(N.input({ ...body, lateFeeNoticeOn: '2027-02-02' }, { now }), options),
    { status: 409 }
  );
  assert.throws(
    () => N.record(N.input({ ...body, lateFeeNoticeOn: '2027-06-01' }, { now }), options),
    { status: 409 }
  );
});
test('missing, future, unverified and wrong-rate notice cannot authorise fees; zero remains exempt', () => {
  assert.equal(N.validate(null, { ...options, dailyRateCents: 0 }), null);
  assert.throws(() => N.validate(null, options), { status: 409 });
  for (const value of [
    { ...body, lateFeeNoticeOn: '2027-06-02' },
    { ...body, lateFeeNoticeVerified: false },
    { ...body, lateFeeNoticeOn: '2027-02-30' },
    { ...body, lateFeeNoticeReference: '' }
  ])
    assert.throws(() => N.input(value, { now }), { status: 400 });
  const v = N.record(N.input(body, { now }), options);
  assert.throws(() => N.validate(v, { ...options, dailyRateCents: 200 }), { status: 409 });
  assert.throws(() => N.validate({ ...v, verifiedAt: '2028-01-01T00:00:00Z' }, options), {
    status: 409
  });
  assert.equal(N.input({}, options), null);
});
