'use strict';
const M = require('./community-identity');
const intentRef = (db, uid) =>
  db.doc('_communityRequests/' + M.hash(['email-contact-intent', uid]));
function input(v) {
  const email = M.email(v?.email);
  if (
    !email ||
    email.endsWith('@mwa-login.invalid') ||
    !M.validId(v?.operationId) ||
    v.confirmed !== true
  )
    M.fail(400, 'Confirm your own account action and use a valid email address.');
  return { email, operationId: v.operationId };
}
function proof(who) {
  if (!M.validId(who?.uid) || !who.passwordAuthenticated)
    M.fail(403, 'Confirm your account password before changing a sign-in contact.');
}
async function context(db, tx, who) {
  const ref = db.doc('_communityAccountLinks/' + who.uid),
    link = (await tx.get(ref)).data();
  if (
    link?.status !== 'active' ||
    !M.validId(link.personId) ||
    link.identityAssistancePending ||
    link.passwordSetupRequired
  )
    M.fail(409, 'Resolve account setup or identity assistance before changing contacts.');
  const personRef = db.doc('communityPeople/' + link.personId),
    person = (await tx.get(personRef)).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + link.personId))).data(),
    profile = (await tx.get(db.doc('users/' + who.uid))).data();
  if (!person || person.mergedInto || owner?.uid !== who.uid || profile?.role === 'admin')
    M.fail(409, 'Account ownership needs secure assistance.');
  return { ref, link, personRef, person };
}
function snapshot(c) {
  return M.hash({
    personId: c.link.personId,
    revision: c.person.revision || 0,
    email: M.email(c.person.profile?.email),
    contacts: c.link.verifiedContacts || {}
  });
}
async function indexes(db, tx, email, c, uid) {
  const key = M.hash(['email', email]),
    contactRef = db.doc('_communityContactIndex/' + key),
    loginRef = db.doc('_communityLoginIdentifiers/' + key),
    contact = (await tx.get(contactRef)).data(),
    login = (await tx.get(loginRef)).data(),
    grant = await tx.get(db.doc('adminAllowlist/' + email));
  if (grant.exists || email === 'admin@muhammadiwelfare.org.au')
    M.fail(409, 'Use the existing administrator security workflow.');
  if (
    contact?.personIds?.some((id) => id !== c.link.personId) ||
    (login && (login.uid !== uid || login.personId !== c.link.personId))
  )
    M.fail(409, 'This contact needs assisted identity review. No accounts have been merged.');
  return { contactRef, loginRef, contact, login };
}
async function provider(auth, who, email) {
  const user = await auth.getUser(who.uid);
  if (user.disabled) M.fail(403, 'Sign in again.');
  try {
    const other = await auth.getUserByEmail(email);
    if (other.uid !== who.uid)
      M.fail(409, 'This contact needs assisted identity review. No accounts have been merged.');
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  return user;
}
async function prepare(
  db,
  auth,
  who,
  v,
  { now = Date.now(), enabled = process.env.MWA_COMMUNITY_EMAIL_CONTACT_ENABLED === 'true' } = {}
) {
  if (!enabled) M.fail(503, 'Verified email changes are not enabled.');
  proof(who);
  const value = input(v),
    user = await provider(auth, who, value.email);
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, who),
      ref = intentRef(db, who.uid),
      old = (await tx.get(ref)).data();
    await indexes(db, tx, value.email, c, who.uid);
    const oldEmail = M.email(c.link.verifiedContacts?.email);
    if (
      !(who.email && who.email === oldEmail) &&
      !(who.mobile && who.mobile === c.link.verifiedContacts?.mobile)
    )
      M.fail(409, 'Your existing verified contact needs assistance.');
    if (oldEmail) await indexes(db, tx, oldEmail, c, who.uid);
    if (value.email === oldEmail) M.fail(409, 'This email is already enabled for your account.');
    if (oldEmail)
      await require('./community-contact-change').guard(db, tx, who.uid, c.link, 'email', now);
    if (old?.status === 'pending' && old.expiresAt > now) {
      if (
        old.email !== value.email ||
        old.operationId !== value.operationId ||
        old.sourceHash !== snapshot(c)
      )
        M.fail(
          409,
          'Finish the pending email change or wait for it to expire before starting another.'
        );
      return { ok: true, replayed: true, email: old.email, expiresAt: old.expiresAt };
    }
    const nativeEmail = M.email(user.email);
    if (nativeEmail && nativeEmail !== oldEmail && nativeEmail !== c.link.credentialAlias)
      M.fail(409, 'A previous provider contact change needs secure assistance.');
    const timestamp = new Date(now).toISOString();
    tx.set(ref, {
      kind: 'email-contact-intent',
      uid: who.uid,
      personId: c.link.personId,
      operationId: value.operationId,
      email: value.email,
      previousEmail: oldEmail || '',
      sourceHash: snapshot(c),
      status: 'pending',
      createdAt: timestamp,
      expiresAt: now + 24 * 60 * 60000
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.email_change_requested',
      userId: who.uid,
      personId: c.link.personId,
      timestamp
    });
    return { ok: true, email: value.email, expiresAt: now + 24 * 60 * 60000 };
  });
}
async function complete(
  db,
  auth,
  who,
  v,
  { now = Date.now(), enabled = process.env.MWA_COMMUNITY_EMAIL_CONTACT_ENABLED === 'true' } = {}
) {
  if (!enabled) M.fail(503, 'Verified email changes are not enabled.');
  proof(who);
  if (v?.confirmed !== true || !who.email)
    M.fail(400, 'Verify the new email and confirm your own account action.');
  const user = await provider(auth, who, who.email);
  if (!user.emailVerified || M.email(user.email) !== who.email)
    M.fail(403, 'Verify your new email on this same account first.');
  const result = await db.runTransaction(async (tx) => {
    const c = await context(db, tx, who),
      ref = intentRef(db, who.uid),
      job = (await tx.get(ref)).data();
    if (
      job?.kind !== 'email-contact-intent' ||
      job.uid !== who.uid ||
      job.personId !== c.link.personId ||
      job.email !== who.email
    )
      M.fail(
        409,
        'A matching verified email change request is required. Contact the Membership Secretary for assistance.'
      );
    const next = await indexes(db, tx, who.email, c, who.uid);
    if (job.status === 'complete') {
      if (c.link.verifiedContacts.email !== who.email || next.login?.uid !== who.uid)
        M.fail(409, 'The completed contact changed. Request assistance.');
      return { ok: true, replayed: true, signInRequired: true };
    }
    if (job.status !== 'pending' || job.expiresAt < now || job.sourceHash !== snapshot(c))
      M.fail(
        409,
        'The email change expired or the source profile changed. Secure assistance is required.'
      );
    const previous = job.previousEmail
        ? await indexes(db, tx, job.previousEmail, c, who.uid)
        : null,
      Change = require('./community-contact-change'),
      waiver = previous ? await Change.guard(db, tx, who.uid, c.link, 'email', now) : null,
      stateRef = db.doc('_communityState/identity'),
      state = (await tx.get(stateRef)).data(),
      timestamp = new Date(now).toISOString();
    if (waiver) tx.update(waiver, { status: 'used', usedAt: timestamp });
    if (previous) Change.warn(db, tx, job.previousEmail, 'email', who.uid, now);
    // Retain old contact provenance privately; remove only this person's old active index entries.
    if (previous) {
      if (previous.login?.uid === who.uid) tx.delete(previous.loginRef);
      const retained = (previous.contact?.personIds || []).filter((id) => id !== c.link.personId);
      if (retained.length) tx.set(previous.contactRef, { personIds: retained });
      else tx.delete(previous.contactRef);
    }
    tx.set(next.contactRef, { personIds: [c.link.personId] });
    tx.set(next.loginRef, { uid: who.uid, personId: c.link.personId, verifiedAt: timestamp });
    const { credentialAlias: _alias, ...retainedLink } = c.link;
    tx.set(c.ref, {
      ...retainedLink,
      passwordCredentialMode: 'verified-email',
      verifiedContacts: { ...c.link.verifiedContacts, email: who.email },
      contactVerifiedAt: { ...c.link.contactVerifiedAt, email: timestamp },
      ...(previous ? { lastContactChange: { field: 'email', changedAt: timestamp } } : {})
    });
    tx.update(c.personRef, {
      'profile.email': who.email,
      'contactVerification.email': true,
      'contactVerifiedAt.email': timestamp,
      revision: (c.person.revision || 0) + 1,
      updatedAt: timestamp
    });
    tx.create(db.collection('_communityContactHistory').doc(), {
      personId: c.link.personId,
      field: 'email',
      previous: c.person.profile?.email || '',
      replacement: who.email,
      actorUid: who.uid,
      source: 'verified-self-contact-change',
      operationId: job.operationId,
      updatedAt: timestamp
    });
    tx.update(ref, { status: 'complete', completedAt: timestamp });
    tx.set(stateRef, { generation: (state?.generation || 0) + 1 });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.email_identifier_changed',
      userId: who.uid,
      personId: c.link.personId,
      timestamp
    });
    return { ok: true, signInRequired: true };
  });
  // Google for the old mailbox must stop opening the account once its email has moved on.
  if (
    user.providerData?.some((p) => p.providerId === 'google.com' && M.email(p.email) !== who.email)
  )
    await auth.updateUser(who.uid, { providersToUnlink: ['google.com'] });
  await auth.revokeRefreshTokens(who.uid);
  return result;
}
module.exports = { input, prepare, complete, context };
