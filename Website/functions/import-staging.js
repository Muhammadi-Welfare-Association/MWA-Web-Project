'use strict';
const { Timestamp } = require('firebase-admin/firestore');
const M = require('./community-identity'),
  Store = require('./community-store'),
  Workbook = require('./import-workbook'),
  Historical = require('./import-historical-model'),
  Schema = require('./membership-import-schema.json'),
  Correction = require('./profile-correction-model'),
  CorrectionSchema = require('./membership-correction-schema.json'),
  People = require('./import-people-model');
const RETENTION_MS = 7 * 86400000,
  CHUNK = 128 * 1024,
  grants = ['membership-community', 'membership-admin'];
const valid = (value) =>
  M.validId(value) ? value : M.fail(400, 'Choose a valid staging request.');
const parts = (bytes) =>
  Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) =>
    bytes.subarray(i * CHUNK, (i + 1) * CHUNK)
  );
function assertJob(job, actor, now) {
  if (!job || job.actorUid !== actor.uid) M.fail(404, 'Import staging job not found.');
  if ((job.mode === 'correct') !== (job.templateVersion === CorrectionSchema.version))
    M.fail(409, 'Staging mode and template need source review.');
  if (job.status !== 'staged' || job.expiresAt.toMillis() <= now)
    M.fail(
      410,
      'This staging job expired or was discarded. Upload the workbook again with a new request.'
    );
}
/** Old records grouped into people with the officer's decisions so far (#260). */
function people(rows, job, now) {
  const result = People.plan(rows, {
    decisions: Object.fromEntries(
      Object.entries(job.peopleDecisions || {}).map(([k, v]) => [k, v.decision])
    ),
    corrections: job.peopleCorrections || {},
    keepers: Object.fromEntries(
      Object.entries(job.peopleKeepers || {}).map(([k, v]) => [k, v.oldId])
    ),
    today: require('./membership-fees-model').sydneyDate(now)
  });
  for (const c of result.conflicts) {
    const d = job.peopleDecisions?.[c.id];
    if (d) c.decidedBy = { name: d.byName, at: d.at };
  }
  return { ...result, finalised: job.peopleFinalised || null };
}
function preview(rows, snapshot, mode, templateVersion, job = {}, now = Date.now()) {
  if (templateVersion === People.VERSION) return people(rows, job, now);
  if (templateVersion === CorrectionSchema.version) {
    if (mode !== 'correct') M.fail(409, 'Use correction mode for the correction template.');
    return Correction.preview(rows, snapshot, job);
  }
  let candidates = 0;
  for (const row of rows) {
    const matches = M.candidateMatches(row, snapshot.people, snapshot.memberships);
    candidates += matches.candidates.length;
    if (matches.candidates.length > 20 || candidates > 2000)
      M.fail(
        422,
        'This workbook needs a dedicated duplicate review; no partial match universe was returned.'
      );
  }
  const result = M.preview(rows, snapshot.people, snapshot.memberships);
  if (templateVersion === Schema.version)
    for (const [index, item] of result.items.entries()) {
      try {
        item.historical = Historical.row(rows[index]);
        if (Historical.repeated(rows, item.historical)) {
          item.status = 'review-required';
          item.issues.push('Repeated stable migration or membership identifier');
        }
      } catch (e) {
        item.status = 'invalid';
        item.issues.push(e.message);
      }
    }
  result.counts = Object.fromEntries(
    ['proposed-match', 'review-required', 'no-match', 'invalid'].map((status) => [
      status,
      result.items.filter((r) => r.status === status).length
    ])
  );
  return {
    ...result,
    items: result.items.map((r, i) => ({
      ...r,
      worksheetRow: rows[i].worksheetRow,
      proposedAction:
        r.status === 'invalid' || r.status === 'review-required'
          ? 'review'
          : r.status === 'no-match'
            ? mode === 'update'
              ? 'skip-no-match'
              : 'propose-create'
            : mode === 'create'
              ? 'skip-existing'
              : 'propose-update'
    })),
    scope: { people: snapshot.people.length, memberships: snapshot.memberships.length },
    generation: snapshot.generation
  };
}
function metadata(id, j, now) {
  return {
    jobId: id,
    mode: j.mode,
    templateVersion: j.peopleTemplateVersion || j.templateVersion,
    createdAt: j.createdAt.toDate().toISOString(),
    expiresAt: j.expiresAt.toDate().toISOString(),
    status: j.status === 'staged' && j.expiresAt.toMillis() <= now ? 'expired' : j.status,
    counts: j.counts,
    fileHash: j.fileHash,
    committedRows: j.committedRows || 0,
    committedCorrections: j.committedCorrections || 0
  };
}
async function stage(
  db,
  actor,
  input,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_IMPORT_STAGING_ENABLED === 'true' } = {}
) {
  if (!enabled) M.fail(503, 'Membership import staging is not configured.');
  await Store.requireAccess(db, actor, grants);
  valid(input.requestId);
  if (!['create', 'update', 'upsert', 'correct'].includes(input.mode))
    M.fail(400, 'Choose create, update, upsert or reviewed profile correction mode.');
  const bytes = Workbook.decode(input.workbookBase64),
    fileHash = Workbook.digest(bytes),
    jobId = M.hash([actor.uid, input.requestId]),
    ref = db.doc('membershipImportJobs/' + jobId),
    old = await ref.get();
  if (old.exists) {
    assertJob(old.data(), actor, now);
    if (old.data().fileHash !== fileHash || old.data().mode !== input.mode)
      M.fail(409, 'The staging request was already used for a different workbook or mode.');
    return get(db, actor, jobId, { now });
  }
  const rate = await db.doc('_membershipImportLimits/' + actor.uid).get();
  if (rate.exists && now - rate.data().windowStart < 86400000 && rate.data().count >= 10)
    M.fail(429, 'The daily workbook staging limit has been reached.');
  const parsed = await Workbook.parse(bytes, {
      purpose: input.mode === 'correct' ? 'profile-corrections' : 'membership'
    }),
    requiresFinance =
      input.mode === 'correct' || parsed.templateVersion === People.VERSION
        ? false
        : Historical.financial(parsed.rows);
  if (parsed.templateVersion === People.VERSION && input.mode === 'correct')
    M.fail(400, 'Choose create, update or upsert for the old member records template.');
  if (requiresFinance) await Store.requireAccess(db, actor, ['membership-finance']);
  const snapshot = await Store.inventory(db),
    result = preview(parsed.rows, snapshot, input.mode, parsed.templateVersion, {}, now);
  const rowBytes = Buffer.from(JSON.stringify(parsed.rows)),
    fileParts = parts(bytes),
    rowParts = parts(rowBytes),
    rowHash = Workbook.digest(rowBytes),
    expiresAt = Timestamp.fromMillis(now + RETENTION_MS),
    createdAt = Timestamp.fromMillis(now);
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(
      db,
      actor,
      [...grants, ...(requiresFinance ? ['membership-finance'] : [])],
      tx
    );
    const [previous, state, rate] = await Promise.all([
      tx.get(ref),
      tx.get(db.doc('_communityState/identity')),
      tx.get(db.doc('_membershipImportLimits/' + actor.uid))
    ]);
    if (previous.exists) {
      assertJob(previous.data(), actor, now);
      if (previous.data().fileHash !== fileHash || previous.data().mode !== input.mode)
        M.fail(409, 'The staging request was already used.');
      return;
    }
    if ((state.data()?.generation || 0) !== snapshot.generation)
      M.fail(409, 'Community identities changed. Stage the workbook again.');
    const period =
      rate.exists && now - rate.data().windowStart < 86400000
        ? rate.data()
        : { windowStart: now, count: 0 };
    if (period.count >= 10) M.fail(429, 'The daily workbook staging limit has been reached.');
    const chunkIds = [];
    for (const [kind, chunks] of [
      ['file', fileParts],
      ['rows', rowParts]
    ])
      for (const [index, data] of chunks.entries()) {
        const chunkId = jobId + '-' + kind + '-' + index;
        chunkIds.push(chunkId);
        tx.create(db.doc('_membershipImportStaging/' + chunkId), {
          jobId,
          kind,
          index,
          data,
          expiresAt
        });
      }
    tx.create(ref, {
      actorUid: actor.uid,
      status: 'staged',
      mode: input.mode,
      templateVersion: parsed.templateVersion,
      requiresFinance,
      fileHash,
      rowHash,
      chunkIds,
      rowChunks: rowParts.length,
      createdAt,
      expiresAt,
      counts: result.counts,
      generation: snapshot.generation
    });
    tx.set(db.doc('_membershipImportLimits/' + actor.uid), {
      windowStart: period.windowStart,
      count: period.count + 1,
      expiresAt
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.import_staged',
      userId: actor.uid,
      jobId,
      fileHash,
      mode: input.mode,
      templateVersion: parsed.templateVersion,
      counts: result.counts,
      timestamp: createdAt.toDate().toISOString()
    });
  });
  return get(db, actor, jobId, { now });
}
async function get(db, actor, jobId, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  valid(jobId);
  const ref = db.doc('membershipImportJobs/' + jobId),
    snap = await ref.get(),
    job = snap.data();
  assertJob(job, actor, now);
  if (job.requiresFinance) await Store.requireAccess(db, actor, ['membership-finance']);
  const chunks = await Promise.all(
    Array.from({ length: job.rowChunks }, (_, i) =>
      db.doc('_membershipImportStaging/' + jobId + '-rows-' + i).get()
    )
  );
  if (
    chunks.some(
      (c, i) =>
        !c.exists ||
        c.data().jobId !== jobId ||
        c.data().index !== i ||
        c.data().expiresAt.toMillis() <= now
    )
  )
    M.fail(410, 'Staged rows are unavailable. Upload the workbook again.');
  const bytes = Buffer.concat(chunks.map((c) => c.data().data));
  if (Workbook.digest(bytes) !== job.rowHash)
    M.fail(409, 'Staged rows failed their integrity check. Upload the workbook again.');
  const rows = JSON.parse(bytes.toString('utf8')),
    snapshot = await Store.inventory(db),
    result = preview(rows, snapshot, job.mode, job.templateVersion, job, now);
  if (job.templateVersion === People.VERSION) {
    result.scope = { people: snapshot.people.length, memberships: snapshot.memberships.length };
    // Once numbered, each person is checked against existing records like any other import.
    if (job.peopleFinalised) {
      const derived = await readRows(db, actor, jobId, { now });
      result.identity = preview(derived.rows, snapshot, job.mode, Schema.version);
    }
  }
  await Store.requireAccess(db, actor, [
    ...grants,
    ...(job.requiresFinance ? ['membership-finance'] : [])
  ]);
  const current = await ref.get();
  assertJob(current.data(), actor, Date.now());
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.import_staging_viewed',
    userId: actor.uid,
    jobId,
    count: rows.length,
    timestamp: new Date().toISOString()
  });
  return {
    ...metadata(jobId, job, now),
    preview: result,
    notice:
      job.mode === 'correct'
        ? 'Staged personal rows expire after seven days. Review actual profile differences and source evidence before confirming any correction batch. Permanent identifiers, accounts, membership and financial records are separate.'
        : 'Staged personal rows expire after seven days. Identity import confirmation, historical admission and financial verification are separate actions.'
  };
}
async function list(db, actor, after = '', { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  if (after) valid(after);
  let q = db
    .collection('membershipImportJobs')
    .where('actorUid', '==', actor.uid)
    .orderBy('__name__');
  if (after) q = q.startAfter(after);
  const snap = await q.limit(51).get();
  await Store.requireAccess(db, actor, grants);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.import_jobs_viewed',
    userId: actor.uid,
    count: Math.min(snap.size, 50),
    timestamp: new Date().toISOString()
  });
  return {
    items: snap.docs.slice(0, 50).map((d) => metadata(d.id, d.data(), now)),
    next: snap.size > 50 ? snap.docs[49].id : null
  };
}
async function discard(db, actor, input) {
  valid(input.jobId);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const ref = db.doc('membershipImportJobs/' + input.jobId),
      doc = await tx.get(ref),
      job = doc.data();
    if (!job || job.actorUid !== actor.uid) M.fail(404, 'Import staging job not found.');
    if (job.status === 'discarded') return { status: 'discarded' };
    for (const id of job.chunkIds) tx.delete(db.doc('_membershipImportStaging/' + valid(id)));
    tx.update(ref, { status: 'discarded', discardedAt: Timestamp.now() });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.import_staging_discarded',
      userId: actor.uid,
      jobId: input.jobId,
      timestamp: new Date().toISOString()
    });
    return { status: 'discarded' };
  });
}
/**
 * The rows an import confirms. For the old-records template these are the people made when the
 * officer confirmed the preview (one row per person, already numbered), read as historical-v2 rows.
 */
