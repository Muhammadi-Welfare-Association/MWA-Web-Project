'use strict';
const Store = require('./community-store'),
  Stage = require('./import-staging'),
  Import = require('./import-historical'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Schema = require('./membership-import-schema.json');
const grants = ['membership-community', 'membership-admin'],
  id = (v) => (M.validId(v) ? v : M.fail(400, 'Choose a valid import batch.')),
  hash = E.hash;
async function preview(db, actor, input) {
  await Store.requireAccess(db, actor, grants);
  const jobId = id(input.jobId),
    staged = await Stage.readRows(db, actor, jobId);
  if (staged.job.templateVersion !== Schema.version) M.fail(409, 'Use the historical-v2 template.');
  const snapshot = await Store.inventory(db),
    result = Stage.preview(staged.rows, snapshot, staged.job.mode, staged.job.templateVersion),
    eligible = result.items.filter(
      (r) =>
        r.historical &&
        ['no-match', 'proposed-match'].includes(r.status) &&
        !r.proposedAction.startsWith('skip')
    );
  const keys = eligible.length
      ? await db.getAll(
          ...eligible.map((r) =>
            db.doc('_membershipImportKeys/' + Import.sourceKey(r.historical.migrationReference))
          )
        )
      : [],
    pending = eligible.filter((_, i) => !keys[i].exists).slice(0, 25),
    items = [];
  for (const row of pending) {
    const reference = row.historical.migrationReference,
      p = await Import.preview(db, actor, {
        jobId,
        migrationReference: reference,
        personId: row.status === 'proposed-match' ? row.candidates[0].personId : '',
        automaticOnly: true
      });
    if (!p.alreadyImported) items.push({ ...p, migrationReference: reference });
  }
  await Store.requireAccess(db, actor, [
    ...grants,
    ...(staged.job.requiresFinance ? ['membership-finance'] : [])
  ]);
  return {
    jobId,
    items,
    remainingClearRows: eligible.filter((_, i) => !keys[i].exists).length,
    assistedRows: result.items.filter((r) => ['review-required', 'invalid'].includes(r.status))
      .length,
    enabled: process.env.MWA_MEMBERSHIP_IMPORT_COMMIT_ENABLED === 'true'
  };
}
function body(input) {
  id(input.jobId);
  id(input.operationId);
  if (
    input.identityVerified !== true ||
    input.confirmed !== true ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length < 12 ||
    input.reason.length > 1200 ||
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 25
  )
    M.fail(400, 'Review up to 25 identities, record evidence and confirm the displayed batch.');
  const items = input.items.map((item) => {
    const migrationReference = M.text(item.migrationReference, 'migration reference', 160),
      personId = item.personId || '';
    if (
      !migrationReference ||
      (personId && !M.validId(personId)) ||
      typeof item.reviewToken !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.reviewToken)
    )
      M.fail(400, 'Use the displayed stable references and review tokens.');
    return { migrationReference, personId, reviewToken: item.reviewToken };
  });
  if (new Set(items.map((i) => i.migrationReference)).size !== items.length)
    M.fail(400, 'Choose unique migration references.');
  return {
    jobId: input.jobId,
    items,
    identityVerified: true,
    confirmed: true,
    reason: input.reason.trim()
  };
}
async function commit(
  db,
  actor,
  input,
  { enabled = process.env.MWA_MEMBERSHIP_IMPORT_COMMIT_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, grants);
  if (!enabled) M.fail(503, 'Historical import confirmation is not enabled.');
  const value = body(input),
    fingerprint = hash(value),
    batchRef = db.doc('_membershipImportBatches/' + hash([actor.uid, input.operationId]));
  const previous = await batchRef.get();
  if (previous.exists) {
    if (previous.data().requiresFinance)
      await Store.requireAccess(db, actor, ['membership-finance']);
    if (previous.data().fingerprint !== fingerprint) M.fail(409, 'This batch ID was already used.');
    if (previous.data().status === 'completed')
      return { ...previous.data().result, replayed: true };
  }
  const initial = await Stage.readRows(db, actor, value.jobId);
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(
      db,
      actor,
      [...grants, ...(initial.job.requiresFinance ? ['membership-finance'] : [])],
      tx
    );
    const old = await tx.get(batchRef);
    if (old.exists && old.data().fingerprint !== fingerprint)
      M.fail(409, 'This batch ID was already used.');
    if (!old.exists)
      tx.create(batchRef, {
        fingerprint,
        jobId: value.jobId,
        actorUid: actor.uid,
        requiresFinance: !!initial.job.requiresFinance,
        status: 'running',
        count: value.items.length,
        createdAt: new Date().toISOString()
      });
  });
  const outcomes = [];
  for (const [index, item] of value.items.entries()) {
    try {
      const result = await Import.commit(
        db,
        actor,
        {
          ...item,
          jobId: value.jobId,
          automaticOnly: true,
          identityVerified: true,
          confirmed: true,
          reason: value.reason,
          operationId: 'batch_' + hash([input.operationId, item.migrationReference])
        },
        { enabled }
      );
      outcomes.push({
        index,
        status: 'imported',
        personId: result.personId,
        membershipId: result.membershipId,
        historyId: result.historyId,
        replayed: result.replayed === true
      });
    } catch (e) {
      outcomes.push({ index, status: 'failed', code: e.status || 503 });
      if ([403, 410, 503].includes(e.status || 503)) break;
    }
  }
  const result = {
      jobId: value.jobId,
      total: value.items.length,
      imported: outcomes.filter((o) => o.status === 'imported').length,
      failed: outcomes.filter((o) => o.status === 'failed').length,
      pending: value.items.length - outcomes.length,
      outcomes
    },
    complete = result.imported === value.items.length;
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(
      db,
      actor,
      [...grants, ...(initial.job.requiresFinance ? ['membership-finance'] : [])],
      tx
    );
    const old = await tx.get(batchRef);
    if (old.data()?.fingerprint !== fingerprint) M.fail(409, 'Batch history changed.');
    if (old.data().status === 'completed') return;
    tx.update(batchRef, {
      status: complete ? 'completed' : 'partial',
      result,
      updatedAt: new Date().toISOString()
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.historical_batch_processed',
      userId: actor.uid,
      jobId: value.jobId,
      count: result.total,
      imported: result.imported,
      failed: result.failed,
      pending: result.pending,
      timestamp: new Date().toISOString()
    });
  });
  return { ...result, replayed: false };
}
module.exports = { preview, commit };
