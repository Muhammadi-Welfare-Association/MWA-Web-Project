'use strict';
const { createHash } = require('node:crypto');
const EntryReview = require('./competition-entry-review');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validEntry = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const packetPath = (id) => 'competitionJudgingPackets/' + id + '/entries';
const votePath = (id) => 'competitionVotes/' + id + '/ballots';
function active(record, now = Date.now()) {
  if (
    !record?.publicVisibility ||
    record.status !== 'community-voting' ||
    record.config?.voting?.enabled !== true
  )
    fail(409, 'Voting is not open.');
  if (
    !['one-per-person', 'verified-public'].includes(record.config.voting.method) ||
    record.config.voting.limit !== 1 ||
    record.config.voting.verification !== true
  )
    fail(409, 'This voting method needs additional setup.');
  const start = Date.parse(record.config.schedule?.votingOpen),
    end = Date.parse(record.config.schedule?.votingClose);
  if (!Number.isFinite(start) || !Number.isFinite(end) || now < start || now >= end)
    fail(409, 'Voting is outside the scheduled period.');
}
async function list(db, competitionId) {
  if (!validId(competitionId)) fail(400, 'Choose a competition.');
  const competition = await db.doc('competitions/' + competitionId).get();
  if (!competition.exists) fail(404, 'Competition not found.');
  active(competition.data());
  const packets = await db.collection(packetPath(competitionId)).limit(501).get();
  if (packets.size > 500) fail(409, 'Too many entries for one voting round.');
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
        return {
          id: doc.id,
          reference: row.reference,
          title: row.title,
          description: row.description,
          hasImage: !!row.imageFieldId
        };
      })
  );
  return { competitionName: competition.data().config.name, entries: entries.filter(Boolean) };
}
async function cast(db, identity, competitionId, entryId) {
  if (!validId(competitionId) || !validEntry(entryId)) fail(400, 'Choose a valid entry.');
  if (
    identity?.email_verified !== true ||
    typeof identity.email !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity.email)
  )
    fail(403, 'Verify your email before voting.');
  const email = identity.email.trim().toLowerCase(),
    voterId = createHash('sha256').update(email).digest('hex');
  const ballotRef = db.doc(votePath(competitionId) + '/' + voterId);
  return db.runTransaction(async (tx) => {
    const [competition, packet, previous] = await Promise.all([
      tx.get(db.doc('competitions/' + competitionId)),
      tx.get(db.doc(packetPath(competitionId) + '/' + entryId)),
      tx.get(ballotRef)
    ]);
    if (!competition.exists) fail(404, 'Competition not found.');
    active(competition.data());
    if (previous.exists) fail(409, 'This verified email has already voted in this competition.');
    if (!packet.exists || packet.data().approved !== true)
      fail(404, 'This entry is not available for voting.');
    const entry = await tx.get(
      db.doc('registrationForms/' + packet.data().formId + '/responses/' + entryId)
    );
    if (
      !entry.exists ||
      entry.data().competitionId !== competitionId ||
      entry.data().eligibilityReview?.status !== 'eligible' ||
      entry.data().eligibilityReview?.revision !== packet.data().entryReviewRevision
    )
      fail(409, 'This entry is no longer eligible for voting.');
    const stamp = new Date().toISOString();
    tx.create(ballotRef, {
      competitionId,
      entryId,
      voterId,
      verifiedMethod: 'firebase-email',
      createdAt: stamp,
      valid: true
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-vote',
      entityId: voterId,
      competitionId,
      action: 'competition.vote_cast',
      userId: identity.uid,
      userEmail: email,
      timestamp: stamp,
      entryId
    });
    return { recorded: true, reference: packet.data().reference };
  });
}
async function reviewBallots(db, competitionId, after = '') {
  if (!validId(competitionId)) fail(400, 'Choose a competition.');
  const competition = await db.doc('competitions/' + competitionId).get();
  if (!competition.exists) fail(404, 'Competition not found.');
  const collection = db.collection(votePath(competitionId));
  let query = collection.orderBy('createdAt', 'desc');
  if (after) {
    if (!/^[a-f0-9]{64}$/.test(after)) fail(400, 'Choose a valid ballot page.');
    const cursor = await collection.doc(after).get();
    if (!cursor.exists) fail(404, 'Ballot page not found.');
    query = query.startAfter(cursor);
  }
  const snap = await query.limit(51).get();
  return {
    items: snap.docs
      .slice(0, 50)
      .map((doc) => ({
        id: doc.id,
        entryId: doc.data().entryId,
        createdAt: doc.data().createdAt,
        valid: doc.data().valid === true,
        invalidationReason: doc.data().invalidationReason || ''
      })),
    next: snap.size > 50 ? snap.docs[49].id : null
  };
}
async function invalidate(db, actor, competitionId, ballotId, reason, canManage) {
  if (
    !validId(competitionId) ||
    typeof ballotId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(ballotId) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 1000
  )
    fail(400, 'Choose a ballot and explain why it is invalid.');
  return db.runTransaction(async (tx) => {
    const competitionRef = db.doc('competitions/' + competitionId),
      competition = await tx.get(competitionRef),
      ballotRef = db.doc(votePath(competitionId) + '/' + ballotId),
      ballot = await tx.get(ballotRef),
      resultRef = db.doc('competitionResults/' + competitionId),
      result = await tx.get(resultRef);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(403, 'Competition Management access is required.');
    if (
      !['community-voting', 'final-judging', 'awaiting-approval'].includes(
        competition.data().status
      ) ||
      (result.exists && result.data().approvedAt)
    )
      fail(409, 'Approved or closed results cannot be changed through vote review.');
    if (
      !ballot.exists ||
      ballot.data().competitionId !== competitionId ||
      ballot.data().valid !== true
    )
      fail(409, 'This ballot is no longer valid.');
    const stamp = new Date().toISOString();
    tx.update(ballotRef, {
      valid: false,
      invalidationReason: reason.trim(),
      invalidatedAt: stamp,
      invalidatedBy: actor.uid
    });
    tx.update(competitionRef, { voteRevision: (competition.data().voteRevision || 0) + 1 });
    if (result.exists) tx.update(resultRef, { invalidatedAt: stamp });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-vote',
      entityId: ballotId,
      competitionId,
      action: 'competition.vote_invalidated',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      entryId: ballot.data().entryId,
      reason: reason.trim()
    });
    return { valid: false, invalidatedAt: stamp, resultRecalculationRequired: result.exists };
  });
}
async function image(db, competitionId, entryId) {
  if (!validId(competitionId) || !validEntry(entryId)) fail(400, 'Choose a valid entry.');
  const competition = await db.doc('competitions/' + competitionId).get();
  if (!competition.exists) fail(404, 'Competition not found.');
  active(competition.data());
  const packet = await db.doc(packetPath(competitionId) + '/' + entryId).get();
  if (!packet.exists || packet.data().approved !== true || !packet.data().imageFieldId)
    fail(404, 'Reviewed entry image unavailable.');
  const row = packet.data(),
    entry = await db.doc('registrationForms/' + row.formId + '/responses/' + entryId).get();
  if (
    !entry.exists ||
    entry.data().competitionId !== competitionId ||
    entry.data().eligibilityReview?.status !== 'eligible' ||
    entry.data().eligibilityReview?.revision !== row.entryReviewRevision
  )
    fail(404, 'Reviewed entry image unavailable.');
  const bytes = await EntryReview.file(db, competitionId, row.formId, entryId, row.imageFieldId);
  return require('sharp')(bytes, { limitInputPixels: 40000000 })
    .rotate()
    .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
}
module.exports = { active, list, cast, reviewBallots, invalidate, image };
