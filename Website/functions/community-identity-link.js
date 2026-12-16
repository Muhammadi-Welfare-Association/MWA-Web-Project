'use strict';
// Attach an existing, unowned member record to the My MWA account of the same, identified person.
const { FieldValue } = require('firebase-admin/firestore');
const M = require('./community-identity'),
  Change = require('./community-contact-change');
const enabled = () => process.env.MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED === 'true';
const iso = (now) => new Date(now).toISOString();
const claimRef = (db, uid) => db.doc('_communityClaimReviews/' + uid + '-membership-claim');
/** "I am already a member": a request only. It reveals nothing about any existing record. */
async function claim(db, who, input, { now = Date.now(), on = enabled() } = {}) {
  if (!on) M.fail(503, 'Membership claims are not available yet.');
  if (!require('./my-mwa-model').accountAuthenticated(who))
    M.fail(403, 'Confirm your sign-in first.');
  const details = {
    claimedNumber: M.text(input?.membershipNumber, 'membership number', 80),
    previousContact: M.text(input?.previousContact, 'previous email or mobile', 254),
    note: M.text(input?.note, 'note', 500)
  };
  return db.runTransaction(async (tx) => {
    const c = await require('./community-email-contact').context(db, tx, who),
      ref = claimRef(db, who.uid),
      [old, members] = await Promise.all([
        tx.get(ref),
        tx.get(db.collection('memberships').where('personId', '==', c.link.personId).limit(1))
      ]);
    if (!members.empty) M.fail(409, 'Your account already has a membership.');
    if (['pending', 'recovery-required', 'awaiting-member'].includes(old.data()?.status))
      return { status: old.data().status, replayed: true };
    tx.set(ref, {
      uid: who.uid,
      personId: c.link.personId,
      type: 'membership-claim',
      status: 'pending',
      submittedProfile: {
        firstName: c.person.profile?.firstName || '',
        lastName: c.person.profile?.lastName || ''
      },
      verifiedContacts: c.link.verifiedContacts || {},
      ...details,
      revision: old.data()?.revision || 0,
      createdAt: iso(now)
    });
    tx.update(c.ref, { identityRequest: { type: 'membership-claim', status: 'pending' } });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.claim_requested',
      userId: who.uid,
      personId: c.link.personId,
      timestamp: iso(now)
    });
    return { status: 'pending' };
  });
}
const one = (db, tx, name, field, value) =>
  tx.get(db.collection(name).where(field, '==', value).limit(1));
/** The account and the record it would move to. Reads only; refuses anything already owned. */
async function context(db, tx, uid, targetId) {
  const ref = db.doc('_communityAccountLinks/' + uid),
    link = (await tx.get(ref)).data();
  if (link?.status !== 'active' || !M.validId(link.personId))
    M.fail(409, 'This person needs an active My MWA account first.');
  if (link.personId === targetId)
    M.fail(409, 'Choose the existing member record, not the profile created with this account.');
  const doc = (path) => tx.get(db.doc(path)),
    [source, target, owner, targetOwner, user, targetLink, targetLogin, members] =
      await Promise.all([
        doc('communityPeople/' + link.personId),
        doc('communityPeople/' + targetId),
        doc('_communityPersonAccounts/' + link.personId),
        doc('_communityPersonAccounts/' + targetId),
        doc('users/' + uid),
        one(db, tx, '_communityAccountLinks', 'personId', targetId),
        one(db, tx, '_communityLoginIdentifiers', 'personId', targetId),
        one(db, tx, 'memberships', 'personId', targetId)
      ]);
  if (
    !source.exists ||
    source.data().mergedInto ||
    !target.exists ||
    target.data().mergedInto ||
    owner.data()?.uid !== uid ||
    user.data()?.role === 'admin'
  )
    M.fail(409, 'One of these profiles needs assisted review.');
  if (targetOwner.exists || !targetLink.empty || !targetLogin.empty)
    M.fail(
      409,
      'This member record already belongs to another account. Accounts are never merged.'
    );
  if (members.empty) M.fail(409, 'The chosen record does not have a membership.');
  return { ref, link, source, target };
}
/**
 * The one member record that a new contact may share with this person while they sign up: nobody
 * has claimed it and it has their name. Anything else goes to the Secretary. Reads only.
 */
