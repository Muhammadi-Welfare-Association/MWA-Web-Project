const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./membership-standing-automation');
test('standing worker is default-off and constitutional dates are not elapsed-month guesses', async () => {
  assert.deepEqual(await S.run(null, { enabled: false }), { disabled: true });
  assert.deepEqual(S.boundary(2027), { suspendOn: '2027-08-01', ceaseOn: '2027-10-01' });
  assert.deepEqual(await S.run(null, { enabled: true, now: Date.parse('2027-07-31T13:59:59Z') }), {
    closed: true
  });
  await assert.rejects(S.run(null, { enabled: true, batchSize: 51 }), { status: 400 });
});
