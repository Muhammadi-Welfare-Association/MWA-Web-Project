const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./community-mobile-password');
test('mobile credential changes require explicit confirmation, fresh native SMS identity and a valid operation', () => {
  const now = Date.now(),
    who = { uid: 'u', mobile: '+61412345002', provider: 'phone', authTime: Math.floor(now / 1000) };
  S.native(who, now);
  S.input({
    operationId: 'op',
    action: 'setup',
    confirmed: true,
    password: 'A long managed password'
  });
  for (const value of [
    { provider: 'custom' },
    { provider: 'password' },
    { authTime: Math.floor(now / 1000) - 301 },
    { authTime: Math.floor(now / 1000) + 61 },
    { mobile: '' }
  ])
    assert.throws(() => S.native({ ...who, ...value }, now), { status: 401 });
  for (const value of [
    { confirmed: false },
    { action: 'merge' },
    { password: 'short' },
    { password: ' '.repeat(12) },
    { password: 'x'.repeat(129) },
    { operationId: 'bad/id' }
  ])
    assert.throws(
      () =>
        S.input({
          operationId: 'op',
          action: 'setup',
          confirmed: true,
          password: 'A long managed password',
          ...value
        }),
      { status: 400 }
    );
});
