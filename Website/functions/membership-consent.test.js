'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  C = require('./membership-consent'),
  fs = require('node:fs'),
  path = require('node:path');
const now = Date.parse('2026-12-18T01:00:00Z');
test('only an explicit tick of the current wording, while switched on, is stored', () => {
  const tick = { membershipConsent: true, consentVersion: C.version };
  assert.deepEqual(C.capture(tick, { now, enabled: true }), {
    version: C.version,
    at: '2026-12-18T01:00:00.000Z'
  });
  assert.equal(C.capture(tick, { now, enabled: false }), null);
  assert.equal(C.capture({ ...tick, membershipConsent: 'yes' }, { now, enabled: true }), null);
  assert.equal(C.capture({ ...tick, consentVersion: 'old' }, { now, enabled: true }), null);
  assert.equal(C.capture({}, { now, enabled: true }), null);
  assert.equal(C.valid(C.capture(tick, { now, enabled: true })), true);
  assert.equal(C.valid(true), false);
  assert.equal(C.valid({ version: C.version }), false);
  assert.match(C.text, /18 or over/);
  assert.match(C.text, /unsubscribe/);
});
test('the booking form uses the same wording and version', () => {
  const calendar = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../Centralised Calendar/functions/membership-consent.json'),
      'utf8'
    )
  );
  assert.deepEqual(calendar, require('./membership-consent.json'));
});
test('the Donate form stores a tick only while switched on', () => {
  const D = require('./donations'),
    before = process.env.MWA_MEMBERSHIP_CONSENT_ENABLED;
  const input = {
    fund: 'General Donation',
    recurringOptIn: false,
    name: 'Synthetic Donor',
    email: 'donor@example.org',
    amount: '25',
    membershipConsent: true,
    consentVersion: C.version
  };
  try {
    delete process.env.MWA_MEMBERSHIP_CONSENT_ENABLED;
    assert.equal(D.validate(input).membershipConsent, undefined);
    process.env.MWA_MEMBERSHIP_CONSENT_ENABLED = 'true';
    assert.equal(D.validate(input).membershipConsent.version, C.version);
    assert.equal(D.validate({ ...input, membershipConsent: false }).membershipConsent, undefined);
  } finally {
    if (before === undefined) delete process.env.MWA_MEMBERSHIP_CONSENT_ENABLED;
    else process.env.MWA_MEMBERSHIP_CONSENT_ENABLED = before;
  }
});
