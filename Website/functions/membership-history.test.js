const test = require('node:test'),
  assert = require('node:assert/strict'),
  H = require('./membership-history');
const record = { id: 'm', personId: 'p', status: 'active' },
  s = {
    id: 's',
    membershipId: 'm',
    personId: 'p',
    state: 'suspended',
    reason: 'annual-fee-nonpayment',
    effectiveDate: '2026-08-01',
    notes: 'PRIVATE'
  },
  lift = {
    id: 'l',
    membershipId: 'm',
    personId: 'p',
    state: 'approved',
    admissionType: 'ordinary-renewal-payment',
    liftedSuspensionDecisionId: 's',
    createdAt: '2026-09-01T01:00:00Z',
    feeSnapshot: { totalCents: 14000 }
  };
test('immutable suspension history retains dates after payment and excludes private financial details', () => {
  const p = H.project([s, lift], record);
  assert.equal(p.events.length, 2);
  assert.equal(p.events[0].endedOn, '2026-09-01');
  assert.equal(p.reviewRequired, false);
  assert.doesNotMatch(JSON.stringify(p), /PRIVATE|14000|feeSnapshot|notes/);
  assert.equal(H.project([s], record).reviewRequired, true);
  assert.equal(H.project([{ ...s, effectiveDate: 'unknown' }, lift], record).reviewRequired, true);
  assert.equal(H.project([s, { ...lift, createdAt: '2026-07-01' }], record).reviewRequired, true);
});
test('standing digest changes for new facts but future fee billing preserves an existing governance clearance', () => {
  const p = H.project([s, lift], record),
    bill = {
      id: 'fee',
      membershipId: 'm',
      personId: 'p',
      state: 'fee-issued',
      createdAt: '2027-04-01'
    };
  assert.equal(H.project([bill, s, lift], record).sourceDigest, p.sourceDigest);
  assert.notEqual(H.project([s], record).sourceDigest, p.sourceDigest);
  assert.equal(H.project([], record).coverage, 'recorded-history-only');
  assert.equal(H.project([], { ...record, suspensionDecisionId: 'missing' }).reviewRequired, true);
});

test('source-matched cessation ends a fee suspension without erasing the gap or restoration event', () => {
  const suspended = { ...s, overduePeriodId: 'year', previousAdmissionDecisionId: 'admit' },
    ceased = {
      id: 'c',
      membershipId: 'm',
      personId: 'p',
      state: 'ceased',
      reason: 'annual-fee-nonpayment',
      overduePeriodId: 'year',
      previousAdmissionDecisionId: 'admit',
      effectiveDate: '2026-10-01'
    },
    restored = {
      id: 'r',
      membershipId: 'm',
      personId: 'p',
      state: 'approved',
      admissionType: 'ordinary-reinstatement',
      createdAt: '2027-04-01T01:00:00Z'
    };
  const h = H.project([suspended, ceased, restored], record);
  assert.equal(h.events[0].endedOn, '2026-10-01');
  assert.equal(h.events.length, 3);
  assert.equal(h.reviewRequired, false);
  assert.equal(
    H.project([suspended, { ...ceased, overduePeriodId: 'other' }, restored], record)
      .reviewRequired,
    true
  );
});
