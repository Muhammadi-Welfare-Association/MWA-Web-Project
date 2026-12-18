// The optional membership consent box shown on public forms (#282, D15).
// It appears only while the website says it is switched on, and is never ticked in advance.
import consent from '../functions/membership-consent.json';
export const CONSENT_TEXT = consent.text;
export const CONSENT_VERSION = consent.version;
let pending = null;
export function consentPrompt() {
  if (!pending)
    pending = fetch('/api/membership-info', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : {}))
      .then((v) => v?.consentPrompt === true)
      .catch(() => false);
  return pending;
}
// What a form adds to its request: only an explicit tick.
export const consentFields = (ticked) =>
  ticked ? { membershipConsent: true, consentVersion: CONSENT_VERSION } : {};
// For the plain-script Donate form: adds the box when switched on; returns a reader.
export function addConsentBox(before) {
  const label = document.createElement('label'),
    box = document.createElement('input');
  label.className = 'membership-consent';
  label.hidden = true;
  box.type = 'checkbox';
  box.name = 'membershipConsent';
  label.append(box, ' ' + CONSENT_TEXT);
  before.parentNode.insertBefore(label, before);
  consentPrompt().then((on) => {
    label.hidden = !on;
  });
  return () => consentFields(!label.hidden && box.checked);
}
