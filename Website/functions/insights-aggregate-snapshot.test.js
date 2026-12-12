const test = require('node:test'),
  assert = require('node:assert/strict'),
  { createHash } = require('node:crypto');
const Aggregate = require('./insights-aggregate-snapshot'),
  Snapshot = require('./insights-multi-snapshot'),
  Mapping = require('./insights-mapping');
const key = (form, id) =>
  createHash('sha256')
    .update(form + ':' + id)
    .digest('hex');
const stamp = (doc) => `${doc.updateTime.seconds}:${doc.updateTime.nanoseconds}`;
test(
  'aggregate snapshot counts over 5000 submissions and distinct reviewed people without disclosure',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 240000 },
  async () => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore } = require('firebase-admin/firestore');
    const app = initializeApp({ projectId: 'demo-aggregate-snapshot' }, 'aggregate-snapshot'),
      db = getFirestore(app),
      form = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const actor = {
        uid: 'aggregate',
        email: 'aggregate@example.invalid',
        modules: ['form-insights'],
        provider: 'google.com'
      },
      fields = [{ id: 'name', type: 'text', label: 'Name', required: true, options: [] }],
      entries = [{ fieldId: 'name', role: 'respondent-name', concept: '' }];
    const person = (i) => `${String(i % 31).padStart(8, '0')}-1111-4111-8111-111111111111`,
      response = (i) => 'r' + String(i).padStart(4, '0'),
      createdAt = (i) => (i >= 5200 ? '2026-04-01T00:00:00.000Z' : '2026-03-01T00:00:00.000Z');
    try {
      await fetch(
        `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-aggregate-snapshot/databases/(default)/documents`,
        { method: 'DELETE' }
      );
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.email });
      await db.doc('adminAllowlist/' + actor.email).set({ uid: actor.uid, modules: actor.modules });
      await db.doc('_insightsState/fieldMappings/forms/' + form + '/revisions/1').set({
        status: 'reviewed',
        version: 1,
        schemaHash: Mapping.hashSchema(Mapping.schema(fields)),
        entries
      });
      await db.doc('events/public').set({
        title: 'Public',
        visibility: 'public',
        status: 'confirmed',
        startAt: '2026-03-01T00:00:00.000Z',
        departmentId: 'type',
        seriesId: 'series'
      });
      await db.doc('events/private').set({
        title: 'Private secret',
        visibility: 'private',
        status: 'confirmed',
        startAt: '2026-03-02T00:00:00.000Z'
      });
      for (let offset = 0; offset < 5202; offset += 200) {
        const batch = db.batch();
        for (let i = offset; i < Math.min(offset + 200, 5202); i++) {
          const id = response(i),
            eventId = i === 0 ? 'private' : 'public';
          batch.set(db.doc(`registrationForms/${form}/responses/${id}`), {
            reference: id,
            formTitle: 'Synthetic',
            revision: 1,
            fields,
            answers: { name: 'Synthetic Person' },
            eventId,
            createdAt: createdAt(i)
          });
          batch.set(db.doc('_registrationInsights/' + key(form, id)), {
            formId: form,
            responseId: id,
            reference: id,
            formTitle: 'Synthetic',
            eventId,
            submittedAt: createdAt(i),
            search: 'synthetic person'
          });
        }
        await batch.commit();
      }
      for (let i = 0; i < 31; i++)
        await db.doc('_respondents/' + person(i)).set({ linkRevision: 1 });
      for (let offset = 0; offset < 5100; offset += 200) {
        const refs = Array.from({ length: Math.min(200, 5100 - offset) }, (_, j) =>
            db.doc(`registrationForms/${form}/responses/${response(offset + j)}`)
          ),
          sources = await db.getAll(...refs),
          batch = db.batch();
        for (let j = 0; j < sources.length; j++) {
          const i = offset + j,
            id = response(i);
          batch.set(db.doc('_respondentLinks/' + key(form, id)), {
            formId: form,
            responseId: id,
            revision: 1,
            personId: person(i),
            status: 'linked',
            sourceVersion: stamp(sources[j]),
            sourceGeneration: 0,
            mappingVersion: 1
          });
        }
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
      const started = Date.now(),
        input = {
          dateMode: 'custom',
          from: '2026-01-01',
          to: '2026-12-31',
          basis: 'submission',
          search: ''
        };
      let job = await Aggregate.start(db, actor, input),
        jobId = job.jobId;
      await assert.rejects(
        Aggregate.results(db, actor, { jobId }),
        (error) => error.status === 409
      );
      while (job.status === 'running')
        job = await Aggregate.step(db, actor, { jobId, step: job.step, search: '' });
      let result = await Aggregate.results(db, actor, { jobId });
      assert.equal(result.submissions, 5202);
      assert.equal(result.identified, 31);
      assert.equal(result.forms, 1);
      assert.equal(result.events, 1);
      assert.equal(result.drilldownAvailable, false);
      assert.deepEqual(result.items, []);
      assert.doesNotMatch(JSON.stringify(result), /Synthetic Person|Private secret/);
      assert.deepEqual(result.months, [
        { month: '2026-03', count: 5200 },
        { month: '2026-04', count: 2 }
      ]);
      await assert.rejects(
        Aggregate.results(db, actor, { jobId, export: 'xlsx' }),
        (error) => error.status === 403
      );
      console.log(
        `Synthetic aggregate: 5202 indexed records, ${job.step} steps, ${Date.now() - started}ms, ${direct} direct getAll reads, ${reads} transaction reads (query reads excluded).`
      );
      let eventJob = await Aggregate.start(db, actor, { ...input, basis: 'event' }),
        eventId = eventJob.jobId;
      while (eventJob.status === 'running')
        eventJob = await Aggregate.step(db, actor, {
          jobId: eventId,
          step: eventJob.step,
          search: ''
        });
      const eventResult = await Aggregate.results(db, actor, { jobId: eventId });
      assert.equal(eventResult.submissions, 5201);
      assert.equal(eventResult.identified, 31);
      assert.deepEqual(eventResult.months, [{ month: '2026-03', count: 5201 }]);
      await db.doc('events/new').set({
        title: 'Added',
        visibility: 'public',
        status: 'confirmed',
        startAt: '2026-05-01T00:00:00.000Z'
      });
      await assert.rejects(
        Aggregate.results(db, actor, { jobId: eventId }),
        (error) => error.status === 409
      );
      await Snapshot.cancel(db, actor, { jobId: eventId });
      let clean;
      do {
        clean = await Snapshot.cleanupExpired(db, eventId);
      } while (!clean.done);
      await db.doc('events/public').update({ title: 'Changed' });
      await assert.rejects(
        Aggregate.results(db, actor, { jobId }),
        (error) => error.status === 409
      );
      await Snapshot.cancel(db, actor, { jobId });
      do {
        clean = await Snapshot.cleanupExpired(db, jobId);
      } while (!clean.done);
      assert.equal((await db.doc(`registrationForms/${form}/responses/r0001`).get()).exists, true);
      await db
        .doc('adminAllowlist/' + actor.email)
        .update({ modules: ['form-insights', 'form-insights-people', 'form-insights-export'] });
      actor.modules = ['form-insights', 'form-insights-people', 'form-insights-export'];
      const event = await db.doc('events/public').get();
      await db.doc('_insightsState/programmeCategories/items/education').set({ name: 'Education' });
      await db
        .doc('_insightsState/programmeAssignments/events/public')
        .set({ version: 1, categoryIds: ['education'], eventVersion: stamp(event) });
      const scoped = {
          ...input,
          from: '2026-04-01',
          search: 'synthetic',
          categories: ['education'],
          bookingType: 'type',
          series: 'series',
          formId: form
        },
        small = await Aggregate.start(db, actor, scoped);
      job = small;
      await assert.rejects(
        Aggregate.step(db, actor, { jobId: job.jobId, step: 0, search: 'different' }),
        (error) => error.status === 409
      );
      while (job.status === 'running')
        job = await Aggregate.step(db, actor, {
          jobId: job.jobId,
          step: job.step,
          search: 'synthetic'
        });
      result = await Aggregate.results(db, actor, { jobId: job.jobId, pageSize: 1 });
      assert.equal(result.submissions, 2);
      assert.equal(result.identified, 0);
      assert.equal(result.items.length, 1);
      assert.ok(result.nextCursor);
      assert.equal(result.candidates.length, 2);
      const page = await Aggregate.results(db, actor, {
        jobId: job.jobId,
        pageSize: 1,
        cursor: result.nextCursor
      });
      assert.notEqual(page.items[0].reference, result.items[0].reference);
      assert.equal(
        (await Aggregate.results(db, actor, { jobId: job.jobId, export: 'xlsx' })).submissions,
        2
      );
      await db
        .doc('adminAllowlist/' + actor.email)
        .update({ modules: ['form-insights', 'form-insights-people'] });
      await assert.rejects(
        Aggregate.results(db, actor, { jobId: job.jobId, export: 'xlsx' }),
        (error) => error.status === 403
      );
      await db.doc('adminAllowlist/' + actor.email).update({ modules: actor.modules });
      await db
        .doc(`registrationForms/${form}/responses/${result.items[0].reference}`)
        .update({ reference: 'changed' });
      await assert.rejects(
        Aggregate.results(db, actor, { jobId: job.jobId }),
        (error) => error.status === 409
      );
      await db.doc('adminAllowlist/' + actor.email).update({ modules: ['form-insights'] });
      await assert.rejects(
        Aggregate.results(db, actor, { jobId: job.jobId }),
        (error) => error.status === 403
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
