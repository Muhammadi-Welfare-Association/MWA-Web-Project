'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Review = require('./competition-entry-review');
const competitionId = 'competition-1',
  formId = 'form-1',
  entryId = 'a'.repeat(64),
  entryPath = `registrationForms/${formId}/responses/${entryId}`;
function harness() {
  const records = new Map([
    ['competitions/' + competitionId, { status: 'eligibility-review', adminUids: ['admin'] }],
    ['registrationForms/' + formId, { competitionId }],
    [
      entryPath,
      {
        competitionId,
        reference: 'MWA-R-ABC',
        createdAt: '2026-11-30T00:00:00Z',
        competitionPhase: 'submission',
        formTitle: 'Photo entry',
        fields: [{ id: 'name', label: 'Name', type: 'text' }],
        answers: { name: 'Example Entrant' },
        contactVerification: { method: 'email', contact: 'entrant@example.org' }
      }
    ]
  ]);
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: records.has(path),
    data: () => records.get(path)
  });
  const db = {
    doc(path) {
      return {
        path,
        id: path.split('/').at(-1),
        get: async () => snap(path),
        collection(name) {
          return collection(path + '/' + name);
        }
      };
    },
    collection
  };
  function collection(path) {
    return {
      doc(id = 'audit-1') {
        return db.doc(path + '/' + id);
      },
      orderBy(field, direction) {
        assert.equal(field, 'createdAt');
        assert.equal(direction, 'desc');
        return {
          limit(max) {
            return {
              get: async () => {
                const docs = [...records.keys()]
                  .filter((key) => key.startsWith(path + '/'))
                  .slice(0, max)
                  .map(snap);
                return { docs, size: docs.length };
              }
            };
          }
        };
      }
    };
  }
  db.runTransaction = async (work) =>
    work({
      get: async (ref) => snap(ref.path),
      update(ref, fields) {
        records.set(ref.path, { ...records.get(ref.path), ...fields });
      },
      create(ref, value) {
        records.set(ref.path, value);
      }
    });
  return { db, records };
}
const actor = { uid: 'admin', email: 'admin@muhammadiwelfare.org.au' },
  canManage = (user, record) => record.adminUids.includes(user.uid);
test('competition entries list and detail stay scoped to linked form', async () => {
  const { db, records } = harness();
  const listed = await Review.list(db, competitionId, formId);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].review.status, 'pending');
  assert.equal(listed.items[0].answers, undefined);
  const detail = await Review.detail(db, competitionId, formId, entryId);
  assert.equal(detail.answers.name, 'Example Entrant');
  assert.equal(detail.verifiedContact.contact, 'entrant@example.org');
  records.set('registrationForms/' + formId, { competitionId: 'other' });
  await assert.rejects(
    () => Review.detail(db, competitionId, formId, entryId),
    (error) => error.status === 404
  );
});
test('competition entry export returns bounded scoped data without private attachments', async () => {
  const { db, records } = harness();
  records.set(entryPath, {
    ...records.get(entryPath),
    answers: { name: 'Example Entrant', privateImage: { fileId: 'secret' } },
    attachments: { privateImage: { key: 'secret/path' } }
  });
  const page = await Review.exportPage(db, competitionId, formId);
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].contact, 'entrant@example.org');
  assert.equal(page.rows[0].answers.name, 'Example Entrant');
  assert.equal(page.rows[0].answers.privateImage, undefined);
  assert.equal(JSON.stringify(page).includes('secret/path'), false);
  records.set('registrationForms/' + formId, { competitionId: 'other' });
  await assert.rejects(
    Review.exportPage(db, competitionId, formId),
    (error) => error.status === 404
  );
});
test('eligibility decision is revision-safe, audited and stage-gated', async () => {
  const { db, records } = harness();
  await assert.rejects(
    () =>
      Review.decide(
        db,
        actor,
        { competitionId, formId, id: entryId, status: 'ineligible', reason: '', revision: 0 },
        canManage
      ),
    (error) => error.status === 400
  );
  const done = await Review.decide(
    db,
    actor,
    {
      competitionId,
      formId,
      id: entryId,
      status: 'eligible',
      reason: 'Evidence reviewed',
      revision: 0
    },
    canManage
  );
  assert.equal(done.review.revision, 1);
  assert.equal(records.get(entryPath).eligibilityReview.status, 'eligible');
  assert.equal(records.get('auditLog/audit-1').action, 'competition.entry_reviewed');
  await assert.rejects(
    () =>
      Review.decide(
        db,
        actor,
        {
          competitionId,
          formId,
          id: entryId,
          status: 'pending',
          reason: 'Review again',
          revision: 0
        },
        canManage
      ),
    (error) => error.status === 409
  );
  records.set('competitions/' + competitionId, {
    status: 'results-published',
    adminUids: ['admin']
  });
  await assert.rejects(
    () =>
      Review.decide(
        db,
        actor,
        {
          competitionId,
          formId,
          id: entryId,
          status: 'pending',
          reason: 'Review again',
          revision: 1
        },
        canManage
      ),
    (error) => error.status === 409
  );
});
test('an unassigned administrator cannot change a competition entry', async () => {
  const { db, records } = harness();
  records.set('competitions/' + competitionId, {
    status: 'eligibility-review',
    adminUids: ['other-admin']
  });
  await assert.rejects(
    () =>
      Review.decide(
        db,
        actor,
        { competitionId, formId, id: entryId, status: 'eligible', reason: '', revision: 0 },
        canManage
      ),
    (error) => error.status === 404
  );
  assert.equal(records.get(entryPath).eligibilityReview, undefined);
});
test('private entry download accepts only the linked attachment path', async () => {
  const { db, records } = harness(),
    key = `registration-attachments/${formId}/${entryId}/art/file-1`;
  records.set(entryPath, {
    ...records.get(entryPath),
    attachments: { art: { key, type: 'image/png' } }
  });
  const bytes = await Review.file(db, competitionId, formId, entryId, 'art', {
    get: async (found) => {
      assert.equal(found, key);
      return Buffer.from('image');
    }
  });
  assert.equal(bytes.toString(), 'image');
  records.set(entryPath, {
    ...records.get(entryPath),
    attachments: { art: { key: 'other/private/file' } }
  });
  await assert.rejects(
    () =>
      Review.file(db, competitionId, formId, entryId, 'art', {
        get: async () => Buffer.from('wrong')
      }),
    (error) => error.status === 404
  );
});

