const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./community-source-review');
test('source adapters use fixed native paths/roles, original sandbox contact and explicit independent evidence', () => {
  for (const kind of ['__proto__', 'constructor', ['niaz-sponsor']])
    assert.throws(() => S.input({ kind, personId: 'p', sourceId: 'x' }), { status: 400 });
  assert.throws(() => S.input({ kind: 'users', personId: 'p', sourceId: 'x' }), { status: 400 });
  assert.throws(() => S.input({ kind: 'niaz-sponsor', personId: 'p', sourceId: '../private' }), {
    status: 400
  });
  assert.deepEqual(
    S.contact('sandbox-donation', {
      name: 'Person',
      originalEmail: 'OWN@example.invalid',
      email: 'sandbox@example.invalid',
      mobile: '0412345000'
    }),
    { name: 'Person', email: 'own@example.invalid', mobile: '+61412345000' }
  );
  const value = {
    operationId: 'op',
    confirmed: true,
    identityVerified: true,
    action: 'link',
    notes: 'Independent review',
    sourceReference: 'register-reference'
  };
  S.evidence(value);
  for (const patch of [
    { confirmed: false },
    { identityVerified: false },
    { notes: '' },
    { sourceReference: '' },
    { action: 'approve-membership' },
    { operationId: 'bad/id' }
  ])
    assert.throws(() => S.evidence({ ...value, ...patch }), { status: 400 });
});
