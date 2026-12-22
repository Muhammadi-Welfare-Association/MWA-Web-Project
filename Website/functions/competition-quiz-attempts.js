'use strict';
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const attemptRef = (db, competitionId, participantId) =>
  db.doc(`_competitionQuizAttempts/${competitionId}/participants/${participantId}`);
function policy(config) {
  if (config?.method !== 'online-assessment') return null;
  const minutes = config.quiz?.timeLimitMinutes,
    max = config.eligibility?.maxEntries;
  if (
    !Number.isSafeInteger(minutes) ||
    minutes < 1 ||
    minutes > 180 ||
    !Number.isSafeInteger(max) ||
    max < 1 ||
    max > 100
  )
    fail(409, 'Set a quiz time limit and maximum attempts before opening entries.');
  return { minutes, max };
}
async function start(db, competitionId, formId, participantRef, config) {
  const p = policy(config);
  if (!p) return null;
  const ref = attemptRef(db, competitionId, participantRef.id);
  return db.runTransaction(async (tx) => {
    const [current, participant] = await Promise.all([tx.get(ref), tx.get(participantRef)]),
      row = current.data() || {},
      at = Date.now();
    if ((participant.data()?.count || 0) >= p.max)
      fail(409, 'Your quiz attempt limit has been reached.');
    if (row.active && !row.active.submittedAt && row.active.deadlineAt > at) {
      if (row.formId !== formId) fail(409, 'Finish the quiz form already opened for this attempt.');
      return {
        deadlineAt: row.active.deadlineAt,
        attemptNo: row.active.attemptNo,
        attemptsRemaining: p.max - row.attemptsStarted
      };
    }
    if ((row.attemptsStarted || 0) >= p.max) fail(409, 'Your quiz attempt limit has been reached.');
    const active = {
      attemptNo: (row.attemptsStarted || 0) + 1,
      startedAt: at,
      deadlineAt: at + p.minutes * 60000
    };
    tx.set(ref, {
      competitionId,
      formId,
      participantId: participantRef.id,
      attemptsStarted: active.attemptNo,
      active,
      updatedAt: new Date(at).toISOString()
    });
    return {
      deadlineAt: active.deadlineAt,
      attemptNo: active.attemptNo,
      attemptsRemaining: p.max - active.attemptNo
    };
  });
}
function check(active, now) {
  if (
    !active ||
    active.submittedAt ||
    !Number.isFinite(active.deadlineAt) ||
    now > active.deadlineAt
  )
    fail(410, 'This quiz attempt has expired. Start another attempt if available.');
  return active;
}
async function getForSubmit(tx, db, competitionId, formId, participantRef, config, now) {
  if (!policy(config)) return null;
  const ref = attemptRef(db, competitionId, participantRef.id),
    snap = await tx.get(ref);
  if (snap.data()?.formId !== formId)
    fail(410, 'Open this quiz form again with your verified contact.');
  return { ref, active: check(snap.data()?.active, now) };
}
function finish(tx, record, now) {
  if (record)
    tx.update(record.ref, {
      active: { ...record.active, submittedAt: now },
      updatedAt: new Date(now).toISOString()
    });
}
module.exports = { policy, start, check, getForSubmit, finish, attemptRef };
