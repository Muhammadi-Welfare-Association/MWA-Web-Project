'use strict';
// Reads both records of a duplicate that involves an account or membership, and every reason to
// refuse the merge (B8, #289). Nothing is written here.
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Change = require('./community-contact-change'),
  Dates = require('./membership-eligibility-model'),
  SourcePermissions = require('./community-source-permissions'),
  Two = require('./community-membership-merge'),
  { OWNER_EMAIL } = require('./adminAccess');
const DAY = 24 * 60 * 60000,
  SIGN_IN_DAYS = 30,
  MAX_LINKS = 200;
const CLOSED_APPLICATIONS = ['approved', 'rejected', 'withdrawn'],
  OPEN_RETURNS = ['awaiting_dues_assessment', 'awaiting_payment', 'awaiting_office_approval'],
  OPEN_REVIEWS = ['pending', 'recovery-required', 'awaiting-member'],
  SETTLED_CHECKOUTS = ['closed-unpaid', 'expired-unpaid', 'activated', 'settled'];
const hash = E.hash;
const iso = (now) => new Date(now).toISOString();
const personId = (v) => (M.validId(v) ? v : M.fail(400, 'Choose two valid community people.'));
const sameSet = (a, b) => hash([...a].sort()) === hash([...b].sort());

/** Everything attached to one person. */
async function side(db, tx, id) {
  const doc = (name) => tx.get(db.doc(name + '/' + id)),
    by = (name, field, limit) => tx.get(db.collection(name).where(field, '==', id).limit(limit));
  const [
    person,
    owner,
    alias,
    recruitment,
    members,
    periods,
    receipts,
    applications,
    returns,
    links,
    logins,
    sources,
    aliases,
    tombstones,
    reviews
  ] = await Promise.all([
    doc('communityPeople'),
    doc('_communityPersonAccounts'),
    doc('_communityAliases'),
    doc('membershipRecruitment'),
    by('memberships', 'personId', 3),
    by('membershipPeriods', 'personId', 60),
    by('_membershipReceipts', 'personId', 201),
    by('membershipApplications', 'applicantPersonId', 60),
    by('membershipReinstatements', 'applicantPersonId', 60),
    by('_communityAccountLinks', 'personId', 2),
    by('_communityLoginIdentifiers', 'personId', 5),
    by('_communitySourceLinks', 'personId', MAX_LINKS + 1),
    by('_communityAliases', 'canonicalPersonId', 21),
    by('communityPeople', 'mergedInto', 21),
    by('_communityClaimReviews', 'personId', 60)
  ]);
  return {
    id,
    person,
    owner,
    alias,
    recruitment,
    members,
    periods,
    receipts,
    applications,
    returns,
    links,
    logins,
    sources,
    aliases,
    tombstones,
    reviews
  };
}
/**
 * Payments, bills, standing and applications: a change to any of these stops an undo. `changed`
 * holds writes the merge itself is about to make to this person's membership and bills.
 */
