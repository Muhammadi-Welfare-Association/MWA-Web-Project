// Narrow assistance: unowned duplicate into one unchanged verified community-only account.
'use strict';
const M = require('./community-identity'),
  { OWNER_EMAIL } = require('./adminAccess');
const associations = [
  ['memberships', 'personId'],
  ['membershipPeriods', 'personId'],
  ['membershipApplications', 'applicantPersonId'],
  ['_communityAccountLinks', 'personId'],
  ['_communityLoginIdentifiers', 'personId'],
  ['_communityClaimReviews', 'personId']
];
async function read(db, tx, personId) {
  const fixed = await Promise.all(
    ['_communityPersonAccounts', '_communityMembershipIndex', '_membershipApplicantIndex'].map(
      (name) => tx.get(db.doc(name + '/' + personId))
    )
  );
  const queries = await Promise.all(
    associations.map(([name, field]) =>
      tx.get(db.collection(name).where(field, '==', personId).limit(4))
    )
  );
  return { fixed, queries };
}
const any = (b) => b.fixed.some((s) => s.exists) || b.queries.some((s) => s.size);
async function context(db, tx, sourceId, targetId, source, target) {
  const [from, to] = await Promise.all([read(db, tx, sourceId), read(db, tx, targetId)]);
  if (any(from))
    M.fail(
      409,
      'The duplicate has an account, membership, application or identity claim. Use assisted resolution; nothing was merged.'
    );
  for (const email of new Set(
    [source.profile?.email, target.profile?.email].map(M.email).filter(Boolean)
  )) {
    if (email === OWNER_EMAIL || (await tx.get(db.doc('adminAllowlist/' + email))).exists)
      M.fail(
        409,
        'Protected administrator contacts require their existing identity recovery workflow.'
      );
  }
  if (!any(to)) return null;
  const owner = to.fixed[0].data(),
    accounts = to.queries[3],
    logins = to.queries[4];
  if (
    process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED !== 'true' ||
    !owner ||
    !M.validId(owner.uid) ||
    owner.personId !== targetId ||
    to.fixed[1].exists ||
    to.fixed[2].exists ||
    [0, 1, 2, 5].some((i) => to.queries[i].size) ||
    accounts.size !== 1 ||
    !logins.size ||
    logins.size > 2
  )
    M.fail(
      409,
      'Account/member-bound identities need assisted resolution. Only an explicitly enabled, verified community-only retained account can use this narrow review.'
    );
  const account = accounts.docs[0],
    value = account.data(),
    user = (await tx.get(db.doc('users/' + owner.uid))).data();
  if (
    account.id !== owner.uid ||
    value.uid !== owner.uid ||
    value.personId !== targetId ||
    value.status !== 'active' ||
    value.passwordRequired !== true ||
    value.passwordSetupRequired !== false ||
    value.identityAssistancePending ||
    user?.role === 'admin'
  )
    M.fail(409, 'The retained community account or its identity needs assistance.');
  const verified = {
    email: M.email(value.verifiedContacts?.email),
    mobile: M.mobile(value.verifiedContacts?.mobile)
  };
  if (!verified.email && !verified.mobile)
    M.fail(409, 'The retained account needs a verified contact.');
  for (const field of ['email', 'mobile']) {
    const sourceValue = M.keys(source.profile)[field],
      targetValue = M.keys(target.profile)[field];
    if (sourceValue && sourceValue !== targetValue)
      M.fail(
        409,
        'Different or additional contacts require secure identity/identifier review; account merges cannot add them.'
      );
    if (
      verified[field] &&
      (verified[field] !== targetValue || target.contactVerification?.[field] !== true)
    )
      M.fail(409, 'Retained verified contacts need identity review.');
  }
  const expected = M.contactHashes(verified);
  if (
    logins.size !== expected.length ||
    logins.docs.some(
      (d) =>
        !expected.includes(d.id) ||
        d.data().uid !== owner.uid ||
        d.data().personId !== targetId ||
        !Number.isFinite(Date.parse(d.data().verifiedAt))
    )
  )
    M.fail(409, 'Retained login identifiers need secure recovery; none was changed.');
  return {
    owner,
    account: { path: account.ref.path, data: value },
    logins: logins.docs.map((d) => ({ path: d.ref.path, data: d.data() }))
  };
}
module.exports = { context };
