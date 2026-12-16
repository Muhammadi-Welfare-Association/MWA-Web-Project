'use strict';
const { randomBytes } = require('node:crypto'),
  M = require('./community-identity'),
  Own = require('./my-mwa-history'),
  Eligibility = require('./membership-eligibility'),
  Benefits = require('./membership-benefits');
const enabled = () => process.env.MWA_MEMBERSHIP_CARD_ENABLED === 'true',
  lifetime = 5 * 60000;
function binding(c) {
  return M.hash([c.record.personId, c.ownerUid, c.account?.verifiedContacts || {}]);
}
async function current(db, tx, id, now) {
  const c = await Eligibility.context(db, tx, id, { now });
  if (
    c.identityHold ||
    c.record.category !== 'ordinary' ||
    c.record.status !== 'active' ||
    !c.ownerUid ||
    !c.account ||
    c.account.passwordSetupRequired ||
    !(await Benefits.principal(db, tx, c, now))
  )
    M.fail(409, 'A source-verified current financial membership is required for the digital card.');
  return c;
}
async function issue(db, who, v, { now = Date.now(), active = enabled() } = {}) {
  if (!active) M.fail(503, 'Digital membership cards are not enabled.');
  if (v?.accountUid !== who?.uid) M.fail(409, 'Your session changed. Sign in again.');
  const token = randomBytes(32).toString('hex');
  return db.runTransaction(async (tx) => {
    const own = await Own.context(db, tx, who),
      members = await tx.get(
        db.collection('memberships').where('personId', '==', own.personId).limit(2)
      );
    if (members.size !== 1) M.fail(409, 'Your membership identity needs review.');
    const c = await current(db, tx, members.docs[0].id, now);
    if (c.ownerUid !== who.uid) M.fail(403, 'Use your own linked membership account.');
    if (
      typeof c.record.membershipNumber !== 'string' ||
      !c.record.membershipNumber.trim() ||
      c.record.membershipNumber.length > 160 ||
      M.hasControl(c.record.membershipNumber)
    )
      M.fail(409, 'The original membership number needs source review.');
    const ref = db.doc('_communityRequests/' + M.hash(['membership-card', who.uid]));
    // One private current card per UID. Only the nonce hash is retained; no new public identity index.
    tx.set(ref, {
      kind: 'membership-card',
      uid: who.uid,
      personId: own.personId,
      membershipId: c.record.id,
      tokenHash: M.hash(token),
      binding: binding(c),
      issuedAt: now,
      expiresAt: now + lifetime
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.digital_card_issued',
      userId: who.uid,
      personId: own.personId,
      timestamp: new Date(now).toISOString()
    });
    return {
      accountUid: who.uid,
      name: c.name,
      membershipNumber: c.record.membershipNumber,
      token,
      expiresAt: now + lifetime,
      checkedAt: new Date(now).toISOString()
    };
  });
}
async function verify(db, v, { now = Date.now(), active = enabled(), network = '' } = {}) {
  if (!active) M.fail(503, 'Membership card verification is not enabled.');
  const token = typeof v?.token === 'string' ? v.token : '',
    result = { valid: false, checkedAt: new Date(now).toISOString() };
  if (!/^[a-f0-9]{64}$/.test(token)) return result;
  await require('./community-password').rateLimit(db, 'card:' + M.hash(token), network, now);
  try {
    return await db.runTransaction(async (tx) => {
      const matches = await tx.get(
        db
          .collection('_communityRequests')
          .where('kind', '==', 'membership-card')
          .where('tokenHash', '==', M.hash(token))
          .limit(2)
      );
      if (matches.size !== 1) return result;
      const card = matches.docs[0].data();
      if (
        !M.validId(card.uid) ||
        !M.validId(card.personId) ||
        !M.validId(card.membershipId) ||
        !Number.isFinite(card.expiresAt) ||
        card.expiresAt <= now ||
        !Number.isFinite(card.issuedAt) ||
        card.issuedAt > now + 60000 ||
        card.expiresAt - card.issuedAt !== lifetime
      )
        return result;
      const c = await current(db, tx, card.membershipId, now);
      if (
        c.record.personId !== card.personId ||
        c.ownerUid !== card.uid ||
        binding(c) !== card.binding
      )
        return result;
      // A bearer QR reveals status only, not a directory, financial ledger or election authority.
      return { valid: true, checkedAt: result.checkedAt, expiresAt: card.expiresAt };
    });
  } catch (e) {
    if ([403, 409, 422].includes(e.status)) return result;
    throw e;
  }
}
module.exports = { issue, verify, lifetime };
