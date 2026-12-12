'use strict';
const { createHash, randomUUID } = require('node:crypto');
const M = require('./community-identity');
const { resolveAdmin } = require('./moduleAccess');
const stateRef = (db) => db.doc('_communityState/identity');
const generation = (snap) => snap.data()?.generation || 0;
const version = (snap) =>
  snap.exists ? `${snap.updateTime.seconds}:${snap.updateTime.nanoseconds}` : '';
function audit(db, tx, actor, action, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: actor.uid,
    timestamp: new Date().toISOString(),
    ...details
  });
}
async function readAudit(db, actor, action, count) {
  await db.collection('auditLog').add({
    module: 'membership',
    action,
    userId: actor.uid,
    count,
    timestamp: new Date().toISOString()
  });
}
async function requireAccess(db, actor, permissions, tx) {
  // resolveAdmin uses the transaction reader on writes: revocation races retry safely.
  const reader = tx ? { doc: (path) => ({ get: () => tx.get(db.doc(path)) }) } : db;
  const current = await resolveAdmin(reader, actor.uid, actor.token);
  if (!current || permissions.some((id) => !current.modules.includes(id)))
    M.fail(403, 'Explicit membership access is required.');
  return current;
}
async function inventory(db) {
  const before = await stateRef(db).get();
  const [people, members] = await Promise.all(
    ['communityPeople', 'memberships'].map((name) =>
      db.collection(name).orderBy('__name__').limit(5001).get()
    )
  );
  if (people.size > 5000 || members.size > 5000)
    M.fail(
      422,
      'This preview supports up to 5,000 community people and memberships. A paginated migration job is required; no partial preview was returned.'
    );
  const after = await stateRef(db).get();
  if (generation(before) !== generation(after))
    M.fail(409, 'Community records changed. Preview again.');
  return {
    people: people.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
    memberships: members.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
    generation: generation(after)
  };
}
async function migrationPreview(db, actor, rows) {
  await requireAccess(db, actor, ['membership-community', 'membership-admin']);
  const snapshot = await inventory(db),
    result = M.preview(rows, snapshot.people, snapshot.memberships);
  await requireAccess(db, actor, ['membership-community', 'membership-admin']);
  await readAudit(db, actor, 'membership.migration_previewed', rows.length);
  return {
    ...result,
    generation: snapshot.generation,
    generatedAt: new Date().toISOString(),
    scope: { people: snapshot.people.length, memberships: snapshot.memberships.length },
    reviewToken: M.hash([snapshot.generation, rows, result])
  };
}
async function list(db, actor, { after = '', q = '' } = {}) {
  await requireAccess(db, actor, ['membership-community']);
  if (after && !M.validId(after)) M.fail(400, 'Choose a valid page cursor.');
  if (typeof q !== 'string' || q.length > 160) M.fail(400, 'Use a search of up to 160 characters.');
  let items,
    next = null;
  if (q.trim()) {
    const snapshot = await inventory(db),
      needle = M.normalName(q),
      mail = M.email(q),
      phone = M.mobile(q);
    const matches = snapshot.people.filter(
      (p) =>
        !p.mergedInto &&
        (M.keys(p.profile || {}).name.includes(needle) ||
          (mail && M.keys(p.profile || {}).email === mail) ||
          (phone && M.keys(p.profile || {}).mobile === phone))
    );
    const page = matches.filter((p) => !after || p.id > after);
    items = page.slice(0, 50);
    next = page.length > 50 ? items.at(-1).id : null;
  } else {
    let query = db.collection('communityPeople').orderBy('__name__');
    if (after) query = query.startAfter(after);
    const snap = await query.limit(51).get();
    items = snap.docs.slice(0, 50).map((doc) => ({ ...doc.data(), id: doc.id }));
    next = snap.size > 50 ? items.at(-1).id : null;
  }
  await requireAccess(db, actor, ['membership-community']);
  await readAudit(db, actor, 'membership.community_directory_viewed', items.length);
  return {
    items: items.map((p) => ({
      personId: p.id,
      profile: Object.fromEntries(
        ['firstName', 'lastName', 'preferredName', 'email', 'mobile', 'suburb'].map((key) => [
          key,
          p.profile?.[key] || ''
        ])
      ),
      revision: p.revision,
      mergedInto: p.mergedInto || null,
      createdAt: p.createdAt
    })),
    next
  };
}
async function createPerson(db, actor, input) {
  const profile = M.cleanProfile(input.profile),
    requestId = input.requestId;
  if (!M.validId(requestId)) M.fail(400, 'A stable request ID is required.');
  const operation = db.doc('_communityRequests/' + M.hash([actor.uid, requestId])),
    fingerprint = M.hash(profile),
    personId = randomUUID();
  return db.runTransaction(async (tx) => {
    await requireAccess(db, actor, ['membership-community'], tx);
    const previous = await tx.get(operation);
    if (previous.exists) {
      if (previous.data().fingerprint !== fingerprint)
        M.fail(409, 'This request ID was already used for another profile.');
      return { personId: previous.data().personId, replayed: true };
    }
    const state = await tx.get(stateRef(db)),
      hashes = M.contactHashes(profile),
      buckets = await Promise.all(
        hashes.map((key) => tx.get(db.doc('_communityContactIndex/' + key)))
      );
    if (buckets.some((snap) => snap.data()?.personIds?.length))
      M.fail(
        409,
        'An existing profile shares this contact. Review the identity before creating another person.'
      );
    const stamp = new Date().toISOString();
    tx.create(db.doc('communityPeople/' + personId), {
      personId,
      profile,
      revision: 1,
      contactVerification: { email: false, mobile: false },
      createdAt: stamp,
      updatedAt: stamp,
      createdBy: actor.uid
    });
    for (const key of hashes)
      tx.set(db.doc('_communityContactIndex/' + key), { personIds: [personId] });
    tx.set(stateRef(db), { generation: generation(state) + 1 });
    tx.create(operation, { personId, fingerprint, createdAt: stamp });
    audit(db, tx, actor, 'membership.person_created', { personId });
    return { personId, replayed: false };
  });
}
async function respondentPreview(db, actor, respondentId) {
  await requireAccess(db, actor, ['membership-community', 'form-insights-people']);
  if (!M.validId(respondentId)) M.fail(400, 'Choose a valid respondent.');
  const R = require('./insights-respondent'),
    identity = await db.doc('_insightsState/respondentVersion').get(),
    result = await R.history(db, { personId: respondentId });
  if (result.next)
    M.fail(
      422,
      'This respondent needs a paginated bridge review; no partial evidence was returned.'
    );
  if (!result.items.length || result.items.some((item) => item.status !== 'linked'))
    M.fail(409, 'Only current reviewed respondent links can be bridged.');
  const sources = [];
  for (const item of result.items) {
    const key = createHash('sha256')
      .update(item.formId + ':' + item.responseId)
      .digest('hex');
    const link = await db.doc('_respondentLinks/' + key).get();
    if (
      !link.exists ||
      link.data().personId !== respondentId ||
      !(await R.isFresh(db, link.data()))
    )
      M.fail(409, 'Respondent evidence changed. Review again.');
    sources.push({
      formId: item.formId,
      responseId: item.responseId,
      revision: item.revision,
      linkVersion: version(link)
    });
  }
  if (
    version(await db.doc('_insightsState/respondentVersion').get()) !== version(identity) ||
    version(await db.doc('_respondents/' + respondentId).get()) !== result.personVersion
  )
    M.fail(409, 'Respondent evidence changed. Review again.');
  await requireAccess(db, actor, ['membership-community', 'form-insights-people']);
  await readAudit(db, actor, 'membership.respondent_bridge_previewed', sources.length);
  return {
    respondentId,
    sources,
    personVersion: result.personVersion,
    identityVersion: version(identity),
    reviewToken: M.hash([respondentId, result.personVersion, version(identity), sources]),
    notice:
      'Reviewed respondent bridge preview. Existing Form Insights records remain unchanged. Confirm only after independently reviewing the canonical identity.'
  };
}
async function bridgeRespondent(
  db,
  actor,
  input,
  { enabled = process.env.MWA_COMMUNITY_SOURCE_REVIEW_ENABLED === 'true' } = {}
) {
  await requireAccess(db, actor, ['membership-community', 'form-insights-people']);
  if (!enabled) M.fail(503, 'Reviewed source linking is not enabled.');
  if (input?.action !== 'link') M.fail(400, 'Confirm a reviewed respondent link.');
  const ev = require('./community-source-review').evidence(input);
  if (!M.validId(input.personId) || !Number.isSafeInteger(input.revision))
    M.fail(400, 'Choose a current community person.');
  const preview = await respondentPreview(db, actor, input.respondentId);
  if (input.reviewToken !== preview.reviewToken)
    M.fail(409, 'Respondent evidence changed. Review again.');
  const key = M.hash(['form-insights', input.respondentId, 'respondent']),
    ref = db.doc('_communitySourceLinks/' + key),
    operation = db.doc(
      '_communityRequests/' + M.hash(['respondent-bridge', actor.uid, input.operationId])
    ),
    fingerprint = M.hash([
      input.personId,
      input.revision,
      input.respondentId,
      input.reviewToken,
      ev
    ]);
  return db.runTransaction(async (tx) => {
    await requireAccess(db, actor, ['membership-community', 'form-insights-people'], tx);
    const [person, respondent, identity, link, state, previous] = await Promise.all([
      tx.get(db.doc('communityPeople/' + input.personId)),
      tx.get(db.doc('_respondents/' + input.respondentId)),
      tx.get(db.doc('_insightsState/respondentVersion')),
      tx.get(ref),
      tx.get(stateRef(db)),
      tx.get(operation)
    ]);
    if (
      !person.exists ||
      person.data().mergedInto ||
      respondent.data()?.mergedInto ||
      version(respondent) !== preview.personVersion ||
      version(identity) !== preview.identityVersion
    )
      M.fail(409, 'An identity changed. Review again.');
    if (link.exists) {
      if (link.data().personId !== input.personId)
        M.fail(409, 'This respondent is already linked to another community person.');
    }
    if (previous.exists) {
      if (previous.data().fingerprint !== fingerprint)
        M.fail(409, 'Use a new operation for changed respondent evidence.');
      return { ...previous.data().result, replayed: true };
    }
    if (person.data().revision !== input.revision)
      M.fail(409, 'The community person changed. Review again.');
    // Revalidate each reviewed source, mapping and generation inside the committing transaction.
    const R = require('./insights-respondent');
    for (const item of preview.sources) {
      const hash = createHash('sha256')
        .update(item.formId + ':' + item.responseId)
        .digest('hex');
      const respondentLink = await tx.get(db.doc('_respondentLinks/' + hash)),
        data = respondentLink.data();
      if (
        version(respondentLink) !== item.linkVersion ||
        data?.personId !== input.respondentId ||
        data.status !== 'linked'
      )
        M.fail(409, 'Respondent evidence changed. Review again.');
      const [source, mapping, marker] = await Promise.all([
        tx.get(db.doc(`registrationForms/${data.formId}/responses/${data.responseId}`)),
        tx.get(
          db.doc(`_insightsState/fieldMappings/forms/${data.formId}/revisions/${data.revision}`)
        ),
        tx.get(require('./insights-state').versionRef(db, 'source', data.formId))
      ]);
      if (
        version(source) !== data.sourceVersion ||
        mapping.data()?.version !== data.mappingVersion ||
        !R.evidence(source.data(), mapping.data()) ||
        (marker.data()?.generation || 0) !== data.sourceGeneration
      )
        M.fail(409, 'Reviewed source or mapping changed. Review again.');
    }
    await requireAccess(db, actor, ['membership-community', 'form-insights-people'], tx);
    const stamp = new Date().toISOString();
    const after = {
      personId: input.personId,
      module: 'form-insights',
      sourceType: 'form-insights-respondent',
      status: 'reviewed',
      revision: (link.data()?.revision || 0) + 1,
      linkedAt: link.data()?.linkedAt || stamp,
      reviewId: operation.id,
      sourceVersion: preview.personVersion,
      sourceId: input.respondentId,
      role: 'respondent',
      reviewedBy: actor.uid,
      reviewedAt: stamp,
      respondentVersion: preview.personVersion
    };
    const result = { personId: input.personId };
    tx.create(operation, {
      kind: 'respondent-bridge',
      fingerprint,
      personId: input.personId,
      respondentId: input.respondentId,
      before: link.data() || null,
      after,
      notes: ev.notes,
      sourceReference: ev.sourceReference,
      actorUid: actor.uid,
      recordedAt: stamp,
      result
    });
    tx.set(ref, after);
    tx.update(person.ref, { revision: input.revision + 1, updatedAt: stamp });
    tx.set(stateRef(db), { generation: generation(state) + 1 });
    audit(db, tx, actor, 'membership.respondent_bridged', {
      personId: input.personId,
      respondentId: input.respondentId,
      sourceCount: preview.sources.length
    });
    return { personId: input.personId, replayed: false };
  });
}
async function register(db, actor, { after = '' } = {}) {
  await requireAccess(db, actor, ['membership-admin']);
  if (after && !M.validId(after)) M.fail(400, 'Choose a valid page cursor.');
  let query = db.collection('memberships').orderBy('__name__');
  if (after) query = query.startAfter(after);
  const snap = await query.limit(51).get(),
    items = [];
  for (const doc of snap.docs.slice(0, 50)) {
    const data = doc.data(),
      person = M.validId(data.personId)
        ? await db.doc('communityPeople/' + data.personId).get()
        : null;
    const profile = person?.data()?.profile || {};
    items.push({
      membershipId: doc.id,
      personId: data.personId,
      membershipNumber: data.membershipNumber,
      category: data.category || null,
      status: data.status || 'review-required',
      firstName: profile.firstName || '',
      lastName: profile.lastName || ''
    });
  }
  await requireAccess(db, actor, ['membership-admin']);
  await readAudit(db, actor, 'membership.register_viewed', items.length);
  return { items, next: snap.size > 50 ? snap.docs[49].id : null };
}
module.exports = {
  requireAccess,
  inventory,
  migrationPreview,
  list,
  register,
  createPerson,
  respondentPreview,
  bridgeRespondent
};
