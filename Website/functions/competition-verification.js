'use strict';
const crypto = require('node:crypto');
const I = require('./competition-identity');
const Eligibility = require('./competition-eligibility');
const fault = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const lifetime = 10 * 60 * 1000,
  verifiedLifetime = 60 * 60 * 1000;
function challengeRef(db, id, guardian = false) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{40,50}$/.test(id))
    fault(400, 'Start verification again.');
  return db.doc(
    (guardian ? '_competitionGuardianChallenges/' : '_competitionVerificationChallenges/') + id
  );
}
function mask(method, value) {
  if (method === 'email') {
    const [local, domain] = value.split('@');
    return local.slice(0, 1) + '***@' + domain;
  }
  return value.slice(0, 4) + '••••' + value.slice(-4);
}
async function start(db, input, ip, secret, sendEmail) {
  const { competitionId, phase, method } = input || {};
  if (
    typeof competitionId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(competitionId) ||
    !['registration', 'submission'].includes(phase)
  )
    fault(400, 'Choose a valid competition stage.');
  const sessionIdHash = I.sessionHash(input.sessionId),
    selectedContact = I.contact(method, input.contact),
    competition = (await db.doc('competitions/' + competitionId).get()).data();
  if (!I.phaseOpen(competition, phase))
    fault(410, 'Competition entries are not open at this stage.');
  if (competition.config?.eligibility?.excludeAssignedJudges && method !== 'email')
    fault(403, 'Verify your email to enter this competition.');
  const id = crypto.randomBytes(32).toString('base64url'),
    code = method === 'email' ? String(crypto.randomInt(100000, 1000000)) : null,
    now = Date.now(),
    bucket = Math.floor(now / 900000);
  const limits = [
    ['contact', selectedContact, 3],
    ['ip', ip || 'unknown', 10],
    ['global', 'all', 100]
  ].map(([kind, value, max]) => ({
    ref: db.doc(
      '_competitionVerificationLimits/' + I.hmac(secret, kind, kind + '\0' + value + '\0' + bucket)
    ),
    max
  }));
  const ref = challengeRef(db, id);
  await db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(limits.map((row) => tx.get(row.ref)));
    for (const [index, row] of limits.entries())
      if ((snapshots[index].data()?.count || 0) >= row.max)
        fault(429, 'Too many verification requests. Please try again later.');
    for (const [index, row] of limits.entries())
      tx.set(row.ref, {
        count: (snapshots[index].data()?.count || 0) + 1,
        expiresAt: now + 3600000
      });
    tx.create(ref, {
      purpose: 'competition-entry',
      competitionId,
      phase,
      method,
      contact: selectedContact,
      sessionIdHash,
      status: code ? 'sending' : 'awaiting-phone',
      attempts: 0,
      expiresAt: now + lifetime,
      createdAt: now,
      ...(code ? { codeVerifier: I.codeVerifier(secret, id, code) } : {})
    });
  });
  if (code) {
    try {
      await sendEmail({
        to: selectedContact,
        subject: 'Your MWA Competition Verification Code',
        body: `Your MWA competition verification code is ${code}.\n\nEnter it on the MWA website within 10 minutes. This does not submit an entry. If you did not request this code, ignore this email.`,
        key: 'competition-code-' + id
      });
      await ref.update({ status: 'active' });
    } catch {
      await ref.update({ status: 'delivery-failed', codeVerifier: null });
      fault(503, 'We could not send the verification code. Please try again later.');
    }
  }
  return {
    challengeId: id,
    expiresAt: now + lifetime,
    method,
    maskedContact: mask(method, selectedContact)
  };
}
async function confirmEmail(db, input, secret) {
  const ref = challengeRef(db, input?.challengeId),
    sessionIdHash = I.sessionHash(input?.sessionId),
    code = input?.code;
  if (typeof code !== 'string' || !/^\d{6}$/.test(code))
    fault(400, 'Enter the six-digit verification code.');
  let outcome = 'expired';
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref),
      c = snap.data();
    if (
      !snap.exists ||
      c.purpose !== 'competition-entry' ||
      c.method !== 'email' ||
      c.sessionIdHash !== sessionIdHash ||
      c.expiresAt <= Date.now() ||
      !['active', 'verified'].includes(c.status)
    )
      return;
    if (c.status === 'verified') {
      outcome = 'verified';
      return;
    }
    if (!I.equal(c.codeVerifier, I.codeVerifier(secret, ref.id, code))) {
      const attempts = (c.attempts || 0) + 1;
      tx.update(ref, {
        attempts,
        ...(attempts >= 5 ? { status: 'locked', codeVerifier: null } : {})
      });
      outcome = attempts >= 5 ? 'locked' : 'invalid';
      return;
    }
    tx.update(ref, {
      status: 'verified',
      verifiedAt: Date.now(),
      expiresAt: Date.now() + verifiedLifetime,
      codeVerifier: null
    });
    outcome = 'verified';
  });
  if (outcome !== 'verified')
    fault(
      outcome === 'expired' ? 410 : 400,
      outcome === 'expired'
        ? 'Verification expired. Start again.'
        : outcome === 'locked'
          ? 'Too many incorrect codes. Start again.'
          : 'That code is not correct.'
    );
  return { verified: true, challengeId: ref.id };
}
async function confirmMobile(db, input, getAuth) {
  const ref = challengeRef(db, input?.challengeId),
    sessionIdHash = I.sessionHash(input?.sessionId);
  if (typeof input?.idToken !== 'string' || input.idToken.length > 12000)
    fault(400, 'Complete mobile verification again.');
  let token;
  try {
    token = await getAuth().verifyIdToken(input.idToken, true);
  } catch {
    fault(403, 'The mobile code could not be verified.');
  }
  const signedInAt = Number(token.auth_time) * 1000;
  if (
    token.firebase?.sign_in_provider !== 'phone' ||
    !token.phone_number ||
    !Number.isFinite(signedInAt) ||
    Date.now() - signedInAt > lifetime ||
    signedInAt > Date.now() + 60000
  )
    fault(403, 'Use a fresh mobile verification code.');
  const selectedContact = I.phone(token.phone_number);
  let outcome = 'expired';
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref),
      c = snap.data();
    if (
      !snap.exists ||
      c.purpose !== 'competition-entry' ||
      c.method !== 'mobile' ||
      c.sessionIdHash !== sessionIdHash ||
      c.expiresAt <= Date.now() ||
      !['awaiting-phone', 'verified'].includes(c.status)
    )
      return;
    if (c.contact !== selectedContact) {
      outcome = 'mismatch';
      return;
    }
    if (c.status !== 'verified')
      tx.update(ref, {
        status: 'verified',
        verifiedAt: Date.now(),
        expiresAt: Date.now() + verifiedLifetime
      });
    outcome = 'verified';
  });
  if (outcome !== 'verified')
    fault(
      outcome === 'mismatch' ? 403 : 410,
      outcome === 'mismatch'
        ? 'The verified mobile does not match.'
        : 'Verification expired. Start again.'
    );
  return { verified: true, challengeId: ref.id };
}
async function startGuardian(db, input, ip, secret, sendEmail) {
  const { competitionId, phase } = input || {};
  if (
    typeof competitionId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(competitionId) ||
    !['registration', 'submission'].includes(phase)
  )
    fault(400, 'Choose a valid competition stage.');
  const sessionIdHash = I.sessionHash(input.sessionId),
    contact = I.email(input.email),
    competition = (await db.doc('competitions/' + competitionId).get()).data();
  if (!I.phaseOpen(competition, phase) || competition.config?.eligibility?.guardianConsent !== true)
    fault(410, 'Guardian verification is not available for this competition stage.');
  const id = crypto.randomBytes(32).toString('base64url'),
    code = String(crypto.randomInt(100000, 1000000)),
    now = Date.now(),
    bucket = Math.floor(now / 900000);
  const limits = [
    ['guardian-contact', contact, 3],
    ['guardian-ip', ip || 'unknown', 10],
    ['guardian-global', 'all', 100]
  ].map(([kind, value, max]) => ({
    ref: db.doc(
      '_competitionVerificationLimits/' + I.hmac(secret, kind, kind + '\0' + value + '\0' + bucket)
    ),
    max
  }));
  const ref = challengeRef(db, id, true);
  await db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(limits.map((row) => tx.get(row.ref)));
    for (const [index, row] of limits.entries())
      if ((snapshots[index].data()?.count || 0) >= row.max)
        fault(429, 'Too many verification requests. Try again later.');
    for (const [index, row] of limits.entries())
      tx.set(row.ref, {
        count: (snapshots[index].data()?.count || 0) + 1,
        expiresAt: now + 3600000
      });
    tx.create(ref, {
      purpose: 'competition-guardian',
      competitionId,
      phase,
      method: 'email',
      contact,
      sessionIdHash,
      status: 'sending',
      attempts: 0,
      expiresAt: now + lifetime,
      createdAt: now,
      codeVerifier: I.codeVerifier(secret, id, code)
    });
  });
  try {
    await sendEmail({
      to: contact,
      subject: 'MWA Competition Guardian Consent Code',
      body: `An under-18 entrant has named you as their parent or guardian for an MWA competition. If you consent to their entry under the published terms, give them this code: ${code}. It expires in 10 minutes. If you did not consent, do not share the code.`,
      key: 'competition-guardian-' + id
    });
    await ref.update({ status: 'active' });
  } catch {
    await ref.update({ status: 'delivery-failed', codeVerifier: null });
    fault(503, 'We could not send the guardian code. Try again later.');
  }
  return { challengeId: id, expiresAt: now + lifetime, maskedContact: mask('email', contact) };
}
async function confirmGuardian(db, input, secret) {
  const ref = challengeRef(db, input?.challengeId, true),
    sessionIdHash = I.sessionHash(input?.sessionId),
    code = input?.code;
  if (typeof code !== 'string' || !/^\d{6}$/.test(code))
    fault(400, 'Enter the six-digit guardian code.');
  let outcome = 'expired';
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref),
      c = snap.data();
    if (
      !snap.exists ||
      c.purpose !== 'competition-guardian' ||
      c.sessionIdHash !== sessionIdHash ||
      c.expiresAt <= Date.now() ||
      !['active', 'verified'].includes(c.status)
    )
      return;
    if (c.status === 'verified') {
      outcome = 'verified';
      return;
    }
    if (!I.equal(c.codeVerifier, I.codeVerifier(secret, ref.id, code))) {
      const attempts = (c.attempts || 0) + 1;
      tx.update(ref, {
        attempts,
        ...(attempts >= 5 ? { status: 'locked', codeVerifier: null } : {})
      });
      outcome = attempts >= 5 ? 'locked' : 'invalid';
      return;
    }
    tx.update(ref, {
      status: 'verified',
      verifiedAt: Date.now(),
      expiresAt: Date.now() + verifiedLifetime,
      codeVerifier: null
    });
    outcome = 'verified';
  });
  if (outcome !== 'verified')
    fault(
      outcome === 'expired' ? 410 : 400,
      outcome === 'expired'
        ? 'Guardian verification expired. Start again.'
        : outcome === 'locked'
          ? 'Too many incorrect codes. Start again.'
          : 'That guardian code is not correct.'
    );
  return { verified: true, challengeId: ref.id };
}
async function handle(req, res, { db, getAuth, origins, secret, verifyAppCheck, sendEmail }) {
  try {
    if (req.method !== 'POST' || !origins.has(req.get('Origin')) || !req.is('application/json'))
      fault(403, 'Use the MWA website to verify your contact.');
    if (Buffer.byteLength(JSON.stringify(req.body || {})) > 20000)
      fault(413, 'Verification request is too large.');
    await verifyAppCheck(req.get('X-Firebase-AppCheck') || '');
    const path = req.path.replace(/^\/api\/competitions\/verify/, '').replace(/\/$/, '');
    let result;
    if (path === '/start') result = await start(db, req.body, req.ip, secret, sendEmail);
    else if (path === '/email') result = await confirmEmail(db, req.body, secret);
    else if (path === '/mobile') result = await confirmMobile(db, req.body, getAuth);
    else if (path === '/guardian-start')
      result = await startGuardian(db, req.body, req.ip, secret, sendEmail);
    else if (path === '/guardian-email') result = await confirmGuardian(db, req.body, secret);
    else fault(404, 'Verification action not found.');
    res.set('Cache-Control', 'no-store');
    return res.json(result);
  } catch (error) {
    return res
      .status(error.status || 503)
      .json({ error: error.status ? error.message : 'Verification is temporarily unavailable.' });
  }
}
module.exports = { start, confirmEmail, confirmMobile, startGuardian, confirmGuardian, handle };
