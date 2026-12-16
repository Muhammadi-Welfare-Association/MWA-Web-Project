'use strict';
const { Timestamp } = require('firebase-admin/firestore'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Stage = require('./import-staging'),
  Profile = require('./community-profile'),
  Model = require('./profile-correction-model'),
  Schema = require('./membership-correction-schema.json');
const grants = ['membership-community', 'membership-admin'];
const enabled = () =>
  process.env.MWA_MEMBERSHIP_BULK_PROFILE_CORRECTIONS_ENABLED === 'true' &&
  process.env.MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED === 'true';
function input(v, committing = false) {
  if (
    !M.validId(v?.jobId) ||
    !Array.isArray(v.references) ||
    !v.references.length ||
    v.references.length > Schema.batchSize ||
    new Set(v.references).size !== v.references.length ||
    v.references.some(
      (r) =>
        typeof r !== 'string' || !r.trim() || r !== r.trim() || r.length > 160 || M.hasControl(r)
    )
  )
    M.fail(400, 'Choose up to 20 displayed correction references from your own staged job.');
  if (
    committing &&
    (!M.validId(v.operationId) ||
      v.confirmed !== true ||
      typeof v.reviewToken !== 'string' ||
      !/^[a-f0-9]{64}$/.test(v.reviewToken))
  )
    M.fail(400, 'Review and explicitly confirm the displayed correction batch.');
  return {
    jobId: v.jobId,
    references: [...v.references].sort(),
    ...(committing
      ? { operationId: v.operationId, confirmed: true, reviewToken: v.reviewToken }
      : {})
  };
}
function jobType(job) {
  if (
    job.mode !== 'correct' ||
    job.templateVersion !== Schema.version ||
    job.requiresFinance !== false ||
    (job.correctionResults !== undefined &&
      (!job.correctionResults ||
        typeof job.correctionResults !== 'object' ||
        Array.isArray(job.correctionResults)))
  )
    M.fail(409, 'Use a current profile-corrections staging job.');
}
const proposal = (actor, jobId, g) => ({
  personId: g.personId,
  changes: g.changes,
  reason: g.reason,
  sourceReference: g.sourceReference,
  operationId: M.hash([
    'bulk-profile-correction-row',
    actor.uid,
    jobId,
    Model.referenceHash(g.correctionReference)
  ])
});
async function contexts(db, tx, actor, jobId, staged, references, snapshot) {
  jobType(staged.job);
  const groups = Model.select(staged.rows, references),
    items = [];
  for (const g of groups) {
    const item = { group: g, proposal: proposal(actor, jobId, g), context: null, issues: [] };
    try {
      if (
        Object.hasOwn(
          staged.job.correctionResults || {},
          Model.referenceHash(g.correctionReference)
        )
      )
        M.fail(409, 'This correction was already applied. Refresh the staging results.');
      const c = await Profile.context(db, tx, item.proposal);
      if ((c.person.revision || 0) !== g.expectedRevision)
        M.fail(
          409,
          'Expected profile revision changed. Review the source and upload a fresh workbook.'
        );
      if (!c.diff.length)
        M.fail(409, 'The proposed values already match. No correction is required.');
      if (!Number.isSafeInteger(c.generation) || c.generation < 0)
        M.fail(409, 'Identity generation needs source review.');
      if (c.generation !== snapshot.generation)
        M.fail(409, 'Community identities changed during review. Refresh the correction batch.');
      for (const diff of c.diff.filter((d) => ['email', 'mobile'].includes(d.field) && d.after)) {
        const normalized = M.keys(c.after)[diff.field];
        if (
          snapshot.people.some(
            (p) =>
              p.id !== g.personId &&
              !p.mergedInto &&
              M.keys(p.profile || {})[diff.field] === normalized
          )
        )
          M.fail(
            409,
            'Another canonical profile uses a proposed contact. Assisted identity review is required.'
          );
      }
      item.proposal.proposalHash = c.proposalHash;
      item.prepared = Profile.prepare(actor, item.proposal);
      if ((await tx.get(db.doc('_communityRequests/' + item.prepared.id))).exists)
        M.fail(409, 'A correction operation already exists. Refresh the staging results.');
      item.context = c;
    } catch (e) {
      if (![400, 409].includes(e.status)) throw e;
      item.issues.push(e.message);
    }
    items.push(item);
  }
  const paths = new Map();
  for (const item of items)
    if (item.context)
      for (const contact of item.context.contacts) {
        const other = paths.get(contact.ref.path);
        if (other && other !== item.group.personId) {
          item.issues.push(
            'Selected profiles share a proposed contact index. Resolve them separately before any batch.'
          );
          for (const previous of items)
            if (previous.group.personId === other)
              previous.issues.push(
                'Selected profiles share a proposed contact index. Resolve them separately before any batch.'
              );
        } else paths.set(contact.ref.path, item.group.personId);
      }
  return items;
}
function token(value, staged, items) {
  return E.hash({
    jobId: value.jobId,
    fileHash: staged.job.fileHash,
    rowHash: staged.job.rowHash,
    references: value.references,
    proposals: items.map((i) => ({
      reference: i.group.correctionReference,
      personId: i.group.personId,
      expectedRevision: i.group.expectedRevision,
      proposalHash: i.context.proposalHash
    }))
  });
}
function dto(item) {
  const g = item.group,
    c = item.context;
  return {
    correctionReference: g.correctionReference,
    personId: g.personId,
    worksheetRows: g.worksheetRows,
    expectedRevision: g.expectedRevision,
    reason: g.reason,
    sourceReference: g.sourceReference,
    issues: [...new Set(item.issues)],
    eligible: !!c && !item.issues.length,
    diff: c ? c.diff : [],
    contactsLocked: c?.contactsLocked ?? true
  };
}
async function preview(db, actor, v, { now = Date.now() } = {}) {
  const value = input(v);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const staged = await Stage.readRows(db, actor, value.jobId, { tx, now }),
      snapshot = await Store.inventory(db),
      items = await contexts(db, tx, actor, value.jobId, staged, value.references, snapshot),
      canApply = items.every((i) => i.context && !i.issues.length);
    await Store.requireAccess(db, actor, grants, tx);
    if (staged.job.expiresAt.toMillis() <= Date.now())
      M.fail(410, 'The staging job expired. Upload a fresh workbook.');
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.bulk_profile_correction_previewed',
      userId: actor.uid,
      jobId: value.jobId,
      profiles: items.length,
      heldProfiles: items.filter((i) => i.issues.length).length,
      timestamp: new Date(now).toISOString()
    });
    return {
      jobId: value.jobId,
      items: items.map(dto),
      canApply,
      reviewToken: canApply ? token(value, staged, items) : null,
      enabled: enabled(),
      expiresAt: staged.job.expiresAt.toDate().toISOString()
    };
  });
}
function receipt(result) {
  if (
    !result ||
    !M.validId(result.jobId) ||
    !Array.isArray(result.items) ||
    !result.items.length ||
    result.items.length > Schema.batchSize ||
    result.items.some(
      (i) =>
        !M.validId(i.personId) ||
        !M.validId(i.correctionId) ||
        !Number.isSafeInteger(i.revision) ||
        i.revision < 1
    )
  )
    M.fail(409, 'Correction receipt needs audit review.');
  return {
    jobId: result.jobId,
    count: result.items.length,
    items: result.items.map((i) => ({
      personId: i.personId,
      revision: i.revision,
      correctionId: i.correctionId
    }))
  };
}
async function commit(db, actor, v, { now = Date.now(), enabled: allow = enabled() } = {}) {
  await Store.requireAccess(db, actor, grants);
  if (!allow) M.fail(503, 'Bulk profile corrections are not enabled.');
  const value = input(v, true),
    fingerprint = E.hash(value),
    opId = M.hash(['bulk-profile-correction', actor.uid, value.operationId]);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const jobRef = db.doc('membershipImportJobs/' + value.jobId),
      job = (await tx.get(jobRef)).data(),
      opRef = db.doc('_communityRequests/' + opId),
      prior = (await tx.get(opRef)).data();
    if (!job || job.actorUid !== actor.uid) M.fail(404, 'Import staging job not found.');
    jobType(job);
    if (prior) {
      if (
        prior.kind !== 'bulk-profile-correction' ||
        prior.actorUid !== actor.uid ||
        prior.jobId !== value.jobId ||
        prior.fingerprint !== fingerprint
      )
        M.fail(409, 'This operation ID was already used for a different review.');
      return { ...receipt(prior.result), replayed: true };
    }
    const staged = await Stage.readRows(db, actor, value.jobId, { tx, now }),
      snapshot = await Store.inventory(db),
      items = await contexts(db, tx, actor, value.jobId, staged, value.references, snapshot);
    if (items.some((i) => !i.context || i.issues.length))
      M.fail(
        409,
        'One or more profiles need fresh correction review. No part of this batch was applied.'
      );
    if (token(value, staged, items) !== value.reviewToken)
      M.fail(409, 'The staged source or current profiles changed. Review the batch again.');
    await Store.requireAccess(db, actor, grants, tx);
    if (staged.job.expiresAt.toMillis() <= Date.now())
      M.fail(410, 'The staging job expired. Upload a fresh workbook.');
    if (
      !Number.isSafeInteger(job.committedCorrections || 0) ||
      (job.committedCorrections || 0) < 0 ||
      (job.committedCorrections || 0) + items.length > Schema.maxRows
    )
      M.fail(409, 'Correction result counters need audit review.');
    const results = [],
      updates = {
        committedCorrections: (job.committedCorrections || 0) + items.length,
        lastCorrectionAt: Timestamp.fromMillis(now)
      };
    for (const item of items) {
      const referenceHash = Model.referenceHash(item.group.correctionReference),
        result = Profile.apply(db, tx, actor, item.proposal, item.context, item.prepared, {
          now,
          writeGeneration: false,
          bulkSource: { jobId: value.jobId, referenceHash }
        });
      results.push(result);
      updates['correctionResults.' + referenceHash] = result;
    }
    tx.set(db.doc('_communityState/identity'), { generation: items[0].context.generation + 1 });
    tx.update(jobRef, updates);
    const result = { jobId: value.jobId, count: results.length, items: results };
    tx.create(opRef, {
      kind: 'bulk-profile-correction',
      actorUid: actor.uid,
      jobId: value.jobId,
      fingerprint,
      result,
      createdAt: new Date(now).toISOString()
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.bulk_profile_corrected',
      userId: actor.uid,
      jobId: value.jobId,
      profiles: results.length,
      operationId: opId,
      timestamp: new Date(now).toISOString()
    });
    return { ...receipt(result), replayed: false };
  });
}
module.exports = { input, preview, commit };
