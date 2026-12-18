'use strict';
// Replacing a verified email or mobile: one contact at a time, with a seven-day wait between them.
const { FieldValue } = require('firebase-admin/firestore');
const M = require('./community-identity'),
  Model = require('./my-mwa-model'),
  Contact = require('./community-email-contact');
const WAIT = 7 * 24 * 60 * 60000,
  INTENT = 30 * 60000;
const HOLDS = ['email-link', 'mobile-link', 'native-contact-conflict'],
  OPEN = ['pending', 'recovery-required'];
const enabled = () => process.env.MWA_COMMUNITY_CONTACT_CHANGE_ENABLED === 'true';
const iso = (now) => new Date(now).toISOString();
const key = (field, value) => M.hash([field, value]);
const contactRef = (db, k) => db.doc('_communityContactIndex/' + k);
const loginRef = (db, k) => db.doc('_communityLoginIdentifiers/' + k);
const approvalRef = (db, uid) => db.doc('_communityClaimReviews/' + uid + '-contact-approval');
const intentRef = (db, uid) => db.doc('_communityRequests/' + M.hash(['mobile-change', uid]));
const other = (field) => (field === 'email' ? 'mobile' : 'email');
const sydney = (value, options) =>
  new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', ...options }).format(
    new Date(value)
  );
/** When this contact may next be replaced; 0 means now. Counted from the other contact's proof. */
function lockedUntil(link, field, now = Date.now()) {
  if (!link?.verifiedContacts?.[field] || !link.verifiedContacts[other(field)]) return 0;
  const until = Date.parse(link.contactVerifiedAt?.[other(field)]) + WAIT;
  return until > now ? until : 0;
}
/** Refuses a locked change, or returns the two-officer waiver that this change uses up. */
async function guard(db, tx, uid, link, field, now) {
  const until = lockedUntil(link, field, now);
  if (!until) return null;
  const ref = approvalRef(db, uid),
    waiver = (await tx.get(ref)).data();
  if (
    waiver?.type === 'contact-waiver' &&
    waiver.status === 'approved' &&
    waiver.uid === uid &&
    waiver.field === field &&
    waiver.expiresAt > now
  )
    return ref;
  M.fail(
    409,
    `For your security, your ${field} can be changed from ${sydney(until, { dateStyle: 'long' })}. If you need it sooner, see the Membership Secretary in person.`
  );
}
async function protect(db, tx, uid, emails) {
  const listed = emails.filter(Boolean),
    [user, ...grants] = await Promise.all([
      tx.get(db.doc('users/' + uid)),
      ...listed.map((email) => tx.get(db.doc('adminAllowlist/' + email)))
    ]);
  if (
    user.data()?.role === 'admin' ||
    grants.some((g) => g.exists) ||
    listed.includes('admin@muhammadiwelfare.org.au')
  )
    M.fail(409, 'Use the existing administrator security workflow.');
}
/** Current index rows for one contact, and whether anyone else holds it. */
async function rows(db, tx, field, value, uid, link) {
  const k = key(field, value),
    [contact, login] = await Promise.all([tx.get(contactRef(db, k)), tx.get(loginRef(db, k))]),
    people = contact.data()?.personIds || [],
    // The Secretary may already have confirmed that this record belongs to the same person.
    allowed = [link.personId, link.awaitingPersonId];
  let others = people.filter((id) => !allowed.includes(id));
  if (others.length) {
    // Adding the contact on your own unclaimed member record is how that record is found.
    const own = (await tx.get(db.doc('communityPeople/' + link.personId))).data();
    if (await require('./community-identity-link').recognised(db, tx, others, own?.profile))
      others = [];
  }
  return {
    k,
    people,
    login: login.data(),
    conflict: others.length > 0 || (login.exists && login.data().uid !== uid)
  };
}
/** Queue a warning to a contact being replaced, or to the one that stays. A trigger delivers it. */
function warn(db, tx, to, field, uid, now) {
  if (!to) return;
  tx.create(db.collection('_communityContactNotices').doc(), {
    to,
    field,
    uid,
    status: 'queued',
    createdAt: iso(now)
  });
}
/** Whether another request still holds this account once `closing` is closed. Reads only. */
async function stillHeld(db, tx, uid, closing) {
  const found = await tx.get(
    db.collection('_communityClaimReviews').where('uid', '==', uid).limit(100)
  );
  return found.docs.some(
    (d) => d.id !== closing && HOLDS.includes(d.data().type) && OPEN.includes(d.data().status)
  );
}
/** Open, or reopen after a decision, a contact review that pauses the account. */
async function hold(db, tx, { ref, c, uid, type, verifiedContacts, now, extra = {} }) {
  const old = (await tx.get(ref)).data();
  if (old && OPEN.includes(old.status)) return false;
  tx.set(ref, {
    uid,
    personId: c.link.personId,
    type,
    status: 'pending',
    verifiedContacts,
    ...extra,
    revision: old?.revision || 0,
    createdAt: iso(now)
  });
  tx.update(c.ref, { identityAssistancePending: true });
  return true;
}
/** Write a replaced contact. Every read must already be done. */
function write(db, tx, { uid, c, field, value, next, old, now, source, waiver }) {
  const previous = c.link.verifiedContacts?.[field] || '',
    timestamp = iso(now);
  if (old) {
    const rest = old.people.filter((id) => id !== c.link.personId);
    if (rest.length) tx.set(contactRef(db, old.k), { personIds: rest });
    else tx.delete(contactRef(db, old.k));
    if (old.login?.uid === uid) tx.delete(loginRef(db, old.k));
  }
  tx.set(contactRef(db, next.k), { personIds: [...new Set([...next.people, c.link.personId])] });
  tx.set(loginRef(db, next.k), { uid, personId: c.link.personId, verifiedAt: timestamp });
  const link = {
    ...c.link,
    verifiedContacts: { ...c.link.verifiedContacts, [field]: value },
    contactVerifiedAt: { ...c.link.contactVerifiedAt, [field]: timestamp },
    lastContactChange: { field, changedAt: timestamp }
  };
  if (field === 'email') {
    link.passwordCredentialMode = 'verified-email';
    delete link.credentialAlias;
    delete link.signInProvider;
  }
  tx.set(c.ref, link);
  tx.update(c.personRef, {
    ['profile.' + field]: value,
    ['contactVerification.' + field]: true,
    ['contactVerifiedAt.' + field]: timestamp,
    revision: (c.person.revision || 0) + 1,
    updatedAt: timestamp
  });
  tx.create(db.collection('_communityContactHistory').doc(), {
    personId: c.link.personId,
    field,
    previous: previous || c.person.profile?.[field] || '',
    replacement: value,
    actorUid: uid,
    source,
    waived: !!waiver,
    updatedAt: timestamp
  });
  tx.set(
    db.doc('_communityState/identity'),
    { generation: FieldValue.increment(1) },
    { merge: true }
  );
  if (waiver) tx.update(waiver, { status: 'used', usedAt: timestamp });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: `membership.${field}_identifier_changed`,
    userId: uid,
    personId: c.link.personId,
    source,
    waived: !!waiver,
    timestamp
  });
}
/**
 * Replace the email once its mailbox is proven. `authorise(tx)` re-checks the caller's right inside
 * the transaction and returns { c, waiver, finish }. Nothing changes if the email belongs elsewhere.
 */
