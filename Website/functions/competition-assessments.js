'use strict';
const { createHash } = require('node:crypto');
const Judge = require('./competition-judge-registration');
const Engine = require('./competition-engine');
const EntryReview = require('./competition-entry-review');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validEntry = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const packetPath = (id) => 'competitionJudgingPackets/' + id + '/entries';
const scorePath = (id) => 'competitionAssessments/' + id + '/scores';
const judgingStages = new Set([
  'preliminary-assessment',
  'initial-judging',
  'live-assessment',
  'final-judging'
]);

async function access(db, identity, competitionId) {
  if (!validId(competitionId) || identity?.email_verified !== true)
    fail(403, 'A verified judge sign-in is required.');
  const email = String(identity.email || '')
    .trim()
    .toLowerCase();
  const [competition, assignment] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    Judge.ref(db, competitionId, email).get()
  ]);
  if (
    !competition.exists ||
    !assignment.exists ||
    assignment.data().email !== email ||
    assignment.data().active !== true ||
    assignment.data().status !== 'accepted' ||
    !assignment.data().declaredAt
  )
    fail(403, 'An accepted judging appointment is required for this competition.');
  if (!judgingStages.has(competition.data().status))
    fail(409, 'Judging is not open for this competition.');
  return { competition: competition.data(), email, judgeId: Judge.digest(email) };
}
function publicPacket(doc) {
  const row = doc.data();
  return {
    id: doc.id,
    reference: row.reference,
    title: row.title,
    description: row.description,
    hasImage: !!row.imageFieldId
  };
}
async function list(db, identity, competitionId) {
  const { competition, judgeId } = await access(db, identity, competitionId);
  const [packets, scores] = await Promise.all([
    db.collection(packetPath(competitionId)).limit(501).get(),
    db.collection(scorePath(competitionId)).where('judgeId', '==', judgeId).limit(501).get()
  ]);
  if (packets.size > 500 || scores.size > 500)
    fail(
      409,
      'Too many entries for one judging round. Ask the coordinator to divide the competition.'
    );
  const byEntry = new Map(
    scores.docs.map((doc) => [
      doc.data().entryId,
      {
        final: doc.data().final,
        revision: doc.data().revision,
        criteria: doc.data().criteria || {},
        score: doc.data().score ?? null,
        pass: doc.data().pass ?? null,
        comment: doc.data().comment || ''
      }
    ])
  );
  const entries = await Promise.all(
    packets.docs
      .filter((doc) => doc.data().approved === true)
      .map(async (doc) => {
        const row = doc.data(),
          response = await db.doc('registrationForms/' + row.formId + '/responses/' + doc.id).get();
        if (
          !response.exists ||
          response.data().competitionId !== competitionId ||
          response.data().eligibilityReview?.status !== 'eligible' ||
          response.data().eligibilityReview?.revision !== row.entryReviewRevision
        )
          return null;
        return { ...publicPacket(doc), assessment: byEntry.get(doc.id) || null };
      })
  );
  return {
    competitionName: competition.config.name,
    method: competition.config.assessment.method,
    criteria: competition.config.assessment.criteria,
    entries: entries.filter(Boolean)
  };
}
function clean(config, input) {
  const method = config.assessment.method,
    comment = input.comment;
  if (typeof comment !== 'string' || comment.length > 2000 || typeof input.final !== 'boolean')
    fail(400, 'Check the assessment and comment.');
  const result = {
    comment: comment.trim(),
    final: input.final,
    criteria: {},
    score: null,
    pass: null
  };
  if (['weighted', 'combined'].includes(method)) {
    for (const item of config.assessment.criteria) {
      const n = input.criteria?.[item.id];
      if (!Number.isFinite(n) || n < 0 || n > 100)
        fail(400, 'Score every criterion from 0 to 100.');
      result.criteria[item.id] = n;
    }
    if (!config.assessment.criteria.length)
      fail(409, 'The coordinator must configure judging criteria first.');
    Engine.criterionScore(config.assessment.criteria, result.criteria);
  } else if (method === 'pass-fail') {
    if (typeof input.pass !== 'boolean') fail(400, 'Choose pass or fail.');
    result.pass = input.pass;
  } else if (['ranking', 'checklist', 'manual', 'automatic-quiz'].includes(method)) {
    if (!Number.isFinite(input.score) || input.score < 0 || input.score > 100)
      fail(400, 'Choose a score from 0 to 100.');
    result.score = input.score;
  } else fail(409, 'This assessment method is not ready.');
  return result;
}
async function save(db, identity, competitionId, input) {
  if (
    !validId(competitionId) ||
    !validEntry(input?.entryId) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0
  )
    fail(400, 'Choose an entry and current assessment revision.');
  const appointment = await access(db, identity, competitionId),
    value = clean(appointment.competition.config, input);
  const scoreId = createHash('sha256')
    .update(appointment.judgeId + ':' + input.entryId)
    .digest('hex');
  return db.runTransaction(async (tx) => {
    const [currentCompetition, currentJudge, packet, previous] = await Promise.all([
      tx.get(db.doc('competitions/' + competitionId)),
      tx.get(Judge.ref(db, competitionId, appointment.email)),
      tx.get(db.doc(packetPath(competitionId) + '/' + input.entryId)),
      tx.get(db.doc(scorePath(competitionId) + '/' + scoreId))
    ]);
    if (
      !currentCompetition.exists ||
      !judgingStages.has(currentCompetition.data().status) ||
      !currentJudge.exists ||
      currentJudge.data().active !== true ||
      currentJudge.data().status !== 'accepted' ||
      !currentJudge.data().declaredAt
    )
      fail(403, 'Judging access is no longer active.');
    if (!packet.exists || packet.data().approved !== true)
      fail(404, 'Reviewed entry packet is unavailable.');
    const response = await tx.get(
      db.doc('registrationForms/' + packet.data().formId + '/responses/' + input.entryId)
    );
    if (
      !response.exists ||
      response.data().competitionId !== competitionId ||
      response.data().eligibilityReview?.status !== 'eligible' ||
      response.data().eligibilityReview?.revision !== packet.data().entryReviewRevision
    )
      fail(409, 'The entry eligibility changed. Ask the coordinator to review the packet.');
    if ((previous.data()?.revision || 0) !== input.revision)
      fail(409, 'This assessment changed. Reload before saving.');
    if (previous.exists && previous.data().final === true)
      fail(409, 'A final assessment is locked. Ask the coordinator for an audited correction.');
    const stamp = new Date().toISOString(),
      record = {
        competitionId,
        entryId: input.entryId,
        judgeId: appointment.judgeId,
        method: appointment.competition.config.assessment.method,
        packetRevision: packet.data().revision,
        ...value,
        revision: input.revision + 1,
        updatedAt: stamp,
        createdAt: previous.data()?.createdAt || stamp
      };
    tx.set(db.doc(scorePath(competitionId) + '/' + scoreId), record);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-assessment',
      entityId: scoreId,
      competitionId,
      action: value.final
        ? 'competition.assessment_finalised'
        : 'competition.assessment_draft_saved',
      userId: identity.uid,
      userEmail: appointment.email,
      timestamp: stamp,
      entryId: input.entryId,
      revision: record.revision
    });
    return {
      assessment: {
        final: record.final,
        revision: record.revision,
        criteria: record.criteria,
        score: record.score,
        pass: record.pass,
        comment: record.comment
      }
    };
  });
}
async function image(db, identity, competitionId, entryId) {
  if (!validId(competitionId) || !validEntry(entryId)) fail(400, 'Choose a valid reviewed entry.');
  await access(db, identity, competitionId);
  const packet = await db.doc(packetPath(competitionId) + '/' + entryId).get();
  if (!packet.exists || packet.data().approved !== true || !packet.data().imageFieldId)
    fail(404, 'Reviewed entry image is unavailable.');
  const row = packet.data(),
    source = await db.doc('registrationForms/' + row.formId + '/responses/' + entryId).get();
  if (
    !source.exists ||
    source.data().competitionId !== competitionId ||
    source.data().eligibilityReview?.status !== 'eligible' ||
    source.data().eligibilityReview?.revision !== row.entryReviewRevision
  )
    fail(404, 'Reviewed entry image is unavailable.');
  const bytes = await EntryReview.file(db, competitionId, row.formId, entryId, row.imageFieldId);
  const sharp = require('sharp');
  return sharp(bytes, { limitInputPixels: 40000000 })
    .rotate()
    .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}
module.exports = { access, list, save, image, clean, judgingStages };
