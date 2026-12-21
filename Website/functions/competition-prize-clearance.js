'use strict';
const Deliverables = require('./competition-deliverables');
const { OWNER_EMAIL } = require('./adminAccess');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const valid = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validEntry = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const path = (competitionId, entryId, prizeId) =>
  `competitionPrizeClearances/${competitionId}/entries/${entryId}/prizes/${prizeId}`;
const stages = new Set(['results-published', 'award-distribution', 'completed', 'archived']);

async function list(db, actor, competitionId, entryId, canManage) {
  if (!valid(competitionId) || !validEntry(entryId)) fail(400, 'Choose a winning entry.');
  const competition = await db.doc('competitions/' + competitionId).get();
  if (!competition.exists || !canManage(actor, competition.data()))
    fail(404, 'Competition not found.');
  if (!stages.has(competition.data().status))
    fail(409, 'Results must be published before prize review.');
  await Deliverables.winner(db, null, competitionId, entryId);
  const deliverables = await Deliverables.list(db, null, competitionId, entryId);
  const prizes = competition.data().config.prizes || [];
  const records = await Promise.all(
    prizes.map((prize) => db.doc(path(competitionId, entryId, prize.id)).get())
  );
  return {
    allRequiredApproved: deliverables.allRequiredApproved,
    items: prizes.map((prize, index) => ({
      id: prize.id,
      name: prize.name,
      type: prize.type,
      value: prize.value,
      conditions: prize.conditions,
      status: records[index].data()?.status || 'pending',
      revision: records[index].data()?.revision || 0,
      note: records[index].data()?.note || '',
      reviewedAt: records[index].data()?.reviewedAt || null
    }))
  };
}

async function record(
  db,
  actor,
  competitionId,
  entryId,
  prizeId,
  { revision, status, note, conditionsReviewed },
  canManage
) {
  if (actor?.email !== OWNER_EMAIL)
    fail(403, 'Only the MWA Super Admin can clear prize conditions.');
  if (
    !valid(competitionId) ||
    !validEntry(entryId) ||
    !valid(prizeId) ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !['cleared', 'withheld'].includes(status) ||
    typeof note !== 'string' ||
    !note.trim() ||
    note.length > 1000 ||
    (status === 'cleared' && conditionsReviewed !== true)
  )
    fail(400, 'Choose a prize decision, current revision and review note.');
  const target = db.doc(path(competitionId, entryId, prizeId));
  return db.runTransaction(async (tx) => {
    const competitionRef = db.doc('competitions/' + competitionId),
      resultRef = db.doc('competitionResults/' + competitionId),
      packetRef = db.doc('competitionJudgingPackets/' + competitionId + '/entries/' + entryId);
    const [competition, result, packet, prior] = await Promise.all([
      tx.get(competitionRef),
      tx.get(resultRef),
      tx.get(packetRef),
      tx.get(target)
    ]);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(404, 'Competition not found.');
    if (
      !['results-published', 'award-distribution'].includes(competition.data().status) ||
      !result.exists ||
      !result.data().approvedAt ||
      !(result.data().selectedWinnerEntryIds || [result.data().selectedWinnerEntryId]).includes(
        entryId
      ) ||
      !packet.exists ||
      !packet.data().approved
    )
      fail(409, 'This is no longer an active approved winning entry.');
    const prize = competition.data().config.prizes?.find((row) => row.id === prizeId);
    if (!prize) fail(404, 'Prize not found.');
    const entry = await tx.get(
      db.doc('registrationForms/' + packet.data().formId + '/responses/' + entryId)
    );
    if (
      !entry.exists ||
      entry.data().competitionId !== competitionId ||
      entry.data().eligibilityReview?.status !== 'eligible' ||
      entry.data().eligibilityReview?.revision !== packet.data().entryReviewRevision
    )
      fail(409, 'Winner eligibility changed. Review the result before clearing a prize.');
    if ((prior.data()?.revision || 0) !== revision)
      fail(409, 'Prize review changed. Refresh before saving.');
    const requirements =
      competition.data().config.deliverables?.filter((item) => item.required) || [];
    if (status === 'cleared' && requirements.length) {
      const submitted = await Promise.all(
        requirements.map((item) =>
          tx.get(
            db.doc(`competitionDeliverables/${competitionId}/entries/${entryId}/items/${item.id}`)
          )
        )
      );
      if (submitted.some((item) => item.data()?.status !== 'approved'))
        fail(409, 'Approve every required winner deliverable before clearing prize conditions.');
    }
    const stamp = new Date().toISOString(),
      update = {
        competitionId,
        entryId,
        prizeId,
        status,
        note: note.trim(),
        conditionsSnapshot: prize.conditions || '',
        conditionsReviewed: status === 'cleared',
        revision: revision + 1,
        reviewedAt: stamp,
        reviewedBy: actor.uid
      };
    tx.set(target, update);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-prize-clearance',
      entityId: prizeId,
      competitionId,
      entryId,
      action: 'competition.prize_' + status,
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      from: prior.data()?.status || 'pending',
      to: status,
      revision: update.revision
    });
    return { status: update.status, revision: update.revision, reviewedAt: stamp };
  });
}
module.exports = { list, record };
