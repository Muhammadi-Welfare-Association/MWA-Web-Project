const test = require('node:test'),
  assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const A = require('./registrations-api');
const State = require('./insights-state');
const site = 'https://refreshed.muhammadiwelfare.org.au';
test('expiry is exclusive at the next Sydney midnight and unpublished forms are never open', () => {
  const expiresAt = '2027-04-04T14:00:00.000Z';
  assert.equal(A.open({ published: true, expiresAt }, Date.parse(expiresAt) - 1), true);
  assert.equal(A.open({ published: true, expiresAt }, Date.parse(expiresAt)), false);
  assert.equal(A.open({ published: false, expiresAt }, 0), false);
});
test('form saves normalize legacy introductions and persist validated rich-text runs', async () => {
  const records = new Map(),
    db = {
      doc: (path) => ({ path, id: path.split('/').at(-1) }),
      collection: (name) => ({
        doc: () => ({ path: name + '/' + randomUUID() }),
        where: () => ({ limit: () => ({ collectionQuery: true }) })
      }),
      runTransaction: (work) => {
        let wrote = false;
        return work({
          get: async (ref) => {
            if (wrote) throw Error('Firestore requires all transaction reads before writes');
            if (ref.collectionQuery) return { docs: [] };
            const value = records.get(ref.path);
            return { exists: value !== undefined, data: () => value };
          },
          set: (ref, value) => {
            wrote = true;
            records.set(ref.path, value);
          },
          delete: (ref) => {
            wrote = true;
            records.delete(ref.path);
          },
          create: (ref, value) => {
            wrote = true;
            records.set(ref.path, value);
          }
        });
      }
    };
  const actor = { uid: 'forms-admin', email: 'forms@example.com' },
    base = {
      revision: 0,
      title: 'Community workshop',
      description: 'Welcome everyone',
      purpose: 'Arrange the workshop.',
      expiryDate: '2027-04-04',
      eventId: '',
      published: true,
      fields: [{ id: 'name', type: 'text', label: 'Full name', required: true, description: '' }]
    };
  const runs = [
      { text: 'Welcome ', bold: false },
      { text: 'everyone', bold: true }
    ],
    id = randomUUID();
  const saved = await A.save(db, id, { ...base, descriptionRuns: runs }, actor);
  assert.deepEqual(saved.form.descriptionRuns, runs);
  assert.deepEqual(
    records.get('registrationFormVersions/' + id + '/versions/1').fields,
    saved.form.fields
  );
  assert.equal(records.get('registrationFormVersions/' + id + '/versions/1').published, true);
  assert.equal(saved.form.description, 'Welcome everyone');
  assert.deepEqual(records.get('registrationListings/' + id).descriptionRuns, runs);
  const legacy = await A.save(
    db,
    randomUUID(),
    { ...base, description: '  Plain text  ', published: false },
    actor
  );
  assert.equal(legacy.form.description, 'Plain text');
  assert.deepEqual(legacy.form.descriptionRuns, [{ text: 'Plain text', bold: false }]);
  assert.equal(Object.hasOwn(legacy.form, 'poster'), false);
  const noPoster = await A.save(
    db,
    randomUUID(),
    { ...base, posterSize: 'large', posterAlt: 'Unused', published: true },
    actor
  );
  assert.equal(Object.hasOwn(noPoster.form, 'poster'), false);
  assert.equal(
    Object.hasOwn(records.get('registrationListings/' + noPoster.form.id), 'poster'),
    false
  );
  // #349: an open form can be link-only; it is not listed publicly but still opens by link.
  const unlisted = await A.save(db, randomUUID(), { ...base, listed: false }, actor);
  assert.equal(unlisted.form.listed, false);
  assert.equal(records.has('registrationListings/' + unlisted.form.id), false);
  assert.equal(A.open(unlisted.form, Date.parse('2027-04-04T00:00:00Z')), true);
  assert.equal(
    records.get('registrationFormVersions/' + unlisted.form.id + '/versions/1').listed,
    false
  );
  const relisted = await A.save(
    db,
    unlisted.form.id,
    { ...base, revision: 1, listed: true },
    actor
  );
  assert.equal(relisted.form.listed, true);
  assert.equal(records.has('registrationListings/' + unlisted.form.id), true);
  await A.save(db, unlisted.form.id, { ...base, revision: 2, listed: false }, actor);
  assert.equal(records.has('registrationListings/' + unlisted.form.id), false);
  assert.equal(saved.form.listed, true, 'older clients that omit listed keep listing');
  await assert.rejects(
    A.save(db, randomUUID(), { ...base, listed: 'yes' }, actor),
    (error) => error.status === 400
  );
  assert.equal(A.isListed({ published: true }), true);
  assert.equal(A.isListed({ published: true, listed: false }), false);
  assert.equal(A.isListed({ published: false, listed: true }), false);
  assert.equal(A.isListed({ published: true, competitionId: 'c' }), false);
  const competitionId = 'competition-draft';
  await assert.rejects(
    A.save(db, randomUUID(), { ...base, competitionId, published: true }, actor),
    (error) => error.status === 400
  );
  await assert.rejects(
    A.save(db, randomUUID(), { ...base, competitionId, published: false }, actor),
    (error) => error.status === 400
  );
  records.set('competitions/' + competitionId, { status: 'draft', adminUids: [actor.uid] });
  await assert.rejects(
    A.save(db, randomUUID(), { ...base, competitionId, published: false }, actor),
    (error) => error.status === 403
  );
  const linked = await A.save(
    db,
    randomUUID(),
    { ...base, competitionId, competitionPhase: 'submission', published: false },
    { ...actor, modules: ['competitions'] }
  );
  assert.equal(linked.form.competitionId, competitionId);
  assert.equal(linked.form.competitionPhase, 'submission');
  assert.equal(
    records.get('registrationFormVersions/' + linked.form.id + '/versions/1').competitionPhase,
    'submission'
  );
  await assert.rejects(
    A.save(
      db,
      randomUUID(),
      { ...base, competitionId, competitionPhase: 'judging', published: false },
      { ...actor, modules: ['competitions'] }
    ),
    (error) => error.status === 400
  );
  assert.equal(records.has('registrationListings/' + linked.form.id), false);

  await assert.rejects(
    A.save(
      db,
      randomUUID(),
      { ...base, descriptionRuns: [{ text: 'Welcome everyone', bold: true, html: '<script>' }] },
      actor
    ),
    (error) => error.status === 400
  );
});
test(
  'Form Builder API persistence, permission isolation, expiry, idempotency and paging',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async (t) => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore } = require('firebase-admin/firestore');
    const app = initializeApp({ projectId: 'demo-mwa-registrations' }, 'registration-tests'),
      db = getFirestore(app);
    await fetch(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-mwa-registrations/databases/(default)/documents`,
      { method: 'DELETE' }
    );
    const actor = { uid: 'forms-admin', email: 'forms@example.com' },
      token = { ...actor, email_verified: true, firebase: { sign_in_provider: 'google.com' } };
    const getAuth = () => ({ verifyIdToken: async () => token });
    const origins = new Set([site]);
    const input = {
      revision: 0,
      title: 'Community workshop',
      description: 'Join us',
      purpose: 'Arrange the workshop.',
      expiryDate: '2027-04-04',
      eventId: '',
      published: false,
      fields: [{ id: 'name', type: 'text', label: 'Full name', required: true, description: '' }]
    };
    async function route(path = '', method = 'GET', body, authorized = false, origin = site) {
      const [pathname, search] = path.split('?');
      let status = 200,
        value;
      await A.handle(
        {
          path: '/api/registrations' + pathname,
          method,
          body,
          ip: 'route-test',
          query: Object.fromEntries(new URLSearchParams(search)),
          get: (key) =>
            key === 'Origin'
              ? origin
              : key === 'Authorization' && authorized
                ? 'Bearer fixture-token'
                : '',
          is: () => true
        },
        {
          status: (code) => {
            status = code;
            return {
              json: (data) => {
                value = data;
              }
            };
          },
          json: (data) => {
            value = data;
          }
        },
        { db, getAuth, origins }
      );
      return { status, value };
    }
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.email });
      const team = db.doc('adminAllowlist/' + actor.email);
      await team.set({ uid: actor.uid, modules: ['form-builder'] });
      await t.test(
        'module access is independent of CMS and legacy access; expired and revoked sessions fail',
        async () => {
          assert.equal((await route('/admin')).status, 401);
          for (const entry of [
            { modules: ['website-cms'] },
            {},
            { modules: [] },
            { modules: ['form-builder'], accessExpiresAt: new Date(0) }
          ]) {
            await team.set({ uid: actor.uid, ...entry });
            assert.equal((await route('/admin', 'GET', null, true)).status, 403);
          }
          await team.set({ uid: actor.uid, modules: ['form-builder'] });
          assert.equal((await route('/admin', 'GET', null, true)).status, 200);
        }
      );
      const id = randomUUID();
      await t.test('required expiry, DST conversion and draft/public separation', async () => {
        for (const patch of [
          { expiryDate: '' },
          { expiryDate: '2027-02-30' },
          { expiryDate: '2020-01-01', published: true }
        ]) {
          await assert.rejects(
            A.save(db, id, { ...input, ...patch }, actor),
            (error) => error.status === 400
          );
        }
        const formsGenerationBefore = await State.readFormsGeneration(db),
          draft = await A.save(db, id, input, actor);
        assert.equal(draft.form.expiresAt, '2027-04-04T14:00:00.000Z');
        assert.equal(await State.readFormsGeneration(db), formsGenerationBefore + 1);
        assert.deepEqual(draft.form.descriptionRuns, [{ text: 'Join us', bold: false }]);
        assert.equal((await db.doc('registrationListings/' + id).get()).exists, false);
        assert.equal((await route('/' + id)).status, 410);
        await A.save(db, id, { ...draft.form, published: true }, actor);
        const publicForm = await route('/' + id);
        assert.equal(publicForm.status, 200);
        assert.equal(publicForm.value.form.updatedBy, undefined);
        assert.equal(publicForm.value.form.published, undefined);
        assert.deepEqual(publicForm.value.form.descriptionRuns, [{ text: 'Join us', bold: false }]);
        assert.equal(
          (await route()).value.items.some((row) => row.id === id),
          true
        );
        await assert.rejects(
          A.save(db, id, { ...input, published: true }, actor),
          (error) => error.status === 409
        );
        const richId = randomUUID(),
          richRuns = [
            { text: 'Please ', bold: false },
            { text: 'join us', bold: true }
          ];
        const rich = await A.save(
          db,
          richId,
          {
            ...input,
            title: 'Formatted introduction',
            description: 'Please join us',
            descriptionRuns: richRuns
          },
          actor
        );
        assert.deepEqual(rich.form.descriptionRuns, richRuns);
        await A.save(db, richId, { ...rich.form, published: true }, actor);
        assert.deepEqual((await route('/' + richId)).value.form.descriptionRuns, richRuns);
        await assert.rejects(
          A.save(
            db,
            randomUUID(),
            { ...input, description: 'Mismatch', descriptionRuns: richRuns },
            actor
          ),
          (error) => error.status === 400
        );
        const summer = await A.save(
          db,
          randomUUID(),
          { ...input, expiryDate: '2027-01-15' },
          actor
        );
        assert.equal(summer.form.expiresAt, '2027-01-15T13:00:00.000Z');
      });
      await t.test(
        'anonymous submission validates answers, preserves snapshots and deduplicates concurrent retries',
        async () => {
          const response = {
            revision: 2,
            requestId: randomUUID(),
            answers: { name: 'Synthetic Visitor' }
          };
          const sourceVersionRef = State.versionRef(db, 'source', id),
            sourceGenerationBefore = (await sourceVersionRef.get()).data()?.generation || 0;
          const results = await Promise.all([
            A.submit(db, id, response, 'test'),
            A.submit(db, id, response, 'test')
          ]);
          assert.equal(results[0].reference, results[1].reference);
          assert.equal(
            (await sourceVersionRef.get()).data().generation,
            sourceGenerationBefore + 1
          );
          const rows = await db.collection('registrationForms/' + id + '/responses').get();
          assert.equal(rows.size, 1);
          await assert.rejects(
            A.submit(db, id, { ...response, answers: { name: 'Other' } }, 'test'),
            (error) => error.status === 409
          );
          for (const patch of [
            { revision: 1 },
            { answers: { name: '' } },
            { answers: { name: 'Visitor', unknown: 'value' } },
            { website: 'bot' }
          ]) {
            await assert.rejects(
              A.submit(db, id, { ...response, requestId: randomUUID(), ...patch }, 'test'),
              (error) => [400, 409].includes(error.status)
            );
          }
          const current = (await db.doc('registrationForms/' + id).get()).data();
          await A.save(
            db,
            id,
            { ...current, fields: [{ ...input.fields[0], label: 'Changed name question' }] },
            actor
          );
          assert.equal(rows.docs[0].data().fields[0].label, 'Full name');
          const fresh = { ...response, revision: 3, requestId: randomUUID() };
          for (let i = 0; i < 10; i++)
            await A.submit(db, id, { ...fresh, requestId: randomUUID() }, 'rate-ip');
          await assert.rejects(
            A.submit(db, id, { ...fresh, requestId: randomUUID() }, 'rate-ip'),
            (error) => error.status === 429
          );
          assert.equal((await route('/admin/' + id + '/responses')).status, 401);
          const adminResponses = await route('/admin/' + id + '/responses', 'GET', null, true);
          assert.equal(adminResponses.status, 200);
          assert.equal(adminResponses.value.items.length, 11);
          assert.equal(adminResponses.value.items[0].digest, undefined);
          assert.equal(
            (await route('/' + id + '/submit', 'POST', fresh, false, 'https://other.example'))
              .status,
            403
          );
          await A.save(db, id, { ...current, revision: 3, published: false }, actor);
          assert.equal((await route('/' + id)).status, 410);
          await assert.rejects(
            A.submit(db, id, { ...fresh, requestId: randomUUID() }, 'test'),
            (error) => error.status === 410
          );
          assert.equal(
            (await route()).value.items.some((row) => row.id === id),
            false
          );
          assert.equal((await A.submit(db, id, response, 'test')).reference, results[0].reference);
        }
      );
      await t.test(
        'linked events are rechecked and private fields never leave the server',
        async () => {
          const eventId = 'linked-' + randomUUID(),
            event = db.doc('events/' + eventId),
            formId = randomUUID();
          await event.set({
            title: 'Public gathering',
            startAt: '2027-02-01T22:00:00.000Z',
            status: 'confirmed',
            visibility: 'private',
            contactEmail: 'private@example.com'
          });
          await assert.rejects(
            A.save(db, formId, { ...input, published: true, eventId }, actor),
            (error) => error.status === 400
          );
          await event.update({ visibility: 'public' });
          await A.save(db, formId, { ...input, published: true, eventId }, actor);
          let form = (await route('/' + formId)).value.form;
          assert.equal(form.event.title, 'Public gathering');
          assert.equal(form.event.contactEmail, undefined);
          const options = await route('/admin/events?date=2027-02-02', 'GET', null, true);
          assert.equal(options.status, 200);
          assert.equal(
            options.value.items.some((row) => row.id === eventId),
            true
          );
          await event.update({ status: 'cancelled' });
          form = (await route('/' + formId)).value.form;
          assert.equal(form.event, null);
        }
      );
      await t.test(
        'public, admin and response pagination use document cursors without truncation',
        async () => {
          const batch = db.batch(),
            ids = [];
          for (let i = 0; i < 55; i++) {
            const formId = randomUUID();
            ids.push(formId);
            const record = {
              ...input,
              revision: 1,
              published: true,
              expiresAt: '2028-01-01T13:00:00.000Z',
              createdAt: '2026-11-03T00:00:00.000Z'
            };
            batch.set(db.doc('registrationForms/' + formId), record);
            batch.set(db.doc('registrationListings/' + formId), {
              id: formId,
              title: record.title,
              description: record.description,
              expiryDate: record.expiryDate,
              expiresAt: record.expiresAt
            });
            batch.set(
              db.doc(
                'registrationForms/' + id + '/responses/' + ('a' + i.toString().padStart(63, '0'))
              ),
              {
                reference: 'Synthetic ' + i,
                answers: { name: 'Paging' },
                fields: input.fields,
                createdAt: '2026-11-03T00:00:00.000Z'
              }
            );
          }
          await batch.commit();
          for (const [path, admin] of [
            ['', false],
            ['/admin', true],
            ['/admin/' + id + '/responses', true]
          ]) {
            const first = await route(path, 'GET', null, admin);
            assert.equal(first.status, 200);
            assert.equal(first.value.items.length, 50);
            assert.ok(first.value.next);
            const second = await route(path + '?after=' + first.value.next, 'GET', null, admin);
            assert.equal(second.status, 200);
            assert.ok(second.value.items.length >= 5);
            assert.equal(second.value.next, null);
            assert.equal(
              new Set([...first.value.items, ...second.value.items].map((row) => row.id)).size,
              first.value.items.length + second.value.items.length
            );
            if (path.endsWith('/responses')) {
              const rows = [...first.value.items, ...second.value.items];
              assert.deepEqual(
                rows.map((row) => row.createdAt),
                rows
                  .map((row) => row.createdAt)
                  .sort()
                  .reverse()
              );
            }
          }
        }
      );
      await t.test(
        'Excel export cutoff excludes later submissions and preparation rechecks module access',
        async () => {
          const asOf = '2026-11-03T00:00:00.000Z',
            path = '/admin/' + id;
          await db.doc('registrationForms/' + id + '/responses/later').set({
            createdAt: '2026-11-03T00:00:00.001Z',
            fields: input.fields,
            answers: { name: 'Later' }
          });
          const first = await route(path + '/responses?asOf=' + asOf, 'GET', null, true);
          assert.equal(first.status, 200);
          assert.equal(first.value.items.length, 50);
          const second = await route(
            path + '/responses?asOf=' + asOf + '&after=' + first.value.next,
            'GET',
            null,
            true
          );
          assert.equal(second.value.items.length, 5);
          assert.equal(
            second.value.items.some((row) => row.id === 'later'),
            false
          );
          for (const cutoff of ['bad', '2026-02-30T00:00:00.000Z', '9999-12-31T00:00:00.000Z']) {
            assert.equal(
              (await route(path + '/responses?asOf=' + cutoff, 'GET', null, true)).status,
              400
            );
          }
          assert.equal((await route(path + '/export', 'POST', { asOf, count: 55 })).status, 401);
          await team.set({ uid: actor.uid, modules: ['website-cms'] });
          assert.equal(
            (await route(path + '/export', 'POST', { asOf, count: 55 }, true)).status,
            403
          );
          await team.set({ uid: actor.uid, modules: ['form-builder'] });
          assert.equal(
            (await route(path + '/export', 'POST', { asOf, count: 20001 }, true)).status,
            400
          );
          assert.equal(
            (await route(path + '/export', 'POST', { asOf, count: 55, filtered: true }, true))
              .status,
            200
          );
          const audit = await db
            .collection('auditLog')
            .where('action', '==', 'registration.export_prepared')
            .get();
          assert.equal(audit.size, 1);
          assert.equal(audit.docs[0].data().userId, actor.uid);
          assert.equal(audit.docs[0].data().reportedCount, 55);
          assert.equal(audit.docs[0].data().filtered, true);
        }
      );
      await t.test(
        'admins correct saved answers without changing consent, reference, submission order or original snapshots',
        async () => {
          const formId = randomUUID(),
            consent = {
              id: 'consent',
              label: 'Agreement',
              type: 'consent',
              terms: 'Original terms',
              required: true
            };
          const saved = await A.save(
            db,
            formId,
            { ...input, published: true, fields: [...input.fields, consent] },
            actor
          );
          const submission = {
            revision: 1,
            requestId: randomUUID(),
            answers: { name: 'Original visitor', consent: true }
          };
          const receipt = await A.submit(db, formId, submission, 'edit-test');
          const collection = db.collection('registrationForms/' + formId + '/responses'),
            original = (await collection.get()).docs[0],
            path = '/admin/' + formId + '/responses/' + original.id;
          const sourceVersionRef = State.versionRef(db, 'source', formId),
            sourceGenerationBefore = (await sourceVersionRef.get()).data().generation;
          const correction = {
            editRevision: 0,
            answers: { name: 'Corrected visitor', consent: true }
          };
          assert.equal((await route(path, 'PUT', correction)).status, 401);
          await team.set({ uid: actor.uid, modules: ['website-cms'] });
          assert.equal((await route(path, 'PUT', correction, true)).status, 403);
          await team.set({
            uid: actor.uid,
            modules: ['form-builder'],
            accessExpiresAt: new Date(0)
          });
          assert.equal((await route(path, 'PUT', correction, true)).status, 403);
          await team.set({ uid: actor.uid, modules: ['form-builder'] });
          assert.equal(
            (await route(path, 'PUT', correction, true, 'https://other.invalid')).status,
            403
          );
          for (const answers of [
            { name: 'Corrected visitor', consent: false },
            { name: 'Corrected visitor' },
            { name: '', consent: true },
            { name: 'Corrected visitor', consent: true, unknown: 'new' }
          ]) {
            assert.equal(
              (await route(path, 'PUT', { editRevision: 0, answers }, true)).status,
              400
            );
          }
          await A.save(
            db,
            formId,
            {
              ...saved.form,
              published: false,
              fields: [
                { ...input.fields[0], type: 'number' },
                { ...consent, terms: 'New terms' }
              ]
            },
            actor
          );
          const result = await route(
            path,
            'PUT',
            { ...correction, createdAt: '1900-01-01', reference: 'FORGED', fields: [] },
            true
          );
          assert.equal(result.status, 200);
          assert.equal(result.value.response.editRevision, 1);
          assert.equal(result.value.response.originalAnswers, undefined);
          assert.equal(result.value.response.digest, undefined);
          assert.equal((await route(path, 'PUT', correction, true)).status, 409);
          assert.equal(
            (
              await route(
                path,
                'PUT',
                { editRevision: 1, answers: { name: 'Second correction', consent: true } },
                true
              )
            ).status,
            200
          );
          const current = (await original.ref.get()).data();
          assert.deepEqual(current.originalAnswers, submission.answers);
          assert.equal(current.answers.name, 'Second correction');
          assert.equal(
            (await sourceVersionRef.get()).data().generation,
            sourceGenerationBefore + 2
          );
          assert.equal(current.createdAt, original.data().createdAt);
          assert.equal(current.reference, receipt.reference);
          assert.deepEqual(current.fields, original.data().fields);
          assert.equal(current.digest, original.data().digest);
          assert.equal(current.editedBy, actor.uid);
          assert.equal(
            (await A.submit(db, formId, submission, 'edit-test')).reference,
            receipt.reference
          );
          const audit = await db
            .collection('auditLog')
            .where('action', '==', 'registration.response_updated')
            .get();
          assert.equal(audit.size, 2);
          for (const doc of audit.docs) {
            assert.deepEqual(doc.data().changedFields, ['name']);
            assert.equal(doc.data().answers, undefined);
          }
        }
      );
    } finally {
      await deleteApp(app);
    }
  }
);
