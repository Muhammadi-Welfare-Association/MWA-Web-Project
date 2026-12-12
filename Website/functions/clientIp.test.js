const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeIp, extractForwardedClientIp, extractClientIp } = require('./clientIp');

test('normalizeIp normalizes IPv4, IPv6, IPv4-mapped IPv6, ports, and zones', () => {
  assert.equal(normalizeIp(' 203.0.113.10 '), '203.0.113.10');
  assert.equal(normalizeIp('203.0.113.10:54321'), '203.0.113.10');
  assert.equal(normalizeIp('::ffff:203.0.113.10'), '203.0.113.10');
  assert.equal(normalizeIp('::FFFF:198.51.100.42'), '198.51.100.42');
  assert.equal(normalizeIp('2001:DB8::1'), '2001:db8::1');
  assert.equal(normalizeIp('[2001:DB8::1]:443'), '2001:db8::1');
  assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp('not-an-ip'), '');
  assert.equal(normalizeIp(''), '');
  assert.equal(normalizeIp(null), '');
});

test('extractForwardedClientIp returns the rightmost valid GFE-appended hop', () => {
  assert.equal(extractForwardedClientIp('198.51.100.1, 192.0.2.5, 203.0.113.44'), '203.0.113.44');
  assert.equal(extractForwardedClientIp(['198.51.100.1', '::ffff:203.0.113.45']), '203.0.113.45');
  assert.equal(extractForwardedClientIp('198.51.100.1, 2001:DB8::9, garbage, '), '2001:db8::9');
  assert.equal(extractForwardedClientIp('spoofed-text, invalid'), '');
});

test('extractClientIp handles HTTP requests, callable rawRequest, and emulator fallback', () => {
  const gfeReq = {
    headers: { 'X-Forwarded-For': '10.0.0.1, 203.0.113.99' },
    ip: '10.0.0.1',
    socket: { remoteAddress: '::ffff:127.0.0.1' }
  };
  assert.equal(extractClientIp(gfeReq), '203.0.113.99');

  const callableReq = {
    rawRequest: {
      get: (name) => (name.toLowerCase() === 'x-forwarded-for' ? '192.0.2.1, 2001:DB8::2' : ''),
      ip: '192.0.2.1'
    }
  };
  assert.equal(extractClientIp(callableReq), '2001:db8::2');

  const emulatorReq = {
    headers: {},
    socket: { remoteAddress: '::ffff:127.0.0.1' }
  };
  assert.equal(extractClientIp(emulatorReq), '127.0.0.1');

  const syntheticTestReq = { rawRequest: { ip: 'synthetic' } };
  assert.equal(extractClientIp(syntheticTestReq, { fallback: '' }), 'synthetic');

  const malformedXffReq = {
    headers: { 'x-forwarded-for': 'bad-header-value' },
    ip: 'not-an-ip'
  };
  assert.equal(extractClientIp(malformedXffReq), 'unknown');
  assert.equal(extractClientIp(malformedXffReq, { fallback: '' }), '');
});
