'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const sharp = require('sharp');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const Registration = require('./registrations-api');
const Access = require('./competition-access');
const Attempts = require('./competition-quiz-attempts');
const Model = require('./competition-model');
const Verification = require('./competition-verification');
const EntryReview = require('./competition-entry-review');
const JudgeSetup = require('./competition-judge-setup');
const JudgeRegistration = require('./competition-judge-registration');
const Assessments = require('./competition-assessments');
const Voting = require('./competition-voting');
const Results = require('./competition-results');
const Certificates = require('./competition-certificates');
const { OWNER_EMAIL } = require('./adminAccess');

test(
  'real Firestore transaction enforces timed quiz submission and attempt budget',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-competition-quiz' }, 'quiz-' + randomUUID()),
      db = getFirestore(app);
    try {
      const competitionId = randomUUID(),
        formId = randomUUID(),
        secret = 'local-emulator-secret-'.repeat(3),
        email = 'participant@example.invalid';
      const open = new Date(Date.now() - 60000).toISOString(),
        close = new Date(Date.now() + 3600000).toISOString();
      const config = Model.cleanConfig({
        name: 'Synthetic Knowledge Quiz',
        type: 'islamic-knowledge',
        method: 'online-assessment',
        description: 'Synthetic quiz',
        instructions: 'Choose an answer.',
        contactEmail: 'admin@muhammadiwelfare.org.au',
        terms: 'Synthetic terms',
        schedule: { submissionOpen: open, submissionClose: close },
        eligibility: { maxEntries: 2 },
        stages: ['draft', 'submission-open', 'submission-closed', 'completed'],
        assessment: { method: 'automatic-quiz' },
        scoring: { judging: 0, voting: 0, automatic: 100 },
        quiz: {
          timeLimitMinutes: 20,
          questions: [{ id: 'question', fieldId: 'question', answer: 'Makkah', points: 1 }]
        }
      });
      const fields = [
        {
          id: 'question',
          type: 'radio',
          label: 'Where?',
          required: true,
          options: ['Makkah', 'Madinah'],
          showWhen: null
        }
      ];
      const form = {
        published: true,
        expiresAt: close,
        revision: 1,
        title: 'Quiz entry',
        purpose: 'Knowledge quiz',
        description: 'Synthetic quiz',
        eventId: '',
        competitionId,
        competitionPhase: 'submission',
        fields
      };
      await Promise.all([
        db
          .doc('competitions/' + competitionId)
          .set({ config, status: 'submission-open', configVersion: 1, publicVisibility: true }),
        db.doc('registrationForms/' + formId).set(form)
      ]);
      const getAuth = () => ({
          verifyIdToken: async () => ({
            uid: 'synthetic-participant',
            email,
            email_verified: true,
            firebase: { sign_in_provider: 'password' }
          })
        }),
        access = await Access.verify(db, form, {
          authorization: 'Bearer synthetic',
          getAuth,
          secret
        });
      const first = await Attempts.start(db, competitionId, formId, access.participantRef, config);
      const requestId = randomUUID(),
        payload = { revision: 1, requestId, answers: { question: 'Makkah' } };
      const submitted = await Registration.submit(db, formId, payload, 'synthetic-ip', null, {
        authorization: 'Bearer synthetic',
        getAuth,
        secret
      });
      assert.match(submitted.reference, /^MWA-R-/);
      const responseId = createHash('sha256')
          .update(formId + ':' + requestId)
          .digest('hex'),
        response = await db.doc(`registrationForms/${formId}/responses/${responseId}`).get();
      assert.equal(response.data().automaticScore, 100);
      const attemptRef = Attempts.attemptRef(db, competitionId, access.participantRef.id),
        after = await attemptRef.get();
      assert.equal(after.data().active.attemptNo, 1);
      assert(after.data().active.submittedAt >= first.deadlineAt - 20 * 60000);
      const second = await Attempts.start(db, competitionId, formId, access.participantRef, config);
      assert.equal(second.attemptNo, 2);
      await attemptRef.update({ 'active.deadlineAt': Date.now() - 1000 });
      await assert.rejects(
        Registration.submit(
          db,
          formId,
          { revision: 1, requestId: randomUUID(), answers: { question: 'Madinah' } },
          'synthetic-ip',
          null,
          { authorization: 'Bearer synthetic', getAuth, secret }
        ),
        (error) => error.status === 410
      );
      await assert.rejects(
        Attempts.start(db, competitionId, formId, access.participantRef, config),
        (error) => error.status === 409
      );
      const responses = await db.collection(`registrationForms/${formId}/responses`).get();
      assert.equal(responses.size, 1);
      const coordinator = { uid: 'coordinator', email: 'coordinator@example.invalid' },
        canManage = () => true;
      await EntryReview.decide(
        db,
        coordinator,
        { competitionId, formId, id: responseId, status: 'eligible', reason: '', revision: 0 },
        canManage
      );
      await db
        .doc('competitions/' + competitionId)
        .update({ status: 'eligibility-review', revision: 1 });
      await JudgeSetup.savePacket(
        db,
        coordinator,
        competitionId,
        {
          formId,
          responseId,
          title: 'Knowledge quiz response',
          description: 'Verified scored response',
          imageFieldId: '',
          approved: true,
          identityChecked: true,
          revision: 0
        },
        canManage
      );
      await db.doc('competitions/' + competitionId).update({ status: 'awaiting-approval' });
      const preview = await Results.savePreview(db, coordinator, competitionId, 1, canManage);
      assert.equal(preview.result.rows[0].automatic, 100);
      await Results.approve(
        db,
        { uid: 'super-admin', email: OWNER_EMAIL },
        competitionId,
        {
          digest: preview.result.digest,
          selectedWinnerEntryIds: [responseId],
          reason: 'Synthetic quiz approval'
        },
        OWNER_EMAIL
      );
      await db.doc('competitions/' + competitionId).update({ status: 'results-published' });
      assert.deepEqual((await Results.current(db, competitionId, true)).winnerEntryIds, [
        responseId
      ]);
      const certificate = await Certificates.issue(
        db,
        coordinator,
        {
          competitionId,
          formId,
          entryId: responseId,
          kind: 'winner',
          recipientName: 'Quiz Participant'
        },
        canManage
      );
      assert.equal(
        (await Certificates.verify(db, certificate.certificate.reference)).status,
        'valid'
      );
    } finally {
      await deleteApp(app);
    }
  }
);

