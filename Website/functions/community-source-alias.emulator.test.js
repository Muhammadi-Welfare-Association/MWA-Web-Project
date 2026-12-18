'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  Source = require('./community-source-review'),
  Merge = require('./community-merge'),
  Activity = require('./my-mwa-activity'),
  Alias = require('./community-source-alias'),
  M = require('./community-identity');
test(
  'historical native person bindings require current private controlled-merge proof and fresh person review; originals stay untouched',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-native-alias' },
        'native-alias-' + randomUUID()
      ),
      db = getFirestore(app),
      actor = {
        uid: 'reviewer',
        token: {
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      email = 'individual@example.invalid',
      sourceId = 'duplicate',
      targetId = 'retained',
      input = { kind: 'niaz-sponsor', sourceId: 'sponsor', personId: sourceId },
      original = {
        personId: sourceId,
        name: 'Synthetic Individual',
        email,
        phone: '',
        notes: 'PRIVATE ORIGINAL'
      },
      who = { uid: 'owned-account', email, passwordAuthenticated: true };
    const confirm = (p) => ({
        reviewToken: p.reviewToken,
        operationId: randomUUID(),
        action: 'link',
        confirmed: true,
        identityVerified: true,
        notes: 'Independently checked original identity.',
        sourceReference: 'Private original evidence'
      }),
      resolve = () => db.runTransaction((tx) => Alias.resolve(db, tx, sourceId, targetId)),
      activity = () => Activity.list(db, who, { accountUid: who.uid }, { enabled: true }),
      preview = () => Source.preview(db, actor, { ...input, personId: targetId });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      const grant = db.doc('adminAllowlist/' + actor.token.email);
      await grant.set({
        uid: actor.uid,
        modules: ['membership-community', 'membership-admin', 'niaz']
      });
      const profile = {
        firstName: 'Synthetic',
        lastName: 'Individual',
        email,
        mobile: '',
        preferredName: '',
        suburb: ''
      };
      for (const id of [sourceId, targetId])
        await db.doc('communityPeople/' + id).set({ personId: id, revision: 1, profile });
      const index = db.doc('_communityContactIndex/' + M.hash(['email', email]));
      await index.set({ personIds: [sourceId] });
      await db.doc('niazSponsors/sponsor').set(original);
      const first = await Source.preview(db, actor, input);
      assert.equal(first.canLink, true);
      await Source.save(db, actor, { ...input, ...confirm(first) }, { enabled: true });
      await index.set({ personIds: [sourceId, targetId] });
      const mp = await Merge.preview(db, actor, { sourceId, targetId });
      const merged = await Merge.commit(
        db,
        actor,
        {
          sourceId,
          targetId,
          reviewToken: mp.reviewToken,
          operationId: randomUUID(),
          confirmed: true,
          identityVerified: true,
          reason: 'Same synthetic person independently reviewed.'
        },
        { enabled: true }
      );
      assert.match(await resolve(), /^[a-f0-9]{64}$/);
      const aliasRef = db.doc('_communityAliases/' + sourceId),
        savedAlias = (await aliasRef.get()).data(),
        rootRef = db.doc('communityPeople/' + sourceId),
        tombstone = (await rootRef.get()).data(),
        recoveryRef = db.doc('_communityMergeRecoveries/' + merged.mergeId);
      // My MWA shows a moved record only for a matching name and verified contact (#294). The merge
      // proof below still decides whether an officer may link it.
      const accountRef = db.doc('_communityAccountLinks/' + who.uid),
        labels = async () => (await activity()).items.map((i) => i.label).sort();
      await accountRef.set({ status: 'active', personId: targetId, verifiedContacts: {} });
      await db.doc('_communityPersonAccounts/' + targetId).set({ uid: who.uid });
      await assert.rejects(activity(), /Refresh your verified linked account/);
      await accountRef.update({ verifiedContacts: { email } });
      assert.deepEqual(await labels(), ['Niaz sponsorship']);
      const fresh = await preview();
      assert.equal(fresh.canLink, true);
      await rootRef.update({ 'profile.suburb': 'Unexpected tombstone edit' });
      assert.equal(await resolve(), null);
      await assert.rejects(
        Source.save(
          db,
          actor,
          { ...input, personId: targetId, ...confirm(fresh) },
          { enabled: true }
        ),
        { status: 409 }
      );
      await rootRef.set(tombstone);
      const p = await preview();
      await Source.save(
        db,
        actor,
        { ...input, personId: targetId, ...confirm(p) },
        { enabled: true }
      );
      assert.deepEqual(await labels(), ['Niaz sponsorship']);
      assert.deepEqual((await db.doc('niazSponsors/sponsor').get()).data(), original);
      // Parent and applicant native bindings may independently preserve the same old person ID.
      await db
        .doc('niazEOIs/eoi')
        .set({ personId: sourceId, sponsorId: 'sponsor', applicantName: original.name });
      const eoi = { kind: 'niaz-eoi', sourceId: 'eoi', personId: targetId },
        ep = await Source.preview(db, actor, eoi);
      assert.equal(ep.canLink, true);
      await Source.save(db, actor, { ...eoi, ...confirm(ep) }, { enabled: true });
      assert.deepEqual(await labels(), ['Niaz application', 'Niaz sponsorship']);
      assert.doesNotMatch(JSON.stringify(await activity()), /PRIVATE|example\.invalid/);
      for (const path of [
        '_communityPersonAccounts/' + sourceId,
        '_communityMembershipIndex/' + sourceId,
        '_membershipApplicantIndex/' + sourceId,
        'memberships/late',
        'membershipPeriods/late',
        'membershipApplications/late',
        '_communityAccountLinks/late',
        '_communityLoginIdentifiers/late',
        '_communityClaimReviews/late',
        '_communityAliases/inbound',
        'communityPeople/inbound'
      ]) {
        const ref = db.doc(path),
          collection = path.split('/')[0];
        await ref.set(
          collection === 'membershipApplications'
            ? { applicantPersonId: sourceId }
            : collection === '_communityAliases'
              ? { canonicalPersonId: sourceId }
              : collection === 'communityPeople'
                ? { mergedInto: sourceId }
                : { personId: sourceId, uid: 'foreign' }
        );
        assert.equal(await resolve(), null, path);
        assert.equal((await preview()).canLink, false, path);
        await ref.delete();
      }
      for (const edit of [
        { canonicalPersonId: 'foreign' },
        { mergeId: 'forged-merge' },
        { createdAt: '2020-01-01' }
      ]) {
        await aliasRef.set({ ...savedAlias, ...edit });
        assert.equal(await resolve(), null);
        await aliasRef.set(savedAlias);
      }
      await db.doc('_communityAliases/' + targetId).set({ canonicalPersonId: 'another' });
      assert.equal(await resolve(), null);
      await db.doc('_communityAliases/' + targetId).delete();
      await recoveryRef.set({ mergeId: merged.mergeId });
      assert.equal(await resolve(), null);
      await recoveryRef.delete();
      const historyRef = db.doc('_communityMergeHistory/' + merged.mergeId),
        history = (await historyRef.get()).data();
      for (const edit of [
        { confirmed: false },
        { identityVerified: false },
        { actorUid: '' },
        { reason: '' },
        { targetId: 'foreign' },
        { after: { source: { ...tombstone, revision: 99 } } }
      ]) {
        await historyRef.set({ ...history, ...edit });
        assert.equal(await resolve(), null);
        await historyRef.set(history);
      }
      // Source owner checks and native grants are not bypassed by valid alias evidence.
      await db.doc('events/event').set({
        personId: sourceId,
        createdByUid: 'foreign',
        contactName: original.name,
        contactEmail: email
      });
      await grant.update({
        modules: ['membership-community', 'membership-admin', 'niaz', 'events-bookings']
      });
      assert.equal(
        (
          await Source.preview(db, actor, {
            kind: 'event-contact',
            sourceId: 'event',
            personId: targetId
          })
        ).canLink,
        false
      );
      await grant.update({ modules: ['membership-community', 'membership-admin'] });
      await assert.rejects(preview(), { status: 403 });
      assert.deepEqual((await db.doc('niazSponsors/sponsor').get()).data(), original);
      assert.equal((await db.doc('niazEOIs/eoi').get()).data().personId, sourceId);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
