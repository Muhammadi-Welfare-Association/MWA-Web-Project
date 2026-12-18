'use strict';
// Every write of an approved account merge, as before and after, and the checks that decide
// whether it can be put back exactly (B8, #289).
const M = require('./community-identity'),
  C = require('./community-account-merge-context'),
  Two = require('./community-membership-merge');
const { hash, iso } = C;
const FIELDS = ['email', 'mobile'];

function writes(c, { mergeId, at }) {
  const list = [],
    put = (snap, after, kind) =>
      list.push({ path: snap.ref.path, before: snap.data() || null, after, kind });
  const { S, O, kept, closed, moving } = c,
    s = S.person.data(),
    o = O.person.data();
  put(
    O.person,
    { ...o, mergedInto: S.id, mergeId, revision: (o.revision || 0) + 1, updatedAt: at },
    'source'
  );
  const target = {
    ...s,
    profile: { ...s.profile },
    contactVerification: { ...s.contactVerification },
    contactVerifiedAt: { ...s.contactVerifiedAt },
    revision: (s.revision || 0) + 1,
    updatedAt: at
  };
  if (moving)
    for (const field of FIELDS) {
      const value = kept.verified[field];
      if (value) target.profile[field] = value;
      // A contact of the closed account may stay recorded, but it is no longer a verified one.
      target.contactVerification[field] = !!value;
      target.contactVerifiedAt[field] = value
        ? kept.link.data().contactVerifiedAt?.[field] || at
        : null;
    }
  put(S.person, target, 'target');
  for (const r of c.rows) {
    put(r.index, { ...r.index.data(), personIds: [S.id] }, 'contact');
    if (!r.login.exists) continue;
    if (r.login.data().uid === closed?.uid) put(r.login, null, 'closed-login');
    else if (moving) put(r.login, { ...r.login.data(), personId: S.id }, 'kept-login');
  }
  if (closed)
    put(
      closed.link,
      {
        uid: closed.uid,
        status: 'closed',
        closedAt: at,
        mergeId,
        closedPersonId: closed.link.data().personId
      },
      'closed-link'
    );
  if (O.owner.exists) put(O.owner, null, 'owner');
  if (moving) {
    const link = { ...kept.link.data(), personId: S.id };
    delete link.awaitingPersonId;
    put(kept.link, link, 'kept-link');
    put(S.owner, { uid: kept.uid, personId: S.id, createdAt: at, mergeId }, 'owner');
  }
  put(O.alias, { canonicalPersonId: S.id, mergeId, createdAt: at }, 'alias');
  // Records merged into the other one earlier now lead straight to the one that stays.
  for (const d of O.aliases.docs) put(d, { ...d.data(), canonicalPersonId: S.id }, 'alias');
  for (const d of O.tombstones.docs) put(d, { ...d.data(), mergedInto: S.id }, 'tombstone');
  for (const d of O.sources.docs) put(d, { ...d.data(), personId: S.id }, 'activity');
  if (c.two) list.push(...Two.writes(c.two, { mergeId, at }));
  return list;
}
function apply(db, tx, list) {
  for (const x of list)
    if (x.after) tx.set(db.doc(x.path), x.after);
    else tx.delete(db.doc(x.path));
}
const contactsOf = (link) => ({
  email: M.email(link?.verifiedContacts?.email) || '',
  mobile: M.mobile(link?.verifiedContacts?.mobile) || ''
});
/** The closed account's email, mobile and Google sign-in must still be free to give back. */
async function free(auth, h) {
  const was = h.closedSignIn,
    owner = async (fn) => {
      try {
        return (await fn()).uid;
      } catch (e) {
        if (e.code === 'auth/user-not-found') return null;
        throw e;
      }
    };
  const taken = await Promise.all([
    was.email && owner(() => auth.getUserByEmail(was.email)),
    was.google?.email && owner(() => auth.getUserByEmail(was.google.email)),
    was.google && owner(() => auth.getUserByProviderUid('google.com', was.google.uid)),
    was.phoneNumber && owner(() => auth.getUserByPhoneNumber(was.phoneNumber))
  ]);
  if (taken.some((uid) => uid && uid !== h.closedUid))
    M.fail(409, "The closed account's email or mobile is now used by another account.");
}
function backToTarget(x, current, now) {
  const p = current?.profile || {};
  for (const field of FIELDS)
    if (
      (p[field] || '') !== (x.after.profile[field] || '') ||
      !!current.contactVerification?.[field] !== !!x.after.contactVerification?.[field]
    )
      M.fail(409, "The kept record's email or mobile has changed since.");
  // Other profile details changed since then are kept.
  const after = {
    ...current,
    profile: { ...p },
    revision: (current.revision || 0) + 1,
    updatedAt: iso(now)
  };
  for (const field of FIELDS)
    if (x.before.profile[field] === undefined) delete after.profile[field];
    else after.profile[field] = x.before.profile[field];
  for (const key of ['contactVerification', 'contactVerifiedAt'])
    if (x.before[key]) after[key] = x.before[key];
    else delete after[key];
  return after;
}
/** Reads only. Returns what an undo writes, or fails with the reason it cannot be done. */
async function check(db, auth, tx, r, now) {
  if (r.status !== 'approved' || !M.validId(r.mergeId)) M.fail(409, 'This merge is not active.');
  if (r.undoUntil <= now) M.fail(409, 'A merge can be undone for 30 days only.');
  if (!['none', 'done'].includes(r.accountStep))
    M.fail(409, 'Finish closing the account before undoing this merge.');
  if (r.fees?.returned)
    M.fail(409, 'The Treasurer has recorded that the extra payment was returned.');
  const h = (await tx.get(db.doc('_communityMergeHistory/' + r.mergeId))).data();
  if (h?.kind !== 'account') M.fail(409, 'The history of this merge needs technical help.');
  const [rows, S] = await Promise.all([
      Promise.all(h.writes.map((x) => tx.get(db.doc(x.path)))),
      C.side(db, tx, h.targetId)
    ]),
    again = () => M.fail(409, 'One of these records has been merged again since.'),
    merged = new Set(
      h.writes
        .filter((x) => ['alias', 'tombstone', 'source'].includes(x.kind))
        .map((x) => x.path.split('/').at(-1))
    ),
    list = [];
  if (
    S.person.data()?.mergedInto ||
    S.alias.exists ||
    // Merges that were already there before this one stay as they are.
    [...S.aliases.docs, ...S.tombstones.docs].some(
      (d) => !merged.has(d.id) && !h.earlierMerges.includes(d.id)
    )
  )
    again();
  if (C.standing(S) !== h.standing)
    M.fail(409, 'There has been a payment, bill, application or change of standing since.');
  if (h.memberships) {
    const O = await C.side(db, tx, h.sourceId);
    for (const s of [S, O]) await C.refuseOpen(db, tx, s, C.fullName(s));
  }
  for (const [i, x] of h.writes.entries()) {
    const current = rows[i].data() || null,
      same = hash(current) === hash(x.after);
    let after = x.before;
    if (Two.KINDS.includes(x.kind)) {
      after = Two.restore(x, same, now);
      if (after === undefined) continue;
    } else if (x.kind === 'target') after = backToTarget(x, current, now);
    else if (x.kind === 'kept-link') {
      if (
        current?.status !== 'active' ||
        current.personId !== h.targetId ||
        current.identityAssistancePending
      )
        M.fail(409, 'The kept account has changed since.');
      after = { ...current, personId: x.before.personId };
    } else if (x.kind === 'activity') {
      // An activity that was reviewed again since still goes back to its own record.
      if (current?.personId !== h.targetId) continue;
      if (!same) after = { ...current, personId: h.sourceId };
    } else if (!same) {
      if (['contact', 'closed-login', 'kept-login'].includes(x.kind))
        M.fail(409, "One of these records' emails or mobiles has been used again since.");
      if (['alias', 'tombstone', 'source'].includes(x.kind)) again();
      M.fail(409, 'These records have changed since in a way that cannot be undone.');
    } else if (x.kind === 'source')
      after = { ...x.before, revision: x.after.revision + 1, updatedAt: iso(now) };
    list.push({ path: x.path, after });
  }
  if (h.keptUid) {
    const link = (await tx.get(db.doc('_communityAccountLinks/' + h.keptUid))).data();
    if (hash(contactsOf(link)) !== hash(h.keptVerified))
      M.fail(409, "The kept account's email or mobile has changed since.");
  }
  if (h.closedUid) await free(auth, h);
  const known = new Set([...h.before.sourceLinks, ...h.before.targetLinks].map((l) => l.path));
  return {
    h,
    list,
    since: S.sources.docs.filter((d) => !known.has(d.ref.path)).map((d) => d.data())
  };
}
module.exports = { writes, apply, check };
