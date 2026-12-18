'use strict';
const { FieldValue } = require('firebase-admin/firestore');
const M = require('./community-identity'),
  Store = require('./community-store'),
  Change = require('./community-contact-change'),
  Link = require('./community-identity-link');
const OPEN = ['pending', 'recovery-required', 'awaiting-member'];
const valid = (value) =>
  M.validId(value) ? value : M.fail(400, 'Choose a valid identity request or person.');
const version = (s) => (s.exists ? `${s.updateTime.seconds}:${s.updateTime.nanoseconds}` : '');
function evidence(input, review, person, indexes) {
  if (
    input.identityChecked !== true ||
    !['in-person', 'existing-contact'].includes(input.method) ||
    typeof input.notes !== 'string' ||
    input.notes.trim().length < 12 ||
    input.notes.length > 1200
  )
    M.fail(400, 'Record the independent check, method and evidence notes (12–1,200 characters).');
  if (input.method === 'existing-contact') {
    const type = input.contactType,
      value =
        type === 'email'
          ? M.email(input.contact)
          : type === 'mobile'
            ? M.mobile(input.contact)
            : '';
    if (
      !value ||
      value !==
        (type === 'email' ? M.email(person.profile?.email) : M.mobile(person.profile?.mobile)) ||
      value === (review.verifiedContacts?.[type] || '') ||
      value === (type === 'mobile' ? review.requestedMobile : '')
    )
      M.fail(
        400,
        'Use a separate contact already recorded on the selected profile, not the claimed or shared contact.'
      );
    const index = indexes.find((x) => x.id === M.hash([type, value]));
    if (index?.data()?.personIds?.length !== 1 || index.data().personIds[0] !== person.personId)
      M.fail(
        409,
        'That contact is shared or its ownership needs review. Use an independent in-person check.'
      );
  }
  return {
    method: input.method,
    identityChecked: true,
    notes: input.notes.trim(),
    ...(input.method === 'existing-contact'
      ? {
          contactType: input.contactType,
          contactHash: M.hash([
            input.contactType,
            input.contactType === 'email' ? M.email(input.contact) : M.mobile(input.contact)
          ])
        }
      : {})
  };
}
function unconfirmed(input) {
  if (
    typeof input.notes !== 'string' ||
    input.notes.trim().length < 12 ||
    input.notes.length > 1200
  )
    M.fail(400, 'Record why this request is rejected (12–1,200 characters).');
  return { method: 'not-confirmed', identityChecked: false, notes: input.notes.trim() };
}
async function read(db, reader, reviewId, personId) {
  const reviewRef = db.doc('_communityClaimReviews/' + valid(reviewId)),
    review = await reader.get(reviewRef);
  if (!review.exists) M.fail(404, 'Identity request not found.');
  const r = review.data();
  valid(r.uid);
  if (['contact-waiver', 'contact-recovery'].includes(r.type))
    M.fail(409, 'This request needs a second officer, not an identity decision.');
  const hashes = new Set([
    ...(r.contactHashes || []),
    ...M.contactHashes(r.verifiedContacts || {})
  ]);
  let indexes = await Promise.all(
    [...hashes].map((h) => reader.get(db.doc('_communityContactIndex/' + h)))
  );
  const ids = new Set(indexes.flatMap((x) => x.data()?.personIds || []));
  if (r.personId) ids.add(r.personId);
  if (r.type) {
    // The recorded contacts may all be out of date, so the Secretary can also choose by number
    // or from the directory. The Secretary's identity check, not a matching contact, is the evidence.
    if (r.claimedNumber)
      for (const m of (
        await reader.get(
          db.collection('memberships').where('membershipNumber', '==', r.claimedNumber).limit(5)
        )
      ).docs) {
        const found = m.data().personId,
          // The number of a merged duplicate leads to the person who was kept.
          alias =
            M.validId(found) && m.data().status === 'duplicate'
              ? (await reader.get(db.doc('_communityAliases/' + found))).data()
              : null;
        if (found) ids.add(alias?.canonicalPersonId || found);
      }
    if (personId) ids.add(valid(personId));
  }
  if (ids.size > 20)
    M.fail(
      422,
      'This request needs a dedicated duplicate review; no partial candidate list was returned.'
    );
  if (personId) {
    valid(personId);
    if (!ids.has(personId)) M.fail(409, 'Choose an existing candidate from this request.');
  }
  const people = await Promise.all(
    [...ids].sort().map((p) => reader.get(db.doc('communityPeople/' + valid(p))))
  );
  const person = personId ? people.find((x) => x.id === personId) : null;
  const refs = [
    db.doc('_communityAccountLinks/' + r.uid),
    ...(personId
      ? [db.doc('_communityPersonAccounts/' + personId), db.doc('_communityState/identity')]
      : [])
  ];
  const extra = await Promise.all(refs.map((ref) => reader.get(ref)));
  if (person) {
    const more = await Promise.all(
      M.contactHashes(person.data()?.profile || {})
        .filter((h) => !hashes.has(h))
        .map((h) => reader.get(db.doc('_communityContactIndex/' + h)))
    );
    indexes = [...indexes, ...more];
  }
  const login = await Promise.all(
    M.contactHashes(r.verifiedContacts || {}).map((h) =>
      reader.get(db.doc('_communityLoginIdentifiers/' + h))
    )
  );
  const snapshots = [review, ...people, ...indexes, ...extra, ...login];
  return {
    review,
    person,
    people,
    indexes,
    login,
    account: extra[0],
    owner: extra[1],
    state: extra[2],
    token: M.hash(snapshots.map((x) => [x.ref.path, version(x)]))
  };
}
async function preview(db, actor, input) {
  await Store.requireAccess(db, actor, ['membership-community']);
  const data = await read(db, { get: (ref) => ref.get() }, input.reviewId, input.personId);
  await Store.requireAccess(db, actor, ['membership-community']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.claim_previewed',
    userId: actor.uid,
    reviewId: data.review.id,
    count: data.people.length,
    timestamp: new Date().toISOString()
  });
  return {
    reviewId: data.review.id,
    status: data.review.data().status,
    type: data.review.data().type || 'account-claim',
    reviewToken: data.token,
    candidates: data.people.map((x) => ({
      personId: x.id,
      revision: x.data()?.revision || 0,
      profile: Object.fromEntries(
        ['firstName', 'lastName', 'preferredName', 'email', 'mobile', 'suburb'].map((key) => [
          key,
          x.data()?.profile?.[key] || ''
        ])
      ),
      merged: !!x.data()?.mergedInto
    })),
    personId: input.personId || null,
    accountPersonId: data.account.data()?.personId || null,
    linkingEnabled: Link.enabled(),
    recoveryRequired: data.owner?.exists === true || data.account.exists
  };
}
async function resolve(db, actor, input, auth) {
  if (!['link', 'reject', 'recovery-required', 'await-contact-change'].includes(input.action))
    M.fail(400, 'Choose an identity review decision.');
  await Store.requireAccess(db, actor, ['membership-community']);
  const initial = await db.doc('_communityClaimReviews/' + valid(input.reviewId)).get();
  if (!initial.exists) M.fail(404, 'Identity request not found.');
  let user;
  try {
    user = await auth.getUser(initial.data().uid);
  } catch {
    if (input.action === 'link') M.fail(409, 'The account is unavailable. Use account recovery.');
  }
  if (input.action === 'link' && user.disabled)
    M.fail(409, 'The account is disabled. Use account recovery.');
  const result = await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-community'], tx);
    const d = await read(db, tx, input.reviewId, input.personId),
      r = d.review.data(),
      p = d.person?.data();
    if (!OPEN.includes(r.status))
      M.fail(409, 'This request was already reviewed. Reload its decision.');
    if (!input.reviewToken || input.reviewToken !== d.token)
      M.fail(409, 'Identity evidence changed. Preview again.');
    if (!p || p.mergedInto) M.fail(409, 'Choose a current candidate profile.');
    // Someone whose identity could not be confirmed is rejected without claiming that it was.
    const unproven = !!r.type && input.action === 'reject' && input.identityChecked !== true,
      proof = unproven
        ? unconfirmed(input)
        : evidence(input, r, { ...p, personId: d.person.id }, d.indexes),
      contacts = r.verifiedContacts || {};
    if (
      input.action === 'link' &&
      !r.type &&
      ((contacts.email && (!user.emailVerified || M.email(user.email) !== contacts.email)) ||
        (contacts.mobile && M.mobile(user.phoneNumber) !== contacts.mobile))
    )
      M.fail(409, 'The verified account contact changed. Request a fresh review.');
    const timestamp = new Date().toISOString(),
      decision = {
        action: input.action,
        ...proof,
        actorUid: actor.uid,
        createdAt: timestamp,
        personId: d.person.id
      };
    let move = null,
      held = false;
    if (r.type) {
      if (['link', 'await-contact-change'].includes(input.action)) {
        if (!Link.enabled()) M.fail(503, 'Linking a member record is not available yet.');
        await require('./membership-secretary').authority(db, actor, tx);
        if (r.uid === actor.uid) M.fail(403, 'Another officer must review your own request.');
        move = await (input.action === 'link' ? Link.plan : Link.context)(
          db,
          tx,
          r.uid,
          d.person.id
        );
      }
      held = await Change.stillHeld(db, tx, r.uid, d.review.id);
    } else if (input.action === 'await-contact-change')
      M.fail(400, 'This person does not have an account to update yet.');
    if (input.action === 'link' && !r.type) {
      if (d.account.exists || d.owner.exists)
        M.fail(
          409,
          'An existing account or contact requires recovery; it cannot be reassigned or merged here.'
        );
      if (!contacts.email && !contacts.mobile)
        M.fail(409, 'An independently verified account contact is required.');
      if (d.login.some((x) => x.exists))
        M.fail(409, 'A login contact is already assigned. Use account recovery.');
      const verifiedAt = {
        email: contacts.email ? timestamp : null,
        mobile: contacts.mobile ? timestamp : null
      };
      tx.create(db.doc('_communityAccountLinks/' + r.uid), {
        uid: r.uid,
        personId: d.person.id,
        verifiedContacts: contacts,
        contactVerifiedAt: verifiedAt,
        verifiedAt: timestamp,
        createdAt: timestamp,
        status: 'active',
        // A Google account signs in with Google; everyone else still chooses an MWA password.
        ...(user.providerData?.some((p) => p.providerId === 'google.com')
          ? {
              passwordRequired: false,
              passwordSetupRequired: false,
              signInProvider: 'google.com'
            }
          : { passwordRequired: true, passwordSetupRequired: true }),
        identityReviewId: d.review.id
      });
      tx.create(db.doc('_communityPersonAccounts/' + d.person.id), {
        uid: r.uid,
        personId: d.person.id,
        createdAt: timestamp,
        identityReviewId: d.review.id
      });
      for (const hash of M.contactHashes(contacts)) {
        const old = d.indexes.find((x) => x.id === hash)?.data()?.personIds || [];
        tx.set(db.doc('_communityContactIndex/' + hash), {
          personIds: [...new Set([...old, d.person.id])].sort()
        });
        tx.create(db.doc('_communityLoginIdentifiers/' + hash), {
          uid: r.uid,
          personId: d.person.id,
          verifiedAt: timestamp,
          identityReviewId: d.review.id
        });
      }
      // Historical profile, memberships, source records and contact verification remain untouched.
      tx.set(db.doc('_communityState/identity'), {
        generation: (d.state.data()?.generation || 0) + 1
      });
    }
    const status =
      input.action === 'link'
        ? 'linked'
        : input.action === 'reject'
          ? 'rejected'
          : input.action === 'await-contact-change'
            ? 'awaiting-member'
            : 'recovery-required';
    if (r.type && d.account.exists) {
      if (input.action === 'link') Link.apply(db, tx, r.uid, move, d.review.id, Date.now());
      tx.update(d.account.ref, {
        ...(input.action === 'link' ? { personId: d.person.id } : {}),
        // Every closed request releases the account unless a different one still holds it.
        ...(input.action === 'recovery-required' ? {} : { identityAssistancePending: held }),
        awaitingPersonId:
          input.action === 'await-contact-change' ? d.person.id : FieldValue.delete(),
        identityRequest: { type: r.type, status }
      });
    }
    tx.update(d.review.ref, {
      status,
      decision,
      revision: (r.revision || 0) + 1,
      updatedAt: timestamp
    });
    tx.create(d.review.ref.collection('history').doc(), {
      beforeStatus: r.status,
      afterStatus: status,
      ...decision
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.identity_reviewed',
      reviewId: d.review.id,
      personId: d.person.id,
      userId: actor.uid,
      decision: input.action,
      method: proof.method,
      timestamp
    });
    return {
      status,
      personId: input.action === 'link' ? d.person.id : null,
      spareMobile:
        r.type === 'mobile-link' && input.action === 'reject'
          ? { refused: contacts.mobile, verified: d.account.data()?.verifiedContacts?.mobile }
          : null
    };
  });
  // A refused number must not stay on the sign-in account, or a different one cannot be added.
  const spare = result.spareMobile;
  if (
    spare &&
    user &&
    M.mobile(user.phoneNumber) === spare.refused &&
    spare.refused !== spare.verified
  )
    await auth.updateUser(user.uid, { phoneNumber: spare.verified || null });
  return { status: result.status, personId: result.personId };
}
module.exports = { preview, resolve, evidence };
