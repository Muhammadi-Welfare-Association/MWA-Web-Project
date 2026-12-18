// Membership consent ticked on a public form (#282, B7, D15). Unticked is never consent.
'use strict';
const { version, text } = require('./membership-consent.json');
const flag = () => process.env.MWA_MEMBERSHIP_CONSENT_ENABLED === 'true';
// What a form stores: only an explicit tick of the current wording, and only while switched on.
function capture(input, { now = Date.now(), enabled = flag() } = {}) {
  if (!enabled || input?.membershipConsent !== true || input.consentVersion !== version)
    return null;
  return { version, at: new Date(now).toISOString() };
}
// A stored capture is trusted only in this exact shape.
function valid(value) {
  return (
    !!value &&
    typeof value === 'object' &&
    value.version === version &&
    typeof value.at === 'string' &&
    Number.isFinite(Date.parse(value.at))
  );
}
module.exports = { version, text, flag, capture, valid };
