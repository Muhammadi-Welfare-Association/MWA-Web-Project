const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  P = require('./community-profile'),
  M = require('./community-identity');
test(
  'profile corrections preview stale changes, preserve IDs, retain cleared history, reject login/shared contacts and retry once',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-profile' }, 'profile-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'secretary',
        token: {
          uid: 'secretary',
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: actor.token.email });
      const grant = db.doc('adminAllowlist/' + actor.token.email);
      await grant.set({ uid: actor.uid, modules: ['membership-community'] });
      const person = db.doc('communityPeople/p'),
        profile = {
          firstName: 'Example',
          lastName: 'Person',
          preferredName: 'Old',
          email: 'old@example.invalid',
          mobile: '',
          suburb: 'Sydney'
        };
      await person.set({ personId: 'p', revision: 1, profile });
      const oldKey = M.contactHashes(profile)[0];
      await db.doc('_communityContactIndex/' + oldKey).set({ personIds: ['p'] });
      let input = { personId: 'p', changes: [{ field: 'preferredName', action: 'clear' }] },
        preview = await P.preview(db, actor, input);
      assert.deepEqual(preview.diff, [
        { field: 'preferredName', before: 'Old', after: '', action: 'clear' }
      ]);
      let value = {
        ...input,
        proposalHash: preview.proposalHash,
        reason: 'Verified correction',
        sourceReference: 'PRIVATE SOURCE',
        confirmed: true,
        operationId: 'clear'
      };
      await assert.rejects(P.commit(db, actor, value, { enabled: false }), { status: 503 });
      const saved = await P.commit(db, actor, value, { enabled: true });
      assert.equal((await P.commit(db, actor, value, { enabled: true })).replayed, true);
      assert.equal((await person.get()).data().profile.preferredName, '');
      assert.equal((await person.get()).data().personId, 'p');
      assert.equal(
        (await db.doc('_communityRequests/' + saved.correctionId).get()).data().before
          .preferredName,
        'Old'
      );
      await assert.rejects(
        P.commit(db, actor, { ...value, operationId: 'stale' }, { enabled: true }),
        { status: 409 }
      );
      input = {
        personId: 'p',
        changes: [{ field: 'email', action: 'set', value: 'new@example.invalid' }]
      };
      preview = await P.preview(db, actor, input);
      await P.commit(
        db,
        actor,
        { ...value, ...input, proposalHash: preview.proposalHash, operationId: 'email' },
        { enabled: true }
      );
      assert.equal((await db.doc('_communityContactIndex/' + oldKey).get()).exists, false);
      const newKey = M.contactHashes({ ...profile, email: 'new@example.invalid' })[0];
      assert.deepEqual((await db.doc('_communityContactIndex/' + newKey).get()).data().personIds, [
        'p'
      ]);
      await db.doc('_communityPersonAccounts/p').set({ uid: 'owner' });
      await assert.rejects(
        P.preview(db, actor, {
          ...input,
          changes: [{ field: 'email', action: 'set', value: 'blocked@example.invalid' }]
        }),
        { status: 409 }
      );
      const name = await P.preview(db, actor, {
        personId: 'p',
        changes: [{ field: 'lastName', action: 'set', value: 'Updated' }]
      });
      assert.equal(name.contactsLocked, true);
      assert.doesNotMatch(JSON.stringify(name), /owner|PRIVATE SOURCE|verifiedContacts/);
      await db.doc('_communityPersonAccounts/p').delete();
      await db.doc('_communityContactIndex/' + newKey).set({ personIds: ['p', 'shared'] });
      await assert.rejects(
        P.preview(db, actor, { personId: 'p', changes: [{ field: 'email', action: 'clear' }] }),
        { status: 409 }
      );
      const audits = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify(audits.docs.map((d) => d.data())),
        /PRIVATE SOURCE|old@example|new@example/
      );
      await grant.update({ modules: ['membership-admin'] });
      await assert.rejects(P.preview(db, actor, { personId: 'p', changes: [] }), { status: 403 });
      await assert.rejects(P.commit(db, actor, value, { enabled: true }), { status: 403 });
    } finally {
      await deleteApp(app);
    }
  }
);
