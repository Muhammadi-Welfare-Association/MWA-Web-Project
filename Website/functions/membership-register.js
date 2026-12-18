'use strict';
// Membership Register (#234). Search and filters cover the whole register, never only the page on
// screen. Fee and contact details are added only for people who already hold that access.
const M = require('./community-identity'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  R = require('./membership-renewal-payments'),
  Two = require('./community-membership-merge'),
  { OWNER_EMAIL } = require('./adminAccess');
const STANDING = ['active', 'approved', 'suspended', 'ceased'],
  CATEGORY = ['ordinary', 'honorary'],
  SORTS = ['name', 'number', 'joined-newest', 'joined-oldest', 'standing'],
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
    year: input?.year ?? '',
    sort: input?.sort || 'name',
    page: input?.page ?? 0
  };
  if (typeof v.q !== 'string' || v.q.length > 160)
    M.fail(400, 'Use a search of up to 160 characters.');
  if (
    !['', 'review-required', ...STANDING].includes(v.standing) ||
    !['', 'review-required', ...CATEGORY].includes(v.category) ||
    !['', 'yes', 'no'].includes(v.account) ||
    !(v.year === '' || (typeof v.year === 'string' && /^(19[5-9]\d|2\d{3})$/.test(v.year))) ||
    !SORTS.includes(v.sort) ||
    !Number.isSafeInteger(v.page) ||
    v.page < 0 ||
    v.page > MAX / PAGE
  )
    M.fail(400, 'Choose a listed filter.');
  return v;
}
/**
 * Every word must appear in the name, the membership number or an old member ID. Officers who
 * may see contact details can also find someone by their exact email or mobile.
 */
