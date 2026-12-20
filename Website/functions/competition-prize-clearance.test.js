'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Clearance = require('./competition-prize-clearance');
const id = 'contest',
  entryId = 'a'.repeat(64),
  formId = 'entry-form',
  prizeId = 'first';
const owner = { uid: 'owner', email: 'admin@muhammadiwelfare.org.au' },
  coordinator = { uid: 'coordinator', email: 'coordinator@example.invalid' };
const clearancePath = `competitionPrizeClearances/${id}/entries/${entryId}/prizes/${prizeId}`;
function fixture() {
  const rows = new Map([
    [
      'competitions/' + id,
      {
        status: 'results-published',
        config: {
          prizes: [
            {
              id: prizeId,
              name: 'First prize',
              type: 'cash',
              value: 1000,
              conditions: 'Check eligibility and signed agreement.'
            }
          ],
          deliverables: [{ id: 'agreement', name: 'Agreement', required: true, formats: ['pdf'] }]
        }
      }
    ],
    [
      'competitionResults/' + id,
      { approvedAt: '2026-11-30T00:00:00Z', selectedWinnerEntryIds: [entryId] }
    ],
    [
      'competitionJudgingPackets/' + id + '/entries/' + entryId,
      { approved: true, formId, entryReviewRevision: 1 }
    ],
    [
      'registrationForms/' + formId + '/responses/' + entryId,
      { competitionId: id, eligibilityReview: { status: 'eligible', revision: 1 } }
    ]
  ]);
  const snap = (path) => ({ exists: rows.has(path), data: () => rows.get(path) });
  const db = {
    doc: (path) => ({ path, get: async () => snap(path) }),
    collection: (path) => ({ doc: () => db.doc(path + '/audit-' + Math.random()) }),
    runTransaction: async (task) =>
      task({
        get: async (ref) => snap(ref.path),
        set: (ref, value) => rows.set(ref.path, value),
        create: (ref, value) => rows.set(ref.path, value)
      })
  };
  return { db, rows };
}
const canManage = () => true;
const request = (revision, status = 'cleared') => ({
  revision,
  status,
  note: 'Reviewed conditions and evidence',
  conditionsReviewed: true
});
test('prize clearance needs approved required files and a current revision; no payment record is made', async () => {
  const { db, rows } = fixture();
  assert.equal(
    (await Clearance.list(db, owner, id, entryId, canManage)).allRequiredApproved,
    false
  );
  await assert.rejects(
    Clearance.record(db, owner, id, entryId, prizeId, request(0), canManage),
    (error) => error.status === 409 && /deliverable/.test(error.message)
  );
  rows.set(`competitionDeliverables/${id}/entries/${entryId}/items/agreement`, {
    status: 'approved'
  });
  await assert.rejects(
    Clearance.record(
      db,
      owner,
      id,
      entryId,
      prizeId,
      { ...request(0), conditionsReviewed: false },
      canManage
    ),
    (error) => error.status === 400
  );
  const cleared = await Clearance.record(db, owner, id, entryId, prizeId, request(0), canManage);
  assert.equal(cleared.status, 'cleared');
  assert.equal(cleared.revision, 1);
  assert.equal(
    rows.get(clearancePath).conditionsSnapshot,
    'Check eligibility and signed agreement.'
  );
  assert.equal(
    (await Clearance.list(db, owner, id, entryId, canManage)).items[0].status,
    'cleared'
  );
  assert.equal(
    [...rows.values()].filter((row) => row.action === 'competition.prize_cleared').length,
    1
  );
  assert.equal(
    [...rows.keys()].some((path) => path.includes('expense') || path.includes('payment')),
    false
  );
  await assert.rejects(
    Clearance.record(db, owner, id, entryId, prizeId, request(0), canManage),
    (error) => error.status === 409
  );
});
test('coordinator cannot clear a prize; Super Admin can withhold it with an audit note', async () => {
  const { db, rows } = fixture();
  await assert.rejects(
    Clearance.record(db, coordinator, id, entryId, prizeId, request(0), canManage),
    (error) => error.status === 403
  );
  const withheld = await Clearance.record(
    db,
    owner,
    id,
    entryId,
    prizeId,
    {
      revision: 0,
      status: 'withheld',
      note: 'Originality check pending',
      conditionsReviewed: false
    },
    canManage
  );
  assert.equal(withheld.status, 'withheld');
  assert.equal(rows.get(clearancePath).note, 'Originality check pending');
  rows.get('competitions/' + id).status = 'completed';
  await assert.rejects(
    Clearance.record(db, owner, id, entryId, prizeId, request(1), canManage),
    (error) => error.status === 409
  );
});
