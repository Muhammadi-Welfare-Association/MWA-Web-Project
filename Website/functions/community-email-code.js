'use strict';
// Emailed 6-digit codes: prove a new sign-up's email, or add an email to a mobile-first account.
// Raw codes are never stored, logged or returned.
const { createHmac, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const M = require('./community-identity'),
  Contact = require('./community-email-contact');
const TTL = 10 * 60000,
  RESEND = 60000,
  ATTEMPTS = 5,
  HOUR = 3600000;
const REVIEW =
  'This email needs assisted identity review. Contact the Membership Secretary. No accounts have been merged.';
const challengeRef = (db, uid) => db.doc('_communityRequests/' + M.hash(['email-code', uid]));
function verifier(key, job, code) {
  return createHmac('sha256', key)
    .update(JSON.stringify(['my-mwa-email-code', job.uid, job.challengeId, job.email, code]))
    .digest('hex');
}
function same(a, b) {
  const x = Buffer.from(String(a)),
    y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
function ready(enabled, key) {
  if (!enabled || typeof key !== 'string' || key.length < 32)
    M.fail(503, 'Email codes are not available yet.');
}
const flag = () => process.env.MWA_COMMUNITY_EMAIL_CODE_ENABLED === 'true';
/** A sign-up proves its own native email; otherwise a mobile-first account adds its first email. */
function purpose(who) {
  if (who.pendingEmail) return 'sign-up';
  if (!who.passwordAuthenticated || !who.mobile)
    M.fail(403, 'Confirm your account password before adding an email.');
  return 'add';
}
async function mobileFirst(db, tx, who) {
  const c = await Contact.context(db, tx, who);
  if (c.link.verifiedContacts?.email) M.fail(409, 'This account already has a verified email.');
  if (c.link.verifiedContacts?.mobile !== who.mobile)
    M.fail(409, 'Your existing verified contact needs assistance.');
  return c;
}
async function send(
  db,
  who,
  v,
  { network = '', now = Date.now(), enabled = flag(), key, deliver } = {}
) {
  ready(enabled, key);
  const kind = purpose(who),
    email = kind === 'sign-up' ? who.pendingEmail : M.email(v?.email);
  if (!email || email.endsWith('@mwa-login.invalid')) M.fail(400, 'Enter a valid email address.');
  const job = {
      kind: 'email-code',
      uid: who.uid,
      purpose: kind,
      email,
      challengeId: randomUUID(),
      attempts: 0,
      status: 'sending',
      sentAt: now,
      expiresAt: now + TTL
    },
    code = String(randomInt(100000, 1000000)),
    ref = challengeRef(db, who.uid),
    limits = [
      ['email', email, 5, HOUR],
      ['account', who.uid, 5, HOUR],
      ['network', network || 'unknown', 20, HOUR],
      ['all', 'all', 400, 24 * HOUR]
    ].map(([type, value, max, period]) => ({
      ref: db.doc('_communityAccountLimits/email-code-' + M.hash([type, value])),
      max,
      period
    }));
  await db.runTransaction(async (tx) => {
    if (kind === 'add') await mobileFirst(db, tx, who);
    const [old, ...rows] = await Promise.all(
      [ref, ...limits.map((l) => l.ref)].map((r) => tx.get(r))
    );
    if (old.data()?.sentAt > now - RESEND)
      M.fail(429, 'Wait a minute before asking for another code.');
    const next = rows.map((row, i) => {
      const w = row.data();
      return w && now - w.start < limits[i].period ? w : { start: now, count: 0 };
    });
    if (next.some((w, i) => w.count >= limits[i].max))
      M.fail(429, 'Too many codes were requested. Please try again later.');
    limits.forEach((l, i) => tx.set(l.ref, { start: next[i].start, count: next[i].count + 1 }));
    tx.set(ref, { ...job, codeHash: verifier(key, job, code) });
  });
  let sent = true;
  try {
    await deliver({
      to: email,
      key: 'email-code-' + job.challengeId,
      subject: 'Your MWA verification code',
      body:
        `Your My MWA verification code is ${code}.\n\n` +
        'It expires in 10 minutes. Enter it only on the MWA website, and never share it with anyone.\n\n' +
        'If you did not ask for this code, you can ignore this email.\n\n' +
        'Muhammadi Welfare Association'
    });
  } catch {
    sent = false;
  }
  await db.runTransaction(async (tx) => {
    const live = (await tx.get(ref)).data();
    if (live?.challengeId === job.challengeId && live.status === 'sending')
      tx.update(ref, { status: sent ? 'active' : 'delivery-failed' });
  });
  if (!sent) M.fail(503, 'The code could not be sent. Please try again in a minute.');
  // Same answer whether or not the address belongs to someone else.
  return { ok: true, expiresAt: job.expiresAt, resendAt: now + RESEND };
}
async function check(db, who, code, kind, key, now) {
  const ref = challengeRef(db, who.uid);
  const result = await db.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data();
    if (
      job?.kind !== 'email-code' ||
      job.uid !== who.uid ||
      job.purpose !== kind ||
      !['active', 'verified'].includes(job.status) ||
      job.expiresAt < now ||
      job.attempts >= ATTEMPTS ||
      (kind === 'sign-up' && job.email !== who.pendingEmail)
    )
      return { error: 'This code has expired. Ask for a new one.' };
    if (!same(job.codeHash, verifier(key, job, code))) {
      tx.update(ref, { attempts: job.attempts + 1 });
      return { error: 'That code is not correct. Check the email and try again.' };
    }
    tx.update(ref, { status: 'verified' });
    return { job };
  });
  // Thrown outside the transaction so a wrong attempt is always counted.
  if (result.error) M.fail(400, result.error);
  return result.job;
}
function audit(db, tx, uid, action, now, extra = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: uid,
    timestamp: new Date(now).toISOString(),
    ...extra
  });
}
/** Only called after the code proved the mailbox, so a conflict is never disclosed to a guesser. */
async function queueReview(db, who, email, now) {
  return db.runTransaction(async (tx) => {
    const c = await mobileFirst(db, tx, who),
      ref = db.doc('_communityClaimReviews/' + who.uid + '-email-' + M.hash(email).slice(0, 16)),
      old = await tx.get(ref);
    if (!old.exists) {
      tx.create(ref, {
        uid: who.uid,
        personId: c.link.personId,
        type: 'email-link',
        status: 'pending',
        verifiedContacts: { email },
        createdAt: new Date(now).toISOString()
      });
      tx.update(c.ref, { identityAssistancePending: true });
      audit(db, tx, who.uid, 'membership.email_link_assistance_requested', now, {
        personId: c.link.personId
      });
    }
    tx.update(challengeRef(db, who.uid), { status: 'complete' });
    return { status: 'assisted-review', message: REVIEW };
  });
}
async function confirm(db, auth, who, v, { now = Date.now(), enabled = flag(), key } = {}) {
  ready(enabled, key);
  const kind = purpose(who),
    code = typeof v?.code === 'string' ? v.code.trim() : '';
  if (!/^\d{6}$/.test(code)) M.fail(400, 'Enter the 6-digit code.');
  const { email } = await check(db, who, code, kind, key, now),
    ref = challengeRef(db, who.uid),
    user = await auth.getUser(who.uid);
  if (user.disabled) M.fail(403, 'Sign in again.');
  const protectedEmail =
    email === 'admin@muhammadiwelfare.org.au' ||
    (await db.doc('adminAllowlist/' + email).get()).exists;
  if (kind === 'sign-up') {
    if (protectedEmail) M.fail(409, 'Use Continue with Google for this email.');
    if (M.email(user.email) !== email) M.fail(409, 'Your email changed. Ask for a new code.');
    await auth.updateUser(who.uid, { emailVerified: true });
    await db.runTransaction(async (tx) => {
      tx.update(ref, { status: 'complete' });
      audit(db, tx, who.uid, 'membership.email_verified_by_code', now);
    });
    return { ok: true };
  }
  let other = null;
  try {
    other = await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  const hash = M.hash(['email', email]),
    contactRef = db.doc('_communityContactIndex/' + hash),
    loginRef = db.doc('_communityLoginIdentifiers/' + hash);
  const conflict = async (reader, personId) => {
    const [contact, login] = await Promise.all([reader.get(contactRef), reader.get(loginRef)]);
    return (
      contact.data()?.personIds?.some((id) => id !== personId) ||
      (login.exists && login.data().uid !== who.uid)
    );
  };
  const link = (await db.doc('_communityAccountLinks/' + who.uid).get()).data();
  if (
    protectedEmail ||
    (other && other.uid !== who.uid) ||
    (await conflict({ get: (r) => r.get() }, link?.personId))
  )
    return queueReview(db, who, email, now);
  await auth.updateUser(who.uid, { email, emailVerified: true });
  await db.runTransaction(async (tx) => {
    const c = await mobileFirst(db, tx, who),
      stateRef = db.doc('_communityState/identity'),
      state = (await tx.get(stateRef)).data(),
      timestamp = new Date(now).toISOString();
    if (await conflict(tx, c.link.personId)) M.fail(409, REVIEW);
    const { credentialAlias: _alias, ...retained } = c.link;
    tx.set(contactRef, { personIds: [c.link.personId] });
    tx.set(loginRef, { uid: who.uid, personId: c.link.personId, verifiedAt: timestamp });
    tx.set(c.ref, {
      ...retained,
      passwordCredentialMode: 'verified-email',
      verifiedContacts: { ...c.link.verifiedContacts, email },
      contactVerifiedAt: { ...c.link.contactVerifiedAt, email: timestamp }
    });
    tx.update(c.personRef, {
      'profile.email': email,
      'contactVerification.email': true,
      'contactVerifiedAt.email': timestamp,
      revision: (c.person.revision || 0) + 1,
      updatedAt: timestamp
    });
    tx.create(db.collection('_communityContactHistory').doc(), {
      personId: c.link.personId,
      field: 'email',
      previous: c.person.profile?.email || '',
      replacement: email,
      actorUid: who.uid,
      source: 'verified-email-code',
      updatedAt: timestamp
    });
    tx.set(stateRef, { generation: (state?.generation || 0) + 1 });
    tx.update(ref, { status: 'complete' });
    audit(db, tx, who.uid, 'membership.email_identifier_added', now, {
      personId: c.link.personId
    });
  });
  await auth.revokeRefreshTokens(who.uid);
  return { ok: true, signInRequired: true };
}
module.exports = { send, confirm, TTL, RESEND, ATTEMPTS };
