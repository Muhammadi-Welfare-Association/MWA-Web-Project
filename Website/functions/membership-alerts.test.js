const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  A = require('./membership-alerts');
test('the morning follows Sydney time, with and without daylight saving', () => {
  assert.deepEqual(A.sydney(Date.parse('2026-12-17T20:00:00Z')), { date: '2026-12-18', hour: 7 });
  assert.deepEqual(A.sydney(Date.parse('2026-07-17T20:00:00Z')), { date: '2026-07-18', hour: 6 });
  assert.deepEqual(A.sydney(Date.parse('2026-12-17T13:30:00Z')), { date: '2026-12-18', hour: 0 });
});
test('while switched off, jobs run normally and nothing is recorded', async () => {
  delete process.env.MWA_MEMBERSHIP_ALERTS_ENABLED;
  assert.equal(await A.track(null, 'standing', async () => 5), 5);
  assert.deepEqual(await A.run(null), { disabled: true });
});
test('every job the email can report is really tracked', () => {
  const source = ['index.js', 'membership-payment-runtime.js']
    .map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'))
    .join('\n');
  const tracked = [...source.matchAll(/(?:track\([^,]+, |attempt\()'([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(tracked.sort(), Object.keys(A.JOBS).sort());
});
test('an unreadable or partial backup list is an error, not an empty list', async () => {
  process.env.GCLOUD_PROJECT = 'demo-project';
  const reply = (body, ok = true) => ({
    token: 't',
    fetch: async () => ({ ok, json: async () => body })
  });
  await assert.rejects(A.listBackups(reply({}, false)));
  await assert.rejects(A.listBackups(reply({ unreachable: ['x'] })));
  const mine = { database: 'projects/p/databases/(default)', state: 'READY' };
  assert.deepEqual(
    await A.listBackups(reply({ backups: [mine, { database: 'projects/p/databases/other' }] })),
    [mine]
  );
  assert.deepEqual(await A.listBackups(reply({})), []);
});