function standing(s, changed = []) {
  const rows = (name, docs) => {
    const found = new Map(docs.map((d) => [d.id, d.data()]));
    for (const x of changed) {
      const [collection, id] = x.path.split('/');
      if (collection === name && x.after?.personId === s.id) found.set(id, x.after);
    }
    return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
  };
  return hash({
    members: rows('memberships', s.members.docs).map(([id, d]) => ({
      id,
      status: d.status || '',
      period: d.currentPeriodId || ''
    })),
    periods: rows('membershipPeriods', s.periods.docs).map(([id, d]) => ({
      id,
      status: d.status || '',
      payment: d.paymentStatus || '',
      expected: d.expectedCents ?? null,
      paid: d.verifiedPaidCents ?? null,
      lateFeePaid: d.verifiedLateFeePaidCents ?? null
    })),
    receipts: s.receipts.docs.map((d) => d.id),
    applications: s.applications.docs.map((d) => d.id),
    returns: s.returns.docs.map((d) => d.id)
  });
}
async function refuseOpen(db, tx, s, name) {
  if (
    s.periods.size >= 60 ||
    s.receipts.size > 200 ||
    s.applications.size >= 60 ||
    s.returns.size >= 60 ||
    s.reviews.size >= 60 ||
    s.aliases.size > 20 ||
    s.tombstones.size > 20
  )
    M.fail(422, `${name}'s record is too large to check safely. Ask for technical help.`);
  if (
    s.applications.docs.some(
      (d) =>
        !CLOSED_APPLICATIONS.includes(d.data().state) ||
        (d.data().state === 'approved' && !M.validId(d.data().membershipId))
    ) ||
    s.members.docs.some((d) => d.data().status === 'approved_pending_payment') ||
    s.returns.docs.some((d) => OPEN_RETURNS.includes(d.data().state))
  )
    M.fail(409, `${name} has an open application. It must be decided or withdrawn first.`);
  const payments = [
    ...s.applications.docs.map((d) => d.id),
    ...s.periods.docs.map((d) => 'rn_' + d.id),
    ...s.returns.docs.map((d) => 'ri_' + d.id)
  ];
  const [checkouts, exceptions] = await Promise.all([
    Promise.all(payments.map((id) => tx.get(db.doc('_membershipStripeCheckouts/' + id)))),
    Promise.all(
      payments.map((id) =>
        tx.get(
          db.collection('_membershipPaymentExceptions').where('applicationId', '==', id).limit(51)
        )
      )
    )
  ]);
  if (
    checkouts.some(
      (c) =>
        c.exists &&
        (c.data().financialReviewRequired || !SETTLED_CHECKOUTS.includes(c.data().status))
    ) ||
    exceptions.some((q) => q.size > 50 || q.docs.some((d) => d.data().status !== 'resolved'))
  )
    M.fail(409, `${name} has a payment on hold or in progress. It must be settled first.`);
}
/** The person's My MWA account, or null. Anything inconsistent is refused. */
async function account(db, tx, s, name) {
  const uid = s.owner.data()?.uid,
    review = () => M.fail(409, `${name}'s account needs assisted identity review first.`);
  if (!s.owner.exists) {
    if (s.links.size || s.logins.size) review();
    return null;
  }
  if (!M.validId(uid)) review();
  const [link, user, reviews] = await Promise.all([
      tx.get(db.doc('_communityAccountLinks/' + uid)),
      tx.get(db.doc('users/' + uid)),
      tx.get(db.collection('_communityClaimReviews').where('uid', '==', uid).limit(100))
    ]),
    v = link.data(),
    verified = {
      email: M.email(v?.verifiedContacts?.email) || '',
      mobile: M.mobile(v?.verifiedContacts?.mobile) || ''
    },
    expected = M.contactHashes(verified);
  if (user.data()?.role === 'admin')
    M.fail(409, 'One of these records belongs to an Admin Team member, so it cannot be merged.');
  if (
    v?.status !== 'active' ||
    v.uid !== uid ||
    v.personId !== s.id ||
    s.links.size !== 1 ||
    !expected.length ||
    !sameSet(
      s.logins.docs.map((d) => d.id),
      expected
    ) ||
    s.logins.docs.some((d) => d.data().uid !== uid)
  )
    review();
  return { uid, link, verified, reviews };
}
function refuseReviews(list, now, name) {
  if (
    list.some((d) => {
      const r = d.data();
      return OPEN_REVIEWS.includes(r.status) || (r.status === 'approved' && r.expiresAt > now);
    })
  )
    M.fail(409, `${name} has an open identity request. Close it in Identity review first.`);
}
const fullName = (s) =>
  [s.person.data()?.profile?.firstName, s.person.data()?.profile?.lastName]
    .filter(Boolean)
    .join(' ') || 'This person';
const signedIn = (user) =>
  Math.max(
    ...[user?.metadata?.lastSignInTime, user?.metadata?.lastRefreshTime].map(
      (t) => Date.parse(t) || 0
    )
  );