async function recognised(db, tx, ids, profile) {
  const others = [...new Set(ids)].filter(M.validId),
    name = M.keys(profile || {}).name;
  if (!enabled() || !name || !others.length || others.length > 20) return null;
  const rows = await Promise.all(
      others.map(async (id) => ({
        id,
        person: (await tx.get(db.doc('communityPeople/' + id))).data(),
        owner: await tx.get(db.doc('_communityPersonAccounts/' + id))
      }))
    ),
    named = rows.filter((r) => M.keys(r.person?.profile || {}).name === name);
  if (rows.some((r) => !r.person || r.person.mergedInto || r.owner.exists) || named.length !== 1)
    return null;
  return (await one(db, tx, 'memberships', 'personId', named[0].id)).empty ? null : named[0].id;
}
/**
 * The existing membership this account may reclaim at once: verified email, verified mobile and
 * name all match one unclaimed record, and neither contact is shared. Null in every other case.
 */
async function reclaimable(db, tx, uid, link) {
  const v = link?.verifiedContacts || {};
  if (
    !enabled() ||
    link?.status !== 'active' ||
    link.identityAssistancePending ||
    link.passwordSetupRequired ||
    !v.email ||
    !v.mobile
  )
    return null;
  const doc = (path) => tx.get(db.doc(path)),
    [own, review, ...indexes] = await Promise.all([
      doc('communityPeople/' + link.personId),
      tx.get(claimRef(db, uid)),
      ...['email', 'mobile'].map((f) => tx.get(Change.contactRef(db, Change.key(f, v[f]))))
    ]),
    others = indexes.map((s) => (s.data()?.personIds || []).filter((id) => id !== link.personId));
  // Once the Secretary has looked at a claim, the Secretary decides.
  if (![undefined, 'pending'].includes(review.data()?.status)) return null;
  if (others.some((ids) => ids.length !== 1) || others[0][0] !== others[1][0]) return null;
  const targetId = await recognised(db, tx, others[0], own.data()?.profile);
  if (!targetId) return null;
  const [person, members] = await Promise.all([
      doc('communityPeople/' + targetId),
      tx.get(db.collection('memberships').where('personId', '==', targetId).limit(2))
    ]),
    recorded = M.keys(person.data().profile || {});
  if (recorded.email !== v.email || recorded.mobile !== v.mobile || members.size !== 1) return null;
  return { targetId, profile: person.data().profile, member: members.docs[0].data(), review };
}
/** Enough to recognise your own membership, and no more, until it is reclaimed. */
function summary(found) {
  const R = require('./membership-receipts');
  return {
    name: R.maskedPerson(found.profile.firstName, found.profile.lastName),
    number: R.numberEnding(found.member.membershipNumber)
  };
}
async function reclaim(db, who, input, { now = Date.now() } = {}) {
  if (!enabled()) M.fail(503, 'Membership claims are not available yet.');
  if (!require('./my-mwa-model').accountAuthenticated(who))
    M.fail(403, 'Confirm your sign-in first.');
  if (input?.confirmed !== true) M.fail(400, 'Confirm that this is your own membership.');
  return db.runTransaction(async (tx) => {
    const c = await require('./community-email-contact').context(db, tx, who),
      v = c.link.verifiedContacts || {},
      found = await reclaimable(db, tx, who.uid, c.link);
    if (
      !found ||
      !((who.email && who.email === v.email) || (who.mobile && who.mobile === v.mobile))
    )
      M.fail(
        409,
        'This could not be completed online. Please ask the Membership Secretary to connect your membership.'
      );
    const p = await plan(db, tx, who.uid, found.targetId),
      ref = found.review.ref,
      old = found.review.data(),
      timestamp = iso(now),
      decision = {
        action: 'link',
        method: 'verified-contacts-and-name',
        identityChecked: true,
        notes: 'Verified email, verified mobile and name matched one record.',
        actorUid: who.uid,
        createdAt: timestamp,
        personId: found.targetId
      };
    apply(db, tx, who.uid, p, ref.id, now);
    tx.update(c.ref, {
      personId: found.targetId,
      awaitingPersonId: FieldValue.delete(),
      identityRequest: { type: 'membership-claim', status: 'linked' }
    });
    tx.set(ref, {
      ...(old || {
        uid: who.uid,
        type: 'membership-claim',
        submittedProfile: {
          firstName: c.person.profile?.firstName || '',
          lastName: c.person.profile?.lastName || ''
        },
        createdAt: timestamp
      }),
      personId: found.targetId,
      verifiedContacts: v,
      status: 'linked',
      decision,
      revision: (old?.revision || 0) + 1,
      updatedAt: timestamp
    });
    tx.create(ref.collection('history').doc(), {
      beforeStatus: old?.status || null,
      afterStatus: 'linked',
      ...decision
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.membership_reclaimed',
      userId: who.uid,
      personId: found.targetId,
      timestamp
    });
    return { status: 'linked' };
  });
}
/** Reads everything needed to move the account; refuses if its own profile has other records. */
async function plan(db, tx, uid, targetId) {
  const c = await context(db, tx, uid, targetId),
    sourceId = c.link.personId,
    used = await Promise.all([
      tx.get(db.doc('_communityMembershipIndex/' + sourceId)),
      tx.get(db.doc('_membershipApplicantIndex/' + sourceId)),
      one(db, tx, 'memberships', 'personId', sourceId),
      one(db, tx, 'membershipPeriods', 'personId', sourceId),
      one(db, tx, 'membershipApplications', 'applicantPersonId', sourceId),
      one(db, tx, '_communitySourceLinks', 'personId', sourceId),
      one(db, tx, '_communityAliases', 'canonicalPersonId', sourceId)
    ]);
  if (used.some((s) => (s.docs ? !s.empty : s.exists)))
    M.fail(
      409,
      'This account already has its own application, membership or linked booking record. It needs assisted review; nothing was changed.'
    );
  const verified = c.link.verifiedContacts || {},
    from = c.source.data().profile || {},
    to = c.target.data().profile || {},
    values = new Map();
  for (const field of ['email', 'mobile'])
    for (const value of [from[field], to[field], verified[field]]) {
      const clean = M[field](value);
      if (clean) values.set(Change.key(field, clean), { field, value: clean });
    }
  const contacts = await Promise.all(
    [...values].map(async ([k, v]) => {
      const [index, login] = await Promise.all([
          tx.get(Change.contactRef(db, k)),
          tx.get(Change.loginRef(db, k))
        ]),
        people = index.data()?.personIds || [],
        mine = verified[v.field] === v.value;
      // A family record may still list this contact, but not one that has its own account.
      const others = mine ? people.filter((id) => ![sourceId, targetId].includes(id)) : [],
        owners = await Promise.all(
          others.map((id) => tx.get(db.doc('_communityPersonAccounts/' + id)))
        );
      if (others.length > 20 || owners.some((o) => o.exists))
        M.fail(409, 'A verified contact belongs to another account and needs assisted review.');
      return { ...v, k, people, mine, login: login.data() };
    })
  );
  return { ...c, sourceId, targetId, verified, contacts };
}
function apply(db, tx, uid, p, reviewId, now) {
  const timestamp = iso(now),
    before = p.target.data(),
    changes = {};
  for (const field of ['email', 'mobile']) {
    if (!p.verified[field]) continue;
    changes['profile.' + field] = p.verified[field];
    changes['contactVerification.' + field] = true;
    changes['contactVerifiedAt.' + field] = p.link.contactVerifiedAt?.[field] || timestamp;
    const recorded = before.profile?.[field] || '';
    if (M[field](recorded) !== p.verified[field])
      tx.create(db.collection('_communityContactHistory').doc(), {
        personId: p.targetId,
        field,
        previous: recorded,
        replacement: p.verified[field],
        actorUid: uid,
        source: 'secretary-confirmed-claim',
        reviewId,
        updatedAt: timestamp
      });
  }
  for (const c of p.contacts) {
    // A recorded contact stays on the member record only where the account has no verified one.
    const recorded = !p.verified[c.field] && M[c.field](before.profile?.[c.field]) === c.value,
      others = c.people.filter((id) => ![p.sourceId, p.targetId].includes(id)),
      people = c.mine || recorded ? [...others, p.targetId].sort() : others;
    if (people.length) tx.set(Change.contactRef(db, c.k), { personIds: people });
    else tx.delete(Change.contactRef(db, c.k));
    if (c.mine && c.login?.uid === uid)
      tx.update(Change.loginRef(db, c.k), { personId: p.targetId });
  }
  // The member record keeps its number, join date and standing; only its contacts are updated.
  tx.update(p.target.ref, {
    ...changes,
    revision: (before.revision || 0) + 1,
    updatedAt: timestamp
  });
  tx.update(p.source.ref, {
    mergedInto: p.targetId,
    retiredByReview: reviewId,
    revision: (p.source.data().revision || 0) + 1,
    updatedAt: timestamp
  });
  tx.delete(db.doc('_communityPersonAccounts/' + p.sourceId));
  tx.create(db.doc('_communityPersonAccounts/' + p.targetId), {
    uid,
    personId: p.targetId,
    createdAt: timestamp,
    identityReviewId: reviewId
  });
  tx.set(
    db.doc('_communityState/identity'),
    { generation: FieldValue.increment(1) },
    { merge: true }
  );
  const recorded = M.email(before.profile?.email);
  if (recorded && p.verified.email && recorded !== p.verified.email)
    Change.warn(db, tx, recorded, 'email', uid, now);
}
module.exports = {
  enabled,
  claim,
  context,
  plan,
  apply,
  recognised,
  reclaimable,
  reclaim,
  summary
};
