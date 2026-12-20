'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Participant = require('./competition-participant');
const I = require('./competition-identity');
const secret = 'p'.repeat(40),
  competitionId = 'my-competition',
  formId = 'my-form',
  entryId = 'e'.repeat(64);
function memory() {
  const rows = new Map([['competitions/' + competitionId, { status: 'submission-open' }]]);
  const snapshot = (path) => ({
    id: path.split('/').at(-1),
    exists: rows.has(path),
    data: () => rows.get(path)
  });
  const db = {
    doc: (path) => ({
      path,
      get: async () => snapshot(path),
      collection: (name) => ({
        limit: (max) => ({
          get: async () => {
            const prefix = path + '/' + name + '/';
            const docs = [...rows.keys()]
              .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
              .slice(0, max)
              .map(snapshot);
            return { size: docs.length, docs };
          }
        })
      })
    }),
    collection: (path) => ({ doc: () => db.doc(path + '/' + Math.random().toString(36).slice(2)) }),
    runTransaction: async (work) =>
      work({
        get: async (ref) => snapshot(ref.path),
        set: (ref, value) => rows.set(ref.path, value),
        create: (ref, value) => {
          assert(!rows.has(ref.path));
          rows.set(ref.path, value);
        },
        update: (ref, value) => rows.set(ref.path, { ...rows.get(ref.path), ...value })
      })
  };
  return { db, rows };
}
test('verified participant sees only their competition response and review status', async () => {
  const { db, rows } = memory(),
    email = 'participant@example.org';
  const key = I.participantId(secret, competitionId, 'submission', 'email\0' + email);
  rows.set('_competitionParticipantIndex/' + key + '/entries/' + entryId, {
    competitionId,
    phase: 'submission',
    formId,
    responseId: entryId
  });
  rows.set('registrationForms/' + formId + '/responses/' + entryId, {
    competitionId,
    competitionPhase: 'submission',
    contactVerification: { method: 'email', contact: email },
    reference: 'MWA-R-123',
    createdAt: '2026-11-30T00:00:00.000Z',
    eligibilityReview: { status: 'eligible' },
    answers: { name: 'Participant', privateImage: { fileId: 'file' } },
    fields: [
      { id: 'name', label: 'Name', type: 'text' },
      { id: 'privateImage', label: 'Image', type: 'image' }
    ],
    attachments: { privateImage: { name: 'photo.jpg', type: 'image/jpeg', key: 'secret/path' } }
  });
  const result = await Participant.mine(db, { email, email_verified: true }, competitionId, secret);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].reviewStatus, 'eligible');
  assert.equal(result.items[0].files[0].name, 'photo.jpg');
  assert.equal(JSON.stringify(result).includes('secret/path'), false);
  assert.deepEqual(
    (
      await Participant.mine(
        db,
        { email: 'other@example.org', email_verified: true },
        competitionId,
        secret
      )
    ).items,
    []
  );
  await assert.rejects(
    Participant.mine(db, { email, email_verified: false }, competitionId, secret),
    (error) => error.status === 403
  );
});
test('a forged index entry cannot expose another verified contact response', async () => {
  const { db, rows } = memory(),
    email = 'first@example.org';
  const key = I.participantId(secret, competitionId, 'submission', 'email\0' + email);
  rows.set('_competitionParticipantIndex/' + key + '/entries/' + entryId, {
    competitionId,
    phase: 'submission',
    formId,
    responseId: entryId
  });
  rows.set('registrationForms/' + formId + '/responses/' + entryId, {
    competitionId,
    competitionPhase: 'submission',
    contactVerification: { method: 'email', contact: 'second@example.org' }
  });
  assert.deepEqual(
    (await Participant.mine(db, { email, email_verified: true }, competitionId, secret)).items,
    []
  );
});
test('verified participant edits text before closing and requests withdrawal with an audit trail', async () => {
  const { db, rows } = memory(),
    email = 'first@example.org',
    path = 'registrationForms/' + formId + '/responses/' + entryId;
  rows.set('competitions/' + competitionId, {
    status: 'submission-open',
    publicVisibility: true,
    config: { fees: { registration: 0, entry: 0 }, schedule: {} }
  });
  rows.set('registrationForms/' + formId, { competitionId });
  rows.set(path, {
    competitionId,
    competitionPhase: 'submission',
    contactVerification: { method: 'email', contact: email },
    answers: { name: 'First' },
    fields: [{ id: 'name', label: 'Name', type: 'text', required: true }],
    eligibilityReview: { status: 'eligible', revision: 2 },
    editRevision: 0
  });
  const identity = { uid: 'visitor', email, email_verified: true };
  const edited = await Participant.change(
    db,
    identity,
    competitionId,
    { formId, entryId, editRevision: 0, answers: { name: 'Updated' } },
    'edit'
  );
  assert.equal(edited.editRevision, 1);
  assert.equal(rows.get(path).answers.name, 'Updated');
  assert.equal(rows.get(path).eligibilityReview.status, 'pending');
  assert.equal(rows.get(path).eligibilityReview.revision, 3);
  assert.equal(
    rows.get('competitionEntryVersions/' + competitionId + '/entries/' + entryId + '/versions/1')
      .previousAnswers.name,
    'First'
  );
  await assert.rejects(
    Participant.change(
      db,
      identity,
      competitionId,
      { formId, entryId, editRevision: 0, answers: { name: 'Stale' } },
      'edit'
    ),
    (error) => error.status === 409
  );
  const withdrawn = await Participant.change(
    db,
    identity,
    competitionId,
    { formId, entryId, editRevision: 1, reason: 'I need to withdraw' },
    'withdraw'
  );
  assert.equal(withdrawn.editRevision, 2);
  assert.ok(rows.get(path).withdrawalRequestedAt);
  assert.equal(
    [...rows.values()].filter((row) => row.action?.startsWith('competition.')).length,
    2
  );
});
test('another verified contact cannot edit a competition response', async () => {
  const { db, rows } = memory();
  rows.set('competitions/' + competitionId, {
    status: 'submission-open',
    publicVisibility: true,
    config: { fees: { registration: 0, entry: 0 }, schedule: {} }
  });
  rows.set('registrationForms/' + formId, { competitionId });
  rows.set('registrationForms/' + formId + '/responses/' + entryId, {
    competitionId,
    competitionPhase: 'submission',
    contactVerification: { method: 'email', contact: 'owner@example.org' },
    answers: { name: 'Owner' },
    fields: [{ id: 'name', label: 'Name', type: 'text', required: true }],
    editRevision: 0
  });
  await assert.rejects(
    Participant.change(
      db,
      { uid: 'other', email: 'other@example.org', email_verified: true },
      competitionId,
      { formId, entryId, editRevision: 0, answers: { name: 'Changed' } },
      'edit'
    ),
    (error) => error.status === 404
  );
});