test(
  'competition entry flows stay isolated, including an adult Logo winner and a minor Logo no-award decision',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-competition-quiz' }, 'types-' + randomUUID()),
      db = getFirestore(app),
      secret = 'local-emulator-secret-'.repeat(3),
      email = 'participant@example.invalid';
    const files = new Map(),
      storage = {
        put: async (key, prepared) => files.set(key, prepared.bytes),
        remove: async (key) => files.delete(key),
        get: async (key) => files.get(key)
      };
    try {
      const open = new Date(Date.now() - 60000).toISOString(),
        close = new Date(Date.now() + 3600000).toISOString(),
        bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#317253' } })
          .png()
          .toBuffer(),
        image = { name: 'sample.png', type: 'image/png', data: bytes.toString('base64') };
      const getAuth = () => ({
        verifyIdToken: async () => ({
          uid: 'synthetic-participant',
          email,
          email_verified: true,
          firebase: { sign_in_provider: 'password' }
        })
      });
      const basic = (name, type, method, extra = {}) =>
        Model.cleanConfig({
          name,
          type,
          method,
          description: 'Synthetic acceptance entry',
          instructions: 'Synthetic instructions',
          contactEmail: 'admin@muhammadiwelfare.org.au',
          terms: 'Synthetic terms',
          schedule: {
            registrationOpen: open,
            registrationClose: close,
            submissionOpen: open,
            submissionClose: close
          },
          eligibility: { maxEntries: 1 },
          stages: [
            'draft',
            method === 'in-person' ? 'registration-open' : 'submission-open',
            'completed'
          ],
          ...extra
        });
      const logo = Model.cleanConfig({
        ...require('./fixtures/logo-design-2026-2027.draft.json'),
        schedule: {
          submissionOpen: open,
          submissionClose: close,
          votingOpen: open,
          votingClose: close
        }
      });
      const cases = [
        {
          name: 'recitation',
          config: basic('Quran Recitation', 'quran-recitation', 'in-person', {
            categories: [
              {
                id: 'adults',
                name: 'Adults',
                eligibilityOverride: { minAge: 18 },
                participantLimit: 30
              }
            ],
            assessment: {
              method: 'weighted',
              criteria: [{ id: 'recitation', name: 'Recitation', weight: 100 }]
            }
          }),
          phase: 'registration',
          fields: [
            { id: 'name', type: 'text', label: 'Participant name', required: true, options: [] }
          ],
          answers: { name: 'Synthetic Participant' },
          eligibility: { categoryId: 'adults', dateOfBirth: '1990-01-01' }
        },
        {
          name: 'photography',
          config: basic('Photography', 'photography', 'online-submission', {
            schedule: {
              registrationOpen: open,
              registrationClose: close,
              submissionOpen: open,
              submissionClose: close,
              votingOpen: open,
              votingClose: close
            },
            assessment: {
              method: 'weighted',
              criteria: [{ id: 'quality', name: 'Quality', weight: 100 }]
            },
            voting: { enabled: true, method: 'one-per-person', limit: 1, verification: true },
            scoring: { judging: 70, voting: 30, automatic: 0 }
          }),
          phase: 'submission',
          fields: [
            { id: 'photo', type: 'image', label: 'Photograph', required: true, options: [] }
          ],
          answers: { photo: image }
        },
        {
          name: 'children-art',
          config: basic('Children Art', 'art', 'online-submission', {
            eligibility: { maxAge: 17, guardianConsent: true, maxEntries: 1 },
            assessment: {
              method: 'weighted',
              criteria: [{ id: 'creativity', name: 'Creativity', weight: 100 }]
            }
          }),
          phase: 'submission',
          fields: [{ id: 'art', type: 'image', label: 'Artwork', required: true, options: [] }],
          answers: { art: image },
          eligibility: {
            dateOfBirth: '2017-06-01',
            guardianName: 'Synthetic Guardian',
            guardianEmail: 'guardian@example.invalid',
            guardianConsent: true
          },
          guardian: true
        },
        {
          name: 'logo',
          config: logo,
          phase: 'submission',
          fields: logo.form.submission,
          answers: {
            entry: image,
            description: 'Original synthetic design',
            usedAi: 'No',
            originality: true
          },
          eligibility: { dateOfBirth: '1990-01-01' }
        }
      ];
      const adultLogo = cases.find((item) => item.name === 'logo');
      cases.push({
        ...adultLogo,
        name: 'logo-minor',
        config: { ...logo, name: 'Synthetic Logo Competition — guardian and no award' },
        eligibility: {
          dateOfBirth: '2017-06-01',
          guardianName: 'Synthetic Logo Guardian',
          guardianEmail: 'logo-guardian@example.invalid',
          guardianConsent: true
        },
        guardian: true
      });
      const responsePaths = [],
        contexts = new Map();
      let photoContext;
      for (const item of cases) {
        const competitionId = randomUUID(),
          formId = randomUUID(),
          requestId = randomUUID(),
          status = item.phase === 'registration' ? 'registration-open' : 'submission-open';
        const form = {
          published: true,
          expiresAt: close,
          revision: 1,
          title: item.name + ' entry',
          purpose: 'Synthetic acceptance',
          description: 'Synthetic',
          eventId: '',
          competitionId,
          competitionPhase: item.phase,
          fields: item.fields
        };
        await Promise.all([
          db.doc('competitions/' + competitionId).set({
            config: item.config,
            status,
            revision: 1,
            configVersion: 1,
            publicVisibility: true
          }),
          db.doc('registrationForms/' + formId).set(form)
        ]);
        let guardianVerification = null;
        if (item.guardian) {
          const sessionId = 'synthetic-guardian-session';
          let message;
          const { challengeId } = await Verification.startGuardian(
            db,
            {
              competitionId,
              phase: item.phase,
              sessionId,
              email: item.eligibility.guardianEmail
            },
            'synthetic-' + item.name,
            secret,
            async (mail) => {
              message = mail;
            }
          );
          assert.equal(message.to, item.eligibility.guardianEmail);
          const code = message.body.match(/code: (\d{6})/)[1];
          const proof = await Verification.confirmGuardian(
            db,
            { challengeId, sessionId, code },
            secret
          );
          assert.equal(proof.verified, true);
          guardianVerification = { challengeId, sessionId };
        }
        const payload = {
          revision: 1,
          requestId,
          answers: item.answers,
          eligibility: item.eligibility || null,
          guardianVerification
        };
        if (item.name === 'logo') {
          const judgeRef = JudgeRegistration.ref(db, competitionId, email);
          await judgeRef.set({ email, active: true, status: 'invited' });
          await assert.rejects(
            Registration.submit(db, formId, payload, 'synthetic-' + item.name, storage, {
              authorization: 'Bearer synthetic',
              getAuth,
              secret
            }),
            (error) => error.status === 403 && /judges/.test(error.message)
          );
          await judgeRef.delete();
        }
        const result = await Registration.submit(
          db,
          formId,
          payload,
          'synthetic-' + item.name,
          storage,
          { authorization: 'Bearer synthetic', getAuth, secret }
        );
        assert.match(result.reference, /^MWA-R-/);
        const responseId = createHash('sha256')
            .update(formId + ':' + requestId)
            .digest('hex'),
          path = `registrationForms/${formId}/responses/${responseId}`,
          response = (await db.doc(path).get()).data();
        assert.equal(response.competitionId, competitionId);
        assert.equal(response.competitionPhase, item.phase);
        if (item.name === 'recitation') assert.equal(response.eligibility.categoryId, 'adults');
        if (item.guardian) {
          assert.equal(response.guardianVerification.verifiedAt > 0, true);
          const consumed = await db
            .doc('_competitionGuardianChallenges/' + guardianVerification.challengeId)
            .get();
          assert.equal(consumed.data().status, 'consumed');
        }
        if (item.name !== 'recitation') {
          const key = item.name.startsWith('logo')
            ? 'entry'
            : item.name === 'children-art'
              ? 'art'
              : 'photo';
          assert(response.attachments[key]?.key);
          assert.equal(response.answers[key].data, undefined);
          assert.deepEqual(files.get(response.attachments[key].key), bytes);
        }
        contexts.set(item.name, {
          competitionId,
          formId,
          responseId,
          config: item.config,
          phase: item.phase
        });
        if (item.name === 'photography') photoContext = { competitionId, formId, responseId };
        responsePaths.push(path);
      }
      assert.equal(new Set(responsePaths).size, cases.length);
      const { competitionId, formId, responseId } = photoContext,
        actor = { uid: 'coordinator', email: 'coordinator@example.org' },
        canManage = () => true;
      const reviewed = await EntryReview.decide(
        db,
        actor,
        { competitionId, formId, id: responseId, status: 'eligible', reason: '', revision: 0 },
        canManage
      );
      assert.equal(reviewed.review.status, 'eligible');
      await db.doc('competitions/' + competitionId).update({ status: 'eligibility-review' });
      const packet = await JudgeSetup.savePacket(
        db,
        actor,
        competitionId,
        {
          formId,
          responseId,
          title: 'Synthetic landscape',
          description: 'Reviewed anonymous photograph',
          imageFieldId: 'photo',
          approved: true,
          identityChecked: true,
          revision: 0
        },
        canManage
      );
      assert.equal(packet.packet.approved, true);
      const judgeEmail = 'judge@example.invalid',
        judgeIdentity = { uid: 'judge', email: judgeEmail, email_verified: true };
      await JudgeRegistration.ref(db, competitionId, judgeEmail).set({
        email: judgeEmail,
        active: true,
        status: 'accepted',
        declaredAt: new Date().toISOString()
      });
      await db.doc('competitions/' + competitionId).update({ status: 'initial-judging' });
      const assessment = await Assessments.save(db, judgeIdentity, competitionId, {
        entryId: responseId,
        revision: 0,
        criteria: { quality: 85 },
        comment: 'Synthetic test',
        final: true
      });
      assert.equal(assessment.assessment.final, true);
      await db.doc('competitions/' + competitionId).update({ status: 'community-voting' });
      const ballot = await Voting.cast(
        db,
        { uid: 'voter', email: 'voter@example.invalid', email_verified: true },
        competitionId,
        responseId
      );
      assert.equal(ballot.recorded, true);
      await assert.rejects(
        Voting.cast(
          db,
          { uid: 'voter', email: 'voter@example.invalid', email_verified: true },
          competitionId,
          responseId
        ),
        (error) => error.status === 409
      );
      await db.doc('competitions/' + competitionId).update({ status: 'awaiting-approval' });
      const preview = await Results.savePreview(db, actor, competitionId, 1, canManage);
      assert.equal(preview.result.rows[0].entryId, responseId);
      const approved = await Results.approve(
        db,
        { uid: 'super-admin', email: OWNER_EMAIL },
        competitionId,
        {
          digest: preview.result.digest,
          selectedWinnerEntryIds: [responseId],
          reason: 'Synthetic approval'
        },
        OWNER_EMAIL
      );
      assert(approved.result.approvedAt);
      await db.doc('competitions/' + competitionId).update({ status: 'results-published' });
      const publicResults = await Results.current(db, competitionId, true);
      assert.deepEqual(publicResults.winnerEntryIds, [responseId]);
      const certificate = await Certificates.issue(
        db,
        actor,
        {
          competitionId,
          formId,
          entryId: responseId,
          kind: 'winner',
          recipientName: 'Synthetic Participant'
        },
        canManage
      );
      assert.equal(
        (await Certificates.verify(db, certificate.certificate.reference)).recipientName,
        undefined
      );
      assert.equal(
        (
          await Certificates.mine(
            db,
            { uid: 'synthetic-participant', email, email_verified: true },
            competitionId,
            formId,
            responseId
          )
        ).items[0].status,
        'valid'
      );
      for (const name of ['recitation', 'children-art', 'logo', 'logo-minor']) {
        const context = contexts.get(name),
          id = context.competitionId,
          form = context.formId,
          entry = context.responseId;
        await EntryReview.decide(
          db,
          actor,
          {
            competitionId: id,
            formId: form,
            id: entry,
            status: 'eligible',
            reason: '',
            revision: 0
          },
          canManage
        );
        if (name === 'recitation') {
          await db.doc('competitions/' + id).update({ status: 'registration-closed' });
          const marked = await EntryReview.attendance(
            db,
            actor,
            {
              competitionId: id,
              formId: form,
              id: entry,
              status: 'present',
              note: 'Synthetic attendance',
              revision: 0
            },
            canManage
          );
          assert.equal(marked.attendance.status, 'present');
        }
        await db.doc('competitions/' + id).update({ status: 'eligibility-review' });
        const imageFieldId = name === 'recitation' ? '' : name.startsWith('logo') ? 'entry' : 'art';
        const approvedPacket = await JudgeSetup.savePacket(
          db,
          actor,
          id,
          {
            formId: form,
            responseId: entry,
            title: name + ' reviewed entry',
            description: 'Synthetic reviewed entry',
            imageFieldId,
            approved: true,
            identityChecked: true,
            revision: 0
          },
          canManage
        );
        assert.equal(approvedPacket.packet.approved, true);
        await JudgeRegistration.ref(db, id, judgeEmail).set({
          email: judgeEmail,
          active: true,
          status: 'accepted',
          declaredAt: new Date().toISOString()
        });
        await db.doc('competitions/' + id).update({ status: 'initial-judging' });
        const criteria = Object.fromEntries(
          context.config.assessment.criteria.map((row) => [row.id, 86])
        );
        const judged = await Assessments.save(db, judgeIdentity, id, {
          entryId: entry,
          revision: 0,
          criteria,
          comment: 'Synthetic assessment',
          final: true
        });
        assert.equal(judged.assessment.final, true);
        if (context.config.scoring.voting) {
          await db.doc('competitions/' + id).update({ status: 'community-voting' });
          assert.equal(
            (
              await Voting.cast(
                db,
                { uid: 'logo-voter', email: 'logo-voter@example.invalid', email_verified: true },
                id,
                entry
              )
            ).recorded,
            true
          );
        }
        await db.doc('competitions/' + id).update({ status: 'awaiting-approval' });
        const calculated = await Results.savePreview(db, actor, id, 1, canManage);
        assert.equal(calculated.result.rows[0].entryId, entry);
        await Results.approve(
          db,
          { uid: 'super-admin', email: OWNER_EMAIL },
          id,
          {
            digest: calculated.result.digest,
            noAward: name === 'logo-minor',
            selectedWinnerEntryIds: name === 'logo-minor' ? [] : [entry],
            reason:
              name === 'logo-minor'
                ? 'Synthetic committee no-award decision'
                : 'Synthetic mock approval'
          },
          OWNER_EMAIL
        );
        await db.doc('competitions/' + id).update({ status: 'results-published' });
        const publishedResult = await Results.current(db, id, true);
        if (name === 'logo-minor') {
          assert.deepEqual(publishedResult, {
            noAward: true,
            rows: [],
            winnerEntryId: null,
            winnerEntryIds: []
          });
          continue;
        }
        assert.deepEqual(publishedResult.winnerEntryIds, [entry]);
        const issued = await Certificates.issue(
          db,
          actor,
          {
            competitionId: id,
            formId: form,
            entryId: entry,
            kind: 'winner',
            recipientName: 'Synthetic Participant'
          },
          canManage
        );
        assert.equal((await Certificates.verify(db, issued.certificate.reference)).status, 'valid');
      }
    } finally {
      await deleteApp(app);
    }
  }
);
