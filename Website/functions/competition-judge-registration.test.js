'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Registration = require('./competition-judge-registration');
const id = 'contest',
  email = 'judge@example.org',
  path = 'competitionJudgeAssignments/contest/judges/' + Registration.digest(email);
function harness() {
  const records = new Map([
    [
      'competitions/contest',
      { status: 'eligibility-review', config: { name: 'Logo Design Competition' } }
    ],
    [path, { email, active: true, status: 'invited', revision: 1 }]
  ]);
  const snap = (p) => ({ exists: records.has(p), data: () => records.get(p) });
  const db = {
    doc: (p) => ({ path: p, get: async () => snap(p) }),
    collection: (p) => ({ doc: () => db.doc(p + '/audit-' + records.size) }),
    runTransaction: async (work) =>
      work({
        get: async (ref) => snap(ref.path),
        update: (ref, value) => records.set(ref.path, { ...records.get(ref.path), ...value }),
        create: (ref, value) => records.set(ref.path, value)
      })
  };
  return { db, records };
}
const identity = { uid: 'judge-uid', email, email_verified: true };
test('invitation is visible only to the matching verified email', async () => {
  const { db } = harness();
  assert.equal((await Registration.invitation(db, identity, id)).status, 'invited');
  await assert.rejects(
    Registration.invitation(db, { ...identity, email_verified: false }, id),
    (error) => error.status === 403
  );
  await assert.rejects(
    Registration.invitation(db, { ...identity, email: 'other@example.org' }, id),
    (error) => error.status === 404
  );
});
test('no-conflict declaration registers the judge and preserves exact statement', async () => {
  const { db, records } = harness();
  const result = await Registration.declare(db, identity, id, {
    hasConflict: false,
    details: '',
    agree: true
  });
  assert.equal(result.status, 'accepted');
  assert.equal(records.get(path).declarationText, Registration.statement);
  assert.equal(records.get(path).declaredBy, 'judge-uid');
  assert.equal(
    (await Registration.declare(db, identity, id, { hasConflict: false, details: '', agree: true }))
      .status,
    'accepted'
  );
});
test('declared conflict holds appointment and cannot be self-cleared', async () => {
  const { db, records } = harness();
  await assert.rejects(
    Registration.declare(db, identity, id, { hasConflict: true, details: '', agree: true }),
    (error) => error.status === 400
  );
  const result = await Registration.declare(db, identity, id, {
    hasConflict: true,
    details: 'Family relationship',
    agree: true
  });
  assert.equal(result.status, 'conflict-review');
  assert.equal(records.get(path).acceptedAt, null);
  await assert.rejects(
    Registration.declare(db, identity, id, { hasConflict: false, details: '', agree: true }),
    (error) => error.status === 409
  );
});
test('a newly disclosed conflict suspends a previously accepted appointment', async () => {
  const { db, records } = harness();
  await Registration.declare(db, identity, id, { hasConflict: false, details: '', agree: true });
  const result = await Registration.declare(db, identity, id, {
    hasConflict: true,
    details: 'I know an entrant',
    agree: true
  });
  assert.equal(result.status, 'conflict-review');
  assert.equal(records.get(path).acceptedAt, null);
});
test('revoked or closed invitations cannot be accepted', async () => {
  const { db, records } = harness();
  records.get(path).active = false;
  await assert.rejects(
    Registration.declare(db, identity, id, { hasConflict: false, details: '', agree: true }),
    (error) => error.status === 404
  );
  records.get(path).active = true;
  records.get(path).inviteExpiresAt = Date.now() - 1;
  await assert.rejects(
    Registration.declare(db, identity, id, { hasConflict: false, details: '', agree: true }),
    (error) => error.status === 410
  );
  records.get(path).inviteExpiresAt = Date.now() + 100000;
  records.get('competitions/contest').status = 'cancelled';
  await assert.rejects(
    Registration.declare(db, identity, id, { hasConflict: false, details: '', agree: true }),
    (error) => error.status === 409
  );
});
