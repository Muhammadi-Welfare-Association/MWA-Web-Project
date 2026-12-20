'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Registration = require('./registrations-api');
const owner = {
  uid: 'owner',
  email: 'admin@muhammadiwelfare.org.au',
  modules: ['competitions', 'form-builder']
};
function memory() {
  const data = new Map(),
    snap = (path) => ({
      exists: data.has(path),
      data: () => data.get(path),
      id: path.split('/').at(-1)
    });
  const db = {
    doc: (path) => ({ path, id: path.split('/').at(-1) }),
    collection: (path) => ({
      doc: (id = randomUUID()) => db.doc(path + '/' + id),
      where(field, operator, value) {
        assert.equal(operator, '==');
        return { limit: (max) => ({ kind: 'query', path, field, value, max }) };
      }
    }),
    runTransaction: async (work) =>
      work({
        get: async (ref) =>
          ref.kind === 'query'
            ? (() => {
                const docs = [...data.entries()]
                  .filter(
                    ([path, row]) =>
                      path.startsWith(ref.path + '/') &&
                      !path.slice(ref.path.length + 1).includes('/') &&
                      row[ref.field] === ref.value
                  )
                  .slice(0, ref.max)
                  .map(([path]) => snap(path));
                return { docs, size: docs.length };
              })()
            : snap(ref.path),
        set: (ref, value) => data.set(ref.path, value),
        create: (ref, value) => {
          assert(!data.has(ref.path));
          data.set(ref.path, value);
        },
        update: (ref, value) => data.set(ref.path, { ...data.get(ref.path), ...value }),
        delete: (ref) => data.delete(ref.path)
      })
  };
  return { db, data };
}
function input(competitionId, revision = 0) {
  return {
    revision,
    title: 'Entry submission',
    description: 'Submit your original photo.',
    purpose: 'Manage this competition entry.',
    expiryDate: '2099-01-01',
    eventId: '',
    competitionId,
    competitionPhase: 'submission',
    published: true,
    fields: [
      {
        id: 'photo',
        type: 'image',
        label: 'Photo',
        required: true,
        description: '',
        options: [],
        terms: '',
        showWhen: null
      }
    ]
  };
}
test('shared Form Builder prepares a linked form without listing it as a public registration', async () => {
  const { db, data } = memory(),
    id = randomUUID(),
    competitionId = 'contest';
  data.set('competitions/' + competitionId, { status: 'draft', adminUids: ['owner'] });
  const saved = await Registration.save(db, id, input(competitionId), owner);
  assert.equal(saved.form.published, true);
  assert.equal(saved.form.competitionPhase, 'submission');
  assert.equal(data.has('registrationListings/' + id), false);
  assert.equal(
    data.get('registrationFormVersions/' + id + '/versions/1').competitionId,
    competitionId
  );
  data.set('competitions/' + competitionId, { status: 'submission-open', adminUids: ['owner'] });
  await assert.rejects(
    Registration.save(db, id, input(competitionId, 1), owner),
    (error) => error.status === 400 && /before entries open/.test(error.message)
  );
});
test('a linked form cannot be published without an entry stage', async () => {
  const { db, data } = memory();
  data.set('competitions/contest', { status: 'draft', adminUids: ['owner'] });
  await assert.rejects(
    Registration.save(db, randomUUID(), { ...input('contest'), competitionPhase: '' }, owner),
    (error) => error.status === 400 && /competition stage/.test(error.message)
  );
});