function matches(item, v) {
  const email = M.email(v.q),
    mobile = /[a-z@]/i.test(v.q) ? '' : M.mobile(v.q),
    contact = (email && item.email === email) || (mobile && item.mobile === mobile);
  const text = fold(
    [
      item.membershipNumber,
      item.firstName,
      item.lastName,
      item.known,
      ...(item.legacyIds || []),
      ...(item.mergedNumbers || [])
    ].join(' ')
  );
  return (
    (contact ||
      fold(v.q)
        .split(/\s+/)
        .every((word) => text.includes(word))) &&
    (!v.year || (item.joinedOn || '').startsWith(v.year)) &&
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
const RANK = { active: 0, approved: 1, suspended: 2, ceased: 3, 'review-required': 4 },
  byName = (a, b) =>
    a.lastName.localeCompare(b.lastName) ||
    a.firstName.localeCompare(b.firstName) ||
    a.membershipId.localeCompare(b.membershipId),
  ORDER = {
    name: byName,
    number: (a, b) =>
      !a.membershipNumber - !b.membershipNumber ||
      a.membershipNumber.localeCompare(b.membershipNumber, 'en', { numeric: true }) ||
      byName(a, b),
    // Members with no joining date go last either way.
    'joined-newest': (a, b) =>
      !a.joinedOn - !b.joinedOn ||
      (b.joinedOn || '').localeCompare(a.joinedOn || '') ||
      byName(a, b),
    'joined-oldest': (a, b) =>
      !a.joinedOn - !b.joinedOn ||
      (a.joinedOn || '').localeCompare(b.joinedOn || '') ||
      byName(a, b),
    standing: (a, b) => RANK[a.status] - RANK[b.status] || byName(a, b)
  };
async function search(db, actor, input) {
  const first = await Store.requireAccess(db, actor, ['membership-admin']),
    contactSearch = first.modules.includes('membership-community');
  const v = clean(input),
    members = await db
      .collection('memberships')
      .limit(MAX + 1)
      .get();
  if (members.size > MAX)
    M.fail(422, 'There are too many members to search at once. No partial list was shown.');
  // A duplicate is never listed. Its number and old IDs find the membership that was kept.
  const byId = new Map(members.docs.map((d) => [d.id, d.data()])),
    listed = members.docs.filter((d) => d.data().status !== Two.DUPLICATE),
    merged = new Map();
  for (const [id, m] of byId)
    if (m.status === Two.DUPLICATE) {
      const kept = Two.leadsTo(byId, id);
      merged.set(kept, [
        ...(merged.get(kept) || []),
        ...[m.membershipNumber, ...legacy(m)].filter(Boolean)
      ]);
    }
  const ids = [...new Set(listed.map((d) => d.data().personId).filter(M.validId))],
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
    all = listed.map((d) => {
      const m = d.data(),
        p = profiles.get(m.personId) || {};
      return {
        membershipId: d.id,
        membershipNumber: m.membershipNumber || '',
        firstName: p.firstName || '',
        lastName: p.lastName || '',
        known: p.preferredName || '',
        legacyIds: legacy(m),
        mergedNumbers: merged.get(d.id) || [],
        joinedOn: Dates.day(m.joinedAt) || null,
        category: category(m),
        status: standing(m),
        hasAccount: accounts.has(m.personId),
        email: contactSearch ? M.email(p.email) : '',
        mobile: contactSearch ? M.mobile(p.mobile) : ''
      };
    }),
    found = all.filter((item) => matches(item, v)).sort(ORDER[v.sort]),
    start = v.page * PAGE;
  // Authority is checked again in case it was withdrawn while the register was being read.
  const last = await Store.requireAccess(db, actor, ['membership-admin']);
  if (contactSearch && !last.modules.includes('membership-community'))
    M.fail(403, 'Your access changed. Search again.');
  await audit(db, actor, 'membership.register_viewed', { count: found.length });
  return {
    items: found
      .slice(start, start + PAGE)
      .map(({ known: _k, email: _e, mobile: _m, ...item }) => item),
    matched: found.length,
    contactSearch,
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
/** Memberships merged into this one, with their own years and receipts. Money needs Finance. */
async function duplicates(db, id, finance) {
  return Promise.all(
    (await Two.duplicatesOf(db, id)).map(async (m) => {
      const [periods, receipts] = finance
        ? await Promise.all(
            ['membershipPeriods', '_membershipReceipts'].map((name) =>
              db.collection(name).where('membershipId', '==', m.id).limit(200).get()
            )
          )
        : [];
      return {
        membershipNumber: m.membershipNumber || '',
        joinedOn: Dates.day(m.joinedAt) || null,
        standing: standing({ status: m.standingBeforeMerge }),
        mergedOn: Dates.day(m.duplicateMarkedAt) || null,
        years: finance
          ? periods.docs
              .map((d) => d.data())
              .filter((p) => p.verifiedPaidCents > 0)
              .sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''))
              .map((p) => ({
                period: p.feeSnapshot?.period?.label || p.startDate || '',
                paidCents: p.verifiedPaidCents + (p.verifiedLateFeePaidCents || 0),
                countedCents: p.movedPayment?.cents || 0
              }))
          : null,
        receipts: finance
          ? receipts.docs
              .filter((d) => d.data().number && !d.data().voidedAt)
              .map((d) => ({
                receiptId: d.id,
                number: d.data().number,
                paidOn: d.data().paidOn || null,
                amountCents: d.data().amountCents
              }))
          : null
      };
    })
  );
}
async function detail(db, actor, input, { now = Date.now() } = {}) {
  const before = await Store.requireAccess(db, actor, ['membership-admin']),
    asked = input?.membershipId;
  if (!M.validId(asked)) M.fail(400, 'Choose a member.');
  const id = await Two.resolve(db, asked),
    member = (await db.doc('memberships/' + id).get()).data();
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
    extra = await require('./membership-profile').sections(db, id, member, first),
    others = await duplicates(db, id, first.finance),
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
        : null,
    ...extra,
    receipts: allowed.finance ? extra.receipts : null,
    duplicates: others.map((d) => (allowed.finance ? d : { ...d, years: null, receipts: null })),
    canWriteNotes: M.email(actor.token?.email) !== OWNER_EMAIL
  };
}
module.exports = { clean, matches, search, detail };
