'use strict';
// Two officers: the Secretary checks the person face to face, then the President or Treasurer approves.
const { createHmac, randomInt, timingSafeEqual } = require('node:crypto');
const M = require('./community-identity'),
  Store = require('./community-store'),
  Change = require('./community-contact-change'),
  Contact = require('./community-email-contact'),
  Limits = require('./community-password');
const DAY = 24 * 60 * 60000,
  EMAIL_TTL = 10 * 60000,
  ATTEMPTS = 5,
  SENDS = 5;
// No 0/O, 1/I/L or U, so a handwritten code is easy to read back.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ',
  BAD = 'This recovery code is not valid or has expired. See the Membership Secretary.';
const digest = (key, parts) =>
  createHmac('sha256', key)
    .update(JSON.stringify(['my-mwa-recovery', ...parts]))
    .digest('hex');
const letters = (n) =>
  Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const iso = (now) => new Date(now).toISOString();
function same(a, b) {
  const x = Buffer.from(String(a)),
    y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
function ready(on, key) {
  if (!on) M.fail(503, 'Contact approvals are not available yet.');
  if (key !== undefined && (typeof key !== 'string' || key.length < 32))
    M.fail(503, 'Account recovery is not available yet.');
}
/** Named office holders only: the Super Admin has no exception here. */
async function officer(db, actor, tx, offices) {
  const current = await Store.requireAccess(db, actor, ['membership-community'], tx),
    entry = (await tx.get(db.doc('adminAllowlist/' + current.email))).data();
  if (entry?.uid !== current.uid || !offices.includes(entry.membershipOffice))
    M.fail(
      403,
      offices.includes('secretary')
        ? 'Only the Membership Secretary can do this.'
        : 'Only the President or Treasurer can decide this.'
    );
  return { uid: current.uid, email: current.email, office: entry.membershipOffice };
}
function record(db, tx, ref, actor, action, value, now) {
  const details = { kind: value.type, field: value.field, personId: value.personId };
  tx.create(ref.collection('history').doc(), {
    action,
    actorUid: actor.uid,
    ...(actor.office ? { office: actor.office } : {}),
    ...(action === 'requested' ? { notes: value.notes } : {}),
    ...details,
    createdAt: iso(now)
  });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.contact_approval_' + action,
    userId: actor.uid,
    ...details,
    timestamp: iso(now)
  });
}
const open = (v, now) => ['awaiting-approval', 'approved'].includes(v?.status) && v.expiresAt > now;
async function request(db, actor, input, { now = Date.now(), on = Change.enabled() } = {}) {
  ready(on);
  const { personId, kind } = input,
    field = kind === 'recover' ? 'email' : input.field;
  if (
    !M.validId(personId) ||
    !['waive', 'recover'].includes(kind) ||
    !['email', 'mobile'].includes(field) ||
    input.identityChecked !== true ||
    typeof input.notes !== 'string' ||
    input.notes.trim().length < 12 ||
    input.notes.length > 1200
  )
    M.fail(400, 'Choose the person and record your face-to-face check (12–1,200 characters).');
  return db.runTransaction(async (tx) => {
    const by = await officer(db, actor, tx, ['secretary']),
      owner = (await tx.get(db.doc('_communityPersonAccounts/' + personId))).data();
    if (!owner) M.fail(409, 'This person does not have a My MWA account.');
    if (owner.uid === by.uid) M.fail(403, 'Another officer must help with your own account.');
    const c = await Contact.context(db, tx, owner);
    await Change.protect(db, tx, owner.uid, [c.link.verifiedContacts?.email]);
    if (kind === 'waive' && !Change.lockedUntil(c.link, field, now))
      M.fail(409, 'There is no waiting period to waive for this contact.');
    const ref = Change.approvalRef(db, owner.uid);
    if (open((await tx.get(ref)).data(), now))
      M.fail(409, 'This person already has an open request.');
    const value = {
      uid: owner.uid,
      personId,
      type: kind === 'recover' ? 'contact-recovery' : 'contact-waiver',
      field,
      status: 'awaiting-approval',
      submittedProfile: {
        firstName: c.person.profile?.firstName || '',
        lastName: c.person.profile?.lastName || ''
      },
      requestedBy: by,
      notes: input.notes.trim(),
      expiresAt: now + DAY,
      createdAt: iso(now)
    };
    tx.set(ref, value);
    record(db, tx, ref, by, 'requested', value, now);
    return { reviewId: ref.id, status: value.status };
  });
}
async function load(db, tx, reviewId) {
  if (!M.validId(reviewId)) M.fail(400, 'Choose a request.');
  const ref = db.doc('_communityClaimReviews/' + reviewId),
    value = (await tx.get(ref)).data();
  if (!['contact-waiver', 'contact-recovery'].includes(value?.type))
    M.fail(404, 'Request not found.');
  return { ref, value };
}
async function decide(db, actor, input, { now = Date.now(), on = Change.enabled() } = {}) {
  ready(on);
  if (!['approve', 'decline'].includes(input.action)) M.fail(400, 'Choose a decision.');
  return db.runTransaction(async (tx) => {
    const by = await officer(db, actor, tx, ['president', 'treasurer']),
      { ref, value } = await load(db, tx, input.reviewId);
    if (value.status !== 'awaiting-approval' || value.expiresAt <= now)
      M.fail(409, 'This request is closed or has expired.');
    // Offices can change hands, so the two people are compared as well as their offices.
    if (value.requestedBy.uid === by.uid || value.requestedBy.email === by.email)
      M.fail(403, 'A second officer must decide this.');
    if (value.uid === by.uid) M.fail(403, 'Another officer must help with your own account.');
    const status = input.action === 'approve' ? 'approved' : 'declined';
    tx.update(ref, { status, decidedBy: by, decidedAt: iso(now), expiresAt: now + DAY });
    record(db, tx, ref, by, status, value, now);
    return { status };
  });
}
/** Shown once to the Secretary, to hand over in person. A new code cancels the earlier one. */
async function issue(db, actor, input, { now = Date.now(), on = Change.enabled(), key = '' } = {}) {
  ready(on, key);
  const selector = letters(5),
    secret = letters(10);
  return db.runTransaction(async (tx) => {
    const by = await officer(db, actor, tx, ['secretary']),
      { ref, value } = await load(db, tx, input.reviewId);
    if (value.type !== 'contact-recovery' || value.status !== 'approved' || value.expiresAt <= now)
      M.fail(409, 'This recovery is not approved or has expired.');
    tx.update(ref, {
      recovery: {
        selector,
        codeHash: digest(key, [ref.id, selector, secret]),
        attempts: 0,
        sends: value.recovery?.sends || 0
      }
    });
    record(db, tx, ref, by, 'code_issued', value, now);
    return {
      code: [selector, secret.slice(0, 5), secret.slice(5)].join('-'),
      expiresAt: value.expiresAt
    };
  });
}
function parse(code) {
  const text = typeof code === 'string' ? code.toUpperCase().replace(/[\s-]/g, '') : '';
  if (text.length !== 15 || [...text].some((c) => !ALPHABET.includes(c))) M.fail(400, BAD);
  return { selector: text.slice(0, 5), secret: text.slice(5) };
}
/** Proves the code. Wrong attempts are committed before the refusal is returned. */
async function prove(db, code, key, now, then) {
  const { selector, secret } = parse(code),
    found = await db
      .collection('_communityClaimReviews')
      .where('recovery.selector', '==', selector)
      .limit(2)
      .get();
  if (found.size !== 1) M.fail(400, BAD);
  const ref = found.docs[0].ref;
  const result = await db.runTransaction(async (tx) => {
    const value = (await tx.get(ref)).data(),
      r = value?.recovery;
    if (
      value?.type !== 'contact-recovery' ||
      value.status !== 'approved' ||
      value.expiresAt <= now ||
      r?.selector !== selector ||
      r.attempts >= ATTEMPTS
    )
      return { error: BAD };
    if (!same(r.codeHash, digest(key, [ref.id, selector, secret]))) {
      tx.update(ref, { 'recovery.attempts': r.attempts + 1 });
      return { error: BAD };
    }
    return then(tx, ref, value);
  });
  if (result.error) M.fail(400, result.error);
  return result;
}
async function start(
  db,
  input,
  { now = Date.now(), on = Change.enabled(), key = '', network = '', deliver } = {}
) {
  ready(on, key);
  const { selector } = parse(input.code),
    email = M.email(input.email);
  if (!email || email.endsWith('@mwa-login.invalid')) M.fail(400, 'Enter a valid email address.');
  await Limits.rateLimit(db, 'recovery:' + selector, network, now);
  const emailCode = String(randomInt(100000, 1000000));
  const sent = await prove(db, input.code, key, now, (tx, ref, value) => {
    const r = value.recovery;
    if (r.sends >= SENDS) return { error: 'Too many codes were sent. See the Secretary.' };
    tx.update(ref, {
      'recovery.sends': r.sends + 1,
      'recovery.email': email,
      'recovery.emailHash': digest(key, [ref.id, email, emailCode]),
      'recovery.emailAttempts': 0,
      'recovery.emailExpiresAt': now + EMAIL_TTL
    });
    return { id: [ref.id, r.sends + 1, now].join('-') };
  });
  try {
    await deliver({
      to: email,
      key: 'recovery-email-' + sent.id,
      subject: 'Your MWA verification code',
      body:
        `Your My MWA verification code is ${emailCode}.\n\n` +
        'It expires in 10 minutes. Enter it only on the MWA website, and never share it with anyone.\n\n' +
        'If you did not ask for this code, you can ignore this email.\n\n' +
        'Muhammadi Welfare Association'
    });
  } catch {
    M.fail(503, 'The code could not be sent. Please try again in a minute.');
  }
  return { ok: true };
}
async function finish(
  db,
  auth,
  input,
  { now = Date.now(), on = Change.enabled(), key = '', network = '' } = {}
) {
  ready(on, key);
  const { selector } = parse(input.code),
    emailCode = typeof input.emailCode === 'string' ? input.emailCode.trim() : '',
    password = input.password;
  if (!/^\d{6}$/.test(emailCode)) M.fail(400, 'Enter the 6-digit code from the email.');
  if (
    input.useGoogle !== true &&
    (typeof password !== 'string' ||
      !password.trim() ||
      password.length < 12 ||
      password.length > 128)
  )
    M.fail(400, 'Choose a password of 12 to 128 characters, or choose to use Google.');
  await Limits.rateLimit(db, 'recovery:' + selector, network, now);
  const proof = await prove(db, input.code, key, now, (tx, ref, value) => {
    const r = value.recovery;
    if (!r.emailHash || r.emailExpiresAt < now || r.emailAttempts >= ATTEMPTS)
      return { error: 'The email code has expired. Ask for a new one.' };
    if (!same(r.emailHash, digest(key, [ref.id, r.email, emailCode]))) {
      tx.update(ref, { 'recovery.emailAttempts': r.emailAttempts + 1 });
      return { error: 'That email code is not correct. Check the email and try again.' };
    }
    return { ref, uid: value.uid, email: r.email, codeHash: r.codeHash };
  });
  const replaced = await Change.replaceEmail(db, auth, proof.uid, proof.email, {
    now,
    source: 'officer-approved-recovery',
    authorise: async (tx) => {
      const value = (await tx.get(proof.ref)).data();
      if (
        value.status !== 'approved' ||
        value.expiresAt <= now ||
        value.recovery?.codeHash !== proof.codeHash
      )
        M.fail(400, BAD);
      const c = await Contact.context(db, tx, { uid: proof.uid });
      if (c.link.personId !== value.personId)
        M.fail(409, 'This account changed. See the Membership Secretary.');
      await Change.protect(db, tx, proof.uid, [c.link.verifiedContacts?.email, proof.email]);
      return {
        c,
        finish: (w) => {
          w.update(proof.ref, { status: 'used', usedAt: iso(now), recovery: null });
          record(db, w, proof.ref, { uid: proof.uid }, 'used', value, now);
        }
      };
    }
  });
  if (replaced.conflict)
    M.fail(409, 'This email belongs to another account or record. Use a different email.');
  // The email is already safe: if this step fails, "Forgot password?" reaches the new mailbox.
  await auth.updateUser(proof.uid, {
    password: input.useGoogle === true ? letters(40) + 'a1!' : password
  });
  await auth.revokeRefreshTokens(proof.uid);
  return { ok: true, email: proof.email };
}
module.exports = { request, decide, issue, start, finish, ATTEMPTS, DAY };