async function replaceEmail(db, auth, uid, email, { now, source, authorise }) {
  const user = await auth.getUser(uid);
  if (user.disabled) M.fail(403, 'Sign in again.');
  let owner = null;
  try {
    owner = await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  async function load(tx) {
    const a = await authorise(tx),
      previous = a.c.link.verifiedContacts?.email || '';
    const next = await rows(db, tx, 'email', email, uid, a.c.link),
      old =
        previous && previous !== email
          ? await rows(db, tx, 'email', previous, uid, a.c.link)
          : null;
    return { ...a, previous, next, old };
  }
  const before = await db.runTransaction(load);
  if ((owner && owner.uid !== uid) || before.next.conflict) return { conflict: true };
  // A linked Google sign-in belongs to the old mailbox, so it must stop opening this account.
  await auth.updateUser(uid, {
    email,
    emailVerified: true,
    ...(user.providerData?.some((p) => p.providerId === 'google.com' && M.email(p.email) !== email)
      ? { providersToUnlink: ['google.com'] }
      : {})
  });
  try {
    await db.runTransaction(async (tx) => {
      const a = await load(tx);
      if (a.next.conflict) M.fail(409, 'This contact changed. Start again.');
      write(db, tx, { uid, ...a, field: 'email', value: email, now, source });
      warn(db, tx, a.previous, 'email', uid, now);
      a.finish?.(tx);
    });
  } catch (error) {
    if (user.email)
      await auth.updateUser(uid, { email: user.email, emailVerified: user.emailVerified });
    throw error;
  }
  await auth.revokeRefreshTokens(uid);
  return { conflict: false };
}
async function mobileContext(db, tx, who, now) {
  if (!Model.accountAuthenticated(who))
    M.fail(403, 'Confirm your sign-in before changing your mobile.');
  const c = await Contact.context(db, tx, who);
  if (!c.link.verifiedContacts?.mobile) M.fail(409, 'Add your mobile first.');
  // The warning goes to the email, so there has to be one, and it has to be the one signed in.
  if (!who.email || who.email !== c.link.verifiedContacts.email)
    M.fail(409, 'Add and verify your email before changing your mobile.');
  await protect(db, tx, who.uid, [who.email]);
  return { c, waiver: await guard(db, tx, who.uid, c.link, 'mobile', now) };
}
/** Checks the rules before any SMS is sent. */
async function prepareMobile(db, who, { now = Date.now(), on = enabled() } = {}) {
  if (!on) M.fail(503, 'Changing a verified mobile is not available yet.');
  return db.runTransaction(async (tx) => {
    const { c } = await mobileContext(db, tx, who, now);
    tx.set(intentRef(db, who.uid), {
      kind: 'mobile-change',
      uid: who.uid,
      previous: c.link.verifiedContacts.mobile,
      status: 'pending',
      expiresAt: now + INTENT
    });
    return { ok: true, expiresAt: now + INTENT };
  });
}
/** The new number has already been proven by SMS on this same sign-in account. */
async function completeMobile(db, auth, who, { now = Date.now(), on = enabled() } = {}) {
  if (!on) M.fail(503, 'Changing a verified mobile is not available yet.');
  if (!who.mobile) M.fail(400, 'Verify the new mobile first.');
  const result = await db.runTransaction(async (tx) => {
    const { c, waiver } = await mobileContext(db, tx, who, now),
      ref = intentRef(db, who.uid),
      intent = (await tx.get(ref)).data(),
      previous = c.link.verifiedContacts.mobile;
    if (
      intent?.kind !== 'mobile-change' ||
      intent.status !== 'pending' ||
      intent.expiresAt < now ||
      intent.previous !== previous
    )
      M.fail(409, 'This change has expired. Start again.');
    if (previous === who.mobile) M.fail(409, 'This is already your verified mobile.');
    const next = await rows(db, tx, 'mobile', who.mobile, who.uid, c.link),
      old = await rows(db, tx, 'mobile', previous, who.uid, c.link);
    if (next.conflict) {
      await hold(db, tx, {
        ref: db.doc('_communityClaimReviews/' + who.uid + '-mobile-' + next.k.slice(0, 16)),
        c,
        uid: who.uid,
        type: 'mobile-link',
        verifiedContacts: { mobile: who.mobile },
        now
      });
      tx.update(ref, { status: 'held' });
      return { held: true, previous };
    }
    write(db, tx, {
      uid: who.uid,
      c,
      field: 'mobile',
      value: who.mobile,
      next,
      old,
      now,
      source: 'verified-mobile-change',
      waiver
    });
    tx.update(ref, { status: 'complete' });
    warn(db, tx, c.link.verifiedContacts.email, 'mobile', who.uid, now);
    return { held: false };
  });
  if (result.held) {
    // Keep the sign-in number the same as the verified one while the Secretary looks at this.
    await auth.updateUser(who.uid, { phoneNumber: result.previous });
    return {
      status: 'assisted-review',
      message:
        'The Membership Secretary needs to review this mobile. Your existing mobile still works.'
    };
  }
  await auth.revokeRefreshTokens(who.uid);
  return {
    ok: true,
    signInRequired: true,
    message: 'Your mobile was changed. Please sign in again.'
  };
}
// Two My MWA accounts of one person (B8): the closed one is named by a masked contact only.
const ACCOUNT_NOTICES = {
  'account-closed': {
    subject: 'One of your My MWA accounts was closed',
    change: (closed) =>
      `MWA found two My MWA accounts for you. The account that signed in with ${closed} was closed. Your other account stays open and its sign-in has not changed.`
  },
  'account-reopened': {
    subject: 'Your My MWA account was opened again',
    change: (closed) =>
      `The My MWA account that signed in with ${closed} was opened again. You can sign in to it as before.`
  }
};
/** Fixed wording: a warning never names the new contact. */
async function deliver(db, id, send) {
  const ref = db.doc('_communityContactNotices/' + id),
    n = (await ref.get()).data();
  if (n?.status !== 'queued') return;
  if (ACCOUNT_NOTICES[n.field]) {
    const { subject, change } = ACCOUNT_NOTICES[n.field];
    await send({
      to: n.to,
      key: 'account-merge-' + id,
      subject,
      body:
        `${change(n.closedSignIn)} This was done on ` +
        `${sydney(n.createdAt, { dateStyle: 'long', timeStyle: 'short' })}.\n\n` +
        'If you asked for this, you do not need to do anything.\n\n' +
        'If you did not, reply to this email straight away, or email info@muhammadiwelfare.org.au.\n\n' +
        'Muhammadi Welfare Association'
    });
    await ref.update({ status: 'sent', sentAt: new Date().toISOString() });
    return;
  }
  const thing = n.field === 'email' ? 'email address' : 'mobile number';
  await send({
    to: n.to,
    key: 'contact-change-' + id,
    subject: `Your MWA ${thing} was changed`,
    body:
      `The ${thing} recorded for you with MWA was changed on ` +
      `${sydney(n.createdAt, { dateStyle: 'long', timeStyle: 'short' })}.\n\n` +
      'If you made this change, you do not need to do anything.\n\n' +
      'If you did not, reply to this email straight away, or email info@muhammadiwelfare.org.au.\n\n' +
      'Muhammadi Welfare Association'
  });
  await ref.update({ status: 'sent', sentAt: new Date().toISOString() });
}
module.exports = {
  WAIT,
  HOLDS,
  enabled,
  lockedUntil,
  guard,
  protect,
  rows,
  warn,
  stillHeld,
  hold,
  replaceEmail,
  prepareMobile,
  completeMobile,
  deliver,
  approvalRef,
  key,
  contactRef,
  loginRef
};
