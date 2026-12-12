const test = require('node:test'),
  assert = require('node:assert/strict'),
  P = require('./community-profile');
test('profile corrections distinguish explicit clears from blanks and never modify identity or membership IDs', () => {
  assert.deepEqual(
    P.clean({ personId: 'p', changes: [{ field: 'preferredName', action: 'clear' }] }),
    [{ field: 'preferredName', action: 'clear', value: '' }]
  );
  for (const changes of [
    [{ field: 'personId', action: 'set', value: 'other' }],
    [{ field: 'membershipNumber', action: 'set', value: '001' }],
    [{ field: 'firstName', action: 'clear' }],
    [{ field: 'email', action: 'set', value: '' }],
    [{ field: 'email', action: 'set', value: 'bad' }],
    [{ field: 'mobile', action: 'set', value: 'abc' }],
    [
      { field: 'suburb', action: 'set', value: 'A' },
      { field: 'suburb', action: 'clear' }
    ]
  ])
    assert.throws(() => P.clean({ personId: 'p', changes }));
});
