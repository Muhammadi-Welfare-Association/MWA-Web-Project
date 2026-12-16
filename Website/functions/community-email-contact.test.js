const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./community-email-contact');
test('verified email change requires explicit operation/confirmation and excludes technical aliases', () => {
  assert.deepEqual(S.input({ email: 'NEW@EXAMPLE.INVALID', operationId: 'op', confirmed: true }), {
    email: 'new@example.invalid',
    operationId: 'op'
  });
  for (const patch of [
    { email: '' },
    { email: 'bad' },
    { email: 'test@mwa-login.invalid' },
    { confirmed: false },
    { operationId: 'bad/id' }
  ])
    assert.throws(
      () => S.input({ email: 'new@example.invalid', operationId: 'op', confirmed: true, ...patch }),
      { status: 400 }
    );
});
