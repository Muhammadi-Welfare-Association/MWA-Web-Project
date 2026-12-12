const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./community-source-permissions');
test('native associations cannot disguise their required finance or source scopes with a forged role or module', () => {
  const links = [
    { data: { sourceType: 'sandbox-donation', module: 'donations', role: 'payer' } },
    { data: { module: 'form-insights', role: 'respondent' } },
    { data: { sourceType: 'niaz-eoi', module: 'niaz', role: 'applicant' } }
  ];
  assert.deepEqual(
    new Set(S.grants(links)),
    new Set([
      'membership-community',
      'membership-admin',
      'donations',
      'membership-finance',
      'form-insights-people',
      'niaz'
    ])
  );
  for (const data of [
    { sourceType: '__proto__', module: 'donations', role: 'payer' },
    { sourceType: 'sandbox-donation', module: 'niaz', role: 'payer' },
    { sourceType: 'sandbox-donation', module: 'donations', role: 'contact' },
    { sourceType: ['sandbox-donation'], module: 'donations', role: 'payer' },
    { sourceType: 'future-source', module: 'unknown', role: 'contact' },
    {}
  ])
    assert.throws(() => S.grants([{ data }]), { status: 409 });
});
