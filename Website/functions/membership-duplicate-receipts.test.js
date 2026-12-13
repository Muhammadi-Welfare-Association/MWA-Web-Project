const test = require('node:test'),
  assert = require('node:assert/strict');
const D = require('./membership-duplicate-receipts');
const now = Date.parse('2026-12-11T00:00:00Z');
const value = {
  method: 'eftpos',
  primaryMethod: 'cash',
  reference: '0007  ab',
  primaryReference: '0001',
  sourceTotal: '140.00',
  receivedDate: '2026-12-10',
  sourceReference: 'Independent received-funds record',
  authorityReference: 'Approved authority',
  notes: 'Separately received duplicate'
};
test('manual duplicate identifiers normalize spacing/case while preserving leading zeroes and method', () => {
  const a = D.input(value, { now }),
    b = D.input({ ...value, reference: '0007 AB' }, { now });
  assert.equal(a.referenceId, b.referenceId);
  assert.notEqual(a.referenceId, D.input({ ...value, reference: '7 AB' }, { now }).referenceId);
  assert.notEqual(a.referenceId, D.input({ ...value, method: 'cash' }, { now }).referenceId);
  assert.equal(a.totalCents, 14000);
});
test('duplicate certification accepts only separate positive actual manual receipts with independent evidence', () => {
  for (const change of [
    { method: 'stripe' },
    { primaryMethod: 'stripe' },
    { method: 'cash', reference: '0001' },
    { sourceTotal: '0' },
    { sourceTotal: '-1' },
    { receivedDate: '2026-12-12' },
    { receivedDate: '2026-02-30' },
    { sourceReference: '' },
    { authorityReference: '' },
    { notes: 'x\nprivate' }
  ])
    assert.throws(() => D.input({ ...value, ...change }, { now }), { status: 400 });
});
