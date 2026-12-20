'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Certificates = require('./competition-certificates');
const competitionId = 'contest',
  formId = 'form',
  entryId = 'a'.repeat(64),
  email = 'winner@example.org',
  actor = { uid: 'coordinator', email: 'coordinator@example.org' },
  identity = { uid: 'winner', email, email_verified: true };
function harness() {
  const rows = new Map([
    [
      'competitions/' + competitionId,
      {
        status: 'results-published',
        config: {
          name: 'Community Art Competition',
          certificateTemplate: {
            message: 'For creativity',
            signatoryName: 'MWA President',
            signatoryTitle: 'President',
            footer: 'Community awards'
          }
        },
        adminUids: ['coordinator']
      }
    ],
    ['registrationForms/' + formId, { competitionId }],
    [
      'registrationForms/' + formId + '/responses/' + entryId,
      {
        competitionId,
        eligibilityReview: { status: 'eligible' },
        contactVerification: { method: 'email', contact: email }
      }
    ],
    [
      'competitionResults/' + competitionId,
      { approvedAt: '2026-11-30T00:00:00Z', selectedWinnerEntryIds: [entryId] }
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
      collection: (name) => db.collection(path + '/' + name)
    }),
    collection: (path) => ({
      doc: (id = 'audit-' + Math.random()) => db.doc(path + '/' + id),
      limit: (max) => ({
        get: async () => {
          const docs = [...rows.keys()]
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
const canManage = (user, competition) => competition.adminUids.includes(user.uid);
test('approved winner receives a private certificate with public status and name check', async () => {
  const { db, rows } = harness(),
    issued = await Certificates.issue(
      db,
      actor,
      { competitionId, formId, entryId, kind: 'winner', recipientName: 'Amina Example' },
      canManage
    );
  assert.match(issued.certificate.reference, /^MWA-C-[A-F0-9]{24}$/);
  assert.equal(issued.certificate.certificateTemplate.message, 'For creativity');
  rows.get('competitions/' + competitionId).config.certificateTemplate.message =
    'Changed after issue';
  assert.equal(
    (await Certificates.mine(db, identity, competitionId, formId, entryId)).items[0]
      .certificateTemplate.message,
    'For creativity'
  );
  const publicResult = await Certificates.verify(db, issued.certificate.reference);
  assert.equal(publicResult.status, 'valid');
  assert.equal(publicResult.recipientName, undefined);
  assert.equal(publicResult.certificateTemplate, undefined);
  const checked = await Certificates.verifyName(
    db,
    issued.certificate.reference,
    'Amina Example',
    '127.0.0.1',
    'secret'.repeat(8)
  );
  assert.equal(checked.nameMatches, true);
  assert.equal(
    (
      await Certificates.verifyName(
        db,
        issued.certificate.reference,
        'Different Person',
        '127.0.0.1',
        'secret'.repeat(8)
      )
    ).nameMatches,
    false
  );
  assert.equal(
    (await Certificates.mine(db, identity, competitionId, formId, entryId)).items[0].recipientName,
    'Amina Example'
  );
  await assert.rejects(
    Certificates.mine(
      db,
      { uid: 'other', email: 'other@example.org', email_verified: true },
      competitionId,
      formId,
      entryId
    ),
    (error) => error.status === 404
  );
  await assert.rejects(
    Certificates.issue(
      db,
      actor,
      { competitionId, formId, entryId, kind: 'winner', recipientName: 'Amina Example' },
      canManage
    ),
    (error) => error.status === 409
  );
  assert.equal(
    [...rows.values()].filter((row) => row.action === 'competition.certificate_issued').length,
    1
  );
});
test('reissued certificate revokes the old public reference and records both actions', async () => {
  const { db, rows } = harness(),
    first = await Certificates.issue(
      db,
      actor,
      { competitionId, formId, entryId, kind: 'participation', recipientName: 'Amina Example' },
      canManage
    );
  await Certificates.revoke(
    db,
    actor,
    { competitionId, entryId, kind: 'participation', reason: 'Name correction' },
    canManage
  );
  assert.equal((await Certificates.verify(db, first.certificate.reference)).status, 'revoked');
  const second = await Certificates.issue(
    db,
    actor,
    { competitionId, formId, entryId, kind: 'participation', recipientName: 'Amina Corrected' },
    canManage
  );
  assert.notEqual(second.certificate.reference, first.certificate.reference);
  assert.equal((await Certificates.verify(db, second.certificate.reference)).status, 'valid');
  assert.equal(
    [...rows.values()].filter((row) => row.action === 'competition.certificate_revoked').length,
    1
  );
});
test('nonwinners cannot receive winner certificates and name checks are capped', async () => {
  const { db, rows } = harness();
  rows.set('competitionResults/' + competitionId, {
    approvedAt: '2026-11-30T00:00:00Z',
    selectedWinnerEntryIds: []
  });
  await assert.rejects(
    Certificates.issue(
      db,
      actor,
      { competitionId, formId, entryId, kind: 'judge', recipientName: 'Amina Example' },
      canManage
    ),
    (error) => error.status === 400
  );
  await assert.rejects(
    Certificates.issue(
      db,
      actor,
      { competitionId, formId, entryId, kind: 'winner', recipientName: 'Amina Example' },
      canManage
    ),
    (error) => error.status === 409
  );
  const issued = await Certificates.issue(
    db,
    actor,
    { competitionId, formId, entryId, kind: 'participation', recipientName: 'Amina Example' },
    canManage
  );
  for (let attempt = 0; attempt < 10; attempt++)
    await Certificates.verifyName(
      db,
      issued.certificate.reference,
      'Amina Example',
      '127.0.0.1',
      'secret'.repeat(8)
    );
  await assert.rejects(
    Certificates.verifyName(
      db,
      issued.certificate.reference,
      'Amina Example',
      '127.0.0.1',
      'secret'.repeat(8)
    ),
    (error) => error.status === 429
  );
});
