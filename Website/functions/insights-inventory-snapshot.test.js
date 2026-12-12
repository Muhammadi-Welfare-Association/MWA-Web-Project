const test = require('node:test'),
  assert = require('node:assert/strict');
const Inventory = require('./insights-inventory-snapshot'),
  Snapshot = require('./insights-multi-snapshot'),
  Ledger = require('./insights-snapshot-ledger');
test(
  'inventory snapshot counts over 5000 relevant indexes without partial results',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 240000 },
  async () => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore } = require('firebase-admin/firestore');
    const app = initializeApp({ projectId: 'demo-inventory-snapshot' }, 'inventory-snapshot'),
      db = getFirestore(app),
      actor = {
        uid: 'aggregate',
        email: 'aggregate@example.invalid',
        modules: ['form-insights'],
        provider: 'google.com'
      };
    try {
      await fetch(
        `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-inventory-snapshot/databases/(default)/documents`,
        { method: 'DELETE' }
      );
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.email });
      await db.doc('adminAllowlist/' + actor.email).set({ uid: actor.uid, modules: actor.modules });
      await db.doc('events/public').set({
        title: 'Public',
        visibility: 'public',
        status: 'confirmed',
        startAt: '2026-03-01T00:00:00.000Z'
      });
      await db.doc('events/empty').set({
        title: 'Empty',
        visibility: 'public',
        status: 'confirmed',
        startAt: '2026-03-02T00:00:00.000Z'
      });
      await db.doc('events/private').set({
        title: 'Private secret',
        visibility: 'private',
        status: 'confirmed',
        startAt: '2026-03-03T00:00:00.000Z'
      });
      for (let offset = 0; offset < 5202; offset += 400) {
        const batch = db.batch();
        for (let i = offset; i < Math.min(offset + 400, 5202); i++)
          batch.set(db.doc('_registrationInsights/r' + String(i).padStart(4, '0')), {
            formId: 'f' + (i % 3),
            eventId: i === 0 ? 'private' : 'public'
          });
        await batch.commit();
      }
      let direct = 0,
        reads = 0;
      const getAll = db.getAll.bind(db),
        run = db.runTransaction.bind(db);
      db.getAll = (...refs) => {
        direct += refs.length;
        return getAll(...refs);
      };
      db.runTransaction = (fn, ...rest) =>
        run(
          async (tx) => {
            const get = tx.get.bind(tx),
              getMany = tx.getAll.bind(tx);
            tx.get = (...args) => {
              reads++;
              return get(...args);
            };
            tx.getAll = (...refs) => {
              reads += refs.length;
              return getMany(...refs);
            };
            return fn(tx);
          },
          ...rest
        );
      const started = Date.now();
      let job = await Inventory.start(db, actor, { from: '2026-01-01', to: '2026-12-31' }),
        jobId = job.jobId;
      await assert.rejects(
        Inventory.results(db, actor, { jobId }),
        (error) => error.status === 409
      );
      while (job.status === 'running')
        job = await Inventory.step(db, actor, { jobId, step: job.step });
      const result = await Inventory.results(db, actor, { jobId });
      assert.equal(result.events.length, 2);
      assert.equal(result.events.find((event) => event.id === 'public').indexedResponses, 5201);
      assert.equal(result.events.find((event) => event.id === 'public').indexedForms, 3);
      assert.equal(result.events.find((event) => event.id === 'empty').indexedResponses, 0);
      assert.equal(result.coverage.indexScanTruncated, false);
      assert.doesNotMatch(JSON.stringify(result), /Private secret/);
      console.log(
        `Synthetic inventory: 5201 relevant indexes, ${job.step} steps, ${Date.now() - started}ms, ${direct} direct getAll reads, ${reads} transaction reads (query reads excluded).`
      );
      await db.doc('events/new').set({
        title: 'New',
        visibility: 'public',
        status: 'confirmed',
        startAt: '2026-03-04T00:00:00.000Z'
      });
      await assert.rejects(
        Inventory.results(db, actor, { jobId }),
        (error) => error.status === 409
      );
      await Snapshot.cancel(db, actor, { jobId });
      let clean;
      do {
        clean = await Snapshot.cleanupExpired(db, jobId);
      } while (!clean.done);
      assert.equal((await db.doc('_registrationInsights/r0001').get()).exists, true);
      assert.equal((await db.doc('events/public').get()).exists, true);
      let concurrent = await Inventory.start(db, actor, { from: '2026-01-01', to: '2026-12-31' }),
        parallel = await Promise.allSettled([
          Inventory.step(db, actor, { jobId: concurrent.jobId, step: 0 }),
          Inventory.step(db, actor, { jobId: concurrent.jobId, step: 0 })
        ]);
      assert.equal(parallel.filter((item) => item.status === 'fulfilled').length, 1);
      assert.equal(
        parallel.filter((item) => item.status === 'rejected' && item.reason.status === 409).length,
        1
      );
      await db.doc('_insightsState/indexVersions/markers/00').set({ generation: 1 });
      await assert.rejects(
        Inventory.step(db, actor, { jobId: concurrent.jobId, step: 1 }),
        (error) => error.status === 409
      );
      await Snapshot.cancel(db, actor, { jobId: concurrent.jobId });
      do {
        clean = await Snapshot.cleanupExpired(db, concurrent.jobId);
      } while (!clean.done);
      let capped = await Inventory.start(db, actor, { from: '2026-01-01', to: '2026-12-31' });
      capped = await Inventory.step(db, actor, { jobId: capped.jobId, step: 0 });
      await db.doc('_insightsMultiJobs/' + capped.jobId).update({ scanned: Snapshot.MAX_SCANNED });
      await assert.rejects(
        Inventory.step(db, actor, { jobId: capped.jobId, step: capped.step }),
        (error) => error.status === 422
      );
      await assert.rejects(
        Inventory.results(db, actor, { jobId: capped.jobId }),
        (error) => error.status === 409
      );
      await Snapshot.cancel(db, actor, { jobId: capped.jobId });
      do {
        clean = await Snapshot.cleanupExpired(db, capped.jobId);
      } while (!clean.done);
      let ledgerCap = await Inventory.start(db, actor, {
        from: '2026-01-01',
        to: '2026-12-31',
        categories: ['unknown']
      });
      await db
        .doc('_insightsMultiJobs/' + ledgerCap.jobId)
        .update({ ledgerCount: Ledger.MAX_ENTRIES });
      await assert.rejects(
        Inventory.step(db, actor, { jobId: ledgerCap.jobId, step: 0 }),
        (error) => error.status === 422
      );
      await assert.rejects(
        Inventory.results(db, actor, { jobId: ledgerCap.jobId }),
        (error) => error.status === 409
      );
      await Snapshot.cancel(db, actor, { jobId: ledgerCap.jobId });
      do {
        clean = await Snapshot.cleanupExpired(db, ledgerCap.jobId);
      } while (!clean.done);
      let expired = await Inventory.start(db, actor, { from: '2026-01-01', to: '2026-12-31' });
      await db
        .doc('_insightsMultiJobs/' + expired.jobId)
        .update({ expiresAt: new Date('2020-01-01') });
      await assert.rejects(
        Inventory.step(db, actor, { jobId: expired.jobId, step: 0 }),
        (error) => error.status === 409
      );
      do {
        clean = await Snapshot.cleanupExpired(db, expired.jobId);
      } while (!clean.done);
      let revoked = await Inventory.start(db, actor, { from: '2026-01-01', to: '2026-12-31' });
      await db.doc('adminAllowlist/' + actor.email).update({ modules: ['form-insights-people'] });
      await assert.rejects(
        Inventory.step(db, actor, { jobId: revoked.jobId, step: 0 }),
        (error) => error.status === 403
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
