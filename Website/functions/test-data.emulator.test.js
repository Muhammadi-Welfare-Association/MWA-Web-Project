// Moves records to the bin and back in a real (local) Firestore, #458.
const test = require('node:test'),
  assert = require('node:assert/strict');
const skip = !process.env.FIRESTORE_EMULATOR_HOST;
test(
  'records survive the bin exactly, times included, and a purge leaves nothing',
  { skip },
  async () => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore, Timestamp } = require('firebase-admin/firestore'),
      T = require('./test-data');
    const app = initializeApp({ projectId: 'demo-mwa-test-data' }, 'test-data-emulator'),
      db = getFirestore(app),
      actor = { uid: 'o', email: 'owner@example.org' };
    const read = async (names) =>
      Object.fromEntries(
        await Promise.all(names.map(async (name) => [name, (await db.doc(name).get()).data()]))
      );
    const remove = async (module, id) => {
      const { items } = await T.preview(db, { module, ids: [id] });
      assert.deepEqual(items[0].blockers, []);
      const { results } = await T.remove(db, actor, {
        module,
        ids: [id],
        digests: { [id]: items[0].digest },
        reason: 'Testing',
        confirm: 'DELETE'
      });
      assert.deepEqual(results, [{ id, ok: true }]);
    };
    const binFor = async (id) =>
      (await db.collection('_testDataBin').where('recordId', '==', id).get()).docs[0].id;
    try {
      const start = {
        'events/tdA': {
          title: 'Test',
          startAt: '2026-01-01T00:00:00.000Z',
          createdAt: Timestamp.fromMillis(1767225600123),
          conflictWith: ['tdB'],
          hasConflict: true
        },
        'events/tdB': { title: 'Other', conflictWith: ['tdA'], hasConflict: true },
        '_bookingSubmissionJobs/tdA': { state: 'sent', createdAt: Timestamp.fromMillis(5) },
        'enquiries/tdE': { name: 'T', topic: 'General', createdAt: '2026-12-01T00:00:00.000Z' }
      };
      // More than ten messages proves they come back in the right order.
      for (let i = 0; i < 25; i++) start[`enquiries/tdE/messages/m${i}`] = { body: 'Message ' + i };
      for (const [name, data] of Object.entries(start)) await db.doc(name).set(data);
      const names = Object.keys(start);
      await remove('bookings', 'tdA');
      await remove('enquiries', 'tdE');
      assert.equal((await db.doc('events/tdA').get()).exists, false);
      assert.equal((await db.collection('enquiries/tdE/messages').get()).size, 0);
      assert.deepEqual((await db.doc('events/tdB').get()).data().conflictWith, []);
      await T.restore(db, actor, { id: await binFor('tdA') });
      await T.restore(db, actor, { id: await binFor('tdE') });
      assert.deepEqual(await read(names), start);
      for (const module of Object.keys(T.MODULES))
        await T.records(db, { module, from: '2025-01-01', to: '2027-01-01' });
      await remove('enquiries', 'tdE');
      const id = await binFor('tdE');
      await T.purge(db, { now: Date.now() + 31 * 86400000 });
      assert.equal((await db.doc('_testDataBin/' + id).get()).exists, false);
      assert.equal((await db.collection(`_testDataBin/${id}/items`).get()).size, 0);
    } finally {
      await db.doc('events/tdA').delete();
      await db.doc('events/tdB').delete();
      await db.doc('_bookingSubmissionJobs/tdA').delete();
      await deleteApp(app);
    }
  }
);
