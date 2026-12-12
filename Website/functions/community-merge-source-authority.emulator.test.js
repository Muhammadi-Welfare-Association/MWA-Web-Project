const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  S = require('./community-merge');
test(
  'merge/recovery and idempotent history replays retain current native and protected financial authority',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-merge-authority' },
        'merge-authority-' + randomUUID()
      ),
      db = getFirestore(app),
      actor = {
        uid: 'reviewer',
        token: {
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    const allow = db.doc('adminAllowlist/' + actor.token.email),
      base = ['membership-community', 'membership-admin'],
      all = [...base, 'donations', 'membership-finance', 'niaz'],
      input = { sourceId: 'duplicate', targetId: 'retained' };
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await allow.set({ uid: actor.uid, modules: base });
      for (const personId of ['duplicate', 'retained'])
        await db
          .doc('communityPeople/' + personId)
          .set({ personId, revision: 1, profile: { firstName: 'Synthetic', lastName: 'Person' } });
      await db.doc('_communitySourceLinks/donation').set({
        personId: 'duplicate',
        sourceType: 'sandbox-donation',
        module: 'donations',
        role: 'payer',
        sourceId: 'original'
      });
      await db.doc('_communitySourceLinks/niaz').set({
        personId: 'retained',
        sourceType: 'niaz-sponsor',
        module: 'niaz',
        role: 'sponsor',
        sourceId: 'original'
      });
      await assert.rejects(S.preview(db, actor, input), { status: 403 });
      await allow.update({ modules: all, membershipOffice: 'secretary' });
      const preview = await S.preview(db, actor, input),
        request = {
          ...input,
          operationId: randomUUID(),
          reviewToken: preview.reviewToken,
          identityVerified: true,
          confirmed: true,
          reason: 'Independent identity evidence checked for the same synthetic person.'
        };
      await allow.update({ modules: all.filter((p) => p !== 'niaz') });
      await assert.rejects(S.commit(db, actor, request, { enabled: true }), { status: 403 });
      assert.equal((await db.doc('communityPeople/duplicate').get()).data().mergedInto, undefined);
      await allow.update({ modules: all, membershipOffice: '' });
      await assert.rejects(S.commit(db, actor, request, { enabled: true }), { status: 403 });
      await allow.update({ modules: all, membershipOffice: 'secretary' });
      const merged = await S.commit(db, actor, request, { enabled: true });
      const recovery = await S.recoveryPreview(db, actor, { mergeId: merged.mergeId });
      await allow.update({ modules: base });
      await assert.rejects(S.commit(db, actor, request, { enabled: true }), { status: 403 });
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: merged.mergeId }), {
        status: 403
      });
      await assert.rejects(
        S.recover(
          db,
          actor,
          {
            ...recovery,
            confirmed: true,
            reason: 'Restore after independently reviewing mistaken association.'
          },
          { enabled: true }
        ),
        { status: 403 }
      );
      assert.equal(
        (await db.doc('_communitySourceLinks/donation').get()).data().personId,
        'retained'
      );
      await allow.update({ modules: all });
      const restore = {
        ...recovery,
        confirmed: true,
        reason: 'Restore after independently reviewing mistaken association.'
      };
      await S.recover(db, actor, restore, { enabled: true });
      assert.equal(
        (await db.doc('_communitySourceLinks/donation').get()).data().personId,
        'duplicate'
      );
      assert.equal((await S.recover(db, actor, restore, { enabled: true })).replayed, true);
      await allow.update({ modules: base });
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: merged.mergeId }), {
        status: 403
      });
      await assert.rejects(S.recover(db, actor, restore, { enabled: true }), { status: 403 });
      await assert.rejects(S.commit(db, actor, request, { enabled: true }), { status: 403 });
      await allow.update({ modules: all });
      await db.doc('_communitySourceLinks/donation').update({ sourceType: 'future-source' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      assert.equal((await db.collection('_communityMergeHistory').get()).size, 1);
      assert.equal((await db.collection('_communityMergeRecoveries').get()).size, 1);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
