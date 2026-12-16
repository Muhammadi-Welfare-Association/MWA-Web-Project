const test = require('node:test'),
  assert = require('node:assert/strict'),
  A = require('./membership-renewal-automation');
test('automatic renewal issuance requires both independent release flags and validates the batch cap before database access', async () => {
  const keys = ['MWA_MEMBERSHIP_RENEWALS_ENABLED', 'MWA_MEMBERSHIP_RENEWAL_AUTOMATION_ENABLED'],
    before = keys.map((k) => process.env[k]);
  try {
    for (const [billing, automatic] of [
      ['false', 'false'],
      ['true', 'false'],
      ['false', 'true']
    ]) {
      process.env[keys[0]] = billing;
      process.env[keys[1]] = automatic;
      assert.deepEqual(await A.run(null), { disabled: true });
    }
    for (const batchSize of [0, 51, 1.5, '25'])
      await assert.rejects(A.run(null, { enabled: true, batchSize }), { status: 400 });
  } finally {
    keys.forEach((k, i) =>
      before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])
    );
  }
});
