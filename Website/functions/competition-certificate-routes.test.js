'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { handle } = require('./competitions-api');
const Certificates = require('./competition-certificates');
const reference = 'MWA-C-' + 'A'.repeat(24),
  name = 'Amina Example';
function harness() {
  const rows = new Map([
    [
      'competitionCertificateReferences/' + reference,
      {
        reference,
        competitionName: 'Art Competition',
        kind: 'participation',
        issuedAt: '2026-11-30T00:00:00Z',
        status: 'valid',
        recipientNameDigest: Certificates.nameDigest(reference, name)
      }
    ]
  ]);
  const db = {
    doc: (path) => ({
      path,
      get: async () => ({ exists: rows.has(path), data: () => rows.get(path) })
    }),
    runTransaction: async (work) =>
      work({
        get: async (ref) => ({ exists: rows.has(ref.path), data: () => rows.get(ref.path) }),
        set: (ref, value) => rows.set(ref.path, value)
      })
  };
  async function call(path, method = 'GET', body = {}, attestation = 'valid') {
    const req = {
      path: '/api/competitions' + path,
      method,
      query: { reference },
      body,
      ip: '127.0.0.1',
      get: (key) =>
        key === 'Origin'
          ? 'https://refreshed.muhammadiwelfare.org.au'
          : key === 'X-Firebase-AppCheck'
            ? attestation
            : '',
      is: () => true
    };
    const res = {
      code: 200,
      set() {
        return this;
      },
      status(code) {
        this.code = code;
        return this;
      },
      json(value) {
        this.body = value;
        return this;
      }
    };
    await handle(req, res, {
      db,
      origins: new Set(['https://refreshed.muhammadiwelfare.org.au']),
      competitionSecret: 'secret'.repeat(8),
      verifyAppCheck: async (token) => {
        if (token !== 'valid') throw Object.assign(Error('Invalid attestation'), { status: 403 });
      }
    });
    return res;
  }
  return { call };
}
test('certificate reference route is public but never returns the recipient name', async () => {
  const { call } = harness(),
    response = await call('/certificate/verify');
  assert.equal(response.code, 200);
  assert.equal(response.body.status, 'valid');
  assert.equal(JSON.stringify(response.body).includes(name), false);
});
test('recipient name check requires App Check and returns only a match flag', async () => {
  const { call } = harness();
  assert.equal(
    (await call('/certificate/check-name', 'POST', { reference, name }, 'invalid')).code,
    403
  );
  const valid = await call('/certificate/check-name', 'POST', { reference, name });
  assert.equal(valid.code, 200);
  assert.equal(valid.body.nameMatches, true);
  assert.equal(JSON.stringify(valid.body).includes(name), false);
});
