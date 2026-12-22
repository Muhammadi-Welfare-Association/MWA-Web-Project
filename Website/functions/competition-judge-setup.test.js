'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const S = require('./competition-judge-setup');
const competitionId = 'contest',
  formId = 'form-1',
  entryId = 'a'.repeat(64),
  entryPath = `registrationForms/${formId}/responses/${entryId}`;
const actor = { uid: 'coordinator', email: 'coordinator@example.org' };
function harness() {
  const records = new Map([
    ['competitions/' + competitionId, { status: 'eligibility-review', adminUids: ['coordinator'] }],
    ['registrationForms/' + formId, { competitionId }],
    [
      entryPath,
      {
        competitionId,
        reference: 'MWA-R-TEST',
        eligibilityReview: { status: 'eligible', revision: 2 },
        fields: [{ id: 'art', type: 'image' }],
        attachments: { art: { key: 'private' } }
      }
    ]
  ]);
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: records.has(path),
    data: () => records.get(path)
  });
  const db = {
    doc: (path) => ({
      path,
      id: path.split('/').at(-1),
      get: async () => snap(path),
      update: async (fields) => records.set(path, { ...records.get(path), ...fields })
    }),
    collection: (path) => ({
      doc(id = 'audit-' + Math.random()) {
        return db.doc(path + '/' + id);
      },
      limit: (max) => ({
        get: async () => {
          const docs = [...records.keys()]
            .filter(
              (key) => key.startsWith(path + '/') && !key.slice(path.length + 1).includes('/')
            )
            .slice(0, max)
            .map(snap);
          return { docs, size: docs.length };
        }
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
const canManage = (user, competition) => competition.adminUids.includes(user.uid);
test('judge roster is competition scoped, revision safe and revocable', async () => {
  const { db, records } = harness();
  await assert.rejects(
    S.setJudge(
      db,
      actor,
      competitionId,
      { email: actor.email, active: true, revision: 0 },
      canManage
    ),
    (error) => error.status === 403
  );
  const sent = [];
  const send = async (_db, mail) => {
    sent.push(mail);
  };
  const first = await S.setJudge(
    db,
    actor,
    competitionId,
    { email: 'JUDGE@Example.org', active: true, revision: 0 },
    canManage,
    send
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /competitions\/judge\?competition=contest/);
  assert.equal(first.judge.inviteDelivery, 'sent');
  assert.ok(first.judge.inviteExpiresAt > Date.now());
  assert.equal(first.judge.email, 'judge@example.org');
  assert.equal(first.judge.revision, 1);
  assert.equal((await S.roster(db, competitionId)).items.length, 1);
  await assert.rejects(
    S.setJudge(
      db,
      actor,
      competitionId,
      { email: 'judge@example.org', active: false, revision: 0 },
      canManage,
      send
    ),
    (error) => error.status === 409
  );
  const revoked = await S.setJudge(
    db,
    actor,
    competitionId,
    { email: 'judge@example.org', active: false, revision: 1 },
    canManage,
    send
  );
  assert.equal(revoked.judge.active, false);
  assert.equal(
    records.get('competitionJudgeAssignments/contest/judges/' + S.digest('judge@example.org'))
      .active,
    false
  );
  await assert.rejects(
    S.setJudge(
      db,
      { uid: 'outsider', email: 'other@example.org' },
      competitionId,
      { email: 'new@example.org', active: true, revision: 0 },
      canManage,
      send
    ),
    (error) => error.status === 404
  );
});
test('only eligible reviewed entries get identity-free packet metadata', async () => {
  const { db, records } = harness(),
    input = {
      formId,
      responseId: entryId,
      title: 'Entry A',
      description: 'A proposed logo',
      imageFieldId: 'art',
      approved: true,
      identityChecked: true,
      revision: 0
    };
  await assert.rejects(
    S.savePacket(db, actor, competitionId, { ...input, identityChecked: false }, canManage),
    (error) => error.status === 400
  );
  const saved = await S.savePacket(db, actor, competitionId, input, canManage);
  assert.equal(saved.packet.approved, true);
  assert.equal(saved.packet.entryReviewRevision, 2);
  assert.equal((await S.packets(db, competitionId)).items[0].title, 'Entry A');
  assert.equal(JSON.stringify(saved.packet).includes('attachments'), false);
  await assert.rejects(
    S.savePacket(db, actor, competitionId, input, canManage),
    (error) => error.status === 409
  );
  records.set(entryPath, {
    ...records.get(entryPath),
    eligibilityReview: { status: 'ineligible', revision: 3 }
  });
  await assert.rejects(
    S.savePacket(db, actor, competitionId, { ...input, revision: 1 }, canManage),
    (error) => error.status === 409
  );
});
test('packet approval rejects missing content, unsupported images and wrong stage', async () => {
  const { db, records } = harness();
  await assert.rejects(
    S.savePacket(
      db,
      actor,
      competitionId,
      {
        formId,
        responseId: entryId,
        title: 'Entry A',
        description: '',
        imageFieldId: '',
        approved: true,
        identityChecked: true,
        revision: 0
      },
      canManage
    ),
    (error) => error.status === 400
  );
  await assert.rejects(
    S.savePacket(
      db,
      actor,
      competitionId,
      {
        formId,
        responseId: entryId,
        title: 'Entry A',
        description: 'Summary',
        imageFieldId: 'not-an-image',
        approved: true,
        identityChecked: true,
        revision: 0
      },
      canManage
    ),
    (error) => error.status === 400
  );
  records.set('competitions/' + competitionId, { status: 'draft', adminUids: ['coordinator'] });
  await assert.rejects(
    S.savePacket(
      db,
      actor,
      competitionId,
      {
        formId,
        responseId: entryId,
        title: 'Entry A',
        description: 'Summary',
        imageFieldId: '',
        approved: true,
        identityChecked: true,
        revision: 0
      },
      canManage
    ),
    (error) => error.status === 409
  );
});
