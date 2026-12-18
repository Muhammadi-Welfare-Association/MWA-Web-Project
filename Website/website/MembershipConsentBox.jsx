import React, { useEffect, useState } from 'react';
import { CONSENT_TEXT, consentPrompt } from './membership-consent-prompt.js';
// Shown only while switched on; `shown` lets a parent decide without a request (tests, previews).
export default function MembershipConsentBox({ checked, onChange, shown }) {
  const [on, setOn] = useState(shown === true);
  useEffect(() => {
    if (shown !== undefined) return;
    let live = true;
    consentPrompt().then((v) => {
      if (live) setOn(v);
    });
    return () => {
      live = false;
    };
  }, [shown]);
  if (!on) return null;
  return (
    <label className="membership-consent">
      <input
        type="checkbox"
        name="membershipConsent"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />{' '}
      {CONSENT_TEXT}
    </label>
  );
}