/** What officers see about one record. */
function record(s, acc, users, choice) {
  const p = s.person.data().profile,
    m = s.members.docs[0]?.data(),
    last = acc ? signedIn(users[acc.uid]) : 0;
  return {
    personId: s.id,
    name: fullName(s),
    email: p.email || '',
    mobile: p.mobile || '',
    suburb: p.suburb || '',
    activity: s.sources.size,
    ...(choice ? { stays: choice.i === choice.survivor } : {}),
    account: acc
      ? {
          ...acc.verified,
          google: acc.link.data().signInProvider === 'google.com',
          lastSignIn: last ? iso(last) : null,
          ...(choice ? { kept: choice.i === choice.keep } : {})
        }
      : null,
    membership: m
      ? {
          number: m.membershipNumber || '',
          standing: m.status || '',
          joinedOn: Dates.day(m.joinedAt) || null,
          ...(choice?.two ? { kept: choice.i === choice.survivor } : {})
        }
      : null
  };
}
/** Every email and mobile of both records and accounts, refusing any shared with a third person. */
async function contactRows(db, tx, pair, accounts) {
  const contacts = new Map();
  for (const field of ['email', 'mobile'])
    for (const value of [
      ...pair.map((s) => s.person.data().profile[field]),
      ...accounts.map((x) => x?.verified[field])
    ]) {
      const clean = M[field](value);
      if (clean) contacts.set(Change.key(field, clean), field);
    }
  const ids = pair.map((s) => s.id),
    rows = await Promise.all(
      [...contacts].map(async ([k, field]) => {
        const [index, login] = await Promise.all([
          tx.get(Change.contactRef(db, k)),
          tx.get(Change.loginRef(db, k))
        ]);
        return { field, index, login };
      })
    );
  for (const r of rows) {
    if ((r.index.data()?.personIds || []).some((id) => !ids.includes(id)))
      M.fail(
        409,
        `The ${r.field} on one of these records is also on another person's record. Correct that first.`
      );
    if (r.login.exists && !accounts.some((x) => x?.uid === r.login.data().uid))
      M.fail(409, 'A sign-in contact belongs to another account and needs assisted review.');
  }
  return rows;
}
async function sourceAccess(db, tx, actor, pair) {
  try {
    await SourcePermissions.requireAccess(
      db,
      tx,
      actor,
      pair.flatMap((s) => s.sources.docs).map((d) => ({ data: d.data() }))
    );
  } catch (e) {
    if (e.status !== 403) throw e;
    M.fail(
      403,
      'These records have activity from an area you cannot open, such as Niaz, Forms or Donations. Ask for that access first.'
    );
  }
}
/**
 * Both records, which one stays and every reason to refuse. `users` are the Firebase accounts by
 * uid. `askedAt` is when the request was sent, so a wait for approval does not use up the 30 days.
 */
