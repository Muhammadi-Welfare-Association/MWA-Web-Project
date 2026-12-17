'use strict';
// Membership Register (#234). Search and filters cover the whole register, never only the page on
// screen. Fee and contact details are added only for people who already hold that access.
const M = require('./community-identity'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  R = require('./membership-renewal-payments');
const STANDING = ['active', 'approved', 'suspended', 'ceased'],
  CATEGORY = ['ordinary', 'honorary'],
  MAX = 5000,
  PAGE = 50,
  UNPAID = ['awaiting-payment', 'part-paid', 'late-fee-pending'];
const standing = (m) => (STANDING.includes(m.status) ? m.status : 'review-required'),
  category = (m) => (CATEGORY.includes(m.category) ? m.category : 'review-required'),
  fold = (v) =>
    String(v || '')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase();
function clean(input) {
  const v = {
    q: input?.q ?? '',
    standing: input?.standing ?? '',
    category: input?.category ?? '',
    account: input?.account ?? '',
    page: input?.page ?? 0
  };
  if (typeof v.q !== 'string' || v.q.length > 160)
    M.fail(400, 'Use a search of up to 160 characters.');
  if (
    !['', 'review-required', ...STANDING].includes(v.standing) ||
    !['', 'review-required', ...CATEGORY].includes(v.category) ||
    !['', 'yes', 'no'].includes(v.account) ||
    !Number.isSafeInteger(v.page) ||
    v.page < 0 ||
    v.page > MAX / PAGE
  )
    M.fail(400, 'Choose a listed filter.');
  return v;
}
/** Every word must appear in the name, the membership number or an old member ID. */
function matches(item, v) {
  const text = fold(
    [
      item.membershipNumber,
      item.firstName,
      item.lastName,
      item.known,
      ...(item.legacyIds || [])
    ].join(' ')
  );
  return (
    fold(v.q)
      .split(/\s+/)
      .every((word) => text.includes(word)) &&
    (!v.standing || item.status === v.standing) &&
    (!v.category || item.category === v.category) &&
    (!v.account || item.hasAccount === (v.account === 'yes'))
  );
}
const legacy = (m) =>
  Array.isArray(m.legacyIds) ? m.legacyIds.filter((v) => typeof v === 'string').slice(0, 20) : [];
async function docs(db, paths) {
  const found = [];
  for (let i = 0; i < paths.length; i += 300)
    found.push(...(await db.getAll(...paths.slice(i, i + 300).map((p) => db.doc(p)))));
  return found;
}
async function audit(db, actor, action, details) {
  await db.collection('auditLog').add({
    module: 'membership',
    action,
    userId: actor.uid,
    ...details,
    timestamp: new Date().toISOString()
  });
}
async function search(db, actor, input) {
  await Store.requireAccess(db, actor, ['membership-admin']);
  const v = clean(input),
    members = await db
      .collection('memberships')
      .limit(MAX + 1)
      .get();
  if (members.size > MAX)
    M.fail(422, 'There are too many members to search at once. No partial list was shown.');
  const ids = [...new Set(members.docs.map((d) => d.data().personId).filter(M.validId))],
    [people, owners] = await Promise.all([
      docs(
        db,
        ids.map((id) => 'communityPeople/' + id)
      ),
      docs(
        db,
        ids.map((id) => '_communityPersonAccounts/' + id)
      )
    ]),
    profiles = new Map(people.map((d) => [d.id, d.data()?.profile || {}])),
    accounts = new Set(owners.filter((d) => d.exists).map((d) => d.id)),
    all = members.docs.map((d) => {
      const m = d.data(),
        p = profiles.get(m.personId) || {};
      return {
        membershipId: d.id,
        membershipNumber: m.membershipNumber || '',
        firstName: p.firstName || '',
        lastName: p.lastName || '',
        known: p.preferredName || '',
        legacyIds: legacy(m),
        category: category(m),
        status: standing(m),
        hasAccount: accounts.has(m.personId)
      };
    }),
    found = all
      .filter((item) => matches(item, v))
      .sort(
        (a, b) =>
          a.lastName.localeCompare(b.lastName) ||
          a.firstName.localeCompare(b.firstName) ||
          a.membershipId.localeCompare(b.membershipId)
      ),
    start = v.page * PAGE;
  // Authority is checked again in case it was withdrawn while the register was being read.
  await Store.requireAccess(db, actor, ['membership-admin']);
  await audit(db, actor, 'membership.register_viewed', { count: found.length });
  return {
    items: found.slice(start, start + PAGE).map(({ known: _known, ...item }) => item),
    matched: found.length,
    total: all.length,
    next: found.length > start + PAGE ? v.page + 1 : null
  };
}
/** One bill. The amount due comes from the payment service, or is left out if it cannot say. */
async function fee(db, doc, now) {
  const p = doc.data(),
    unpaid = UNPAID.includes(p.paymentStatus);
  let dueCents = null;
  if (unpaid && p.feeSnapshot?.purpose === 'renewal')
    try {
      dueCents = (await db.runTransaction((tx) => R.read(db, tx, doc.id, { now }))).snapshot
        .totalCents;
    } catch (error) {
      if (![403, 404, 409, 422, 503].includes(error.status)) throw error;
    }
  return {
    period: p.feeSnapshot?.period?.label || [p.startDate, p.endDate].filter(Boolean).join(' to '),
    endDate: p.endDate || '',
    state: p.financialReviewRequired
      ? 'review-required'
      : ['verified', 'verified-no-charge'].includes(p.paymentStatus)
        ? 'paid'
        : unpaid
          ? 'unpaid'
          : 'review-required',
    paidCents: Number.isSafeInteger(p.verifiedPaidCents) ? p.verifiedPaidCents : null,
    dueCents
  };
}
async function detail(db, actor, input, { now = Date.now() } = {}) {
  const before = await Store.requireAccess(db, actor, ['membership-admin']),
    id = input?.membershipId;
  if (!M.validId(id)) M.fail(400, 'Choose a member.');
  const member = (await db.doc('memberships/' + id).get()).data();
  if (!member) M.fail(404, 'This membership was not found. Reload the register.');
  const hasPerson = M.validId(member.personId),
    can = (current) => ({
      finance: current.modules.includes('membership-finance'),
      contact: current.modules.includes('membership-community')
    }),
    first = can(before),
    [person, owner, decision, bills] = await Promise.all([
      hasPerson ? db.doc('communityPeople/' + member.personId).get() : null,
      hasPerson ? db.doc('_communityPersonAccounts/' + member.personId).get() : null,
      member.status === 'ceased' && M.validId(member.admissionDecisionId)
        ? db.doc('_membershipDecisions/' + member.admissionDecisionId).get()
        : null,
      first.finance
        ? db.collection('membershipPeriods').where('membershipId', '==', id).get()
        : null
    ]),
    fees = bills ? await Promise.all(bills.docs.map((d) => fee(db, d, now))) : [],
    profile = person?.data()?.profile || {},
    ended = decision?.data(),
    // Access is read again last, so anything withdrawn meanwhile is not returned.
    allowed = can(await Store.requireAccess(db, actor, ['membership-admin']));
  await audit(db, actor, 'membership.register_member_viewed', { membershipId: id });
  return {
    membershipId: id,
    membershipNumber: member.membershipNumber || '',
    legacyIds: legacy(member),
    name: [profile.firstName, profile.lastName].filter(Boolean).join(' '),
    category: category(member),
    status: standing(member),
    joinedOn: Dates.day(member.joinedAt) || null,
    endedOn:
      ended?.membershipId === id && Dates.validDate(ended.effectiveDate)
        ? ended.effectiveDate
        : null,
    hasAccount: !!owner?.exists,
    contact: allowed.contact ? { email: profile.email || '', mobile: profile.mobile || '' } : null,
    fees:
      first.finance && allowed.finance
        ? fees.sort((a, b) => b.endDate.localeCompare(a.endDate))
        : null
  };
}
module.exports = { clean, matches, search, detail };
