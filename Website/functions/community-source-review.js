'use strict';
const M = require('./community-identity'),
  Store = require('./community-store'),
  Alias = require('./community-source-alias');
const kinds = {
  'niaz-sponsor': { collection: 'niazSponsors', module: 'niaz', role: 'sponsor', grants: ['niaz'] },
  'niaz-eoi': { collection: 'niazEOIs', module: 'niaz', role: 'applicant', grants: ['niaz'] },
  'sandbox-donation': {
    collection: '_stripeSandboxDonations',
    module: 'donations',
    role: 'payer',
    grants: ['donations', 'membership-finance']
  },
  'event-contact': {
    collection: 'events',
    module: 'events-bookings',
    role: 'contact',
    grants: ['events-bookings']
  },
  // Recorded automatically or through the review queue (B6); never through manual source review.
  'education-enquiry': {
    collection: 'enquiries',
    module: 'enquiries',
    role: 'education-enquirer',
    grants: ['enquiries'],
    manual: false
  },
  enquiry: {
    collection: 'enquiries',
    module: 'enquiries',
    role: 'enquirer',
    grants: ['enquiries'],
    manual: false
  },
  'registration-response': {
    collection: 'registrationForms',
    module: 'form-insights',
    role: 'registrant',
    grants: ['form-insights-people'],
    manual: false
  },
  reciter: {
    collection: 'reciterProfiles',
    module: 'speakers-reciters',
    role: 'reciter',
    grants: ['speakers-reciters'],
    manual: false
  },
  volunteer: {
    collection: 'volunteerProfiles',
    module: 'volunteers',
    role: 'volunteer',
    grants: ['volunteers'],
    manual: false
  }
};
const version = (s) => (s.exists ? `${s.updateTime.seconds}:${s.updateTime.nanoseconds}` : ''),
  key = (v) => M.hash([v.kind, v.sourceId, kinds[v.kind].role]);
function input(v) {
  if (
    typeof v?.kind !== 'string' ||
    !Object.hasOwn(kinds, v.kind) ||
    kinds[v.kind].manual === false ||
    !M.validId(v.sourceId) ||
    !M.validId(v.personId)
  )
    M.fail(400, 'Choose a supported source record and canonical person.');
  return kinds[v.kind];
}
function evidence(v) {
  if (
    v?.confirmed !== true ||
    v.identityVerified !== true ||
    !M.validId(v.operationId) ||
    !['link', 'revoke'].includes(v.action) ||
    typeof v.notes !== 'string' ||
    !v.notes.trim() ||
    v.notes.length > 1000 ||
    M.hasControl(v.notes, true) ||
    typeof v.sourceReference !== 'string' ||
    !v.sourceReference.trim() ||
    v.sourceReference.length > 500 ||
    M.hasControl(v.sourceReference)
  )
    M.fail(
      400,
      'Record independent identity evidence/reference and explicitly confirm the reviewed link or revocation.'
    );
  return { notes: v.notes.trim(), sourceReference: v.sourceReference.trim(), action: v.action };
}
function contact(kind, value) {
  const name = kind === 'event-contact' ? value.contactName : value.name,
    email =
      kind === 'event-contact'
        ? value.contactEmail
        : kind === 'sandbox-donation'
          ? value.originalEmail
          : value.email,
    phone =
      kind === 'event-contact'
        ? value.contactPhone
        : kind === 'sandbox-donation'
          ? value.mobile
          : value.phone;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 160 ||
    M.hasControl(name) ||
    (email && !M.email(email)) ||
    (phone && !M.mobile(phone))
  )
    M.fail(409, 'The original source contact needs review in its own module.');
  return { name: name.trim(), email: M.email(email), mobile: M.mobile(phone) };
}
function sourceContact(kind, source, sponsor) {
  if (!source || (kind === 'niaz-eoi' && !sponsor))
    M.fail(404, 'The original source or parent is unavailable.');
  if (
    kind === 'niaz-eoi' &&
    (sponsor.nameReviewRequired ||
      (source.applicantName && M.normalName(source.applicantName) !== M.normalName(sponsor.name)))
  )
    M.fail(409, 'Review the original Niaz applicant/sponsor name discrepancy first.');
  return contact(
    kind === 'niaz-eoi' ? 'niaz-sponsor' : kind,
    kind === 'niaz-eoi' ? sponsor : source
  );
}
function identitySeal(kind, source, parent) {
  const info = sourceContact(kind, source, parent);
  return M.hash([
    kind,
    source.personId || null,
    source.createdByUid || null,
    source.sponsorId || null,
    parent?.personId || null,
    M.normalName(source.applicantName) || null,
    M.normalName(info.name),
    info.email,
    info.mobile
  ]);
}
async function context(db, tx, actor, v) {
  const config = input(v);
  await Store.requireAccess(db, actor, ['membership-community', ...config.grants], tx);
  const personRef = db.doc('communityPeople/' + v.personId),
    personSnap = await tx.get(personRef),
    person = personSnap.data(),
    sourceSnap = await tx.get(db.doc(config.collection + '/' + v.sourceId)),
    source = sourceSnap.data(),
    linkRef = db.doc('_communitySourceLinks/' + key(v)),
    link = (await tx.get(linkRef)).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + v.personId))).data(),
    stateRef = db.doc('_communityState/identity'),
    state = (await tx.get(stateRef)).data();
  if (!person || person.mergedInto) M.fail(409, 'Use the retained canonical person.');
  if (
    person.revision !== undefined &&
    (!Number.isSafeInteger(person.revision) || person.revision < 0)
  )
    M.fail(409, 'The profile revision needs source review.');
  const account =
      owner && M.validId(owner.uid)
        ? (await tx.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
        : null,
    identityHold =
      !!owner &&
      (!account ||
        account.status !== 'active' ||
        account.personId !== v.personId ||
        account.identityAssistancePending === true);
  if (
    state?.generation !== undefined &&
    (!Number.isSafeInteger(state.generation) || state.generation < 0)
  )
    M.fail(409, 'The canonical identity generation needs review.');
  if (link && (!Number.isSafeInteger(link.revision) || link.revision < 1))
    M.fail(409, 'The source association revision needs review.');
  if (link && link.personId !== v.personId)
    M.fail(
      409,
      'This source was reviewed for another person. Use controlled identity assistance; no record has been reassigned.'
    );
  let parent = null,
    info = null,
    available = !!source;
  if (source && v.kind === 'niaz-eoi') {
    if (!M.validId(source.sponsorId)) available = false;
    else {
      parent = await tx.get(db.doc('niazSponsors/' + source.sponsorId));
      available = parent.exists;
    }
  }
  if (available) {
    try {
      info = sourceContact(v.kind, source, parent?.data());
    } catch (e) {
      if (e.status === 409 && link) available = false;
      else throw e;
    }
  }
  if (!available && !link)
    M.fail(404, 'Source record is unavailable. No person or source link was created.');
  const sourceVersion = M.hash([version(sourceSnap), parent ? version(parent) : null]),
    reviewToken = M.hash([
      v.kind,
      v.sourceId,
      v.personId,
      version(personSnap),
      sourceVersion,
      link || null,
      owner || null,
      state?.generation || 0
    ]);
  return {
    config,
    personRef,
    person,
    source,
    parent: parent?.data(),
    info,
    available,
    sourceVersion,
    linkRef,
    link,
    owner,
    identityHold,
    stateRef,
    state,
    reviewToken
  };
}

