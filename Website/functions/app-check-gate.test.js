const test = require('node:test'),
  assert = require('node:assert/strict');
const G = require('./app-check-gate'),
  A = require('./enquiries-api'),
  C = require('./enquiries-core');

const request = (token) => ({ get: (k) => (k === 'X-Firebase-AppCheck' ? token : null) });

test('mode defaults to monitor, accepts off/monitor/enforce per area and ignores junk', () => {
  assert.equal(G.appCheckMode('ENQUIRIES', {}), 'monitor');
  assert.equal(G.appCheckMode('NIAZ', { MWA_APPCHECK_NIAZ_MODE: ' Enforce ' }), 'enforce');
  assert.equal(G.appCheckMode('NIAZ', { MWA_APPCHECK_NIAZ_MODE: 'off' }), 'off');
  assert.equal(G.appCheckMode('NIAZ', { MWA_APPCHECK_NIAZ_MODE: 'disable-all' }), 'monitor');
  assert.equal(G.appCheckMode('DONATIONS', { MWA_APPCHECK_NIAZ_MODE: 'enforce' }), 'monitor');
});

test('monitor never blocks; enforce blocks missing or invalid tokens; logs carry no token', async () => {
  const logs = [];
  const verifyToken = async (t) => {
    if (t !== 'good-token-value') throw new Error('bad');
  };
  const run = (mode, token) =>
    G.checkAppCheck(request(token), {
      area: 'ENQUIRIES',
      endpoint: 'enquiries.submit',
      env: { MWA_APPCHECK_ENQUIRIES_MODE: mode },
      verifyToken,
      log: (e) => logs.push(e)
    });
  assert.deepEqual(await run('monitor', ''), {
    allowed: true,
    mode: 'monitor',
    outcome: 'missing'
  });
  assert.deepEqual(await run('monitor', 'forged'), {
    allowed: true,
    mode: 'monitor',
    outcome: 'invalid'
  });
  assert.deepEqual(await run('enforce', 'good-token-value'), {
    allowed: true,
    mode: 'enforce',
    outcome: 'pass'
  });
  assert.equal((await run('enforce', '')).allowed, false);
  assert.equal((await run('enforce', 'forged')).allowed, false);
  assert.deepEqual(await run('off', ''), { allowed: true, mode: 'off', outcome: 'skipped' });
  assert.equal(logs.length, 5, 'off mode does not log');
  for (const entry of logs) {
    assert.deepEqual(Object.keys(entry).sort(), ['allowed', 'area', 'endpoint', 'mode', 'outcome']);
    assert.doesNotMatch(JSON.stringify(entry), /good-token-value|forged/);
  }
});

test('enquiry submit: enforce rejects a missing token with 401 before any write; monitor lets it through', async () => {
  let touched = 0;
  const db = new Proxy(
    {},
    {
      get() {
        touched++;
        throw new Error('database must not be reached');
      }
    }
  );
  const call = async (mode) => {
    const logs = [];
    const req = {
      path: '/api/enquiries/submit',
      method: 'POST',
      body: {},
      is: () => true,
      get: (k) => (k === 'Origin' ? C.SITE : null)
    };
    const res = {
      code: 200,
      status(c) {
        this.code = c;
        return this;
      },
      set() {
        return this;
      },
      json(v) {
        this.body = v;
        return this;
      }
    };
    await A.handle(req, res, {
      db,
      getAuth: () => ({}),
      origins: new Set([C.SITE]),
      appCheck: { env: { MWA_APPCHECK_ENQUIRIES_MODE: mode }, log: (e) => logs.push(e) }
    });
    return { res, logs };
  };
  const enforced = await call('enforce');
  assert.equal(enforced.res.code, 401);
  assert.equal(enforced.res.body.error, G.REFRESH_MESSAGE);
  assert.equal(touched, 0);
  assert.equal(enforced.logs[0].outcome, 'missing');
  const monitored = await call('monitor');
  assert.notEqual(monitored.res.code, 401);
  assert.equal(monitored.logs[0].allowed, true);
});