async function context(db, tx, actor, input, users, now, askedAt = now) {
  const a = personId(input.personA),
    b = personId(input.personB);
  if (a === b) M.fail(400, 'Choose two different people.');
  const pair = await Promise.all([side(db, tx, a), side(db, tx, b)]);
  for (const s of pair) {
    const p = s.person.data();
    if (!p || p.personId !== s.id || p.mergedInto || s.alias.exists)
      M.fail(409, 'Choose two current records. One of these is missing or already merged.');
    M.cleanProfile(p.profile);
  }
  const accounts = await Promise.all(pair.map((s) => account(db, tx, s, fullName(s))));
  for (const email of new Set(
    pair
      .flatMap((s, i) => [
        M.email(s.person.data().profile.email),
        accounts[i]?.verified.email,
        M.email(users[accounts[i]?.uid]?.email)
      ])
      .filter(Boolean)
  ))
    if (email === OWNER_EMAIL || (await tx.get(db.doc('adminAllowlist/' + email))).exists)
      M.fail(409, 'One of these records belongs to an Admin Team member, so it cannot be merged.');
  const member = pair.map((s) => s.members.size);
  if (member.some((n) => n > 1))
    M.fail(409, 'One record has more than one membership and needs assisted review.');
  if (!member.some(Boolean) && !accounts.some(Boolean))
    M.fail(409, 'Neither record has an account or a membership. Use the simple merge instead.');
  for (const [i, s] of pair.entries()) {
    await refuseOpen(db, tx, s, fullName(s));
    refuseReviews([...s.reviews.docs, ...(accounts[i]?.reviews.docs || [])], now, fullName(s));
  }
  if (pair[0].sources.size + pair[1].sources.size > MAX_LINKS)
    M.fail(422, `These records have more than ${MAX_LINKS} activities, so they cannot be merged.`);
  await sourceAccess(db, tx, actor, pair);
  const two = member[0] && member[1] ? await Two.plan(db, tx, pair, now) : null;
  // Which account stays is the person's choice; which record stays follows from the membership.
  const both = accounts.every(Boolean);
  let keep = accounts.findIndex(Boolean);
  if (both) {
    keep = pair.findIndex((s) => s.id === input.keepPersonId);
    if (keep < 0)
      return { choose: true, records: pair.map((s, i) => record(s, accounts[i], users)) };
  }
  const kept = keep < 0 ? null : accounts[keep],
    closed = both ? accounts[1 - keep] : null,
    survivor = two ? two.keep : member[0] ? 0 : member[1] ? 1 : keep,
    S = pair[survivor],
    O = pair[1 - survivor];
  if (kept) {
    const user = users[kept.uid],
      link = kept.link.data(),
      v = kept.verified,
      name = fullName(pair[keep]);
    if (
      !user ||
      user.disabled ||
      !(
        (v.email && user.emailVerified && M.email(user.email) === v.email) ||
        (v.mobile && M.mobile(user.phoneNumber) === v.mobile)
      )
    )
      M.fail(409, `${name}'s account is unavailable. Use account recovery first.`);
    if (link.identityAssistancePending || link.passwordSetupRequired)
      M.fail(409, `${name} must finish setting up the account that will be kept first.`);
    if (both && signedIn(user) < askedAt - SIGN_IN_DAYS * DAY)
      M.fail(
        409,
        `The person must sign in to the account they are keeping first. It has not been used in the last ${SIGN_IN_DAYS} days.`
      );
  }
  if (closed && (!users[closed.uid] || users[closed.uid].disabled))
    M.fail(409, 'The account to close is unavailable. Use account recovery first.');
  const rows = await contactRows(db, tx, pair, accounts);
  return {
    view: {
      both,
      survivorId: S.id,
      otherId: O.id,
      keepPersonId: keep < 0 ? null : pair[keep].id,
      records: pair.map((s, i) => record(s, accounts[i], users, { survivor, keep, i, two })),
      activityMoving: O.sources.size,
      memberships: two?.view || null
    },
    S,
    O,
    kept,
    closed,
    moving: !!kept && pair[keep].id === O.id,
    rows,
    two,
    // Ordinary new activity does not change this, so it never sends a request back.
    evidence: hash({
      survivorId: S.id,
      memberships: two?.view || null,
      records: pair.map((s, i) => ({
        profile: M.cleanProfile(s.person.data().profile),
        uid: accounts[i]?.uid || null,
        verified: accounts[i]?.verified || null,
        standing: standing(s)
      }))
    })
  };
}
/** Firebase accounts are read outside the transaction; the transaction checks who owns them. */
async function users(db, auth, ids) {
  const found = {};
  for (const id of ids) {
    const uid = (await db.doc('_communityPersonAccounts/' + personId(id)).get()).data()?.uid;
    if (!M.validId(uid)) continue;
    try {
      found[uid] = await auth.getUser(uid);
    } catch (e) {
      if (e.code !== 'auth/user-not-found') throw e;
    }
  }
  return found;
}
module.exports = {
  context,
  side,
  standing,
  refuseOpen,
  fullName,
  users,
  personId,
  sameSet,
  iso,
  hash,
  DAY
};
