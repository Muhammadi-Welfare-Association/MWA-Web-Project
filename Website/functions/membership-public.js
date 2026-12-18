'use strict';
// Public Membership page information (#270). Anyone can read it without signing in, so it
// returns only promoted benefit titles and descriptions and the Ordinary joining fees: never
// discount rules, links, approval references, eligibility settings or member data.
const Benefits = require('./membership-benefits'),
  Fee = require('./membership-fees-model');
const TTL = 300000;
const flag = () => process.env.MWA_MEMBERSHIP_BENEFITS_ENABLED === 'true';
let cache = null;
function promoted(items, today) {
  return (Array.isArray(items) ? items : [])
    .filter(
      (b) =>
        b &&
        b.enabled === true &&
        b.promotion === true &&
        typeof b.title === 'string' &&
        typeof b.description === 'string' &&
        typeof b.effectiveFrom === 'string' &&
        b.effectiveFrom <= today &&
        (!b.effectiveUntil || b.effectiveUntil >= today)
    )
    .sort((a, b) => a.displayOrder - b.displayOrder || String(a.id).localeCompare(String(b.id)))
    .map((b) => ({ title: b.title, description: b.description }));
}
function fees(schedules, now) {
  const q = Fee.quote('ordinary', Fee.currentYear(now), 'new-member', schedules);
  if (
    !Number.isSafeInteger(q.annualFeeCents) ||
    q.annualFeeCents < 0 ||
    !Number.isSafeInteger(q.joiningFeeCents) ||
    q.joiningFeeCents < 0
  )
    throw Error('Fee settings need review.');
  return {
    annualFeeCents: q.annualFeeCents,
    joiningFeeCents: q.joiningFeeCents,
    yearStart: q.period.startDate,
    yearEnd: q.period.endDate
  };
}
async function readBenefits(db, now) {
  // A plain reader stands in for a transaction: this is a read with no writes.
  const config = await Benefits.sealed(db, { get: (ref) => ref.get() });
  return promoted(config.items, Fee.sydneyDate(now));
}
async function readFees(db, now) {
  const snap = await db
    .collection('membershipFeeSchedules')
    .orderBy('effectiveFromYear')
    .limit(201)
    .get();
  if (snap.size > 200) throw Error('Fee settings need review.');
  const schedules = [];
  for (const head of snap.docs) {
    const data = head.data();
    if (typeof data.versionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(data.versionId))
      throw Error('Fee settings need review.');
    const version = await db.doc('_membershipFeeVersions/' + data.versionId).get();
    if (!version.exists || version.data().effectiveFromYear !== data.effectiveFromYear)
      throw Error('Fee settings need review.');
    schedules.push({ ...version.data(), versionId: version.id });
  }
  return fees(schedules, now);
}
// Any failure leaves that part out: the page still shows how to join.
async function info(db, { now = Date.now(), enabled = flag() } = {}) {
  const [benefits, fee] = await Promise.all([
    enabled ? readBenefits(db, now).catch(() => []) : [],
    readFees(db, now).catch(() => null)
  ]);
  // Public forms show the membership consent box only while it is switched on (#282).
  return { benefits, fees: fee, consentPrompt: require('./membership-consent').flag() };
}
async function serve(db, req, res, { now = Date.now(), enabled = flag() } = {}) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
  if (
    !cache ||
    now - cache.at >= TTL ||
    now < cache.at ||
    cache.enabled !== enabled ||
    cache.consent !== require('./membership-consent').flag()
  )
    cache = {
      at: now,
      enabled,
      consent: require('./membership-consent').flag(),
      value: await info(db, { now, enabled })
    };
  res.set('Cache-Control', 'public, max-age=300');
  return res.json(cache.value);
}
const reset = () => {
  cache = null;
};
module.exports = { promoted, fees, info, serve, reset, TTL };
