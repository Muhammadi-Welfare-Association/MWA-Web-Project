'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Registration = require('./registrations-api');

const secret = 'a'.repeat(40),
  competitionId = 'capacity-mock';
function memory(limit = 1) {
  const rows = new Map();
  const snap = (path) => ({
    id: path.split('/').at(-1),
    exists: rows.has(path),
    data: () => rows.get(path)
  });
  const db = {
    doc: (path) => ({
      path,
      id: path.split('/').at(-1),
      get: async () => snap(path),
      collection: (name) => ({ doc: (id) => db.doc(path + '/' + name + '/' + id) })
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
  rows.set('competitions/' + competitionId, {
    status: 'submission-open',
    publicVisibility: true,
    configVersion: 1,
    config: {
      method: 'online-submission',
      schedule: {},
      eligibility: { maxEntries: 2 },
      categories: [
        {
          id: 'adult',
          name: 'Adult',
          eligibilityOverride: { maxEntries: 2 },
          participantLimit: limit
        }
      ]
    }
  });
  rows.set('registrationForms/form', {
    revision: 1,
    published: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    fields: [{ id: 'name', type: 'text', label: 'Name', required: true }],
    title: 'Capacity test',
    purpose: 'competition',
    competitionId,
    competitionPhase: 'submission'
  });
  const input = (email, id = randomUUID()) => ({
    revision: 1,
    requestId: id,
    answers: { name: 'Example' },
    eligibility: { categoryId: 'adult' },
    verification: {},
    website: ''
  });
  const security = (email) => ({
    authorization: 'Bearer test',
    getAuth: () => ({ verifyIdToken: async () => ({ email, email_verified: true }) }),
    secret
  });
  return { db, rows, input, security };
}
test('category capacity counts distinct verified participants and blocks another person', async () => {
  const { db, rows, input, security } = memory(1);
  await Registration.submit(
    db,
    'form',
    input('first@example.org'),
    '127.0.0.1',
    null,
    security('first@example.org')
  );
  const person = [...rows.keys()].find((path) =>
    path.startsWith('competitionCategoryParticipants/' + competitionId + '/people/')
  );
  assert.ok(person);
  await assert.rejects(
    Registration.submit(
      db,
      'form',
      input('second@example.org'),
      '127.0.0.2',
      null,
      security('second@example.org')
    ),
    (error) => error.status === 409 && /category is full/.test(error.message)
  );
  assert.equal(
    [...rows.keys()].filter((path) => path.startsWith('registrationForms/form/responses/')).length,
    1
  );
});
test('category override limits repeat entries by the same verified contact', async () => {
  const { db, input, security } = memory(5);
  await Registration.submit(
    db,
    'form',
    input('first@example.org'),
    '127.0.0.1',
    null,
    security('first@example.org')
  );
  await Registration.submit(
    db,
    'form',
    input('first@example.org'),
    '127.0.0.1',
    null,
    security('first@example.org')
  );
  await assert.rejects(
    Registration.submit(
      db,
      'form',
      input('first@example.org'),
      '127.0.0.1',
      null,
      security('first@example.org')
    ),
    (error) => error.status === 409 && /entry limit for this category/.test(error.message)
  );
});
