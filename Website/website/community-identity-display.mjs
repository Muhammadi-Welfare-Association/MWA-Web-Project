// Display-only identity for the page header. Never used for access decisions.
const KEY = 'mwa-community-identity';
export const COMMUNITY_EVENT = 'mwa-community-changed';
export function maskMobile(value) {
  const text = String(value || '');
  return text.length < 7 ? '' : text.slice(0, 3) + ' ••• ' + text.slice(-3);
}
const offices = { president: 'President', secretary: 'Secretary', treasurer: 'Treasurer' };
export function adminIdentity(session) {
  if (!session?.user) return null;
  const office = offices[session.membershipOffice];
  const role = session.isOwner
    ? 'Super Admin'
    : session.isAdmin
      ? 'Admin' + (office ? ', ' + office : '')
      : session.isResponseViewer
        ? 'Response viewer'
        : session.isExpenseClaimant
          ? 'Volunteer'
          : '';
  return role ? { contact: session.user.email || '', role } : null;
}
const contactOf = (user) =>
  user.emailVerified ? user.email : maskMobile(user.phoneNumber) || `${user.email} (unverified)`;
export function communityIdentity(user, data) {
  if (!user) return null;
  return {
    uid: user.uid,
    contact: contactOf(user),
    role:
      data?.kind === 'member' && data.canReadMemberDetails === true
        ? 'Member'
        : data?.accountStatus === 'active'
          ? 'Community member'
          : 'Account setup not finished'
  };
}
/** Only the account id and role are saved. The contact always comes from the signed-in account. */
export function readCommunityIdentity(user, storage) {
  try {
    const value = JSON.parse(storage.getItem(KEY));
    return value?.role && value.uid === user.uid
      ? { uid: user.uid, contact: contactOf(user), role: value.role }
      : null;
  } catch {
    return null;
  }
}
export function publishCommunityIdentity(value) {
  try {
    if (value) sessionStorage.setItem(KEY, JSON.stringify({ uid: value.uid, role: value.role }));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* Storage can be unavailable; the header still updates for this page. */
  }
  window.dispatchEvent(new CustomEvent(COMMUNITY_EVENT, { detail: value }));
}
/** Avoid loading the second sign-in service on public pages for visitors who never used it. */
export function hasCommunitySession(storage) {
  try {
    return Object.keys(storage).some((key) =>
      /^firebase:authUser:.+:mwa-community-portal$/.test(key)
    );
  } catch {
    return false;
  }
}
