const test = require('node:test'),
  assert = require('node:assert/strict');
const R = require('./insights-respondent'),
  M = require('./insights-mapping'),
  I = require('./form-insights'),
  State = require('./insights-state');
test('contact normalization is conservative and preserves plus tags', () => {
  assert.equal(R.email('  PERSON+tag@Example.Invalid '), 'person+tag@example.invalid');
  assert.equal(R.email('bad address'), '');
  assert.equal(R.mobile('0412 345 678'), '+61412345678');
  assert.equal(R.mobile('12345'), '');
  assert.notEqual(R.email('a.b@example.invalid'), R.email('ab@example.invalid'));
});

test(
  'reviewed links require live people permission and remain source-bound, private and reversible',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore } = require('firebase-admin/firestore');
    const app = initializeApp({ projectId: 'demo-respondent-foundation' }, 'respondent-foundation'),
      db = getFirestore(app),
      formId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      origin = 'http://localhost:5174';
    const owner = {
        uid: 'owner',
        email: 'admin@muhammadiwelfare.org.au',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      },
      other = {
        uid: 'other',
        email: 'other@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      },
      people = {
        uid: 'people',
        email: 'people@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      };
    const fields = [
      { id: 'name', type: 'text', label: 'Name', required: true, options: [] },
      { id: 'email', type: 'email', label: 'Email', required: true, options: [] },
      {
        id: 'consent',
        type: 'consent',
        label: 'Consent',
        required: true,
        options: [],
        terms: 'Terms'
      },
      { id: 'participant', type: 'text', label: 'Child', required: false, options: [] }
    ];
    const response = (name, contact) => ({
      reference: 'SYNTHETIC',
      revision: 1,
      fields,
      answers: { name, email: contact, consent: true, participant: 'Child' },
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    const entries = [
      { fieldId: 'name', role: 'respondent-name', concept: '' },
      { fieldId: 'email', role: 'respondent-email', concept: '' },
      { fieldId: 'consent', role: '', concept: '' },
      { fieldId: 'participant', role: 'participant-name', concept: '' }
    ];
    async function scan() {
      let j = await M.startScan(db, owner, { formId, mode: 'inspect', revision: 1 });
      while (j.status === 'running') j = await M.stepScan(db, owner, j.jobId);
      return j;
    }
    async function route(token, body, path = '/respondent') {
      let status = 200,
        value;
      const res = {
        status: (n) => {
          status = n;
          return res;
        },
        json: (v) => {
          value = v;
          return res;
        }
      };
      await I.handle(
        {
          path: '/api/form-insights' + path,
          method: 'POST',
          body,
          query: {},
          is: () => true,
          get: (name) => (name === 'Authorization' ? ['Bearer', 'synthetic'].join(' ') : origin)
        },
        res,
        { db, getAuth: () => ({ verifyIdToken: async () => token }), origins: new Set([origin]) }
      );
      return { status, value };
    }
    try {
      await fetch(
        `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-respondent-foundation/databases/(default)/documents`,
        { method: 'DELETE' }
      );
      await db.doc('users/owner').set({ role: 'admin', email: owner.email });
      await db.doc('users/other').set({ role: 'admin', email: other.email });
      await db.doc('users/people').set({ role: 'admin', email: people.email });
      await db
        .doc('adminAllowlist/' + other.email)
        .set({ uid: other.uid, modules: ['form-insights', 'form-insights-export'] });
      await db
        .doc('adminAllowlist/' + people.email)
        .set({ uid: people.uid, modules: ['form-insights-people'] });
      await db.doc('registrationForms/' + formId).set({ revision: 1, fields });
      for (const [id, name] of [
        ['one', 'Adult One'],
        ['two', 'Different Person'],
        ['three', 'Adult One']
      ])
        await db
          .doc(`registrationForms/${formId}/responses/${id}`)
          .set(response(name, 'shared@example.invalid'));
      await db
        .doc(`registrationForms/${formId}/responses/four`)
        .set(response('Independent Reviewer', 'distinct@example.invalid'));
      let j = await scan();
      await M.write(db, owner, {
        formId,
        revision: 1,
        action: 'save',
        scanId: j.jobId,
        version: 0,
        entries
      });
      assert.equal(
        (await route(owner, { action: 'inspect', formId, responseId: 'one', scanId: j.jobId }))
          .status,
        409
      );
      await M.write(db, owner, {
        formId,
        revision: 1,
        action: 'review',
        scanId: j.jobId,
        version: 1
      });
      let peopleScan = await route(
        people,
        { action: 'start', formId, revision: 1 },
        '/respondent-scan'
      );
      assert.equal(peopleScan.status, 201);
      while (peopleScan.value.status === 'running')
        peopleScan = await route(
          people,
          { action: 'step', jobId: peopleScan.value.jobId },
          '/respondent-scan'
        );
      assert.equal(peopleScan.value.status, 'complete');
      assert.equal(
        (
          await route(people, {
            action: 'inspect',
            formId,
            responseId: 'one',
            scanId: peopleScan.value.jobId
          })
        ).status,
        200
      );
      assert.equal(
        (await route(other, { action: 'start', formId, revision: 1 }, '/respondent-scan')).status,
        403
      );
      let independent = await route(people, {
        action: 'inspect',
        formId,
        responseId: 'four',
        scanId: peopleScan.value.jobId
      });
      const originalTransaction = db.runTransaction.bind(db);
      let revoke = true;
      db.runTransaction = async (...args) => {
        if (revoke) {
          revoke = false;
          await db.doc('adminAllowlist/' + people.email).update({ modules: [] });
        }
        return originalTransaction(...args);
      };
      assert.equal(
        (
          await route(people, {
            action: 'create',
            formId,
            responseId: 'four',
            scanId: peopleScan.value.jobId,
            reviewToken: independent.value.reviewToken
          })
        ).status,
        403
      );
      db.runTransaction = originalTransaction;
      await db.doc('adminAllowlist/' + people.email).update({ modules: ['form-insights-people'] });
      independent = await route(people, {
        action: 'inspect',
        formId,
        responseId: 'four',
        scanId: peopleScan.value.jobId
      });
      assert.equal(
        (
          await route(people, {
            action: 'create',
            formId,
            responseId: 'four',
            scanId: peopleScan.value.jobId,
            reviewToken: independent.value.reviewToken
          })
        ).status,
        200
      );
      let inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'one',
        scanId: j.jobId
      });
      assert.equal(inspect.status, 200, JSON.stringify(inspect.value));
      assert.equal(inspect.value.status, 'unresolved');
      assert.equal(inspect.value.candidateCount, 0);
      assert.equal(
        (await route(other, { action: 'inspect', formId, responseId: 'one', scanId: j.jobId }))
          .status,
        403
      );
      const first = await route(owner, {
        action: 'create',
        formId,
        responseId: 'one',
        scanId: j.jobId,
        reviewToken: inspect.value.reviewToken
      });
      assert.equal(first.status, 200, JSON.stringify(first.value));
      let separate = await route(people, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: peopleScan.value.jobId
      });
      assert.equal(separate.value.candidateCount, 1);
      const second = await route(people, {
        action: 'create',
        formId,
        responseId: 'two',
        scanId: peopleScan.value.jobId,
        reviewToken: separate.value.reviewToken
      });
      assert.equal(second.status, 200, JSON.stringify(second.value));
      let preview = await route(people, {
        action: 'merge-preview',
        sourceId: second.value.personId,
        targetId: first.value.personId
      });
      assert.equal(preview.status, 200, JSON.stringify(preview.value));
      assert.equal(preview.value.sourceCount, 1);
      assert.equal(preview.value.targetCount, 1);
      assert.equal(
        (
          await route(people, {
            action: 'merge-preview',
            sourceId: first.value.personId,
            targetId: first.value.personId
          })
        ).status,
        400
      );
      assert.equal(
        (
          await route(other, {
            action: 'merge-confirm',
            sourceId: second.value.personId,
            targetId: first.value.personId,
            reviewToken: preview.value.reviewToken
          })
        ).status,
        403
      );
      let denyMerge = true;
      db.runTransaction = async (...args) => {
        if (denyMerge) {
          denyMerge = false;
          await db.doc('adminAllowlist/' + people.email).update({ modules: [] });
        }
        return originalTransaction(...args);
      };
      assert.equal(
        (
          await route(people, {
            action: 'merge-confirm',
            sourceId: second.value.personId,
            targetId: first.value.personId,
            reviewToken: preview.value.reviewToken
          })
        ).status,
        403
      );
      db.runTransaction = originalTransaction;
      await db.doc('adminAllowlist/' + people.email).update({ modules: ['form-insights-people'] });
      const savedAnswers = (await db.doc(`registrationForms/${formId}/responses/two`).get()).data()
        .answers;
      const merged = await route(people, {
        action: 'merge-confirm',
        sourceId: second.value.personId,
        targetId: first.value.personId,
        reviewToken: preview.value.reviewToken
      });
      assert.equal(merged.status, 200, JSON.stringify(merged.value));
      assert.equal(
        (await route(people, { action: 'history', personId: first.value.personId })).value.items
          .length,
        2
      );
      assert.equal(
        (await route(people, { action: 'history', personId: first.value.personId })).value
          .lastMergeOperation,
        merged.value.operationId
      );
      assert.equal(
        (await route(people, { action: 'history', personId: second.value.personId })).status,
        409
      );
      assert.deepEqual(
        (await db.doc(`registrationForms/${formId}/responses/two`).get()).data().answers,
        savedAnswers
      );
      assert.equal(
        (await route(other, { action: 'merge-undo', operationId: merged.value.operationId }))
          .status,
        403
      );
      let denyUndo = true;
      db.runTransaction = async (...args) => {
        if (denyUndo) {
          denyUndo = false;
          await db.doc('adminAllowlist/' + people.email).update({ modules: [] });
        }
        return originalTransaction(...args);
      };
      assert.equal(
        (await route(people, { action: 'merge-undo', operationId: merged.value.operationId }))
          .status,
        403
      );
      db.runTransaction = originalTransaction;
      await db.doc('adminAllowlist/' + people.email).update({ modules: ['form-insights-people'] });
      assert.equal(
        (await route(people, { action: 'merge-undo', operationId: merged.value.operationId }))
          .status,
        200
      );
      assert.equal(
        (await route(people, { action: 'merge-undo', operationId: merged.value.operationId }))
          .status,
        409
      );
      const extra = [];
      for (let i = 0; i < 39; i++) {
        const ref = db.collection('_respondentLinks').doc('extra-' + i);
        extra.push(ref);
        await ref.set({ personId: second.value.personId, status: 'unlinked' });
      }
      assert.equal(
        (
          await route(people, {
            action: 'merge-preview',
            sourceId: second.value.personId,
            targetId: first.value.personId
          })
        ).status,
        422
      );
      for (const ref of extra) await ref.delete();
      preview = await route(people, {
        action: 'merge-preview',
        sourceId: second.value.personId,
        targetId: first.value.personId
      });
      const mergeMapping = db.doc(`_insightsState/fieldMappings/forms/${formId}/revisions/1`),
        beforeMergeMapping = (await mergeMapping.get()).data();
      await mergeMapping.update({ status: 'draft', version: beforeMergeMapping.version + 1 });
      assert.equal(
        (
          await route(people, {
            action: 'merge-confirm',
            sourceId: second.value.personId,
            targetId: first.value.personId,
            reviewToken: preview.value.reviewToken
          })
        ).status,
        409
      );
      await mergeMapping.set(beforeMergeMapping);
      await db
        .doc(`registrationForms/${formId}/responses/one`)
        .update({ 'answers.name': 'Candidate correction' });
      assert.equal(
        (
          await route(people, {
            action: 'merge-confirm',
            sourceId: second.value.personId,
            targetId: first.value.personId,
            reviewToken: preview.value.reviewToken
          })
        ).status,
        409
      );
      let refresh = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'one',
        scanId: j.jobId
      });
      assert.equal(
        (
          await route(owner, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: refresh.value.reviewToken
          })
        ).status,
        200
      );
      preview = await route(people, {
        action: 'merge-preview',
        sourceId: second.value.personId,
        targetId: first.value.personId
      });
      const mergedAgain = await route(people, {
        action: 'merge-confirm',
        sourceId: second.value.personId,
        targetId: first.value.personId,
        reviewToken: preview.value.reviewToken
      });
      assert.equal(mergedAgain.status, 200, JSON.stringify(mergedAgain.value));
      await db
        .doc(`registrationForms/${formId}/responses/one`)
        .update({ 'answers.name': 'Changed after merge' });
      assert.equal(
        (await route(people, { action: 'merge-undo', operationId: mergedAgain.value.operationId }))
          .status,
        409
      );
      refresh = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'one',
        scanId: j.jobId
      });
      assert.equal(
        (
          await route(owner, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: refresh.value.reviewToken
          })
        ).status,
        200
      );
      assert.equal(
        (await route(people, { action: 'merge-undo', operationId: mergedAgain.value.operationId }))
          .status,
        409
      );
      assert.equal(
        (await route(owner, { action: 'unlink', formId, responseId: 'two' })).status,
        200
      );
      inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: j.jobId
      });
      assert.equal(inspect.value.status, 'unresolved');
      assert.equal(inspect.value.candidateCount, 1);
      assert.deepEqual(inspect.value.source.names, ['Different Person']);
      assert.deepEqual(inspect.value.candidates[0].names, ['Changed after merge']);
      const staleReview = inspect.value.reviewToken;
      await db
        .doc(`registrationForms/${formId}/responses/one`)
        .update({ 'answers.name': 'Corrected candidate' });
      assert.equal(
        (
          await route(owner, {
            action: 'link',
            formId,
            responseId: 'two',
            scanId: j.jobId,
            personId: first.value.personId,
            reviewToken: staleReview
          })
        ).status,
        409
      );
      let recheck = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'one',
        scanId: j.jobId
      });
      assert.equal(recheck.value.status, 'review-required');
      assert.equal(
        (
          await route(owner, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: recheck.value.reviewToken
          })
        ).status,
        200
      );
      assert.equal(
        (
          await route(owner, {
            action: 'link',
            formId,
            responseId: 'two',
            scanId: j.jobId,
            personId: first.value.personId,
            reviewToken: staleReview
          })
        ).status,
        409
      );
      inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: j.jobId
      });
      const mappingRef = db.doc(`_insightsState/fieldMappings/forms/${formId}/revisions/1`),
        savedMapping = (await mappingRef.get()).data();
      await mappingRef.update({ status: 'draft', version: savedMapping.version + 1 });
      assert.equal(
        (
          await route(owner, {
            action: 'link',
            formId,
            responseId: 'two',
            scanId: j.jobId,
            personId: first.value.personId,
            reviewToken: inspect.value.reviewToken
          })
        ).status,
        409
      );
      await mappingRef.set(savedMapping);
      inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: j.jobId
      });
      const transaction = db.runTransaction.bind(db);
      let intercept = true;
      db.runTransaction = async (...args) => {
        if (intercept) {
          intercept = false;
          await db.doc('users/owner').update({ role: 'member' });
        }
        return transaction(...args);
      };
      assert.equal(
        (
          await route(owner, {
            action: 'link',
            formId,
            responseId: 'two',
            scanId: j.jobId,
            personId: first.value.personId,
            reviewToken: inspect.value.reviewToken
          })
        ).status,
        403
      );
      db.runTransaction = transaction;
      await db.doc('users/owner').update({ role: 'admin' });
      inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: j.jobId
      });
      intercept = true;
      db.runTransaction = async (...args) => {
        if (intercept) {
          intercept = false;
          await db
            .doc(`registrationForms/${formId}/responses/one`)
            .update({ 'answers.name': 'Changed during confirmation' });
        }
        return transaction(...args);
      };
      assert.equal(
        (
          await route(owner, {
            action: 'link',
            formId,
            responseId: 'two',
            scanId: j.jobId,
            personId: first.value.personId,
            reviewToken: inspect.value.reviewToken
          })
        ).status,
        409
      );
      db.runTransaction = transaction;
      recheck = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'one',
        scanId: j.jobId
      });
      assert.equal(
        (
          await route(owner, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: recheck.value.reviewToken
          })
        ).status,
        200
      );
      inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: j.jobId
      });
      const linked = await route(owner, {
        action: 'link',
        formId,
        responseId: 'two',
        scanId: j.jobId,
        personId: first.value.personId,
        reviewToken: inspect.value.reviewToken
      });
      assert.equal(linked.status, 200, JSON.stringify(linked.value));
      intercept = true;
      db.runTransaction = async (...args) => {
        if (intercept) {
          intercept = false;
          await db.doc('users/owner').update({ role: 'member' });
        }
        return transaction(...args);
      };
      assert.equal(
        (await route(owner, { action: 'unlink', formId, responseId: 'two' })).status,
        403
      );
      db.runTransaction = transaction;
      await db.doc('users/owner').update({ role: 'admin' });
      const history = await route(owner, { action: 'history', personId: first.value.personId });
      assert.equal(history.status, 200);
      assert.equal(history.value.items.length, 2);
      assert.equal(
        (await db.doc(`registrationForms/${formId}/responses/two`).get()).data().answers.consent,
        true
      );
      await db
        .doc(`registrationForms/${formId}/responses/one`)
        .update({ 'answers.name': 'Corrected' });
      await State.recordSourceChange(db, formId);
      j = await scan();
      inspect = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'one',
        scanId: j.jobId
      });
      assert.equal(inspect.value.status, 'review-required');
      assert.equal(inspect.value.personId, first.value.personId);
      intercept = true;
      db.runTransaction = async (...args) => {
        if (intercept) {
          intercept = false;
          await db.doc('users/owner').update({ role: 'member' });
        }
        return transaction(...args);
      };
      assert.equal(
        (
          await route(owner, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: inspect.value.reviewToken
          })
        ).status,
        403
      );
      db.runTransaction = transaction;
      await db.doc('users/owner').update({ role: 'admin' });
      const noCandidate = await route(owner, {
        action: 'inspect',
        formId,
        responseId: 'three',
        scanId: j.jobId
      });
      assert.equal(noCandidate.value.candidateCount, 0);
      assert.ok(noCandidate.value.staleCandidateCount > 0);
      assert.equal(
        (
          await route(other, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: inspect.value.reviewToken
          })
        ).status,
        403
      );
      assert.equal(
        (
          await route(owner, {
            action: 'reconfirm',
            formId,
            responseId: 'one',
            scanId: j.jobId,
            reviewToken: inspect.value.reviewToken
          })
        ).status,
        200
      );
      assert.equal(
        (await route(owner, { action: 'inspect', formId, responseId: 'three', scanId: j.jobId }))
          .value.candidateCount,
        1
      );
      await M.write(db, owner, {
        formId,
        revision: 1,
        action: 'save',
        scanId: j.jobId,
        version: 2,
        entries
      });
      assert.equal(
        (await route(owner, { action: 'inspect', formId, responseId: 'three', scanId: j.jobId }))
          .status,
        409
      );
      assert.equal(
        (await route(other, { action: 'unlink', formId, responseId: 'two' })).status,
        403
      );
      assert.equal(
        (await route(owner, { action: 'unlink', formId, responseId: 'two' })).status,
        200
      );
      const peopleInspection = await route(people, {
        action: 'inspect',
        formId,
        responseId: 'two',
        scanId: peopleScan.value.jobId
      });
      assert.equal(peopleInspection.status, 409); // source generation changed
      await db.doc('adminAllowlist/' + other.email).delete();
      assert.equal(
        (await route(other, { action: 'history', personId: first.value.personId })).status,
        403
      );
      const audits = await db.collection('auditLog').get(),
        auditText = JSON.stringify(audits.docs.map((doc) => doc.data()));
      assert.doesNotMatch(auditText, /shared@example\.invalid|Adult One|Different Person|Child/);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
