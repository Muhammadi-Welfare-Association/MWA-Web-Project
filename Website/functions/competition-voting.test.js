'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const V = require('./competition-voting');
const id = 'contest',
  entryId = 'a'.repeat(64),
  email = 'voter@example.org',
  identity = { uid: 'voter', email, email_verified: true };
function harness() {
  const now = Date.now(),
    records = new Map([
      [
        'competitions/' + id,
        {
          publicVisibility: true,
          status: 'community-voting',
          config: {
            name: 'Logo',
            voting: { enabled: true, method: 'one-per-person', limit: 1, verification: true },
            schedule: {
              votingOpen: new Date(now - 86400000).toISOString(),
              votingClose: new Date(now + 86400000).toISOString()
            }
          }
        }
      ],
      [
        'competitionJudgingPackets/' + id + '/entries/' + entryId,
        {
          approved: true,
          formId: 'form',
          reference: 'MWA-1',
          title: 'Entry A',
          description: 'Reviewed',
          imageFieldId: '',
          entryReviewRevision: 2
        }
      ],
      [
        'registrationForms/form/responses/' + entryId,
        { competitionId: id, eligibilityReview: { status: 'eligible', revision: 2 } }
      ]
    ]);
  const snap = (path) => ({
      id: path.split('/').at(-1),
      exists: records.has(path),
      data: () => records.get(path)
    }),
    db = {
      doc: (path) => ({ path, get: async () => snap(path) }),
      collection: (path) => ({
        doc: (id = 'audit-' + Math.random()) => db.doc(path + '/' + id),
        limit: (max) => ({
          get: async () => {
            const docs = [...records.keys()]
              .filter((key) => key.startsWith(path + '/'))
              .slice(0, max)
              .map(snap);
            return { size: docs.length, docs };
          }
        }),
        orderBy: () => ({
          limit: (max) => ({
            get: async () => {
              const docs = [...records.keys()]
                .filter((key) => key.startsWith(path + '/'))
                .slice(0, max)
                .map(snap);
              return { size: docs.length, docs };
            }
          })
        })
      }),
      runTransaction: async (work) =>
        work({
          get: async (ref) => snap(ref.path),
          create: (ref, data) => records.set(ref.path, data),
          update: (ref, data) => records.set(ref.path, { ...records.get(ref.path), ...data })
        })
    };
  return { db, records };
}
test('a verified visitor votes once for a reviewed eligible entry', async () => {
  const { db } = harness();
  assert.equal((await V.list(db, id)).entries.length, 1);
  assert.equal((await V.cast(db, identity, id, entryId)).recorded, true);
  await assert.rejects(V.cast(db, identity, id, entryId), (error) => error.status === 409);
  await assert.rejects(
    V.cast(db, { ...identity, email_verified: false }, id, entryId),
    (error) => error.status === 403
  );
});
test('closed vote and reversed eligibility cannot be cast', async () => {
  const { db, records } = harness();
  const contest = records.get('competitions/' + id);
  records.set('competitions/' + id, { ...contest, status: 'final-judging' });
  await assert.rejects(V.list(db, id), (error) => error.status === 409);
  records.set('competitions/' + id, contest);
  records.set('registrationForms/form/responses/' + entryId, {
    competitionId: id,
    eligibilityReview: { status: 'ineligible', revision: 3 }
  });
  assert.equal((await V.list(db, id)).entries.length, 0);
  await assert.rejects(V.cast(db, identity, id, entryId), (error) => error.status === 409);
});
test('coordinator invalidation is audited and makes a result preview stale', async () => {
  const { db, records } = harness();
  await V.cast(db, identity, id, entryId);
  const ballotId = require('node:crypto').createHash('sha256').update(email).digest('hex');
  records.set('competitionResults/' + id, { approvedAt: null, digest: 'preview' });
  const list = await V.reviewBallots(db, id);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].id, ballotId);
  const actor = { uid: 'coordinator', email: 'coordinator@example.org' };
  const decided = await V.invalidate(
    db,
    actor,
    id,
    ballotId,
    'Duplicate identity evidence reviewed',
    () => true
  );
  assert.equal(decided.resultRecalculationRequired, true);
  assert.equal(records.get('competitionVotes/' + id + '/ballots/' + ballotId).valid, false);
  assert.ok(records.get('competitionResults/' + id).invalidatedAt);
  assert.equal(records.get('competitions/' + id).voteRevision, 1);
  assert.equal([...records.values()].at(-1).action, 'competition.vote_invalidated');
  await assert.rejects(
    V.invalidate(db, actor, id, ballotId, 'Again', () => true),
    (error) => error.status === 409
  );
});
