const test = require('node:test'),
  assert = require('node:assert/strict');
const G = require('./appCheckGate');

test('calendar public mode defaults to monitor and accepts off/monitor/enforce', () => {
  assert.equal(G.calendarPublicMode({}), 'monitor');
  assert.equal(G.calendarPublicMode({ MWA_APPCHECK_CALENDAR_PUBLIC_MODE: 'ENFORCE' }), 'enforce');
  assert.equal(G.calendarPublicMode({ MWA_APPCHECK_CALENDAR_PUBLIC_MODE: 'off' }), 'off');
  assert.equal(G.calendarPublicMode({ MWA_APPCHECK_CALENDAR_PUBLIC_MODE: 'nope' }), 'monitor');
});

test('monitor logs and allows; enforce rejects a request without a verified App Check token', () => {
  const logs = [];
  const opts = (mode) => ({
    env: { MWA_APPCHECK_CALENDAR_PUBLIC_MODE: mode },
    log: (e) => logs.push(e)
  });
  assert.equal(
    G.checkPublicCallableAppCheck({ data: { from: 'x' } }, 'getPublicEvents', opts('monitor'))
      .outcome,
    'missing'
  );
  assert.equal(
    G.checkPublicCallableAppCheck({ app: { appId: 'web' } }, 'getPublicEvents', opts('enforce'))
      .outcome,
    'pass'
  );
  assert.throws(
    () => G.checkPublicCallableAppCheck({}, 'checkSlotConflicts', opts('enforce')),
    (e) => e.code === 'failed-precondition' && e.message === G.MESSAGE
  );
  assert.deepEqual(G.checkPublicCallableAppCheck({}, 'x', opts('off')).outcome, 'skipped');
  assert.equal(logs.length, 3);
  for (const e of logs) {
    assert.deepEqual(Object.keys(e).sort(), ['allowed', 'area', 'endpoint', 'mode', 'outcome']);
    assert.doesNotMatch(JSON.stringify(e), /from/);
  }
});
