import React, { useEffect, useState } from 'react';
import {
  COMMUNITY_EVENT,
  adminIdentity,
  communityIdentity,
  hasCommunitySession,
  publishCommunityIdentity,
  readCommunityIdentity
} from './community-identity-display.mjs';
export function IdentityList({ admin, community }) {
  if (!admin && !community) return null;
  return (
    <span className="header-identity" role="group" aria-label="Signed in as">
      {[
        ['Admin', admin],
        ['My MWA', community]
      ].map(
        ([label, value]) =>
          value && (
            <span key={label} title={`${label}: ${value.contact}, ${value.role}`}>
              <strong>{value.contact}</strong>
              <small>
                {label}: {value.role}
              </small>
            </span>
          )
      )}
    </span>
  );
}
async function loadCommunity() {
  const { communityAuth, communityReady, portalApi } = await import('./community-auth.js');
  await communityReady;
  await communityAuth?.authStateReady();
  const user = communityAuth?.currentUser;
  if (!user) return null;
  const cached = readCommunityIdentity(sessionStorage);
  if (cached?.uid === user.uid) return cached;
  // An unverified sign-up has no session to read yet.
  const data =
    user.emailVerified || user.phoneNumber ? await portalApi('/session').catch(() => null) : null;
  return communityIdentity(user, data);
}
export default function HeaderIdentity({ session }) {
  const [community, setCommunity] = useState(null);
  useEffect(() => {
    let live = true;
    const changed = (event) => setCommunity(event.detail);
    window.addEventListener(COMMUNITY_EVENT, changed);
    // My MWA publishes its own changes; every other page reads the saved session once.
    if (
      !['/my-mwa', '/member-login'].includes(location.pathname.replace(/\/$/, '')) &&
      hasCommunitySession(localStorage)
    )
      loadCommunity()
        .then((value) => live && publishCommunityIdentity(value))
        .catch(() => {});
    return () => {
      live = false;
      window.removeEventListener(COMMUNITY_EVENT, changed);
    };
  }, []);
  return <IdentityList admin={adminIdentity(session)} community={community} />;
}