async function assess(db, tx, c, v) {
  const holds = [],
    versions = [];
  if (c.identityHold)
    holds.push('Resolve the canonical account identity hold before linking new sources.');
  if (!c.available) holds.push('Restore/review the native source before linking it.');
  for (const historicalId of new Set(
    [c.source?.personId, c.parent?.personId].filter((p) => p && p !== v.personId)
  )) {
    const proof = await Alias.resolve(db, tx, historicalId, v.personId);
    if (!proof)
      holds.push(
        'The native source has another person binding. Resolve it in its own reviewed workflow.'
      );
    versions.push(['historical-person-binding', historicalId, proof]);
  }
  const sourceUid = v.kind === 'event-contact' ? c.source?.createdByUid : null;
  if (sourceUid && sourceUid !== c.owner?.uid)
    holds.push(
      'The source account and canonical owner need assisted review. No Auth account is merged or relinked.'
    );
  for (const [kind, value] of [
    ['email', c.info?.email],
    ['mobile', c.info?.mobile]
  ].filter(([, value]) => value)) {
    const hash = M.hash([kind, value]),
      contactSnap = await tx.get(db.doc('_communityContactIndex/' + hash)),
      identifierSnap = await tx.get(db.doc('_communityLoginIdentifiers/' + hash)),
      adminSnap = kind === 'email' ? await tx.get(db.doc('adminAllowlist/' + value)) : null,
      contact = contactSnap.data(),
      identifier = identifierSnap.data(),
      admin = adminSnap?.data();
    versions.push([
      kind,
      version(contactSnap),
      version(identifierSnap),
      adminSnap ? version(adminSnap) : null
    ]);
    if (
      (admin && (!c.owner?.uid || !M.validId(admin.uid) || admin.uid !== c.owner.uid)) ||
      contact?.personIds?.some((id) => id !== v.personId) ||
      (identifier && (identifier.personId !== v.personId || identifier.uid !== c.owner?.uid))
    )
      holds.push('A shared or account-bound contact needs assisted identity review.');
  }
  return {
    holds: [...new Set(holds)],
    reviewToken: M.hash([c.reviewToken, versions, c.identityHold])
  };
}

