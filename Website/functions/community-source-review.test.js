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

test('reviewed identity seals survive payment/status changes while binding native owner, parent, name and original contacts', () => {
  const original = {
    name: 'Synthetic Person',
    originalEmail: 'own@example.invalid',
    email: 'sandbox@example.invalid',
    mobile: '0412345000',
    amount: 14000,
    status: 'pending'
  };
  const seal = S.identitySeal('sandbox-donation', original, null);
  assert.equal(
    S.identitySeal(
      'sandbox-donation',
      {
        ...original,
        amount: 15000,
        status: 'paid',
        email: 'new-sandbox-recipient@example.invalid'
      },
      null
    ),
    seal
  );
  for (const change of [
    { name: 'Different Person' },
    { originalEmail: 'foreign@example.invalid' },
    { mobile: '0412345099' },
    { personId: 'another-person' },
    { createdByUid: 'another-account' }
  ])
    assert.notEqual(S.identitySeal('sandbox-donation', { ...original, ...change }, null), seal);
  const eoi = { sponsorId: 'sponsor', applicantName: 'Synthetic Person' },
    sponsor = { name: 'Synthetic Person', email: 'own@example.invalid' };
  assert.throws(() => S.identitySeal('niaz-eoi', eoi, null), { status: 404 });
  assert.throws(
    () => S.identitySeal('niaz-eoi', { ...eoi, applicantName: 'Different Person' }, sponsor),
    { status: 409 }
  );
  assert.notEqual(
    S.identitySeal('niaz-eoi', eoi, sponsor),
    S.identitySeal('niaz-eoi', { ...eoi, sponsorId: 'different-parent' }, sponsor)
  );
});
