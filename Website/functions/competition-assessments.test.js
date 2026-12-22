'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const A = require('./competition-assessments');
const Judge = require('./competition-judge-registration');
const entryId = 'a'.repeat(64),
  id = 'contest',
  email = 'judge@example.org';
const config = {
  name: 'Logo',
  assessment: {
    method: 'weighted',
    criteria: [
      { id: 'identity', name: 'Identity', weight: 60 },
      { id: 'design', name: 'Design', weight: 40 }
    ]
  }
};
function harness() {
  const records = new Map([
    ['competitions/' + id, { status: 'initial-judging', config }],
    [
      'competitionJudgeAssignments/' + id + '/judges/' + Judge.digest(email),
      { email, active: true, status: 'accepted', declaredAt: '2026-11-30' }
    ],
    [
      'competitionJudgingPackets/' + id + '/entries/' + entryId,
      {
        approved: true,
        formId: 'form',
        reference: 'MWA-1',
        title: 'Entry A',
        description: 'A reviewed anonymous logo',
        imageFieldId: 'logo',
        revision: 1,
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
  });
  const db = {
    doc: (path) => ({ path, get: async () => snap(path) }),
    collection: (path) => ({
      doc: () => db.doc(path + '/audit-' + Math.random()),
      limit: (max) => ({
        get: async () => {
          const docs = [...records.keys()]
            .filter((key) => key.startsWith(path + '/'))
            .slice(0, max)
            .map(snap);
          return { size: docs.length, docs };
        }
      }),
      where: (field, operator, value) => ({
        limit: (max) => ({
          get: async () => {
            const docs = [...records.keys()]
              .filter((key) => key.startsWith(path + '/') && records.get(key)?.[field] === value)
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
        set: (ref, value) => records.set(ref.path, value),
        create: (ref, value) => records.set(ref.path, value)
      })
  };
  return { db, records };
}
const identity = { uid: 'judge-uid', email, email_verified: true };
test('only accepted judge sees approved anonymous packets and saves a locked final score', async () => {
  const { db, records } = harness();
  const listed = await A.list(db, identity, id);
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].title, 'Entry A');
  assert.equal(JSON.stringify(listed).includes('judge@example.org'), false);
  const input = {
    entryId,
    revision: 0,
    criteria: { identity: 85, design: 75 },
    comment: 'Good',
    final: false
  };
  const draft = await A.save(db, identity, id, input);
  assert.equal(draft.assessment.revision, 1);
  const final = await A.save(db, identity, id, { ...input, revision: 1, final: true });
  assert.equal(final.assessment.final, true);
  await assert.rejects(
    A.save(db, identity, id, { ...input, revision: 2 }),
    (error) => error.status === 409
  );
  assert.equal(
    [...records.values()].some((row) => row.action === 'competition.assessment_finalised'),
    true
  );
});
test('revoked, conflicted and unpublished judges cannot see or score packets', async () => {
  const { db, records } = harness(),
    judgeKey = 'competitionJudgeAssignments/' + id + '/judges/' + Judge.digest(email);
  records.set(judgeKey, { ...records.get(judgeKey), status: 'conflict-review' });
  await assert.rejects(A.list(db, identity, id), (error) => error.status === 403);
  records.set(judgeKey, { ...records.get(judgeKey), status: 'accepted' });
  records.set('competitions/' + id, { status: 'eligibility-review', config });
  await assert.rejects(A.list(db, identity, id), (error) => error.status === 409);
  await assert.rejects(
    A.list(db, { ...identity, email_verified: false }, id),
    (error) => error.status === 403
  );
});
test('weighted assessment requires each configured criterion and exact current revision', async () => {
  const { db } = harness();
  await assert.rejects(
    A.save(db, identity, id, {
      entryId,
      revision: 0,
      criteria: { identity: 80 },
      comment: '',
      final: true
    }),
    (error) => error.status === 400
  );
  await assert.rejects(
    A.save(db, identity, id, {
      entryId,
      revision: 0,
      criteria: { identity: 101, design: 70 },
      comment: '',
      final: true
    }),
    (error) => error.status === 400
  );
  await assert.rejects(
    A.save(db, identity, id, {
      entryId,
      revision: 1,
      criteria: { identity: 80, design: 70 },
      comment: '',
      final: true
    }),
    (error) => error.status === 409
  );
});
test('a later eligibility reversal blocks assessment of an older approved packet', async () => {
  const { db, records } = harness();
  records.set('registrationForms/form/responses/' + entryId, {
    competitionId: id,
    eligibilityReview: { status: 'ineligible', revision: 3 }
  });
  assert.equal((await A.list(db, identity, id)).entries.length, 0);
  await assert.rejects(
    A.save(db, identity, id, {
      entryId,
      revision: 0,
      criteria: { identity: 80, design: 80 },
      comment: '',
      final: true
    }),
    (error) => error.status === 409
  );
  await assert.rejects(A.image(db, identity, id, entryId), (error) => error.status === 404);
});
