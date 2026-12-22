'use strict';
const { randomUUID } = require('node:crypto');
const I = require('./competition-identity');
const Attachment = require('./registration-attachment');
const File = require('./competition-deliverable-file');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validEntry = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const path = (competitionId, entryId, deliverableId) =>
  `competitionDeliverables/${competitionId}/entries/${entryId}/items/${deliverableId}`;
const activeStages = new Set(['results-published', 'award-distribution']);
const readableStages = new Set([...activeStages, 'completed', 'archived']);

function contact(identity) {
  if (identity?.email_verified === true && identity.email)
    return { method: 'email', value: I.email(identity.email) };
  if (identity?.firebase?.sign_in_provider === 'phone' && identity.phone_number)
    return { method: 'mobile', value: I.phone(identity.phone_number) };
  fail(403, 'Verify the email or mobile used for the winning entry.');
}
async function winner(db, identity, competitionId, entryId) {
  if (!validId(competitionId) || !validEntry(entryId))
    fail(400, 'Choose a competition and winning entry.');
  const [competition, result, packet] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    db.doc('competitionResults/' + competitionId).get(),
    db.doc('competitionJudgingPackets/' + competitionId + '/entries/' + entryId).get()
  ]);
  if (
    !competition.exists ||
    !result.exists ||
    !result.data().approvedAt ||
    !readableStages.has(competition.data().status) ||
    !(result.data().selectedWinnerEntryIds || [result.data().selectedWinnerEntryId]).includes(
      entryId
    ) ||
    !packet.exists ||
    !packet.data().approved
  )
    fail(404, 'Winner deliverables are unavailable.');
  const source = await db
    .doc('registrationForms/' + packet.data().formId + '/responses/' + entryId)
    .get();
  if (
    !source.exists ||
    source.data().competitionId !== competitionId ||
    source.data().eligibilityReview?.status !== 'eligible'
  )
    fail(404, 'Winner entry is unavailable.');
  if (identity) {
    const verified = contact(identity),
      recorded = source.data().contactVerification;
    if (recorded?.method !== verified.method || recorded?.contact !== verified.value)
      fail(404, 'Winner entry is unavailable.');
  }
  return {
    competition: competition.data(),
    result: result.data(),
    packet: packet.data(),
    entry: source.data()
  };
}
async function list(db, identity, competitionId, entryId) {
  const { competition } = await winner(db, identity, competitionId, entryId);
  const items = await Promise.all(
    (competition.config.deliverables || []).map(async (task) => {
      const snap = await db.doc(path(competitionId, entryId, task.id)).get();
      const record = snap.data() || {};
      return {
        id: task.id,
        name: task.name,
        description: task.description,
        required: task.required,
        formats: task.formats,
        status: record.status || 'not-submitted',
        version: record.version || 0,
        fileName: record.fileName || null,
        reviewNote: record.reviewNote || null,
        updatedAt: record.updatedAt || null
      };
    })
  );
  return {
    competitionId,
    entryId,
    items,
    canUpload: activeStages.has(competition.status),
    allRequiredApproved: items
      .filter((item) => item.required)
      .every((item) => item.status === 'approved')
  };
}
async function mine(db, identity, competitionId, entryId) {
  return list(db, identity, competitionId, entryId);
}
function prepareFile(task, file) {
  return File.prepare(task, file);
}
async function upload(
  db,
  identity,
  competitionId,
  entryId,
  deliverableId,
  file,
  store = Attachment.storage(process.env, File.MAX_BYTES)
) {
  const { competition } = await winner(db, identity, competitionId, entryId);
  if (!activeStages.has(competition.status)) fail(409, 'Winner deliverable uploads are closed.');
  if (!validId(deliverableId)) fail(400, 'Choose a deliverable.');
  const task = competition.config.deliverables.find((row) => row.id === deliverableId);
  if (!task) fail(404, 'Deliverable not found.');
  const prepared = await prepareFile(task, file),
    ref = db.doc(path(competitionId, entryId, deliverableId)),
    current = await ref.get();
  if ((current.data()?.version || 0) >= 5)
    fail(409, 'The five-version limit has been reached. Contact the coordinator.');
  if (current.data()?.status === 'approved')
    fail(409, 'An approved deliverable cannot be replaced.');
  const objectKey = `competition-deliverables/${competitionId}/${entryId}/${deliverableId}/${randomUUID()}`;
  await store.put(objectKey, prepared);
  try {
    return await db.runTransaction(async (tx) => {
      const [latest, contest, result, packet] = await Promise.all([
        tx.get(ref),
        tx.get(db.doc('competitions/' + competitionId)),
        tx.get(db.doc('competitionResults/' + competitionId)),
        tx.get(db.doc('competitionJudgingPackets/' + competitionId + '/entries/' + entryId))
      ]);
      if (!packet.exists) fail(409, 'Winner eligibility changed. Refresh before uploading.');
      const source = await tx.get(
          db.doc('registrationForms/' + packet.data().formId + '/responses/' + entryId)
        ),
        previous = latest.data() || {};
      const verified = contact(identity),
        recorded = source.data()?.contactVerification;
      if (
        !contest.exists ||
        !activeStages.has(contest.data().status) ||
        !result.exists ||
        !result.data().approvedAt ||
        !(result.data().selectedWinnerEntryIds || [result.data().selectedWinnerEntryId]).includes(
          entryId
        ) ||
        !packet.data().approved ||
        !source.exists ||
        recorded?.method !== verified.method ||
        recorded?.contact !== verified.value ||
        source.data().eligibilityReview?.status !== 'eligible'
      )
        fail(409, 'Winner eligibility changed. Refresh before uploading.');
      if (
        (previous.version || 0) !== (current.data()?.version || 0) ||
        previous.status === 'approved'
      )
        fail(409, 'This deliverable changed. Refresh before uploading.');
      const version = (previous.version || 0) + 1,
        stamp = new Date().toISOString(),
        record = {
          competitionId,
          entryId,
          deliverableId,
          status: 'submitted',
          version,
          fileName: prepared.name,
          fileType: prepared.type,
          fileSize: prepared.size,
          digest: prepared.digest,
          objectKey,
          reviewNote: null,
          updatedAt: stamp,
          submittedBy: identity.uid || null
        };
      tx.set(ref, record);
      tx.create(ref.collection('versions').doc(String(version)), { ...record });
      tx.create(db.collection('auditLog').doc(), {
        module: 'competitions',
        entityType: 'competition-deliverable',
        entityId: deliverableId,
        competitionId,
        entryId,
        action: 'competition.deliverable_submitted',
        userId: identity.uid || null,
        userEmail: identity.email || null,
        timestamp: stamp,
        version
      });
      return { status: record.status, version };
    });
  } catch (error) {
    try {
      await store.remove(objectKey);
    } catch (cleanup) {
      console.error('Deliverable cleanup remains pending:', cleanup.name);
    }
    throw error;
  }
}
async function privateFile(
  db,
  actor,
  competitionId,
  entryId,
  deliverableId,
  canManage,
  store = Attachment.storage(process.env, File.MAX_BYTES)
) {
  if (!validId(competitionId) || !validEntry(entryId) || !validId(deliverableId))
    fail(400, 'Choose a deliverable.');
  const [competition, current] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    db.doc(path(competitionId, entryId, deliverableId)).get()
  ]);
  if (!competition.exists || !canManage(actor, competition.data()))
    fail(403, 'Competition Management access is required.');
  const data = current.data(),
    prefix = `competition-deliverables/${competitionId}/${entryId}/${deliverableId}/`;
  if (!current.exists || typeof data.objectKey !== 'string' || !data.objectKey.startsWith(prefix))
    fail(404, 'Deliverable file not found.');
  return store.get(data.objectKey);
}
async function review(
  db,
  actor,
  competitionId,
  entryId,
  deliverableId,
  { version, decision, note },
  canManage
) {
  if (
    !validId(competitionId) ||
    !validEntry(entryId) ||
    !validId(deliverableId) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !['approved', 'revision-requested'].includes(decision) ||
    typeof note !== 'string' ||
    note.length > 1000 ||
    (decision === 'revision-requested' && !note.trim())
  )
    fail(400, 'Choose a current deliverable decision and review note.');
  await winner(db, null, competitionId, entryId);
  return db.runTransaction(async (tx) => {
    const competition = await tx.get(db.doc('competitions/' + competitionId)),
      result = await tx.get(db.doc('competitionResults/' + competitionId)),
      packet = await tx.get(
        db.doc('competitionJudgingPackets/' + competitionId + '/entries/' + entryId)
      ),
      ref = db.doc(path(competitionId, entryId, deliverableId)),
      current = await tx.get(ref);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(403, 'Competition Management access is required.');
    if (
      !activeStages.has(competition.data().status) ||
      !result.exists ||
      !result.data().approvedAt ||
      !(result.data().selectedWinnerEntryIds || [result.data().selectedWinnerEntryId]).includes(
        entryId
      ) ||
      !packet.exists ||
      !packet.data().approved ||
      !competition.data().config.deliverables.some((row) => row.id === deliverableId) ||
      !current.exists ||
      current.data().version !== version ||
      current.data().status !== 'submitted'
    )
      fail(409, 'This deliverable is not awaiting review.');
    const stamp = new Date().toISOString(),
      update = {
        status: decision,
        reviewNote: note.trim(),
        reviewedAt: stamp,
        reviewedBy: actor.uid
      };
    tx.update(ref, update);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-deliverable',
      entityId: deliverableId,
      competitionId,
      entryId,
      action: 'competition.deliverable_' + decision,
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      version
    });
    return { status: decision, version };
  });
}
module.exports = { winner, mine, list, upload, review, privateFile, prepareFile };
