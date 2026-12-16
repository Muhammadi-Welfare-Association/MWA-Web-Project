const test = require('node:test'),
  assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const M = require('./community-identity'),
  S = require('./community-store');
const State = require('./insights-state'),
  Mapping = require('./insights-mapping');
const { createHash, randomUUID } = require('node:crypto');
const enabled = !!process.env.FIRESTORE_EMULATOR_HOST;
const Register = require('./membership-register');
test(
  'membership transactions, explicit grants, collisions, source preservation and stale bridges',
  { skip: !enabled },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-membership' }, 'membership-' + randomUUID()),
      db = getFirestore(app);
    const uid = 'membership-reviewer',
      email = 'reviewer@example.invalid',
      actor = {
        uid,
        token: { uid, email, email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      };
    const allow = db.doc('adminAllowlist/' + email),
      profile = {
        firstName: 'Synthetic',
        lastName: 'Person',
        email: 'synthetic@example.invalid',
        mobile: '0412345678',
        suburb: 'Test'
      };
    const grant = (modules) => allow.set({ uid, modules });
    try {
      await db.doc('users/' + uid).set({ email, role: 'admin' });
      await grant(['members']);
      await assert.rejects(S.createPerson(db, actor, { profile, requestId: 'denied' }), {
        status: 403
      });
      await allow.set({ uid });
      await assert.rejects(S.list(db, actor), { status: 403 });
      await grant(['membership-community', 'membership-admin', 'form-insights-people']);
      const created = await S.createPerson(db, actor, { profile, requestId: 'create-1' });
      assert.deepEqual(await S.createPerson(db, actor, { profile, requestId: 'create-1' }), {
        personId: created.personId,
        replayed: true
      });
      await assert.rejects(
        S.createPerson(db, actor, {
          profile: { ...profile, firstName: 'Different' },
          requestId: 'create-1'
        }),
        { status: 409 }
      );
      const races = await Promise.allSettled([
        S.createPerson(db, actor, {
          profile: { ...profile, email: 'race@example.invalid', mobile: '' },
          requestId: 'race-a'
        }),
        S.createPerson(db, actor, {
          profile: { ...profile, email: 'RACE@example.invalid', mobile: '' },
          requestId: 'race-b'
        })
      ]);
      assert.equal(races.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(
        races.filter((r) => r.status === 'rejected' && r.reason.status === 409).length,
        1
      );
      await assert.rejects(
        S.createPerson(db, actor, {
          profile: { ...profile, firstName: 'Family' },
          requestId: 'shared'
        }),
        { status: 409 }
      );
      const saved = (await db.doc('communityPeople/' + created.personId).get()).data();
      assert.deepEqual(saved.contactVerification, { email: false, mobile: false });
      await db
        .doc('communityPeople/' + created.personId)
        .update({ 'profile.privateNotes': 'must not leave server' });
      const listed = await S.list(db, actor, { q: profile.email });
      assert.equal(listed.items.length, 1);
      assert.equal(listed.items[0].profile.privateNotes, undefined);
      const preview = await S.migrationPreview(db, actor, [
        { ...profile, membershipNumber: '0001' }
      ]);
      assert.equal(preview.counts['proposed-match'], 1);
      assert.equal((await db.collection('memberships').get()).size, 0);
      await grant(['membership-admin']);
      await assert.rejects(S.list(db, actor), { status: 403 });
      assert.equal((await Register.search(db, actor, {})).total, 0);
      await assert.rejects(S.migrationPreview(db, actor, [profile]), { status: 403 });
      await grant(['membership-community']);
      await assert.rejects(Register.search(db, actor, {}), { status: 403 });
      await assert.rejects(S.respondentPreview(db, actor, randomUUID()), { status: 403 });
      await grant(['membership-community', 'membership-admin', 'form-insights-people']);
      const respondentId = randomUUID(),
        formId = randomUUID(),
        responseId = 'synthetic-response',
        source = db.doc(`registrationForms/${formId}/responses/${responseId}`);
      const fields = [
          { id: 'name', type: 'text', label: 'Name', required: true },
          { id: 'email', type: 'email', label: 'Email', required: true }
        ],
        response = {
          revision: 1,
          fields,
          answers: { name: 'Synthetic Person', email: profile.email }
        };
      const schema = Mapping.schema(fields),
        mapping = {
          status: 'reviewed',
          schemaHash: Mapping.hashSchema(schema),
          version: 1,
          entries: [
            { fieldId: 'name', role: 'respondent-name' },
            { fieldId: 'email', role: 'respondent-email' }
          ]
        };
      await source.set(response);
      const snapshot = await source.get(),
        sourceVersion = `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
      const linkKey = createHash('sha256')
        .update(formId + ':' + responseId)
        .digest('hex');
      await db.doc('_respondents/' + respondentId).set({ linkRevision: 1 });
      await db.doc(`_insightsState/fieldMappings/forms/${formId}/revisions/1`).set(mapping);
      await State.versionRef(db, 'source', formId).set({ generation: 1 });
      const link = {
        status: 'linked',
        formId,
        responseId,
        personId: respondentId,
        revision: 1,
        sourceVersion,
        sourceGeneration: 1,
        mappingVersion: 1
      };
      await db.doc('_respondentLinks/' + linkKey).set(link);
      await db.doc('_insightsState/respondentVersion').set({ generation: 1 });
      const reviewed = await S.respondentPreview(db, actor, respondentId);
      const input = {
        personId: created.personId,
        revision: saved.revision,
        respondentId,
        operationId: 'reviewed-respondent-bridge',
        action: 'link',
        confirmed: true,
        identityVerified: true,
        notes: 'PRIVATE reviewed identity evidence',
        sourceReference: 'PRIVATE review reference',
        reviewToken: reviewed.reviewToken
      };
      await assert.rejects(S.bridgeRespondent(db, actor, input, { enabled: false }), {
        status: 503
      });
      await assert.rejects(
        S.bridgeRespondent(db, actor, { ...input, confirmed: false }, { enabled: true }),
        { status: 400 }
      );
      await db
        .doc(`_insightsState/fieldMappings/forms/${formId}/revisions/1`)
        .update({ version: 2 });
      await assert.rejects(S.bridgeRespondent(db, actor, input, { enabled: true }), {
        status: 409
      });
      await db.doc(`_insightsState/fieldMappings/forms/${formId}/revisions/1`).set(mapping);
      assert.equal(
        (await S.bridgeRespondent(db, actor, input, { enabled: true })).personId,
        created.personId
      );
      assert.equal((await S.bridgeRespondent(db, actor, input, { enabled: true })).replayed, true);
      assert.deepEqual((await source.get()).data(), response);
      assert.deepEqual((await db.doc('_respondentLinks/' + linkKey).get()).data(), link);
      const bridge = await db
        .doc('_communitySourceLinks/' + M.hash(['form-insights', respondentId, 'respondent']))
        .get();
      assert.equal(bridge.data().personId, created.personId);
      await allow.set({ uid, modules: ['membership-community'], accessExpiresAt: new Date(0) });
      await assert.rejects(S.list(db, actor), { status: 403 });
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
