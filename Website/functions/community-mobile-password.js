'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity');
const domain = 'mwa-login.invalid';
function input(v) {
  if (
    !M.validId(v?.operationId) ||
    !['setup', 'recover'].includes(v.action) ||
    v.confirmed !== true ||
    typeof v.password !== 'string' ||
    !v.password.trim() ||
    v.password.length < 12 ||
    v.password.length > 128
  )
    M.fail(400, 'Confirm the account action and choose a password of 12 to 128 characters.');
  return { operationId: v.operationId, action: v.action };
}
async function context(db, tx, who) {
  const ref = db.doc('_communityAccountLinks/' + who.uid),
    link = (await tx.get(ref)).data();
  if (
    link?.status !== 'active' ||
    !M.validId(link.personId) ||
    link.identityAssistancePending ||
    link.verifiedContacts?.mobile !== who.mobile
  )
    M.fail(409, 'Resolve your verified community identity before setting a password.');
  const owner = (await tx.get(db.doc('_communityPersonAccounts/' + link.personId))).data(),
    person = (await tx.get(db.doc('communityPeople/' + link.personId))).data(),
    identifier = (
      await tx.get(db.doc('_communityLoginIdentifiers/' + M.hash(['mobile', who.mobile])))
    ).data(),
    profile = (await tx.get(db.doc('users/' + who.uid))).data();
  if (
    owner?.uid !== who.uid ||
    !person ||
    person.mergedInto ||
    M.mobile(person.profile?.mobile) !== who.mobile ||
    identifier?.uid !== who.uid ||
    identifier.personId !== link.personId ||
    profile?.role === 'admin'
  )
    M.fail(409, 'Account ownership or verified contact needs secure assistance.');
  return { ref, link, personId: link.personId };
}
function native(who, now) {
  if (
    !M.validId(who?.uid) ||
    !M.mobile(who.mobile) ||
    who.provider !== 'phone' ||
    !Number.isFinite(who.authTime) ||
    now / 1000 - who.authTime < -60 ||
    now / 1000 - who.authTime > 300
  )
    M.fail(401, 'Verify your mobile again with a fresh SMS code before this action.');
}
async function userFor(auth, who, alias) {
  const user = await auth.getUser(who.uid);
  if (
    user.disabled ||
    M.mobile(user.phoneNumber) !== who.mobile ||
    user.emailVerified ||
    (user.email && user.email !== alias)
  )
    M.fail(
      409,
      'Use verified email recovery or contact the Membership Secretary; no existing email account is replaced.'
    );
  return user;
}
async function change(
  db,
  auth,
  who,
  v,
  {
    now = Date.now(),
    network = '',
    enabled = process.env.MWA_COMMUNITY_MOBILE_PASSWORD_ENABLED === 'true'
  } = {}
) {
  if (!enabled) M.fail(503, 'Mobile-only password setup and recovery are not enabled.');
  native(who, now);
  const value = input(v),
    lease = randomUUID(),
    lockRef = db.doc('_communityAccountLimits/mobile-credential-' + M.hash(who.uid)),
    op = db.doc(
      '_communityRequests/' + M.hash(['mobile-credential-operation', who.uid, value.operationId])
    );
  await require('./community-password').rateLimit(db, 'mobile-credential:' + who.uid, network, now);
  const job = await db.runTransaction(async (tx) => {
    const c = await context(db, tx, who),
      previous = (await tx.get(op)).data(),
      lock = (await tx.get(lockRef)).data();
    if (lock && lock.state !== 'complete' && lock.until > now && lock.jobId !== op.id)
      M.fail(
        409,
        'An account change is already in progress. Retry that action or verify your mobile again after it expires.'
      );
    if (previous) {
      if (
        previous.kind !== 'mobile-credential-operation' ||
        previous.uid !== who.uid ||
        previous.personId !== c.personId ||
        previous.mobile !== who.mobile ||
        previous.action !== value.action
      )
        M.fail(409, 'Use a fresh operation for changed account actions.');
      if (previous.expiresAt < now && previous.state !== 'complete')
        M.fail(409, 'Verify your mobile again and restart this expired action.');
      if (previous.state !== 'complete') {
        if (previous.leaseUntil > now)
          M.fail(409, 'Your account change is still processing. Wait and retry the same action.');
        tx.update(op, { lease, leaseUntil: now + 45000 });
        tx.set(lockRef, {
          uid: who.uid,
          personId: c.personId,
          mobile: who.mobile,
          alias: previous.alias,
          jobId: op.id,
          state: 'processing',
          until: now + 15 * 60000
        });
        return { ...previous, lease };
      }
      return previous;
    }
    if (value.action === 'setup' && c.link.passwordSetupRequired !== true)
      M.fail(409, 'This account already has a password. Use the explicit recovery flow.');
    if (
      value.action === 'recover' &&
      (c.link.passwordCredentialMode !== 'mobile-alias' ||
        c.link.verifiedContacts.email ||
        !c.link.credentialAlias)
    )
      M.fail(409, 'Use verified email recovery or secure identity assistance for this account.');
    const retained =
      c.link.passwordCredentialMode === 'mobile-alias'
        ? c.link.credentialAlias
        : lock?.uid === who.uid && lock.personId === c.personId && lock.mobile === who.mobile
          ? lock.alias
          : null;
    const alias =
      value.action === 'setup' ? retained || randomUUID() + '@' + domain : c.link.credentialAlias;
    if (typeof alias !== 'string' || !/^[a-f0-9-]{36}@mwa-login\.invalid$/.test(alias))
      M.fail(409, 'The private managed credential needs assistance.');
    const job = {
      kind: 'mobile-credential-operation',
      uid: who.uid,
      personId: c.personId,
      mobile: who.mobile,
      alias,
      action: value.action,
      state: 'processing',
      lease,
      leaseUntil: now + 45000,
      createdAt: new Date(now).toISOString(),
      expiresAt: now + 15 * 60000
    };
    tx.create(op, job);
    tx.set(lockRef, {
      uid: who.uid,
      personId: c.personId,
      mobile: who.mobile,
      alias,
      jobId: op.id,
      state: 'processing',
      until: now + 15 * 60000
    });
    return job;
  });
  if (job.state === 'complete') return { ok: true, replayed: true, signInRequired: true };
  const user = await userFor(auth, who, job.alias);
  if (user.email) {
    const grant = await db.doc('adminAllowlist/' + M.email(user.email)).get();
    if (grant.exists) M.fail(403, 'Use the existing administrator security workflow.');
  }
  // The alias is an unroutable technical identifier, never a verified email/contact.
  // Raw password goes directly to Firebase Auth; it is absent from every operation/audit write.
  await auth.updateUser(who.uid, {
    ...(value.action === 'setup' ? { email: job.alias, emailVerified: false } : {}),
    password: v.password
  });
  await auth.revokeRefreshTokens(who.uid);
  await userFor(auth, who, job.alias);
  await db.runTransaction(async (tx) => {
    const c = await context(db, tx, who),
      live = (await tx.get(op)).data(),
      lock = (await tx.get(lockRef)).data();
    if (
      !live ||
      live.lease !== lease ||
      lock?.jobId !== op.id ||
      live.uid !== who.uid ||
      live.alias !== job.alias ||
      live.action !== job.action ||
      live.personId !== c.personId ||
      live.expiresAt < now
    )
      M.fail(409, 'The account action changed; contact the Membership Secretary.');
    if (live.state === 'complete') return;
    tx.update(c.ref, { passwordCredentialMode: 'mobile-alias', credentialAlias: job.alias });
    tx.update(op, { state: 'complete', completedAt: new Date(now).toISOString() });
    tx.update(lockRef, { state: 'complete', until: now });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action:
        value.action === 'setup'
          ? 'membership.mobile_credential_configured'
          : 'membership.mobile_credential_recovered',
      userId: who.uid,
      personId: c.personId,
      timestamp: new Date(now).toISOString()
    });
  });
  return { ok: true, signInRequired: true };
}
module.exports = { input, native, change };
