'use strict';
// Emailed 6-digit codes: prove a new sign-up's email, or add an email to a mobile-first account.
// Raw codes are never stored, logged or returned.
const { createHmac, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const M = require('./community-identity'),
  Contact = require('./community-email-contact'),
  Change = require('./community-contact-change');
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
/** A sign-up proves its own native email; otherwise an account adds or replaces its email. */
function purpose(who) {
  if (who.pendingEmail) return 'sign-up';
  if (!require('./my-mwa-model').accountAuthenticated(who))
    M.fail(403, 'Confirm your account password before adding an email.');
  return 'add';
}
async function owned(db, tx, who, email, now) {
  const c = await Contact.context(db, tx, who),
    current = c.link.verifiedContacts || {};
  if (!(who.email && who.email === current.email) && !(who.mobile && who.mobile === current.mobile))
    M.fail(409, 'Your existing verified contact needs assistance.');
  if (!current.email) return { c, waiver: null };
  if (!Change.enabled()) M.fail(409, 'This account already has a verified email.');
  if (email === current.email) M.fail(409, 'This is already your verified email.');
  await Change.protect(db, tx, who.uid, [current.email, email]);
  return { c, waiver: await Change.guard(db, tx, who.uid, c.link, 'email', now) };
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
    if (kind === 'add') await owned(db, tx, who, email, now);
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
    const { c } = await owned(db, tx, who, email, now),
      ref = db.doc('_communityClaimReviews/' + who.uid + '-email-' + M.hash(email).slice(0, 16));
    if (
      await Change.hold(db, tx, {
        ref,
        c,
        uid: who.uid,
        type: 'email-link',
        verifiedContacts: { email },
        now
      })
    )
      audit(db, tx, who.uid, 'membership.email_link_assistance_requested', now, {
        personId: c.link.personId
      });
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
  if (kind === 'sign-up') {
    if (M.email(user.email) !== email) M.fail(409, 'Your email changed. Ask for a new code.');
    await auth.updateUser(who.uid, { emailVerified: true });
    await db.runTransaction(async (tx) => {
      tx.update(ref, { status: 'complete' });
      audit(db, tx, who.uid, 'membership.email_verified_by_code', now);
    });
    return { ok: true };
  }
  const result = await Change.replaceEmail(db, auth, who.uid, email, {
    now,
    source: 'verified-email-code',
    authorise: async (tx) => ({
      ...(await owned(db, tx, who, email, now)),
      finish: (w) => w.update(ref, { status: 'complete' })
    })
  });
  if (result.conflict) return queueReview(db, who, email, now);
  return {
    ok: true,
    signInRequired: true,
    message: 'Your email is verified. Please sign in again with it.'
  };
}
module.exports = { send, confirm, TTL, RESEND, ATTEMPTS };
