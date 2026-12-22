'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const R = require('./competition-results');
const M = require('./competition-model');
const logo = M.cleanConfig(require('./fixtures/logo-design-2026-2027.draft.json'));
const id = 'contest',
  a = 'a'.repeat(64),
  b = 'b'.repeat(64),
  owner = { uid: 'owner', email: 'admin@muhammadiwelfare.org.au' };
function harness() {
  const records = new Map([
    [
      'competitions/' + id,
      { status: 'awaiting-approval', config: logo, configVersion: 1, revision: 3 }
    ],
    ['competitionJudgeAssignments/' + id + '/judges/judge1', { active: true, status: 'accepted' }]
  ]);
  for (const entryId of [a, b]) {
    records.set('competitionJudgingPackets/' + id + '/entries/' + entryId, {
      approved: true,
      formId: 'form',
      entryReviewRevision: 2,
      revision: 1,
      title: 'Entry ' + entryId[0].toUpperCase()
    });
    records.set('registrationForms/form/responses/' + entryId, {
      competitionId: id,
      eligibilityReview: { status: 'eligible', revision: 2 }
    });
    records.set('competitionAssessments/' + id + '/scores/' + entryId, {
      entryId,
      judgeId: 'judge1',
      final: true,
      packetRevision: 1,
      criteria: Object.fromEntries(
        logo.assessment.criteria.map((c) => [c.id, entryId === a ? 80 : 70])
      )
    });
  }
  records.set('competitionVotes/' + id + '/ballots/voter1', { entryId: a, valid: true });
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: records.has(path),
    data: () => records.get(path)
  });
  function collection(path, filters = []) {
    return {
      doc: () => db.doc(path + '/audit-' + Math.random()),
      where: (field, op, value) => collection(path, [...filters, [field, value]]),
      limit: (max) => ({
        get: async () => {
          const docs = [...records.keys()]
            .filter(
              (key) =>
                key.startsWith(path + '/') &&
                !key.slice(path.length + 1).includes('/') &&
                filters.every(([field, value]) => records.get(key)?.[field] === value)
            )
            .slice(0, max)
            .map(snap);
          return { size: docs.length, docs };
        }
      }),
      count: () => ({
        get: async () => {
          const rows = [...records.keys()].filter(
            (key) =>
              key.startsWith(path + '/') &&
              filters.every(([field, value]) => records.get(key)?.[field] === value)
          );
          return { data: () => ({ count: rows.length }) };
        }
      })
    };
  }
  const db = {
    doc: (path) => ({ path, get: async () => snap(path) }),
    collection,
    runTransaction: async (work) =>
      work({
        get: async (ref) => snap(ref.path),
        set: (ref, value) => records.set(ref.path, value),
        update: (ref, value) => records.set(ref.path, { ...records.get(ref.path), ...value }),
        create: (ref, value) => records.set(ref.path, value)
      })
  };
  return { db, records };
}
test('results calculate from accepted final judging and verified ballots, then require owner approval', async () => {
  const { db, records } = harness();
  const preview = await R.savePreview(db, owner, id, 3, () => true);
  assert.equal(preview.result.rows.length, 2);
  assert.equal(preview.result.rows[0].entryId, a);
  assert.equal(preview.result.approvedAt, null);
  await assert.rejects(
    R.approve(
      db,
      { uid: 'other', email: 'other@example.org' },
      id,
      { digest: preview.result.digest, reason: '' },
      owner.email
    ),
    (error) => error.status === 403
  );
  const approved = await R.approve(
    db,
    owner,
    id,
    { digest: preview.result.digest, selectedWinnerEntryIds: [a], reason: '' },
    owner.email
  );
  assert.ok(approved.result.approvedAt);
  await assert.rejects(R.current(db, id, true), (error) => error.status === 404);
  records.set('competitions/' + id, {
    ...records.get('competitions/' + id),
    status: 'results-published'
  });
  assert.equal((await R.current(db, id, true)).winnerEntryId, a);
  records.set('competitions/' + id, { ...records.get('competitions/' + id), status: 'archived' });
  assert.equal((await R.current(db, id, true)).rows[0].title, 'Entry A');
});
test('category entries rank separately and require a winner in each category', async () => {
  const { db, records } = harness();
  const config = {
    ...logo,
    categories: [
      { id: 'adults', name: 'Adults' },
      { id: 'children', name: 'Children' }
    ]
  };
  records.set('competitions/' + id, { ...records.get('competitions/' + id), config });
  for (const [entryId, categoryId] of [
    [a, 'adults'],
    [b, 'children']
  ]) {
    const path = 'competitionJudgingPackets/' + id + '/entries/' + entryId;
    records.set(path, { ...records.get(path), categoryId });
  }
  const preview = await R.savePreview(db, owner, id, 3, () => true);
  assert.equal(preview.result.groups.length, 2);
  assert.deepEqual(
    preview.result.groups.map((group) => group.rows[0].rank),
    [1, 1]
  );
  await assert.rejects(
    R.approve(
      db,
      owner,
      id,
      { digest: preview.result.digest, selectedWinnerEntryIds: [a], reason: '' },
      owner.email
    ),
    (error) => error.status === 400
  );
  const approved = await R.approve(
    db,
    owner,
    id,
    { digest: preview.result.digest, selectedWinnerEntryIds: [a, b], reason: '' },
    owner.email
  );
  assert.deepEqual(approved.result.selectedWinnerEntryIds, [a, b]);
  records.set('competitions/' + id, {
    ...records.get('competitions/' + id),
    status: 'results-published'
  });
  assert.deepEqual(
    (await R.current(db, id, true)).rows.map((row) => row.categoryName),
    ['Adults', 'Children']
  );
});
test('edited judging packets require a fresh final score before results can be calculated', async () => {
  const { db, records } = harness(),
    path = 'competitionJudgingPackets/' + id + '/entries/' + a;
  records.set(path, { ...records.get(path), revision: 2 });
  await assert.rejects(R.calculate(db, id), /Minimum completed assessments/);
});
test('an invalidated ballot forces a fresh result calculation before approval', async () => {
  const { db, records } = harness(),
    preview = await R.savePreview(db, owner, id, 3, () => true);
  records.set('competitionResults/' + id, {
    ...records.get('competitionResults/' + id),
    invalidatedAt: '2026-11-30T00:00:00Z'
  });
  await assert.rejects(
    R.approve(
      db,
      owner,
      id,
      { digest: preview.result.digest, selectedWinnerEntryIds: [a], reason: '' },
      owner.email
    ),
    (error) => error.status === 409
  );
  const fresh = await R.savePreview(db, owner, id, 3, () => true);
  assert.equal(fresh.result.invalidatedAt, undefined);
  assert.equal(records.get('competitionResults/' + id).invalidatedAt, null);
  assert.ok(
    (
      await R.approve(
        db,
        owner,
        id,
        { digest: fresh.result.digest, selectedWinnerEntryIds: [a], reason: '' },
        owner.email
      )
    ).result.approvedAt
  );
});
test('a ballot change during result calculation rejects the stale preview', async () => {
  const { db, records } = harness(),
    original = db.runTransaction;
  db.runTransaction = async (work) => {
    records.set('competitions/' + id, { ...records.get('competitions/' + id), voteRevision: 1 });
    return original(work);
  };
  await assert.rejects(
    R.savePreview(db, owner, id, 3, () => true),
    (error) => error.status === 409
  );
});

test('a no-award outcome requires a reason and publishes no rankings or private note', async () => {
  const { db, records } = harness();
  const preview = await R.savePreview(db, owner, id, 3, () => true);
  const proposal = { digest: preview.result.digest, noAward: true };
  await assert.rejects(
    R.approve(db, owner, id, { ...proposal, reason: '' }, owner.email),
    (error) => error.status === 400
  );
  const reason = 'The committee did not find a design to the required standard.';
  const approved = await R.approve(db, owner, id, { ...proposal, reason }, owner.email);
  assert.deepEqual(approved.result.selectedWinnerEntryIds, []);
  assert.equal(approved.result.approvalReason, reason);
  records.set('competitions/' + id, {
    ...records.get('competitions/' + id),
    status: 'results-published'
  });
  assert.deepEqual(await R.current(db, id, true), {
    noAward: true,
    rows: [],
    winnerEntryId: null,
    winnerEntryIds: []
  });
});
