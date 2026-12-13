const test = require('node:test'),
  assert = require('node:assert/strict'),
  B = require('./membership-source-budget'),
  R = require('./membership-excess-returns');
test('returned excess never reduces allocated principal or becomes reusable funds', () => {
  assert.equal(
    B.valid({ sourceTotalCents: 20000, allocatedCents: 14000, returnedExcessCents: 6000 }),
    true
  );
  assert.equal(B.valid({ sourceTotalCents: 20000, allocatedCents: 14000 }), true);
  for (const returnedExcessCents of [-1, 6001, 1.5, '0', NaN, Infinity])
    assert.equal(
      B.valid({ sourceTotalCents: 20000, allocatedCents: 14000, returnedExcessCents }),
      false
    );
  assert.equal(
    B.valid({
      sourceTotalCents: Number.MAX_SAFE_INTEGER,
      allocatedCents: Number.MAX_SAFE_INTEGER,
      returnedExcessCents: 1
    }),
    false
  );
});
test('excess return input permits only positive verified duplicate/overpayment evidence, never rejected applications or annual-fee waivers', () => {
  const now = Date.parse('2027-01-01T01:00:00Z'),
    v = {
      referenceId: 'a'.repeat(64),
      amount: '60.00',
      reason: 'overpayment',
      returnedOn: '2027-01-01',
      returnReference: 'Payout-1',
      authorityReference: 'Recorded EC delegation',
      sourceReference: 'Accounts evidence',
      notes: 'Actual completed return'
    };
  assert.equal(R.input(v, { now }).amountCents, 6000);
  for (const change of [
    { reason: 'rejection' },
    { reason: 'annual-fee-waiver' },
    { amount: '0' },
    { amount: '-1' },
    { returnedOn: '2027-01-02' },
    { returnReference: '' },
    { authorityReference: '' },
    { sourceReference: '' },
    { notes: 'bad\u0000' }
  ])
    assert.throws(() => R.input({ ...v, ...change }, { now }), { status: 400 });
});
