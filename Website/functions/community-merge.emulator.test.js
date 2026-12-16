const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore');
const S = require('./community-merge'),
  M = require('./community-identity');
test(
  'controlled unowned duplicate merge and recovery preserve sources, gate accounts and reject changed evidence',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-merge' }, 'merge-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'reviewer',
        token: {
          uid: 'reviewer',
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      allow = db.doc('adminAllowlist/' + actor.token.email),
      profile = {
        firstName: 'Synthetic',
        lastName: 'Person',
        email: 'synthetic@example.invalid',
        mobile: '',
        preferredName: '',
        suburb: ''
      };
    const person = (personId, extra = {}) => ({
        personId,
        profile: { ...profile, ...extra },
        revision: 1,
        contactVerification: { email: false, mobile: false },
        createdAt: '2026-01-01T00:00:00.000Z'
      }),
      input = { sourceId: 'duplicate', targetId: 'retained' };
    async function seed() {
      await db
        .doc('communityPeople/duplicate')
        .set(person('duplicate', { preferredName: 'Known name', suburb: 'Original suburb' }));
      await db
        .doc('communityPeople/retained')
        .set(person('retained', { suburb: 'Current suburb' }));
      await db
        .doc('_communityContactIndex/' + M.hash(['email', profile.email]))
        .set({ personIds: ['duplicate', 'retained'] });
      await db.doc('_communitySourceLinks/link').set({
        personId: 'duplicate',
        module: 'form-insights',
        sourceId: 'original-respondent',
        role: 'respondent',
        reviewedAt: '2026-01-01'
      });
      await db.doc('_respondents/original-respondent').set({ name: 'Unchanged original' });
    }
    const body = (p) => ({
      ...input,
      reviewToken: p.reviewToken,
      identityVerified: true,
      confirmed: true,
      reason: 'Independently checked the same original person.',
      operationId: randomUUID()
    });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await allow.set({
        uid: actor.uid,
        modules: ['membership-community', 'membership-admin', 'form-insights-people']
      });
      await seed();
      const first = await S.preview(db, actor, input);
      assert.deepEqual(first.filled, ['preferredName']);
      assert.deepEqual(first.retained, ['suburb']);
      assert.equal(first.sourceCount, 1);
      await assert.rejects(S.commit(db, actor, body(first), { enabled: false }), { status: 503 });
      await assert.rejects(
        S.commit(db, actor, { ...body(first), identityVerified: false }, { enabled: true }),
        { status: 400 }
      );
      await db.doc('communityPeople/retained').update({ 'profile.suburb': 'Changed' });
      await assert.rejects(S.commit(db, actor, body(first), { enabled: true }), { status: 409 });
      await db.doc('communityPeople/retained').update({ 'profile.suburb': 'Current suburb' });
      const ready = await S.preview(db, actor, input),
        request = body(ready),
        pair = await Promise.all([
          S.commit(db, actor, request, { enabled: true }),
          S.commit(db, actor, request, { enabled: true })
        ]),
        result = pair[0];
      assert.equal(pair[1].mergeId, result.mergeId);
      assert.equal((await db.collection('_communityMergeHistory').get()).size, 1);
      assert.equal((await db.doc('communityPeople/duplicate').get()).data().mergedInto, 'retained');
      assert.equal(
        (await db.doc('communityPeople/retained').get()).data().profile.preferredName,
        'Known name'
      );
      assert.equal(
        (await db.doc('communityPeople/retained').get()).data().profile.suburb,
        'Current suburb'
      );
      assert.equal((await db.doc('_communitySourceLinks/link').get()).data().personId, 'retained');
      assert.deepEqual((await db.doc('_respondents/original-respondent').get()).data(), {
        name: 'Unchanged original'
      });
      assert.deepEqual(
        (await db.doc('_communityContactIndex/' + M.hash(['email', profile.email])).get()).data()
          .personIds,
        ['retained']
      );
      assert.equal(
        (await db.doc('_communityAliases/duplicate').get()).data().canonicalPersonId,
        'retained'
      );
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await assert.rejects(
        S.commit(
          db,
          actor,
          { ...request, reason: 'Different confirmed explanation.' },
          { enabled: true }
        ),
        { status: 409 }
      );
      const recovery = await S.recoveryPreview(db, actor, { mergeId: result.mergeId });
      await db.doc('_communitySourceLinks/link').update({ newEvidence: true });
      await assert.rejects(
        S.recover(
          db,
          actor,
          { ...recovery, confirmed: true, reason: 'Restore after checking mistaken identity.' },
          { enabled: true }
        ),
        { status: 409 }
      );
      await db
        .doc('_communitySourceLinks/link')
        .update({ newEvidence: require('firebase-admin/firestore').FieldValue.delete() });
      await db.doc('_communityAccountLinks/new').set({ personId: 'retained' });
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: result.mergeId }), {
        status: 409
      });
      await db.doc('_communityAccountLinks/new').delete();
      const rp = await S.recoveryPreview(db, actor, { mergeId: result.mergeId }),
        restore = {
          mergeId: result.mergeId,
          reviewToken: rp.reviewToken,
          confirmed: true,
          reason: 'Restore original identities after independent review.'
        };
      await S.recover(db, actor, restore, { enabled: true });
      assert.equal((await S.recover(db, actor, restore, { enabled: true })).replayed, true);
      assert.equal((await S.commit(db, actor, request, { enabled: true })).recovered, true);
      const restored = (await db.doc('communityPeople/duplicate').get()).data();
      assert.equal(restored.mergedInto, undefined);
      assert.equal(restored.revision, 3);
      assert.equal(
        (await db.doc('communityPeople/retained').get()).data().profile.preferredName,
        ''
      );
      assert.equal((await db.doc('_communitySourceLinks/link').get()).data().personId, 'duplicate');
      assert.equal((await db.doc('_communityAliases/duplicate').get()).exists, false);
      assert.equal((await db.collection('_communityMergeHistory').get()).size, 1);
      for (const [collection, field] of [
        ['memberships', 'personId'],
        ['membershipPeriods', 'personId'],
        ['membershipApplications', 'applicantPersonId'],
        ['_communityAccountLinks', 'personId'],
        ['_communityLoginIdentifiers', 'personId'],
        ['_communityClaimReviews', 'personId']
      ]) {
        const ref = db.doc(collection + '/blocked');
        await ref.set({ [field]: 'duplicate' });
        await assert.rejects(S.preview(db, actor, input), { status: 409 });
        await ref.delete();
      }
      for (const collection of [
        '_communityPersonAccounts',
        '_communityMembershipIndex',
        '_membershipApplicantIndex'
      ]) {
        const ref = db.doc(collection + '/retained');
        await ref.set({ blocked: true });
        await assert.rejects(S.preview(db, actor, input), { status: 409 });
        await ref.delete();
      }
      await db
        .doc('communityPeople/duplicate')
        .update({ 'profile.email': 'other@example.invalid' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db
        .doc('communityPeople/duplicate')
        .update({ 'profile.email': profile.email, 'contactVerification.email': true });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('communityPeople/duplicate').update({ 'contactVerification.email': false });
      const key = '_communityContactIndex/' + M.hash(['email', profile.email]);
      await db.doc(key).set({ personIds: ['duplicate', 'retained', 'third'] });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc(key).set({ personIds: ['duplicate', 'retained'] });
      await db
        .doc('_communityAliases/older')
        .set({ canonicalPersonId: 'duplicate', mergeId: 'old' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('_communityAliases/older').delete();
      await db
        .doc('communityPeople/legacy-alias')
        .set({ personId: 'legacy-alias', mergedInto: 'duplicate' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('communityPeople/legacy-alias').delete();
      const login = db.doc('_communityLoginIdentifiers/' + M.hash(['email', profile.email]));
      await login.set({ uid: 'foreign', personId: 'unrelated' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await login.delete();
      await db.doc('_communitySourceLinks/link').update({ largeEvidence: 'x'.repeat(360000) });
      const tooLarge = await S.preview(db, actor, input);
      await assert.rejects(S.commit(db, actor, body(tooLarge), { enabled: true }), { status: 422 });
      assert.equal((await db.doc('communityPeople/duplicate').get()).data().mergedInto, undefined);
      assert.equal((await db.collection('_communityMergeHistory').get()).size, 1);
      await db
        .doc('_communitySourceLinks/link')
        .update({ largeEvidence: require('firebase-admin/firestore').FieldValue.delete() });
      const revoked = body(await S.preview(db, actor, input));
      await allow.update({ modules: ['membership-community'] });
      await assert.rejects(S.commit(db, actor, revoked, { enabled: true }), { status: 403 });
      await allow.update({
        modules: ['membership-community', 'membership-admin', 'form-insights-people']
      });
      let batch = db.batch();
      for (let i = 0; i < 201; i++)
        batch.set(db.doc('_communitySourceLinks/large-' + i), { personId: 'duplicate' });
      await batch.commit();
      await assert.rejects(S.preview(db, actor, input), { status: 422 });
      await allow.update({ modules: ['membership-community'] });
      await assert.rejects(S.preview(db, actor, input), { status: 403 });
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: result.mergeId }), {
        status: 403
      });
      for (const log of (await db.collection('auditLog').get()).docs) {
        assert.equal(JSON.stringify(log.data()).includes(profile.email), false);
        assert.equal(JSON.stringify(log.data()).includes('Independently checked'), false);
      }
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