test('eligible in-person registration attendance is audited and revision safe', async () => {
  const { db, records } = harness();
  records.set('competitions/' + competitionId, {
    status: 'live-assessment',
    adminUids: ['admin'],
    config: { method: 'in-person' }
  });
  records.set(entryPath, {
    ...records.get(entryPath),
    competitionPhase: 'registration',
    eligibilityReview: { status: 'eligible', revision: 1 }
  });
  const done = await Review.attendance(
    db,
    actor,
    {
      competitionId,
      formId,
      id: entryId,
      status: 'present',
      note: 'Signed in at venue',
      revision: 0
    },
    canManage
  );
  assert.equal(done.attendance.status, 'present');
  assert.equal(records.get(entryPath).attendance.revision, 1);
  assert.equal(records.get('auditLog/audit-1').action, 'competition.attendance_recorded');
  await assert.rejects(
    Review.attendance(
      db,
      actor,
      { competitionId, formId, id: entryId, status: 'absent', note: '', revision: 0 },
      canManage
    ),
    (error) => error.status === 409
  );
  records.set('competitions/' + competitionId, {
    status: 'results-published',
    adminUids: ['admin'],
    config: { method: 'in-person' }
  });
  await assert.rejects(
    Review.attendance(
      db,
      actor,
      { competitionId, formId, id: entryId, status: 'absent', note: '', revision: 1 },
      canManage
    ),
    (error) => error.status === 409
  );
});
test('coordinator approves a withdrawal and invalidates the old eligible judging decision', async () => {
  const { db, records } = harness();
  records.set(entryPath, {
    ...records.get(entryPath),
    eligibilityReview: { status: 'eligible', revision: 2 },
    withdrawalRequestedAt: '2026-11-30T02:00:00Z',
    withdrawalReason: 'Unable to participate'
  });
  const result = await Review.decideWithdrawal(
    db,
    actor,
    {
      competitionId,
      formId,
      id: entryId,
      decision: 'approve',
      note: 'Confirmed with entrant',
      revision: 0
    },
    canManage
  );
  assert.equal(result.withdrawal.decision.status, 'approved');
  assert.equal(result.review.status, 'ineligible');
  assert.equal(result.review.revision, 3);
  assert.equal(records.get('auditLog/audit-1').action, 'competition.withdrawal_approved');
  await assert.rejects(
    Review.decideWithdrawal(
      db,
      actor,
      { competitionId, formId, id: entryId, decision: 'approve', note: '', revision: 0 },
      canManage
    ),
    (error) => error.status === 409
  );
});
test('withdrawal decisions are blocked after result approval begins', async () => {
  const { db, records } = harness();
  records.set('competitions/' + competitionId, {
    status: 'awaiting-approval',
    adminUids: ['admin']
  });
  records.set(entryPath, {
    ...records.get(entryPath),
    withdrawalRequestedAt: '2026-11-30T02:00:00Z'
  });
  await assert.rejects(
    Review.decideWithdrawal(
      db,
      actor,
      { competitionId, formId, id: entryId, decision: 'decline', note: '', revision: 0 },
      canManage
    ),
    (error) => error.status === 409
  );
});
