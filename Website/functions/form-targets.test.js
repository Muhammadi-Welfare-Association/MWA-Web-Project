'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Targets = require('./form-targets');
function memory() {
  const data = new Map(),
    snapshot = (path) => ({
      id: path.split('/').at(-1),
      exists: data.has(path),
      data: () => data.get(path)
    });
  const db = {
    doc: (path) => ({ path, id: path.split('/').at(-1) }),
    collection: (path) => ({
      where(field, operator, value) {
        return {
          limit(max) {
            return { kind: 'query', path, field, operator, value, max };
          }
        };
      }
    })
  };
  const tx = {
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
              .map(([path]) => snapshot(path));
            return { docs, size: docs.length };
          })()
        : snapshot(ref.path),
    create(ref, value) {
      assert(!data.has(ref.path));
      data.set(ref.path, value);
    },
    delete(ref) {
      data.delete(ref.path);
    }
  };
  return { data, db, tx };
}
test('one form can claim an event and another form cannot claim the same event', async () => {
  const { data, db, tx } = memory(),
    form = { eventId: 'event-1', competitionId: '' };
  await Targets.claim(tx, db, 'form-a', null, form);
  data.set('registrationForms/form-a', form);
  assert.equal(data.get('_registrationFormTargets/event_event-1').formId, 'form-a');
  await assert.rejects(
    Targets.claim(tx, db, 'form-b', null, form),
    (error) => error.status === 409
  );
  await Targets.claim(tx, db, 'form-a', form, { eventId: 'event-2', competitionId: '' });
  assert.equal(data.has('_registrationFormTargets/event_event-1'), false);
  assert.equal(data.get('_registrationFormTargets/event_event-2').formId, 'form-a');
});
test('legacy linked forms also block a duplicate and mixed targets are rejected', async () => {
  const { data, db, tx } = memory();
  data.set('registrationForms/legacy', { competitionId: 'contest', eventId: '' });
  await assert.rejects(
    Targets.claim(tx, db, 'new', null, { competitionId: 'contest', eventId: '' }),
    (error) => error.status === 409
  );
  await assert.rejects(
    Targets.claim(tx, db, 'new', null, { competitionId: 'contest', eventId: 'event-1' }),
    (error) => error.status === 400
  );
});
