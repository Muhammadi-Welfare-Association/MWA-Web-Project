const test = require('node:test'),
  assert = require('node:assert/strict'),
  M = require('./import-historical-model');
const original = {
  firstName: 'Synthetic',
  lastName: 'Person',
  membershipNumber: '0007',
  migrationReference: 'old-0007',
  membershipCategory: 'ordinary',
  joinDate: '2001-03-12',
  membershipStatus: 'active',
  periodStart: '2026-07-01',
  periodEnd: '2027-06-30',
  paymentStatus: 'paid',
  alternatePhone: '02 1234 5678',
  postcode: '0123'
};
test('historical import preserves identifiers and separates source financial claims from actual evidence', () => {
  const r = M.row(original);
  assert.equal(r.membershipNumber, '0007');
  assert.equal(r.profile.postcode, '0123');
  assert.equal(r.paymentStatus, 'paid');
  assert.equal(r.recordedStatus, 'active');
  assert.equal(r.status, undefined);
  assert.equal(r.paymentVerified, undefined);
  assert.equal(M.financial([original]), true);
  assert.equal(
    M.financial([{ ...original, periodStart: '', periodEnd: '', paymentStatus: 'unknown' }]),
    false
  );
});
test('historical import validates dates, stable keys and enums and never overwrites populated/owned profile fields', () => {
  for (const change of [
    { joinDate: '2026-02-30' },
    { joinDate: '9999-01-01' },
    { periodEnd: '' },
    { periodEnd: '2025-01-01' },
    { membershipCategory: 'family' },
    { membershipStatus: 'paid' },
    { paymentStatus: 'verified' },
    { migrationReference: '' },
    { membershipNumber: '' },
    { membershipId: 'bad/path' }
  ])
    assert.throws(() => M.row({ ...original, ...change }), { status: 400 });
  assert.equal(M.repeated([original, { ...original }], M.row(original)), true);
  const p = M.additions(
    { firstName: 'Current', mobile: '0412345000' },
    { firstName: 'Old', mobile: '', suburb: 'Test' }
  );
  assert.equal(p.profile.firstName, 'Current');
  assert.equal(p.profile.mobile, '0412345000');
  assert.equal(p.profile.suburb, 'Test');
  assert.deepEqual(
    M.additions(
      { firstName: 'Current' },
      { firstName: 'Old', email: 'old@example.invalid' },
      { owned: true }
    ).filled,
    []
  );
});
