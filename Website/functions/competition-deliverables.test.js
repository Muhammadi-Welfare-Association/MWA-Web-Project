'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const D = require('./competition-deliverables');
const id = 'contest',
  entryId = 'a'.repeat(64),
  formId = 'form',
  email = 'winner@example.org',
  actor = { uid: 'admin', email: 'admin@muhammadiwelfare.org.au' };
function harness() {
  const rows = new Map([
    [
      'competitions/' + id,
      {
        status: 'results-published',
        adminUids: ['admin'],
        config: {
          deliverables: [
            {
              id: 'brandguide',
              name: 'Brand guide',
              description: '',
              required: true,
              formats: ['pdf']
            }
          ]
        }
      }
    ],
    [
      'competitionResults/' + id,
      { approvedAt: '2026-11-30T00:00:00Z', selectedWinnerEntryIds: [entryId] }
    ],
    ['competitionJudgingPackets/' + id + '/entries/' + entryId, { approved: true, formId }],
    [
      'registrationForms/' + formId + '/responses/' + entryId,
      {
        competitionId: id,
        eligibilityReview: { status: 'eligible' },
        contactVerification: { method: 'email', contact: email }
      }
    ]
  ]);
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: rows.has(path),
    data: () => rows.get(path)
  });
  const db = {
    doc: (path) => ({
      path,
      get: async () => snap(path),
      collection: (name) => ({ doc: (version) => db.doc(path + '/' + name + '/' + version) })
    }),
    collection: (path) => ({ doc: () => db.doc(path + '/' + Math.random().toString(36).slice(2)) }),
    runTransaction: async (work) =>
      work({
        get: async (ref) => snap(ref.path),
        set: (ref, value) => rows.set(ref.path, value),
        create: (ref, value) => {
          assert(!rows.has(ref.path));
          rows.set(ref.path, value);
        },
        update: (ref, value) => rows.set(ref.path, { ...rows.get(ref.path), ...value })
      })
  };
  const files = new Map(),
    store = {
      put: async (key, value) => files.set(key, value.bytes),
      get: async (key) => files.get(key),
      remove: async (key) => files.delete(key)
    };
  return { db, rows, files, store };
}
const pdf = {
  name: 'guide.pdf',
  type: 'application/pdf',
  data: Buffer.from('%PDF-1.4\n%%EOF').toString('base64')
};
test('verified winner uploads a private deliverable and coordinator approves it before prize readiness', async () => {
  const { db, rows, files, store } = harness(),
    identity = { uid: 'winner', email, email_verified: true };
  assert.equal((await D.mine(db, identity, id, entryId)).allRequiredApproved, false);
  const uploaded = await D.upload(db, identity, id, entryId, 'brandguide', pdf, store);
  assert.equal(uploaded.status, 'submitted');
  assert.equal(files.size, 1);
  const current = rows.get(
    'competitionDeliverables/' + id + '/entries/' + entryId + '/items/brandguide'
  );
  assert.equal(current.fileName, 'guide.pdf');
  assert.equal(JSON.stringify(current).includes(pdf.data), false);
  assert.equal((await D.mine(db, identity, id, entryId)).items[0].status, 'submitted');
  const reviewed = await D.review(
    db,
    actor,
    id,
    entryId,
    'brandguide',
    { version: 1, decision: 'approved', note: 'Reviewed' },
    (user, competition) => competition.adminUids.includes(user.uid)
  );
  assert.equal(reviewed.status, 'approved');
  assert.equal((await D.mine(db, identity, id, entryId)).allRequiredApproved, true);
  assert.deepEqual(
    await D.privateFile(db, actor, id, entryId, 'brandguide', () => true, store),
    Buffer.from(pdf.data, 'base64')
  );
  await assert.rejects(
    D.upload(db, identity, id, entryId, 'brandguide', pdf, store),
    (error) => error.status === 409
  );
});
test('other contacts cannot submit for the winning entry and forbidden formats are rejected', async () => {
  const { db, store } = harness();
  await assert.rejects(
    D.mine(db, { uid: 'other', email: 'other@example.org', email_verified: true }, id, entryId),
    (error) => error.status === 404
  );
  await assert.rejects(
    D.upload(
      db,
      { uid: 'winner', email, email_verified: true },
      id,
      entryId,
      'brandguide',
      { ...pdf, name: 'guide.svg' },
      store
    ),
    (error) => error.status === 400
  );
});
test('archived winners can inspect history but cannot submit new files', async () => {
  const { db, rows, store } = harness(),
    identity = { uid: 'winner', email, email_verified: true };
  rows.set('competitions/' + id, { ...rows.get('competitions/' + id), status: 'archived' });
  assert.equal((await D.mine(db, identity, id, entryId)).canUpload, false);
  await assert.rejects(
    D.upload(db, identity, id, entryId, 'brandguide', pdf, store),
    (error) => error.status === 409
  );
});
test('review rejects a result revoked after the initial winner check', async () => {
  const { db, rows, store } = harness(),
    identity = { uid: 'winner', email, email_verified: true };
  await D.upload(db, identity, id, entryId, 'brandguide', pdf, store);
  const original = db.runTransaction;
  db.runTransaction = async (work) => {
    rows.set('competitionResults/' + id, {
      ...rows.get('competitionResults/' + id),
      approvedAt: null
    });
    return original(work);
  };
  await assert.rejects(
    D.review(
      db,
      actor,
      id,
      entryId,
      'brandguide',
      { version: 1, decision: 'approved', note: 'Reviewed' },
      () => true
    ),
    (error) => error.status === 409
  );
});
