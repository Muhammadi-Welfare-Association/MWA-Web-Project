'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity');
const GENERIC = 'Sign-in could not be completed. Check your details or use account recovery.';
async function rateLimit(db, identifier, network, now = Date.now()) {
  const refs = [
    ['identifier', identifier, 5],
    ['network', network || 'unknown', 30]
  ].map(([kind, value, max]) => ({
    ref: db.doc('_communityPasswordLimits/' + M.hash([kind, value])),
    max
  }));
  await db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(refs.map(({ ref }) => tx.get(ref))),
      rows = snapshots.map((doc) => {
        const old = doc.data();
        return old && now - old.start < 15 * 60000 ? old : { start: now, count: 0 };
      });
    if (rows.some((row, i) => row.count >= refs[i].max))
      M.fail(429, 'Please wait before trying sign-in again.');
    refs.forEach(({ ref }, i) => tx.set(ref, { start: rows[i].start, count: rows[i].count + 1 }));
  });
}
async function login(
  db,
  auth,
  input,
  {
    network = '',
    apiKey = process.env.MWA_FIREBASE_WEB_API_KEY,
    enabled = process.env.MWA_COMMUNITY_PASSWORD_GATEWAY_ENABLED === 'true',
    fetchImpl = fetch
  } = {}
) {
  if (!enabled || !apiKey) M.fail(503, 'My MWA secure sign-in is not configured.');
  const identifier = typeof input?.identifier === 'string' ? input.identifier : '',
    password = input?.password;
  if (
    identifier.length > 254 ||
    typeof password !== 'string' ||
    !password ||
    password.length > 1024
  )
    M.fail(401, GENERIC);
  const email = M.email(identifier),
    phone = !email ? M.mobile(identifier) : '';
  if (!email && !phone) M.fail(401, GENERIC);
  await rateLimit(db, email || phone, network);
  let target = null;
  try {
    if (email) {
      target = await auth.getUserByEmail(email);
      if (!target.emailVerified) target = null;
    } else {
      const index = await db.doc('_communityLoginIdentifiers/' + M.hash(['mobile', phone])).get();
      if (index.exists) {
        const user = await auth.getUser(index.data().uid);
        if (M.mobile(user.phoneNumber) === phone) target = user;
      }
    }
  } catch {
    target = null;
  }
  if (target) {
    const [profile, grant] = await Promise.all([
      db.doc('users/' + target.uid).get(),
      target.email
        ? db.doc('adminAllowlist/' + M.email(target.email)).get()
        : Promise.resolve({ exists: false })
    ]);
    if (
      target.disabled ||
      profile.data()?.role === 'admin' ||
      grant.exists ||
      M.email(target.email) === 'admin@muhammadiwelfare.org.au'
    )
      target = null;
  }
  // Unknown identities make the same provider request and get the same public error.
  const loginEmail = target?.email || `${randomUUID()}@unavailable.invalid`;
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const base = emulator
    ? `http://${emulator}/identitytoolkit.googleapis.com/v1`
    : 'https://identitytoolkit.googleapis.com/v1';
  try {
    const response = await fetchImpl(
      base + '/accounts:signInWithPassword?key=' + encodeURIComponent(apiKey),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: loginEmail, password, returnSecureToken: true }),
        signal: AbortSignal.timeout(10000)
      }
    );
    const result = await response.json();
    if (!response.ok || !target || typeof result.idToken !== 'string') M.fail(401, GENERIC);
    const checked = await auth.verifyIdToken(result.idToken, true);
    if (
      checked.uid !== target.uid ||
      checked.firebase?.sign_in_provider !== 'password' ||
      M.email(checked.email) !== M.email(target.email)
    )
      M.fail(401, GENERIC);
    return {
      customToken: await auth.createCustomToken(target.uid, {
        mwaPasswordLogin: true,
        mwaPasswordVerifiedAt: Math.floor(Date.now() / 1000)
      })
    };
  } catch (error) {
    if (error.status === 401) throw error;
    M.fail(401, GENERIC);
  }
}
module.exports = { login, rateLimit, GENERIC };
