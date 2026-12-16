'use strict';
// Membership fees paid without a My MWA sign-in: by private link or by finding the member on the
// Donate form. The payer never signs in, never sees the member's record and never sets the amount.
const { randomBytes } = require('node:crypto'),
  M = require('./community-identity'),
  R = require('./membership-renewal-payments');
const HOUR = 3600000,
  DAY = 24 * HOUR,
  QUOTE = HOUR / 2,
  TOKENS = '_membershipFeeTokens/',
  // One answer for every case that cannot be paid here, so the form never reveals who is a
  // member, who has paid or who is suspended.
  NEUTRAL =
    'We could not find a membership fee to pay online with these details. Please contact the Membership Secretary.',
  LINK_CLOSED =
    'This payment link is no longer active. Please contact the Membership Secretary if you need help.';
const flag = () =>
  process.env.MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED === 'true' && R.flag() === true;
const on = () => flag() || M.fail(503, 'Online membership fee payment is not available yet.');
const tokenRef = (db, token) => {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    M.fail(400, 'Find the member again before paying.');
  return db.doc(TOKENS + M.hash(['fee-token', token]));
};
const newToken = () => randomBytes(32).toString('base64url');
async function limit(db, rules, now) {
  const list = rules.map(([type, value, max, period]) => ({
    ref: db.doc('_membershipFeeLimits/' + M.hash([type, value])),
    max,
    period
  }));
  await db.runTransaction(async (tx) => {
    const rows = await Promise.all(list.map((l) => tx.get(l.ref))),
      next = rows.map((row, i) => {
        const w = row.data();
        return w && now - w.start < list[i].period ? w : { start: now, count: 0 };
      });
    if (next.some((w, i) => w.count >= list[i].max))
      M.fail(429, 'Too many attempts. Please try again later or contact the Membership Secretary.');
    list.forEach((l, i) =>
      tx.set(l.ref, {
        start: next[i].start,
        count: next[i].count + 1,
        expiresAt: next[i].start + l.period
      })
    );
  });
}
/** "Ali H." — enough to recognise the person, not enough to learn who they are. */
function maskedName(profile) {
  const first = (profile?.preferredName || profile?.firstName || '').trim(),
    initial = [...(profile?.lastName || '').trim()][0] || '';
  return [first, initial && initial.toUpperCase() + '.'].filter(Boolean).join(' ') || 'Member';
}
const refused = (error) => [403, 404, 409, 422].includes(error?.status);
/** The bill as it can be paid right now, or null for every reason it cannot be. */
async function payable(db, key, now, statementId = null) {
  let c;
  try {
    c = await db.runTransaction((tx) =>
      require('./membership-payment-store').context(db, tx, key, { now })
    );
  } catch (error) {
    if (refused(error) || error.code === 'daily-fees-disabled') return null;
    throw error;
  }
  if (!(c.snapshot.totalCents > 0)) return null;
  // A link for a return pays only the amount that was confirmed when it was sent.
  if (statementId && c.snapshot.statementId !== statementId) return null;
  const person = (await db.doc('communityPeople/' + c.member.personId).get()).data();
  return {
    key,
    membershipId: c.memberRef.id,
    view: {
      member: maskedName(person?.profile),
      period: c.snapshot.period.label,
      totalCents: c.snapshot.totalCents,
      currency: 'AUD'
    }
  };
}
async function match(db, type, value, surname) {
  const index = (await db.doc('_communityContactIndex/' + M.hash([type, value])).get()).data(),
    ids = (index?.personIds || []).filter(M.validId);
  if (!ids.length || ids.length > 20) return null;
  const people = await Promise.all(ids.map((id) => db.doc('communityPeople/' + id).get())),
    found = people.filter((doc) => {
      const p = doc.data();
      // The index can keep an old contact; only a contact still on the record counts.
      return (
        p &&
        !p.mergedInto &&
        M.keys(p.profile || {})[type] === value &&
        M.normalName(p.profile?.lastName) === surname
      );
    });
  return found.length === 1 ? found[0].id : null;
}
async function lookup(db, input, { now = Date.now(), network } = {}) {
  on();
  const raw = M.text(input?.contact, 'mobile or email', 254),
    surname = M.normalName(M.text(input?.surname, 'surname')),
    type = raw.includes('@') ? 'email' : 'mobile',
    value = M[type](raw);
  if (!value || !surname)
    M.fail(400, 'Enter the member’s full mobile number or email address, and their surname.');
  await limit(
    db,
    [
      ['search-network', network || 'unknown', 20, HOUR],
      ['search-contact', value, 10, HOUR],
      ['search-all', 'all', 2000, DAY]
    ],
    now
  );
  const personId = await match(db, type, value, surname),
    index = personId ? (await db.doc('_communityMembershipIndex/' + personId).get()).data() : null,
    record = M.validId(index?.membershipId)
      ? (await db.doc('memberships/' + index.membershipId).get()).data()
      : null,
    bill =
      record?.personId === personId && record?.category === 'ordinary'
        ? await R.selectBill(db, index.membershipId, record, now)
        : null,
    result = bill ? await payable(db, R.key(bill.periodId), now) : null;
  if (!result) return { found: false, message: NEUTRAL };
  const token = newToken();
  await tokenRef(db, token).create({
    kind: 'search',
    key: result.key,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + QUOTE
  });
  return { found: true, token, ...result.view };
}
/** For a reminder: the plain token is returned once and only its hash is kept. */
async function createLink(db, periodId, { now = Date.now(), source = 'reminder' } = {}) {
  on();
  return (await issueLink(db, R.key(periodId), { now, source })).token;
}
/** For a return after membership ended: only for the amount in this confirmed statement. */
async function createReturnLink(db, requestId, statementId, { now = Date.now() } = {}) {
  on();
  return issueLink(db, 'ri_' + requestId, { now, source: 'return', statementId });
}
async function issueLink(db, key, { now, source, statementId = null }) {
  const bill = await payable(db, key, now, statementId);
  if (!bill) M.fail(409, 'This bill cannot be paid online.');
  const token = newToken();
  await tokenRef(db, token).create({
    kind: 'link',
    key,
    ...(statementId ? { statementId } : {}),
    membershipId: bill.membershipId,
    source,
    createdAt: new Date(now).toISOString(),
    // The bill itself decides when the link stops working; this only bounds storage.
    expiresAt: now + 400 * DAY
  });
  return { token, view: bill.view };
}
async function resolve(db, token, now) {
  const saved = (await tokenRef(db, token).get()).data();
  if (!['search', 'link'].includes(saved?.kind) || saved.expiresAt <= now)
    return {
      message: saved?.kind === 'search' ? 'Find the member again before paying.' : LINK_CLOSED
    };
  const bill = await payable(db, saved.key, now, saved.statementId);
  return bill || { message: saved.kind === 'link' ? LINK_CLOSED : NEUTRAL };
}
async function open(db, input, { now = Date.now(), network } = {}) {
  on();
  await limit(
    db,
    [
      ['link-network', network || 'unknown', 60, HOUR],
      ['link-all', 'all', 5000, DAY]
    ],
    now
  );
  const bill = await resolve(db, input?.token, now);
  return bill.view ? { found: true, ...bill.view } : { found: false, message: bill.message };
}
async function checkout(db, input, stripe, options = {}) {
  on();
  const { now = Date.now(), network, site } = options,
    name = M.text(input?.name, 'name', 100),
    email = M.email(input?.email);
  if (name.length < 2 || !email) M.fail(400, 'Enter your name and a valid email address.');
  tokenRef(db, input?.token);
  await limit(
    db,
    [
      ['pay-network', network || 'unknown', 20, HOUR],
      ['pay-all', 'all', 1000, DAY]
    ],
    now
  );
  const bill = await resolve(db, input.token, now);
  if (!bill.view) M.fail(409, bill.message);
  // The payer agreed to a displayed amount. If it moved (a daily late fee), show it again first.
  if (input.totalCents !== bill.view.totalCents) return { status: 'amount-changed', ...bill.view };
  const statusToken = newToken(),
    result = await require('./membership-stripe').checkout(db, null, stripe, {
      ...options,
      now,
      guest: {
        applicationId: bill.key,
        payer: { name, email },
        statusToken,
        successUrl: `${site}/?membershipFee=${statusToken}#donate`,
        cancelUrl: `${site}/?membershipFee=cancelled#donate`
      }
    });
  if (result.status !== 'checkout-ready') {
    if (result.status === 'processing')
      M.fail(409, 'A payment for this fee is already being processed. Please do not pay again.');
    M.fail(409, NEUTRAL);
  }
  await tokenRef(db, result.statusToken || statusToken).set({
    kind: 'result',
    applicationId: bill.key,
    attemptId: result.attemptId,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + 2 * DAY
  });
  return { status: 'checkout-ready', url: result.url };
}
/** What the payer may learn after returning from Stripe: the outcome and nothing else. */
async function status(db, input, stripe, options = {}) {
  on();
  const { now = Date.now(), network } = options,
    ref = tokenRef(db, input?.token);
  await limit(
    db,
    [
      ['status-network', network || 'unknown', 120, HOUR],
      ['status-token', ref.id, 60, HOUR]
    ],
    now
  );
  const saved = (await ref.get()).data();
  if (saved?.kind !== 'result' || saved.expiresAt <= now)
    M.fail(404, 'This payment result is no longer available. Please contact MWA.');
  const key = '_membershipStripeCheckouts/' + saved.applicationId,
    before = (await db.doc(key).get()).data();
  if (before?.attemptId !== saved.attemptId) return { status: 'expired' };
  if (!['settled', 'payment-review-required'].includes(before.status))
    await require('./membership-stripe').retrieveAndFulfill(
      db,
      stripe,
      saved.applicationId,
      options
    );
  const after = (await db.doc(key).get()).data();
  if (after?.attemptId !== saved.attemptId) return { status: 'expired' };
  if (after.financialReviewRequired || after.status === 'payment-review-required')
    return { status: 'review' };
  if (after.status === 'settled')
    return { status: 'paid', receipt: require('./membership-receipts').enabled() };
  return { status: after.status === 'expired-unpaid' ? 'expired' : 'processing' };
}
/** Remove spent search, link and result tokens and old rate-limit windows. */
async function cleanup(db, now = Date.now()) {
  let removed = 0;
  for (const name of ['_membershipFeeTokens', '_membershipFeeLimits']) {
    const rows = await db.collection(name).where('expiresAt', '<=', now).limit(200).get();
    if (rows.empty) continue;
    const batch = db.batch();
    rows.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    removed += rows.size;
  }
  return { removed };
}
async function handle(
  req,
  res,
  {
    db,
    stripe,
    origins,
    paymentOptions = {},
    getAppCheck = () => require('firebase-admin/app-check').getAppCheck()
  }
) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method !== 'POST') M.fail(405, 'Use POST.');
    const origin = req.get('Origin');
    if (!origins.has(origin) || !req.is('application/json'))
      M.fail(403, 'Use the MWA website to pay a membership fee.');
    const input = req.body;
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Buffer.byteLength(JSON.stringify(input)) > 4000
    )
      M.fail(400, 'Check the details and try again.');
    try {
      await getAppCheck().verifyToken(req.get('X-Firebase-AppCheck') || '');
    } catch {
      M.fail(401, 'Website verification failed. Refresh the page and try again.');
    }
    const options = {
        ...paymentOptions,
        site: origin,
        network: require('./clientIp').extractClientIp(req, { fallback: '' })
      },
      action = req.path.replace(/^\/api\/membership-fee\//, '').replace(/\/$/, '');
    if (action === 'find') return res.json(await lookup(db, input, options));
    if (action === 'open') return res.json(await open(db, input, options));
    if (!['checkout', 'status'].includes(action)) M.fail(404, 'Payment action not found.');
    if (!stripe) M.fail(503, 'Online membership fee payment is not available yet.');
    return res.json(await (action === 'checkout' ? checkout : status)(db, input, stripe, options));
  } catch (error) {
    // Provider and database messages can name the bill or account; never pass them on.
    const known = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600;
    return res.status(known ? error.status : 503).json({
      error: known ? error.message : 'Payment is temporarily unavailable. Try again soon.'
    });
  }
}
module.exports = {
  NEUTRAL,
  LINK_CLOSED,
  flag,
  maskedName,
  lookup,
  createLink,
  createReturnLink,
  open,
  checkout,
  status,
  cleanup,
  handle,
  tokenId: (token) => M.hash(['fee-token', token])
};
