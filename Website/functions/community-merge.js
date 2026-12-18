'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  Store = require('./community-store'),
  E = require('./membership-payment-evidence'),
  SourcePermissions = require('./community-source-permissions'),
  Bindings = require('./community-merge-bindings');
const grants = ['membership-community', 'membership-admin'],
  MAX_LINKS = 200;
const id = (v) => (M.validId(v) ? v : M.fail(400, 'Choose two valid community people.'));
const hash = E.hash;
const stamp = () => new Date().toISOString();
const stateRef = (db) => db.doc('_communityState/identity');
const docs = (s) => s.docs.map((d) => ({ path: d.ref.path, data: d.data() }));
function ids(input) {
  const sourceId = id(input.sourceId),
    targetId = id(input.targetId);
  if (sourceId === targetId) M.fail(400, 'Choose two different people.');
  return { sourceId, targetId };
}
function identity(person, personId, allowVerified = false) {
  if (
    !person ||
    person.personId !== personId ||
    person.mergedInto ||
    !Number.isSafeInteger(person.revision) ||
    person.revision < 1
  )
    M.fail(409, 'Choose current, unmerged community profiles.');
  M.cleanProfile(person.profile);
  if (
    !allowVerified &&
    (person.contactVerification?.email ||
      person.contactVerification?.mobile ||
      person.contactVerifiedAt?.email ||
      person.contactVerifiedAt?.mobile)
  )
    M.fail(409, 'Verified contacts require the account/identity recovery workflow.');
}
async function context(db, tx, input, actor, { recoveryId } = {}) {
  const { sourceId, targetId } = ids(input),
    people = await Promise.all(
      [sourceId, targetId].map((p) => tx.get(db.doc('communityPeople/' + p)))
    ),
    source = people[0].data(),
    target = people[1].data();
  if (!recoveryId) {
    identity(source, sourceId);
    identity(target, targetId, true);
  } else if (!source || !target)
    M.fail(409, 'A merged profile is missing. Recovery needs assistance.');
  const boundTarget = await Bindings.context(db, tx, sourceId, targetId, source, target);
  if (!recoveryId && !boundTarget) identity(target, targetId);
  const aliases = await Promise.all(
    [sourceId, targetId].map((p) =>
      tx.get(db.collection('_communityAliases').where('canonicalPersonId', '==', p).limit(2))
    )
  );
  if (
    aliases.some((s) =>
      s.docs.some((d) => !recoveryId || d.id !== sourceId || d.data().mergeId !== recoveryId)
    )
  )
    M.fail(409, 'Existing aliases require a dedicated merge/recovery review.');
  const legacyAliases = await Promise.all(
    [sourceId, targetId].map((p) =>
      tx.get(db.collection('communityPeople').where('mergedInto', '==', p).limit(2))
    )
  );
  if (
    legacyAliases.some((s) =>
      s.docs.some((d) => !recoveryId || d.id !== sourceId || d.data().mergeId !== recoveryId)
    )
  )
    M.fail(409, 'Existing identity tombstones require dedicated merge/recovery review.');
  const alias = await tx.get(db.doc('_communityAliases/' + sourceId)),
    targetAlias = await tx.get(db.doc('_communityAliases/' + targetId));
  if (
    targetAlias.exists ||
    (!recoveryId && alias.exists) ||
    (recoveryId &&
      (!alias.exists ||
        alias.data().mergeId !== recoveryId ||
        alias.data().canonicalPersonId !== targetId))
  )
    M.fail(409, 'Identity aliases changed. Review again.');
  const sourceLinks = await tx.get(
      db
        .collection('_communitySourceLinks')
        .where('personId', '==', sourceId)
        .orderBy('__name__')
        .limit(MAX_LINKS + 1)
    ),
    targetLinks = await tx.get(
      db
        .collection('_communitySourceLinks')
        .where('personId', '==', targetId)
        .orderBy('__name__')
        .limit(MAX_LINKS + 1)
    );
  if (sourceLinks.size + targetLinks.size > MAX_LINKS)
    M.fail(422, 'This merge exceeds the 200-source recovery limit. No partial merge is allowed.');
  await SourcePermissions.requireAccess(db, tx, actor, [
    ...docs(sourceLinks),
    ...docs(targetLinks)
  ]);
  const contactKeys = [
      ...new Set([...M.contactHashes(source.profile), ...M.contactHashes(target.profile)])
    ].sort(),
    buckets = await Promise.all(
      contactKeys.map((k) => tx.get(db.doc('_communityContactIndex/' + k)))
    );
  const loginContacts = await Promise.all(
    contactKeys.map((k) => tx.get(db.doc('_communityLoginIdentifiers/' + k)))
  );
  if (
    loginContacts.some(
      (d) =>
        d.exists &&
        (!boundTarget || d.data().uid !== boundTarget.owner.uid || d.data().personId !== targetId)
    )
  )
    M.fail(409, 'A login identifier is already assigned. Use assisted identity recovery.');
  const contacts = buckets.map((b, i) => ({
    path: '_communityContactIndex/' + contactKeys[i],
    exists: b.exists,
    data: b.data() || null
  }));
  for (const c of contacts) {
    const list = c.data?.personIds;
    if (
      c.exists &&
      (!Array.isArray(list) ||
        list.some((p) => ![sourceId, targetId].includes(p)) ||
        new Set(list).size !== list.length)
    )
      M.fail(409, 'A shared or inconsistent contact needs assisted review.');
  }
  if (boundTarget) {
    const verifiedKeys = M.contactHashes(boundTarget.account.data.verifiedContacts);
    if (
      contacts.some(
        (c) =>
          verifiedKeys.includes(c.path.split('/').at(-1)) &&
          (!c.exists || !c.data.personIds.includes(targetId))
      )
    )
      M.fail(409, 'Retained verified contact indexes need identity review.');
  }
  const state = await tx.get(stateRef(db));
  return {
    sourceId,
    targetId,
    boundTarget,
    source,
    target,
    sourceLinks: docs(sourceLinks),
    targetLinks: docs(targetLinks),
    contacts,
    generation: state.data()?.generation || 0
  };
}
function plan(c) {
  if (c.boundTarget)
    return {
      profile: { ...c.target.profile },
      filled: [],
      retained: Object.entries(M.cleanProfile(c.source.profile))
        .filter(([field, value]) => value && value !== (c.target.profile[field] || ''))
        .map(([field]) => field)
    };
  const profile = { ...c.target.profile },
    filled = [],
    retained = [];
  for (const [field, value] of Object.entries(M.cleanProfile(c.source.profile))) {
    if (!value) continue;
    const current = profile[field] || '';
    if (current && value !== current) {
      if (
        ['email', 'mobile'].includes(field) &&
        M.keys({ [field]: value })[field] !== M.keys({ [field]: current })[field]
      )
        M.fail(409, 'Different contact values require identity review before merging.');
      retained.push(field);
    } else if (!current) {
      profile[field] = value;
      filled.push(field);
    }
  }
  return { profile, filled, retained };
}
const fingerprint = (c) => hash(c);
const summary = (c) => ({
  sourceId: c.sourceId,
  targetId: c.targetId,
  ownedCommunityTarget: !!c.boundTarget,
  sourceProfile: c.source.profile,
  targetProfile: c.target.profile,
  sourceRevision: c.source.revision,
  targetRevision: c.target.revision,
  sourceCount: c.sourceLinks.length,
  targetSourceCount: c.targetLinks.length,
  ...plan(c)
});
function audit(db, tx, actor, action, details) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: actor.uid,
    timestamp: stamp(),
    ...details
  });
}
async function preview(db, actor, input) {
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const c = await context(db, tx, input, actor),
      result = {
        ...summary(c),
        reviewToken: fingerprint(c),
        enabled: process.env.MWA_COMMUNITY_MERGE_ENABLED === 'true'
      };
    audit(db, tx, actor, 'membership.duplicate_merge_previewed', {
      sourceId: c.sourceId,
      targetId: c.targetId,
      sourceCount: c.sourceLinks.length
    });
    return result;
  });
}
function confirmation(input) {
  ids(input);
  id(input.operationId);
  if (
    input.identityVerified !== true ||
    input.confirmed !== true ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length < 12 ||
    input.reason.length > 1200 ||
    typeof input.reviewToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.reviewToken)
  )
    M.fail(
      400,
      'Independently verify the same person, explain the evidence and confirm the reviewed merge.'
    );
  return {
    sourceId: input.sourceId,
    targetId: input.targetId,
    identityVerified: true,
    confirmed: true,
    reason: input.reason.trim(),
    reviewToken: input.reviewToken
  };
}
async function commit(
  db,
  actor,
  input,
  { enabled = process.env.MWA_COMMUNITY_MERGE_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, grants);
  if (!enabled) M.fail(503, 'Community merging is not enabled.');
  const body = confirmation(input),
    requestRef = db.doc('_communityMergeRequests/' + hash([actor.uid, input.operationId])),
    requestHash = hash(body),
    mergeId = randomUUID();
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const previous = await tx.get(requestRef);
    if (previous.exists) {
      if (previous.data().fingerprint !== requestHash)
        M.fail(409, 'This operation ID was already used.');
      const history = (
        await tx.get(db.doc('_communityMergeHistory/' + previous.data().result.mergeId))
      ).data();
      await historicalSourceAccess(db, tx, actor, history);
      const recovery = await tx.get(
        db.doc('_communityMergeRecoveries/' + previous.data().result.mergeId)
      );
      return { ...previous.data().result, replayed: true, recovered: recovery.exists };
    }
    const c = await context(db, tx, body, actor);
    if (fingerprint(c) !== body.reviewToken)
      M.fail(409, 'Identity or source history changed. Preview again.');
    const p = plan(c),
      at = stamp();
    const afterSource = {
        ...c.source,
        mergedInto: c.targetId,
        mergeId,
        revision: c.source.revision + 1,
        updatedAt: at
      },
      afterTarget = {
        ...c.target,
        profile: p.profile,
        revision: c.target.revision + 1,
        updatedAt: at
      };
    const afterLinks = c.sourceLinks.map((l) => ({
        path: l.path,
        data: { ...l.data, personId: c.targetId }
      })),
      afterContacts = c.contacts.map((c) => ({
        path: c.path,
        data: { ...(c.data || {}), personIds: [body.targetId] }
      }));
    const result = {
      mergeId,
      sourceId: c.sourceId,
      targetId: c.targetId,
      sourceCount: c.sourceLinks.length,
      filled: p.filled,
      retained: p.retained
    };
    const history = {
      ...body,
      mergeId,
      actorUid: actor.uid,
      createdAt: at,
      before: c,
      after: {
        source: afterSource,
        target: afterTarget,
        links: afterLinks,
        contacts: afterContacts
      },
      result
    };
    if (Buffer.byteLength(JSON.stringify(history)) > 700000)
      M.fail(
        422,
        'This merge exceeds the safe recovery-evidence size. No partial merge is allowed.'
      );
    tx.set(db.doc('communityPeople/' + c.sourceId), afterSource);
    tx.set(db.doc('communityPeople/' + c.targetId), afterTarget);
    for (const l of afterLinks) tx.set(db.doc(l.path), l.data);
    for (const b of afterContacts) tx.set(db.doc(b.path), b.data);
    tx.create(db.doc('_communityAliases/' + c.sourceId), {
      canonicalPersonId: c.targetId,
      mergeId,
      createdAt: at
    });
    tx.create(db.doc('_communityMergeHistory/' + mergeId), history);
    tx.create(requestRef, { fingerprint: requestHash, result, createdAt: at });
    tx.set(stateRef(db), { generation: c.generation + 1 });
    audit(db, tx, actor, 'membership.duplicate_merge_committed', result);
    return { ...result, replayed: false };
  });
}
async function historicalSourceAccess(db, tx, actor, h) {
  if (!h?.before || !Array.isArray(h.before.sourceLinks) || !Array.isArray(h.before.targetLinks))
    M.fail(409, 'Merge history needs assisted source authority review.');
  await SourcePermissions.requireAccess(db, tx, actor, [
    ...h.before.sourceLinks,
    ...h.before.targetLinks
  ]);
}
async function recoveryPreview(db, actor, input) {
  id(input.mergeId);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const h = (await tx.get(db.doc('_communityMergeHistory/' + input.mergeId))).data();
    if (!h) M.fail(404, 'Merge history not found.');
    if (h.kind === 'account')
      M.fail(409, 'This merge involved an account or membership. Undo it from its own request.');
    await historicalSourceAccess(db, tx, actor, h);
    const r = await tx.get(db.doc('_communityMergeRecoveries/' + input.mergeId));
    if (r.exists) return { mergeId: input.mergeId, recovered: true };
    const c = await recoverable(db, tx, h, actor);
    audit(db, tx, actor, 'membership.duplicate_recovery_previewed', { mergeId: h.mergeId });
    return {
      mergeId: h.mergeId,
      sourceId: h.sourceId,
      targetId: h.targetId,
      sourceProfile: h.before.source.profile,
      targetProfile: h.before.target.profile,
      sourceCount: h.before.sourceLinks.length,
      reviewToken: hash({ mergeId: h.mergeId, current: c }),
      enabled: process.env.MWA_COMMUNITY_MERGE_ENABLED === 'true'
    };
  });
}
async function recoverable(db, tx, h, actor) {
  const c = await context(db, tx, h, actor, { recoveryId: h.mergeId }),
    links = [...h.before.targetLinks, ...h.after.links].sort((a, b) =>
      a.path.localeCompare(b.path)
    ),
    actual = [...c.targetLinks].sort((a, b) => a.path.localeCompare(b.path));
  if (
    hash(c.boundTarget || null) !== hash(h.before.boundTarget || null) ||
    hash(c.source) !== hash(h.after.source) ||
    hash(c.target) !== hash(h.after.target) ||
    c.sourceLinks.length ||
    hash(actual) !== hash(links) ||
    c.contacts.some(
      (c) => hash(c.data) !== hash(h.after.contacts.find((b) => b.path === c.path)?.data)
    )
  )
    M.fail(
      409,
      'Downstream identity or source data changed. Assisted recovery is required; nothing was restored.'
    );
  return c;
}
async function recover(
  db,
  actor,
  input,
  { enabled = process.env.MWA_COMMUNITY_MERGE_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, grants);
  if (!enabled) M.fail(503, 'Community merging is not enabled.');
  id(input.mergeId);
  if (
    input.confirmed !== true ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length < 12 ||
    input.reason.length > 1200 ||
    typeof input.reviewToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.reviewToken)
  )
    M.fail(400, 'Preview recovery, explain the reason and confirm.');
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const h = (await tx.get(db.doc('_communityMergeHistory/' + input.mergeId))).data();
    if (!h) M.fail(404, 'Merge history not found.');
    if (h.kind === 'account')
      M.fail(409, 'This merge involved an account or membership. Undo it from its own request.');
    await historicalSourceAccess(db, tx, actor, h);
    const recoveryRef = db.doc('_communityMergeRecoveries/' + input.mergeId),
      previous = await tx.get(recoveryRef);
    if (previous.exists) {
      if (
        previous.data().requestHash !==
        hash({ reviewToken: input.reviewToken, reason: input.reason.trim(), actorUid: actor.uid })
      )
        M.fail(409, 'This merge was already recovered under another review.');
      return { mergeId: h.mergeId, recovered: true, replayed: true };
    }
    const c = await recoverable(db, tx, h, actor);
    if (hash({ mergeId: h.mergeId, current: c }) !== input.reviewToken)
      M.fail(409, 'Recovery evidence changed. Preview again.');
    const at = stamp();
    for (const [personId, before, after] of [
      [h.sourceId, h.before.source, h.after.source],
      [h.targetId, h.before.target, h.after.target]
    ])
      tx.set(db.doc('communityPeople/' + personId), {
        ...before,
        revision: after.revision + 1,
        updatedAt: at
      });
    for (const l of h.before.sourceLinks) tx.set(db.doc(l.path), l.data);
    for (const b of h.before.contacts) {
      if (b.exists) tx.set(db.doc(b.path), b.data);
      else tx.delete(db.doc(b.path));
    }
    tx.delete(db.doc('_communityAliases/' + h.sourceId));
    tx.create(recoveryRef, {
      mergeId: h.mergeId,
      actorUid: actor.uid,
      reason: input.reason.trim(),
      requestHash: hash({
        reviewToken: input.reviewToken,
        reason: input.reason.trim(),
        actorUid: actor.uid
      }),
      createdAt: at
    });
    tx.set(stateRef(db), { generation: c.generation + 1 });
    audit(db, tx, actor, 'membership.duplicate_merge_recovered', {
      mergeId: h.mergeId,
      sourceId: h.sourceId,
      targetId: h.targetId
    });
    return { mergeId: h.mergeId, recovered: true, replayed: false };
  });
}
module.exports = { preview, commit, recoveryPreview, recover, MAX_LINKS };