async function readRows(db, actor, jobId, options = {}) {
  const staged = await readRaw(db, actor, jobId, options);
  if (staged.job.templateVersion !== People.VERSION) return staged;
  const f = staged.job.peopleFinalised;
  if (!f) M.fail(409, 'Decide every conflict and confirm the member numbers first.');
  const read = (ref) => (options.tx ? options.tx.get(ref) : ref.get()),
    chunks = await Promise.all(
      Array.from({ length: f.chunks }, (_, i) =>
        read(db.doc('_membershipImportStaging/' + jobId + '-people-' + i))
      )
    );
  if (chunks.some((c, i) => !c.exists || c.data().jobId !== jobId || c.data().index !== i))
    M.fail(410, 'The confirmed people expired or were discarded. Upload again.');
  const bytes = Buffer.concat(chunks.map((c) => c.data().data));
  if (Workbook.digest(bytes) !== f.rowHash) M.fail(409, 'Confirmed people changed. Upload again.');
  return {
    job: { ...staged.job, templateVersion: Schema.version, peopleTemplateVersion: People.VERSION },
    rows: JSON.parse(bytes.toString('utf8'))
  };
}
async function readRaw(db, actor, jobId, { tx, now = Date.now() } = {}) {
  valid(jobId);
  const read = (ref) => (tx ? tx.get(ref) : ref.get()),
    job = (await read(db.doc('membershipImportJobs/' + jobId))).data();
  assertJob(job, actor, now);
  await Store.requireAccess(
    db,
    actor,
    [...grants, ...(job.requiresFinance ? ['membership-finance'] : [])],
    tx
  );
  if (!Number.isSafeInteger(job.rowChunks) || job.rowChunks < 1 || job.rowChunks > 64)
    M.fail(409, 'Invalid staged row chunks. Upload the workbook again.');
  const chunks = await Promise.all(
    Array.from({ length: job.rowChunks }, (_, i) =>
      read(db.doc('_membershipImportStaging/' + jobId + '-rows-' + i))
    )
  );
  if (
    chunks.some(
      (c, i) =>
        !c.exists ||
        c.data().jobId !== jobId ||
        c.data().kind !== 'rows' ||
        c.data().index !== i ||
        c.data().expiresAt.toMillis() <= now
    )
  )
    M.fail(410, 'Staged rows expired or were discarded. Upload again.');
  const bytes = Buffer.concat(chunks.map((c) => c.data().data));
  if (Workbook.digest(bytes) !== job.rowHash)
    M.fail(409, 'Staged row integrity changed. Upload again.');
  return { job, rows: JSON.parse(bytes.toString('utf8')) };
}
async function cleanup(db, { now = Date.now(), limit = 400 } = {}) {
  // Flat independently expiring chunks avoid orphaned subcollections, including failed jobs.
  const snap = await db
    .collection('_membershipImportStaging')
    .where('expiresAt', '<=', Timestamp.fromMillis(now))
    .orderBy('expiresAt')
    .limit(Math.min(limit, 400))
    .get();
  const batch = db.batch();
  for (const doc of snap.docs) batch.delete(doc.ref);
  if (snap.size) await batch.commit();
  return { deleted: snap.size, more: snap.size === Math.min(limit, 400) };
}
module.exports = {
  stage,
  get,
  list,
  discard,
  cleanup,
  preview,
  readRows,
  readRaw,
  assertJob,
  parts,
  RETENTION_MS,
  CHUNK
};
