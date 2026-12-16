const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, FieldValue } = require('firebase-admin/firestore'),
  S = require('./community-merge'),
  Portal = require('./my-mwa-store'),
  M = require('./community-identity');
test(
  'narrow community-account target merge preserves UID, verified identifiers, profile and safe recovery; members and ownership conflicts stay held',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const previous = process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED;
    delete process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED;
    const app = initializeApp(
        { projectId: 'demo-mwa-owned-target' },
        'owned-target-' + randomUUID()
      ),
      db = getFirestore(app),
      who = {
        uid: 'synthetic-owned-user',
        email: 'own@example.invalid',
        mobile: '',
        passwordAuthenticated: true
      },
      actor = {
        uid: 'reviewer',
        token: {
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db.doc('adminAllowlist/' + actor.token.email).set({
        uid: actor.uid,
        modules: ['membership-community', 'membership-admin', 'form-insights-people']
      });
      await Portal.activate(db, who, {
        privacyAccepted: true,
        profile: { firstName: 'Synthetic', lastName: 'Person', suburb: 'Current suburb' }
      });
      const accountRef = db.doc('_communityAccountLinks/' + who.uid),
        account = (await accountRef.get()).data(),
        targetId = account.personId,
        sourceId = 'legacy-duplicate',
        input = { sourceId, targetId };
      const personRef = db.doc('communityPeople/' + targetId),
        original = (await personRef.get()).data();
      await db.doc('communityPeople/' + sourceId).set({
        personId: sourceId,
        revision: 1,
        profile: {
          ...original.profile,
          preferredName: 'Legacy preferred name',
          suburb: 'Legacy suburb'
        },
        contactVerification: { email: false, mobile: false }
      });
      const contactRef = db.doc('_communityContactIndex/' + M.hash(['email', who.email])),
        loginRef = db.doc('_communityLoginIdentifiers/' + M.hash(['email', who.email]));
      await contactRef.set({ personIds: [sourceId, targetId] });
      await db.doc('_communitySourceLinks/original').set({
        personId: sourceId,
        module: 'form-insights',
        role: 'respondent',
        sourceId: 'native-respondent'
      });
      await db
        .doc('_respondents/native-respondent')
        .set({ name: 'Original respondent remains unchanged' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED = 'true';
      assert.equal((await S.preview(db, actor, input)).ownedCommunityTarget, true);
      const login = (await loginRef.get()).data();
      await loginRef.update({ uid: 'foreign-account' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await loginRef.set(login);
      await accountRef.update({ identityAssistancePending: true });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await accountRef.update({ identityAssistancePending: false });
      await db.doc('users/' + who.uid).set({ role: 'admin', email: who.email });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('users/' + who.uid).delete();
      await db.doc('adminAllowlist/' + who.email).set({ uid: who.uid });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('adminAllowlist/' + who.email).delete();
      await db.doc('communityPeople/' + sourceId).update({ 'profile.mobile': '+61412345000' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('communityPeople/' + sourceId).update({ 'profile.mobile': '' });
      await db.doc('_communityPersonAccounts/' + sourceId).set({ uid: 'second-account' });
      await assert.rejects(S.preview(db, actor, input), { status: 409 });
      await db.doc('_communityPersonAccounts/' + sourceId).delete();
      const preview = await S.preview(db, actor, input);
      assert.deepEqual(preview.profile, original.profile);
      assert.deepEqual(preview.filled, []);
      assert.equal(preview.ownedCommunityTarget, true);
      const request = {
        ...input,
        operationId: randomUUID(),
        reviewToken: preview.reviewToken,
        confirmed: true,
        identityVerified: true,
        reason: 'Independent source history and the same verified individual reviewed.'
      };
      await db.doc('memberships/new-member').set({ personId: targetId });
      await assert.rejects(S.commit(db, actor, request, { enabled: true }), { status: 409 });
      await db.doc('memberships/new-member').delete();
      const currentAccount = (await accountRef.get()).data(),
        owner = (await db.doc('_communityPersonAccounts/' + targetId).get()).data();
      const merged = await S.commit(db, actor, request, { enabled: true });
      assert.deepEqual((await personRef.get()).data().profile, original.profile);
      assert.deepEqual(
        (await personRef.get()).data().contactVerification,
        original.contactVerification
      );
      assert.deepEqual((await accountRef.get()).data(), currentAccount);
      assert.deepEqual((await loginRef.get()).data(), login);
      assert.deepEqual((await db.doc('_communityPersonAccounts/' + targetId).get()).data(), owner);
      assert.equal(
        (await db.doc('_communitySourceLinks/original').get()).data().personId,
        targetId
      );
      assert.equal((await db.doc('communityPeople/' + sourceId).get()).data().mergedInto, targetId);
      assert.equal((await Portal.session(db, who)).personId, targetId);
      const rp = await S.recoveryPreview(db, actor, { mergeId: merged.mergeId });
      await accountRef.update({ syntheticChange: 'new-security-state' });
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: merged.mergeId }), {
        status: 409
      });
      await accountRef.update({ syntheticChange: FieldValue.delete() });
      await db.doc('membershipApplications/new-application').set({ applicantPersonId: targetId });
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: merged.mergeId }), {
        status: 409
      });
      await db.doc('membershipApplications/new-application').delete();
      process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED = 'false';
      await assert.rejects(S.recoveryPreview(db, actor, { mergeId: merged.mergeId }), {
        status: 409
      });
      process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED = 'true';
      await S.recover(
        db,
        actor,
        {
          mergeId: merged.mergeId,
          reviewToken: rp.reviewToken,
          confirmed: true,
          reason: 'Restore source-only duplicate association after independent review.'
        },
        { enabled: true }
      );
      assert.equal(
        (await db.doc('_communitySourceLinks/original').get()).data().personId,
        sourceId
      );
      assert.deepEqual((await personRef.get()).data().profile, original.profile);
      assert.deepEqual((await accountRef.get()).data(), currentAccount);
      assert.deepEqual((await loginRef.get()).data(), login);
      // The same retained-binding contract supports a managed mobile-only account.
      const mobileWho = {
        uid: 'mobile-only-account',
        email: '',
        mobile: '+61412345999',
        passwordAuthenticated: true
      };
      await Portal.activate(db, mobileWho, {
        privacyAccepted: true,
        profile: { firstName: 'Mobile', lastName: 'Synthetic', suburb: 'Test' }
      });
      const mobileLinkRef = db.doc('_communityAccountLinks/' + mobileWho.uid),
        mobileLink = (await mobileLinkRef.get()).data(),
        mobileTarget = mobileLink.personId,
        mobileOriginal = (await db.doc('communityPeople/' + mobileTarget).get()).data();
      await db.doc('communityPeople/mobile-duplicate').set({
        personId: 'mobile-duplicate',
        revision: 1,
        profile: { ...mobileOriginal.profile, preferredName: 'Historical name' },
        contactVerification: { email: false, mobile: false }
      });
      await db
        .doc('_communityContactIndex/' + M.hash(['mobile', mobileWho.mobile]))
        .set({ personIds: ['mobile-duplicate', mobileTarget] });
      const mobileInput = { sourceId: 'mobile-duplicate', targetId: mobileTarget },
        mobilePreview = await S.preview(db, actor, mobileInput);
      assert.equal(mobilePreview.ownedCommunityTarget, true);
      await S.commit(
        db,
        actor,
        {
          ...mobileInput,
          operationId: randomUUID(),
          reviewToken: mobilePreview.reviewToken,
          confirmed: true,
          identityVerified: true,
          reason: 'Same synthetic mobile-only individual independently verified.'
        },
        { enabled: true }
      );
      assert.deepEqual((await mobileLinkRef.get()).data(), mobileLink);
      assert.deepEqual(
        (await db.doc('communityPeople/' + mobileTarget).get()).data().profile,
        mobileOriginal.profile
      );
      assert.deepEqual((await db.doc('_respondents/native-respondent').get()).data(), {
        name: 'Original respondent remains unchanged'
      });
    } finally {
      if (previous === undefined) delete process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED;
      else process.env.MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED = previous;
      await db.terminate();
      await deleteApp(app);
    }
  }
);
