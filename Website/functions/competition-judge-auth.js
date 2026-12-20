'use strict';
const { randomUUID } = require('node:crypto');
const I = require('./competition-identity');
const R = require('./competition-judge-registration');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const url = 'https://refreshed.muhammadiwelfare.org.au/competitions/judge';
async function start(db, auth, input, ip, secret, send) {
  const competitionId = input?.competitionId,
    email = I.email(input?.email);
  if (typeof competitionId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(competitionId))
    fail(400, 'Choose a valid competition.');
  const now = Date.now(),
    bucket = Math.floor(now / 900000);
  const limits = [
    ['email', email, 3],
    ['ip', ip || 'unknown', 10],
    ['global', 'all', 100]
  ].map(([kind, value, max]) => ({
    ref: db.doc(
      '_competitionJudgeAuthLimits/' + I.hmac(secret, 'judge-link-' + kind, value + '\0' + bucket)
    ),
    max
  }));
  await db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(limits.map((row) => tx.get(row.ref)));
    for (const [index, row] of limits.entries())
      if ((snapshots[index].data()?.count || 0) >= row.max)
        fail(429, 'Too many sign-in requests. Try again later.');
    for (const [index, row] of limits.entries())
      tx.set(row.ref, {
        count: (snapshots[index].data()?.count || 0) + 1,
        expiresAt: now + 3600000
      });
  });
  const [competition, assignment] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    R.ref(db, competitionId, email).get()
  ]);
  if (
    !competition.exists ||
    ['completed', 'archived', 'cancelled', 'results-published'].includes(
      competition.data().status
    ) ||
    !assignment.exists ||
    assignment.data().email !== email ||
    assignment.data().active !== true ||
    assignment.data().status === 'revoked' ||
    (assignment.data().status === 'invited' && assignment.data().inviteExpiresAt <= now)
  )
    return { ok: true };
  const link = await auth.generateSignInWithEmailLink(email, {
    url: url + '?competition=' + encodeURIComponent(competitionId),
    handleCodeInApp: true
  });
  await send(db, {
    to: email,
    subject: 'Your MWA judging sign-in link',
    body: `Open this one-time link to sign in for ${competition.data().config?.name || 'your MWA competition'}: ${link}\n\nUse the same email address that received this message. After sign-in, you can declare a conflict of interest and optionally set a password for future sign-ins. The link does not by itself grant judging access. If you did not request it, ignore this email.`,
    key: 'competition-judge-signin-' + randomUUID()
  });
  return { ok: true };
}
async function handle(req, res, { db, getAuth, origins, secret, verifyAppCheck, sendEmail }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (
      req.method !== 'POST' ||
      req.path.replace(/\/$/, '') !== '/api/competitions/judge-auth/start' ||
      !origins.has(req.get('Origin')) ||
      !req.is('application/json')
    )
      fail(403, 'Use the MWA website to request a judging link.');
    if (Buffer.byteLength(JSON.stringify(req.body || {})) > 1000)
      fail(413, 'Request is too large.');
    await verifyAppCheck(req.get('X-Firebase-AppCheck') || '');
    return res.json(await start(db, getAuth(), req.body, req.ip, secret, sendEmail));
  } catch (error) {
    return res
      .status(error.status || 503)
      .json({
        error: error.status ? error.message : 'Judging sign-in is temporarily unavailable.'
      });
  }
}
module.exports = { start, handle };
