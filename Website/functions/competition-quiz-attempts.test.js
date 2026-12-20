'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Q = require('./competition-quiz-attempts');
function fixture() {
  const rows = new Map(),
    snap = (ref) => ({ exists: rows.has(ref.path), data: () => rows.get(ref.path) }),
    db = {
      doc: (path) => ({ path, id: path.split('/').at(-1) }),
      runTransaction: async (work) =>
        work({
          get: async (ref) => snap(ref),
          set: (ref, value) => rows.set(ref.path, value),
          update: (ref, value) => rows.set(ref.path, { ...rows.get(ref.path), ...value })
        })
    };
  return { db, rows, participantRef: db.doc('_competitionParticipantIndex/' + 'a'.repeat(64)) };
}
const config = {
  method: 'online-assessment',
  quiz: { timeLimitMinutes: 20 },
  eligibility: { maxEntries: 2 }
};
test('opening again retains the original deadline; form switching cannot reset it', async () => {
  const { db, participantRef } = fixture(),
    first = await Q.start(db, 'competition', 'quiz-one', participantRef, config),
    second = await Q.start(db, 'competition', 'quiz-one', participantRef, config);
  assert.equal(second.deadlineAt, first.deadlineAt);
  assert.equal(second.attemptNo, 1);
  await assert.rejects(
    Q.start(db, 'competition', 'quiz-two', participantRef, config),
    (error) => error.status === 409
  );
});
test('expired attempts use the budget and a third attempt is denied', async () => {
  const { db, rows, participantRef } = fixture();
  await Q.start(db, 'competition', 'quiz-one', participantRef, config);
  const ref = Q.attemptRef(db, 'competition', participantRef.id),
    row = rows.get(ref.path);
  rows.set(ref.path, { ...row, active: { ...row.active, deadlineAt: Date.now() - 1 } });
  const next = await Q.start(db, 'competition', 'quiz-one', participantRef, config);
  assert.equal(next.attemptNo, 2);
  const updated = rows.get(ref.path);
  rows.set(ref.path, { ...updated, active: { ...updated.active, deadlineAt: Date.now() - 1 } });
  await assert.rejects(
    Q.start(db, 'competition', 'quiz-one', participantRef, config),
    (error) => error.status === 409
  );
});
test('submission checks the server deadline and marks the attempt consumed', async () => {
  const { db, rows, participantRef } = fixture();
  await Q.start(db, 'competition', 'quiz-one', participantRef, config);
  await db.runTransaction(async (tx) => {
    const record = await Q.getForSubmit(
      tx,
      db,
      'competition',
      'quiz-one',
      participantRef,
      config,
      Date.now()
    );
    Q.finish(tx, record, Date.now());
  });
  await assert.rejects(
    db.runTransaction((tx) =>
      Q.getForSubmit(tx, db, 'competition', 'quiz-one', participantRef, config, Date.now())
    ),
    (error) => error.status === 410
  );
  const next = await Q.start(db, 'competition', 'quiz-one', participantRef, config);
  assert.equal(next.attemptNo, 2);
  const ref = Q.attemptRef(db, 'competition', participantRef.id);
  rows.get(ref.path).active.deadlineAt = Date.now() - 1;
  await assert.rejects(
    db.runTransaction((tx) =>
      Q.getForSubmit(tx, db, 'competition', 'quiz-one', participantRef, config, Date.now())
    ),
    (error) => error.status === 410
  );
});
