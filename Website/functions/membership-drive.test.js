const test = require('node:test'),
  assert = require('node:assert/strict'),
  D = require('./membership-drive'),
  M = require('./community-identity');
const now = Date.parse('2027-01-01T01:00:00Z'),
  base = {
    action: 'consent',
    personId: 'p',
    operationId: 'one',
    revision: 0,
    consentStatus: 'consented',
    consentOn: '2027-01-01',
    sourceReference: 'Explicit recruitment consent',
    adultVerified: true,
    channels: ['email']
  };
test('recruitment requires explicit adult consent for specific contact channels', () => {
  assert.equal(D.clean(base, { now }).consentStatus, 'consented');
  for (const override of [
    { adultVerified: false },
    { channels: [] },
    { channels: ['sms'] },
    { consentOn: '2027-01-02' },
    { sourceReference: '' }
  ])
    assert.throws(() => D.clean({ ...base, ...override }, { now }), { status: 400 });
  assert.deepEqual(
    D.clean({ ...base, consentStatus: 'opted-out', channels: undefined }, { now }).channels,
    []
  );
});
test('changed contacts, conversion, identity holds and opt-outs suppress contact details and outreach', () => {
  const person = { profile: { email: 'person@example.invalid' } },
    record = {
      consentStatus: 'consented',
      adultVerified: true,
      channels: ['email'],
      contactEvidence: [M.hash(['email', 'person@example.invalid'])]
    };
  assert.equal(D.contactAllowed(record, person), true);
  assert.equal(D.contactAllowed(record, { profile: { email: 'changed@example.invalid' } }), false);
  assert.equal(D.contactAllowed(record, person, { converted: true }), false);
  assert.equal(D.contactAllowed(record, person, { identityHold: true }), false);
  assert.equal(D.contactAllowed({ ...record, consentStatus: 'opted-out' }, person), false);
  assert.equal(D.contactAllowed(record, { ...person, mergedInto: 'other' }), false);
});
