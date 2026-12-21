'use strict';
const { createHash } = require('node:crypto');
const Engine = require('./competition-engine');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const packetPath = (id) => 'competitionJudgingPackets/' + id + '/entries';
const scorePath = (id) => 'competitionAssessments/' + id + '/scores';
const votePath = (id) => 'competitionVotes/' + id + '/ballots';
const resultPath = (id) => 'competitionResults/' + id;
async function calculate(db, competitionId) {
  if (!validId(competitionId)) fail(400, 'Choose a competition.');
  const competition = await db.doc('competitions/' + competitionId).get();
  if (!competition.exists) fail(404, 'Competition not found.');
  const record = competition.data();
  if (record.status !== 'awaiting-approval')
    fail(409, 'Move the competition to Awaiting Approval before calculating results.');
  const packets = await db
    .collection(packetPath(competitionId))
    .where('approved', '==', true)
    .limit(501)
    .get();
  if (packets.size > 500 || !packets.size)
    fail(409, 'Choose 1 to 500 approved entries for results.');
  const judges = await db
    .collection('competitionJudgeAssignments/' + competitionId + '/judges')
    .limit(101)
    .get();
  if (judges.size > 100) fail(409, 'Too many judges for one result round.');
  const activeJudges = new Set(
    judges.docs
      .filter((doc) => doc.data().active === true && doc.data().status === 'accepted')
      .map((doc) => doc.id)
  );
  const entries = [];
  for (const packet of packets.docs) {
    const row = packet.data(),
      entry = await db.doc('registrationForms/' + row.formId + '/responses/' + packet.id).get();
    if (
      !entry.exists ||
      entry.data().competitionId !== competitionId ||
      entry.data().eligibilityReview?.status !== 'eligible' ||
      entry.data().eligibilityReview?.revision !== row.entryReviewRevision
    )
      continue;
    const scores = await db
      .collection(scorePath(competitionId))
      .where('entryId', '==', packet.id)
      .limit(101)
      .get();
    if (scores.size > 100) fail(409, 'Too many judge assessments for one entry.');
    const assessments = scores.docs
      .map((doc) => doc.data())
      .filter(
        (score) =>
          score.final === true &&
          activeJudges.has(score.judgeId) &&
          score.packetRevision === row.revision
      );
    let votes = 0;
    if (record.config.scoring.voting) {
      const count = await db
        .collection(votePath(competitionId))
        .where('entryId', '==', packet.id)
        .where('valid', '==', true)
        .count()
        .get();
      votes = count.data().count;
    }
    entries.push({
      id: packet.id,
      categoryId: row.categoryId || null,
      eligible: true,
      assessments,
      votes,
      automaticScore: row.automaticScore || 0
    });
  }
  if (!entries.length) fail(409, 'No currently eligible reviewed entries remain.');
  if (
    record.config.categories?.length &&
    entries.some(
      (entry) => !record.config.categories.some((category) => category.id === entry.categoryId)
    )
  )
    fail(409, 'A reviewed entry has no valid competition category.');
  const categories = record.config.categories?.length
    ? record.config.categories.map(({ id, name }) => ({ id, name }))
    : [{ id: 'general', name: 'Overall' }];
  const calculatedAt = new Date().toISOString(),
    groups = [];
  for (const category of categories) {
    const selected = entries.filter((entry) => (entry.categoryId || 'general') === category.id);
    if (!selected.length) continue;
    const result = Engine.calculate(record.config, selected, { calculatedAt });
    groups.push({
      categoryId: category.id,
      name: category.name,
      winnerCount: Math.min(result.winnerCount, result.rows.length),
      requiresTieDecision: result.requiresTieDecision,
      rows: result.rows.map((row) => ({ ...row, categoryId: category.id })),
      digest: result.digest
    });
  }
  if (
    !groups.length ||
    groups.reduce((sum, group) => sum + group.rows.length, 0) !== entries.length
  )
    fail(409, 'A reviewed entry has no valid competition category.');
  const snapshot = {
    calculatedAt,
    voteRevision: record.voteRevision || 0,
    method: record.config.assessment.method,
    weights: {
      judging: record.config.scoring.judging,
      voting: record.config.scoring.voting,
      automatic: record.config.scoring.automatic
    },
    winnerCount: record.config.scoring.winnerCount,
    normalisation: 'votes-relative-to-highest-verified-count-per-category',
    tieRule: record.config.scoring.tieRule,
    requiresTieDecision: groups.some((group) => group.requiresTieDecision),
    groups,
    rows: groups.flatMap((group) => group.rows)
  };
  snapshot.digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return {
    competitionId,
    configVersion: record.configVersion,
    competitionRevision: record.revision,
    ...snapshot
  };
}
async function savePreview(db, actor, competitionId, revision, canManage) {
  const permitted = await db.doc('competitions/' + competitionId).get();
  if (!permitted.exists || !canManage(actor, permitted.data()))
    fail(403, 'Competition Management access is required.');
  const snapshot = await calculate(db, competitionId);
  if (snapshot.competitionRevision !== revision)
    fail(409, 'This competition changed. Reload before calculating.');
  const stamp = new Date().toISOString(),
    ref = db.doc(resultPath(competitionId));
  await db.runTransaction(async (tx) => {
    const [current, previous] = await Promise.all([
      tx.get(db.doc('competitions/' + competitionId)),
      tx.get(ref)
    ]);
    if (
      !current.exists ||
      current.data().status !== 'awaiting-approval' ||
      current.data().revision !== revision ||
      current.data().configVersion !== snapshot.configVersion ||
      (current.data().voteRevision || 0) !== snapshot.voteRevision
    )
      fail(409, 'The competition changed. Recalculate results.');
    if (previous.exists && previous.data().approvedAt)
      fail(409, 'Approved results cannot be replaced.');
    tx.set(ref, {
      ...snapshot,
      approvedAt: null,
      approvedBy: null,
      invalidatedAt: null,
      selectedWinnerEntryId: null,
      selectedWinnerEntryIds: [],
      preparedAt: stamp,
      preparedBy: actor.uid,
      revision: (previous.data()?.revision || 0) + 1
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-result',
      entityId: competitionId,
      competitionId,
      action: 'competition.results_calculated',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      digest: snapshot.digest
    });
  });
  return { result: { ...snapshot, approvedAt: null } };
}
async function approve(
  db,
  actor,
  competitionId,
  { digest, selectedWinnerEntryId, selectedWinnerEntryIds, reason, noAward = false },
  ownerEmail
) {
  if (actor.email !== ownerEmail)
    fail(403, 'Only the MWA Super Admin can approve competition results.');
  if (
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    typeof reason !== 'string' ||
    reason.length > 1000
  )
    fail(400, 'Review the result digest and approval note.');
  return db.runTransaction(async (tx) => {
    const competition = await tx.get(db.doc('competitions/' + competitionId)),
      ref = db.doc(resultPath(competitionId)),
      previous = await tx.get(ref);
    if (
      !competition.exists ||
      competition.data().status !== 'awaiting-approval' ||
      !previous.exists ||
      previous.data().approvedAt
    )
      fail(409, 'Results are not awaiting approval.');
    const result = previous.data();
    if (
      result.invalidatedAt ||
      result.digest !== digest ||
      result.competitionRevision !== competition.data().revision ||
      result.configVersion !== competition.data().configVersion ||
      (result.voteRevision || 0) !== (competition.data().voteRevision || 0)
    )
      fail(409, 'Results changed. Recalculate before approval.');
    if (!noAward && result.requiresTieDecision && !reason.trim())
      fail(400, 'Record how the winner-line tie was resolved.');
    const chosen = Array.isArray(selectedWinnerEntryIds)
      ? selectedWinnerEntryIds
      : selectedWinnerEntryId
        ? [selectedWinnerEntryId]
        : [];
    if (typeof noAward !== 'boolean') fail(400, 'Choose a valid result outcome.');
    if (noAward) {
      if (!competition.data().config.scoring.allowNoAward)
        fail(409, 'The published competition terms do not permit a no-award result.');
      if (chosen.length || !reason.trim())
        fail(400, 'Record the reason for no award and clear any selected winners.');
    } else {
      if (new Set(chosen).size !== chosen.length) fail(400, 'Choose each winner only once.');
      for (const group of result.groups) {
        const groupChosen = chosen.filter((id) => group.rows.some((row) => row.entryId === id)),
          candidates = group.rows.filter((row) => row.rank <= group.winnerCount);
        if (
          groupChosen.length !== group.winnerCount ||
          groupChosen.some((id) => !candidates.some((row) => row.entryId === id))
        )
          fail(400, 'Choose the configured number of winners in each category.');
      }
      if (chosen.length !== result.groups.reduce((sum, group) => sum + group.winnerCount, 0))
        fail(400, 'Choose winners only from the calculated categories.');
    }
    const stamp = new Date().toISOString(),
      updated = {
        noAward,
        approvedAt: stamp,
        approvedBy: actor.uid,
        selectedWinnerEntryId: chosen[0] || null,
        selectedWinnerEntryIds: chosen,
        approvalReason: reason.trim(),
        revision: result.revision + 1
      };
    tx.update(ref, updated);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-result',
      entityId: competitionId,
      competitionId,
      action: 'competition.results_approved',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      digest,
      noAward,
      selectedWinnerEntryIds: chosen,
      reason: updated.approvalReason
    });
    return { result: { ...result, ...updated } };
  });
}
async function current(db, competitionId, publicOnly = false) {
  if (!validId(competitionId)) fail(400, 'Choose a competition.');
  const [competition, snap] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    db.doc(resultPath(competitionId)).get()
  ]);
  if (!competition.exists || !snap.exists) fail(404, 'Results are not available.');
  if (publicOnly) {
    if (
      !['results-published', 'award-distribution', 'completed', 'archived'].includes(
        competition.data().status
      ) ||
      !snap.data().approvedAt
    )
      fail(404, 'Results are not published.');
    if (snap.data().noAward)
      return { noAward: true, rows: [], winnerEntryId: null, winnerEntryIds: [] };
    const rows = await Promise.all(
      snap.data().rows.map(async (row) => {
        const packet = await db.doc(packetPath(competitionId) + '/' + row.entryId).get();
        return {
          entryId: row.entryId,
          rank: row.rank,
          categoryId: row.categoryId,
          categoryName:
            snap.data().groups?.find((group) => group.categoryId === row.categoryId)?.name ||
            'Overall',
          title: packet.exists && packet.data().approved ? packet.data().title : 'Reviewed entry'
        };
      })
    );
    return {
      rows,
      winnerEntryId: snap.data().selectedWinnerEntryId,
      winnerEntryIds:
        snap.data().selectedWinnerEntryIds || [snap.data().selectedWinnerEntryId].filter(Boolean)
    };
  }
  return { result: snap.data() };
}
module.exports = { calculate, savePreview, approve, current };
