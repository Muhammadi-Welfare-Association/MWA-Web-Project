import React from 'react';
/** Plain text only: a blank line starts a new paragraph. Used by the form and the admin preview. */
export default function MembershipPrivacyText({ notice }) {
  return notice
    .split(/\n\s*\n/)
    .filter((part) => part.trim())
    .map((part, n) => (
      <p key={n} style={{ margin: '0 0 0.8em', whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
        {part.trim()}
      </p>
    ));
}
