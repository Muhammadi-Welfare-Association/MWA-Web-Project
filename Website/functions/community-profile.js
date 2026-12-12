'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store');
const { fields } = require('./membership-correction-schema.json');
function clean(v) {
  if (
    !M.validId(v?.personId) ||
    !Array.isArray(v.changes) ||
    v.changes.length > fields.length ||
    new Set(v.changes.map((c) => c.field)).size !== v.changes.length
  )
    M.fail(400, 'Choose a person and distinct profile changes.');
  return v.changes.map((c) => {
    if (
      !fields.includes(c.field) ||
      !['set', 'clear'].includes(c.action) ||
      (c.action === 'clear' && ['firstName', 'lastName'].includes(c.field))
    )
      M.fail(
        400,
        'Use explicit supported set/clear actions; permanent IDs and required names cannot be cleared.'
      );
    const value =
      c.action === 'clear'
        ? ''
        : M.text(c.value, c.field, c.field === 'email' ? 254 : c.field === 'address' ? 300 : 160);
    if (c.action === 'set' && !value)
      M.fail(400, 'Choose Clear explicitly to remove an optional value.');
    if (c.field === 'email' && value && !M.email(value)) M.fail(400, 'Use a valid email.');
    if (c.field === 'mobile' && value && !M.mobile(value)) M.fail(400, 'Use a valid mobile.');
    return { field: c.field, action: c.action, value };
  });
}
function reason(v) {
  if (
    typeof v.reason !== 'string' ||
    !v.reason.trim() ||
    v.reason.length > 1000 ||
    typeof v.sourceReference !== 'string' ||
    !v.sourceReference.trim() ||
    v.sourceReference.length > 500
  )
    M.fail(400, 'Record the correction reason and source evidence.');
  return { reason: v.reason.trim(), sourceReference: v.sourceReference.trim() };
}
async function context(db, tx, v) {
  const changes = clean(v),
    ref = db.doc('communityPeople/' + v.personId),
    snap = await tx.get(ref),
    person = snap.data();
  if (!person || person.mergedInto) M.fail(409, 'Use the retained canonical person.');
  if (
    person.revision !== undefined &&
    (!Number.isSafeInteger(person.revision) || person.revision < 0)
  )
    M.fail(409, 'Profile revision needs source review.');
  const before = person.profile || {},
    after = { ...before };
  for (const c of changes) after[c.field] = c.value;
  M.cleanProfile(after);
  const touched = changes.filter(
      (c) => ['email', 'mobile'].includes(c.field) && before[c.field] !== after[c.field]
    ),
    contacts = [],
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + v.personId))).data();
  if (touched.length) {
    const accounts = await tx.get(
      db.collection('_communityAccountLinks').where('personId', '==', v.personId).limit(1)
    );
    if (
      owner ||
      accounts.size ||
      touched.some(
        (c) => person.contactVerification?.[c.field] || person.contactVerifiedAt?.[c.field]
      )
    )
      M.fail(
        409,
        'Verified or account-linked contacts require secure identity recovery; this correction cannot change login identifiers.'
      );
    const oldKeys = M.contactHashes(before),
      newKeys = M.contactHashes(after);
    for (const key of [...new Set([...oldKeys, ...newKeys])].sort()) {
      const bucketRef = db.doc('_communityContactIndex/' + key),
        bucket = await tx.get(bucketRef),
        login = await tx.get(db.doc('_communityLoginIdentifiers/' + key)),
        ids = bucket.data()?.personIds;
      if (
        login.exists ||
        (bucket.exists && (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== v.personId)) ||
        (oldKeys.includes(key) && !bucket.exists)
      )
        M.fail(
          409,
          'A shared, assigned or inconsistent contact requires assisted identity review.'
        );
      contacts.push({
        ref: bucketRef,
        before: bucket.data() || null,
        after: newKeys.includes(key) ? { personIds: [v.personId] } : null
      });
    }
  }
  const state = await tx.get(db.doc('_communityState/identity')),
    generation = state.data()?.generation || 0,
    profile = Object.fromEntries(fields.map((k) => [k, before[k] || ''])),
    diff = changes
      .filter((c) => (before[c.field] || '') !== c.value)
      .map((c) => ({
        field: c.field,
        before: before[c.field] || '',
        after: c.value,
        action: c.action
      }));
  return {
    ref,
    person,
    before,
    after,
    profile,
    diff,
    contacts,
    generation,
    proposalHash: E.hash({
      person,
      after,
      changes,
      contacts: contacts.map((c) => ({ path: c.ref.path, before: c.before, after: c.after })),
      generation
    }),
    contactsLocked:
      !!owner ||
      ['email', 'mobile'].some(
        (k) => person.contactVerification?.[k] || person.contactVerifiedAt?.[k]
      )
  };
}
function projection(c, enabled) {
  return {
    profile: c.profile,
    diff: c.diff,
    proposalHash: c.proposalHash,
    revision: c.person.revision || 0,
    contactsLocked: c.contactsLocked,
    enabled
  };
}
async function preview(db, actor, v) {
  await Store.requireAccess(db, actor, ['membership-community']);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-community'], tx);
    const c = await context(db, tx, v);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.profile_correction_previewed',
      userId: actor.uid,
      personId: v.personId,
      fields: c.diff.map((d) => d.field),
      timestamp: new Date().toISOString()
    });
    return projection(c, process.env.MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED === 'true');
  });
}
function prepare(actor, v) {
  const evidence = reason(v),
    changes = clean(v),
    fingerprint = E.hash({
      personId: v.personId,
      changes,
      ...evidence,
      proposalHash: v.proposalHash
    }),
    id = M.hash(['profile-correction', actor.uid, v.operationId]);
  return { evidence, changes, id, fingerprint };
}
// Internal write-only primitive. Callers must validate current authority, context,
// proposal hashes and all reads before invoking it inside their transaction.
function apply(
  db,
  tx,
  actor,
  v,
  c,
  prepared,
  { now = Date.now(), writeGeneration = true, bulkSource = null } = {}
) {
  const { evidence, changes, id, fingerprint } = prepared,
    op = db.doc('_communityRequests/' + id);
  const at = new Date(now).toISOString(),
    revision = (c.person.revision || 0) + 1,
    result = { personId: v.personId, revision, correctionId: id };
  tx.create(op, {
    kind: 'profile-correction',
    fingerprint,
    personId: v.personId,
    actorUid: actor.uid,
    before: c.before,
    after: c.after,
    changes: c.diff,
    ...evidence,
    result,
    createdAt: at,
    ...(bulkSource
      ? { bulkSource: { jobId: bulkSource.jobId, referenceHash: bulkSource.referenceHash } }
      : {})
  });
  tx.update(c.ref, {
    profile: c.after,
    revision,
    updatedAt: at,
    ...(c.contacts.length
      ? {
          contactVerification: {
            ...c.person.contactVerification,
            ...Object.fromEntries(
              changes
                .filter((c) => ['email', 'mobile'].includes(c.field))
                .map((c) => [c.field, false])
            )
          }
        }
      : {})
  });
  for (const bucket of c.contacts) {
    if (bucket.after) tx.set(bucket.ref, bucket.after);
    else tx.delete(bucket.ref);
  }
  if (writeGeneration) tx.set(db.doc('_communityState/identity'), { generation: c.generation + 1 });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.profile_corrected',
    userId: actor.uid,
    personId: v.personId,
    correctionId: id,
    fields: c.diff.map((d) => d.field),
    timestamp: at
  });
  return result;
}
async function commit(
  db,
  actor,
  v,
  {
    now = Date.now(),
    enabled = process.env.MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED === 'true'
  } = {}
) {
  await Store.requireAccess(db, actor, ['membership-community']);
  if (!enabled) M.fail(503, 'Profile corrections are not enabled.');
  if (!M.validId(v.operationId) || v.confirmed !== true)
    M.fail(400, 'Confirm the reviewed correction and operation.');
  const prepared = prepare(actor, v),
    { id, fingerprint } = prepared;
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-community'], tx);
    const op = db.doc('_communityRequests/' + id),
      prior = (await tx.get(op)).data();
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        M.fail(409, 'Use a new operation for changed corrections.');
      return { ...prior.result, replayed: true };
    }
    const c = await context(db, tx, v);
    if (c.proposalHash !== v.proposalHash || !c.diff.length)
      M.fail(409, 'Profile or related identity records changed. Preview again.');
    return apply(db, tx, actor, v, c, prepared, { now });
  });
}
module.exports = { fields, clean, reason, context, prepare, apply, preview, commit };