async function preview(db, actor, v) {
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, actor, v),
      assessment = await assess(db, tx, c, v);
    await Store.requireAccess(db, actor, ['membership-community', ...c.config.grants], tx);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.source_review_previewed',
      userId: actor.uid,
      personId: v.personId,
      sourceLinkId: c.linkRef.id,
      timestamp: new Date().toISOString()
    });
    return {
      reviewToken: assessment.reviewToken,
      canLink: assessment.holds.length === 0,
      holds: assessment.holds,
      person: {
        personId: v.personId,
        revision: c.person.revision || 0,
        name: [c.person.profile?.firstName, c.person.profile?.lastName].filter(Boolean).join(' '),
        email: M.email(c.person.profile?.email),
        mobile: M.mobile(c.person.profile?.mobile)
      },
      source: {
        kind: v.kind,
        id: v.sourceId,
        role: c.config.role,
        available: c.available,
        contact: c.info,
        sandbox: v.kind === 'sandbox-donation'
      },
      link: c.link
        ? {
            status: c.link.status || 'reviewed',
            revision: c.link.revision || 1,
            reviewedAt: c.link.reviewedAt || null,
            sourceFresh: c.link.sourceVersion === c.sourceVersion
          }
        : null
    };
  });
}
async function save(
  db,
  actor,
  v,
  { enabled = process.env.MWA_COMMUNITY_SOURCE_REVIEW_ENABLED === 'true', now = Date.now() } = {}
) {
  const config = input(v);
  await Store.requireAccess(db, actor, ['membership-community', ...config.grants]);
  if (!enabled) M.fail(503, 'Reviewed source linking is not enabled.');
  const ev = evidence(v),
    fingerprint = M.hash([v.kind, v.sourceId, v.personId, v.reviewToken, ev]),
    op = db.doc(
      '_communityRequests/' + M.hash(['community-source-review', actor.uid, v.operationId])
    );
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, actor, v),
      previous = (await tx.get(op)).data();
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        M.fail(409, 'Use a new operation for changed review evidence.');
      return { ...previous.result, replayed: true };
    }
    const assessment = await assess(db, tx, c, v);
    if (v.reviewToken !== assessment.reviewToken)
      M.fail(409, 'The person, source or previous link changed. Preview again.');
    if (ev.action === 'link') {
      if (assessment.holds.length) M.fail(409, assessment.holds[0]);
    } else if (!c.link || c.link.status === 'revoked')
      M.fail(409, 'Choose an existing reviewed link to revoke.');
    await Store.requireAccess(db, actor, ['membership-community', ...c.config.grants], tx);
    const timestamp = new Date(now).toISOString(),
      after = {
        personId: v.personId,
        module: c.config.module,
        sourceType: v.kind,
        sourceId: v.sourceId,
        role: c.config.role,
        status: ev.action === 'link' ? 'reviewed' : 'revoked',
        sourceVersion: c.sourceVersion,
        identitySeal:
          ev.action === 'link'
            ? identitySeal(v.kind, c.source, c.parent)
            : c.link.identitySeal || null,
        revision: (c.link?.revision || 0) + 1,
        reviewedBy: actor.uid,
        reviewedAt: timestamp,
        linkedAt: c.link?.linkedAt || timestamp,
        reviewId: op.id
      },
      result = {
        sourceLinkId: c.linkRef.id,
        personId: v.personId,
        status: after.status,
        revision: after.revision
      };
    tx.create(op, {
      kind: 'community-source-review',
      fingerprint,
      sourceLinkId: c.linkRef.id,
      personId: v.personId,
      before: c.link || null,
      after,
      notes: ev.notes,
      sourceReference: ev.sourceReference,
      actorUid: actor.uid,
      recordedAt: timestamp,
      result
    });
    tx.set(c.linkRef, after);
    tx.update(c.personRef, { revision: (c.person.revision || 0) + 1, updatedAt: timestamp });
    tx.set(c.stateRef, { generation: (c.state?.generation || 0) + 1 });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.source_identity_' + (ev.action === 'link' ? 'linked' : 'revoked'),
      userId: actor.uid,
      personId: v.personId,
      sourceLinkId: c.linkRef.id,
      timestamp
    });
    // Native source, profile contacts, Auth, membership, payment and consent records are intentionally untouched.
    return result;
  });
}
module.exports = {
  kinds,
  input,
  evidence,
  contact,
  sourceContact,
  identitySeal,
  assess,
  preview,
  save
};
