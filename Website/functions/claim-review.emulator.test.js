const test = require('node:test'),
  assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const C = require('./claim-review'),
  S = require('./my-mwa-store'),
  M = require('./community-identity');
test(
  'assisted claims require independent evidence, preserve historical data and never reassign an account',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-claims' }, 'claims-' + randomUUID()),
      db = getFirestore(app);
    const actor = {
      uid: 'secretary',
      token: {
        uid: 'secretary',
        email: 'secretary@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }
    };
    const users = {},
      auth = { getUser: async (uid) => users[uid] };
    async function seed(suffix, { shared = false, owner = false } = {}) {
      const personId = 'historic-' + suffix,
        uid = 'claimant-' + suffix,
        email = `claim-${suffix}@example.invalid`,
        mobile = '+61412345001',
        profile = { firstName: 'Historic', lastName: suffix, email, mobile },
        person = {
          personId,
          profile,
          revision: 1,
          source: 'historic',
          originalField: 'must survive'
        };
      await db.doc('communityPeople/' + personId).set(person);
      await db
        .doc('_communityContactIndex/' + M.hash(['email', email]))
        .set({ personIds: [personId] });
      await db
        .doc('_communityContactIndex/' + M.hash(['mobile', mobile]))
        .set({ personIds: shared ? [personId, 'other-person'] : [personId] });
      users[uid] = { uid, email, emailVerified: true };
      await S.activate(
        db,
        { uid, email, mobile: '' },
        { privacyAccepted: true, profile: { firstName: 'Claimant', lastName: suffix } }
      );
      if (owner)
        await db.doc('_communityPersonAccounts/' + personId).set({ uid: 'prior-owner', personId });
      return { personId, uid, email, mobile, person };
    }
    async function input(row, method = 'in-person') {
      const p = await C.preview(db, actor, { reviewId: row.uid, personId: row.personId });
      return {
        reviewId: row.uid,
        personId: row.personId,
        reviewToken: p.reviewToken,
        action: 'link',
        method,
        identityChecked: true,
        notes: 'Independent identity evidence checked by Secretary.',
        ...(method === 'existing-contact' ? { contactType: 'mobile', contact: row.mobile } : {})
      };
    }
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-community'] });
      const a = await seed('inperson');
      const before = JSON.stringify((await db.doc('communityPeople/' + a.personId).get()).data());
      await db
        .doc('communityPeople/' + a.personId)
        .update({ 'profile.privateFutureField': 'SECRET-INTERNAL' });
      const projected = await C.preview(db, actor, { reviewId: a.uid });
      assert.equal(projected.candidates[0].profile.privateFutureField, undefined);
      await db.doc('communityPeople/' + a.personId).set(a.person);
      const request = await input(a);
      await assert.rejects(C.resolve(db, actor, { ...request, identityChecked: false }, auth), {
        status: 400
      });
      await assert.rejects(C.resolve(db, actor, { ...request, notes: 'x' }, auth), { status: 400 });
      await db.doc('communityPeople/' + a.personId).update({ revision: 2 });
      await assert.rejects(C.resolve(db, actor, request, auth), { status: 409 });
      await db.doc('communityPeople/' + a.personId).set(a.person);
      const fresh = await input(a),
        outcomes = await Promise.allSettled([
          C.resolve(db, actor, fresh, auth),
          C.resolve(db, actor, fresh, auth)
        ]);
      assert.equal(outcomes.filter((x) => x.status === 'fulfilled').length, 1);
      assert.equal(outcomes.find((x) => x.status === 'rejected').reason.status, 409);
      assert.equal(
        JSON.stringify((await db.doc('communityPeople/' + a.personId).get()).data()),
        before
      );
      assert.equal(
        (await db.doc('_communityAccountLinks/' + a.uid).get()).data().personId,
        a.personId
      );
      assert.equal(
        (await db.doc('_communityPersonAccounts/' + a.personId).get()).data().uid,
        a.uid
      );
      assert.equal(
        (await S.session(db, { uid: a.uid, email: a.email, mobile: '' })).accountStatus,
        'password-required'
      );
      assert.equal(
        (
          await S.session(db, {
            uid: a.uid,
            email: a.email,
            mobile: '',
            passwordAuthenticated: true
          })
        ).kind,
        'non-member'
      );
      assert.equal(
        (
          await db
            .doc('_communityClaimReviews/' + a.uid)
            .collection('history')
            .get()
        ).size,
        1
      );
      const b = await seed('contact');
      await C.resolve(db, actor, await input(b, 'existing-contact'), auth);
      const c = await seed('shared', { shared: true });
      await assert.rejects(C.resolve(db, actor, await input(c, 'existing-contact'), auth), {
        status: 409
      });
      const same = await input(c);
      await assert.rejects(
        C.resolve(
          db,
          actor,
          { ...same, method: 'existing-contact', contactType: 'email', contact: c.email },
          auth
        ),
        { status: 400 }
      );
      const owned = await seed('owned', { owner: true }),
        ownedInput = await input(owned);
      await assert.rejects(C.resolve(db, actor, ownedInput, auth), { status: 409 });
      await C.resolve(db, actor, { ...ownedInput, action: 'recovery-required' }, auth);
      assert.equal(
        (await db.doc('_communityPersonAccounts/' + owned.personId).get()).data().uid,
        'prior-owner'
      );
      assert.equal((await db.doc('_communityAccountLinks/' + owned.uid).get()).exists, false);
      const stale = await seed('stale'),
        staleInput = await input(stale);
      users[stale.uid].email = 'changed@example.invalid';
      await assert.rejects(C.resolve(db, actor, staleInput, auth), { status: 409 });
      const raced = await seed('raced'),
        racedInput = await input(raced);
      await db
        .doc('_communityPersonAccounts/' + raced.personId)
        .set({ uid: 'winner', personId: raced.personId });
      await assert.rejects(C.resolve(db, actor, racedInput, auth), { status: 409 });
      await assert.rejects(C.resolve(db, actor, await input(raced), auth), { status: 409 });
      const alias = await seed('alias');
      await db
        .doc('_communityLoginIdentifiers/' + M.hash(['email', alias.email]))
        .set({ uid: 'other-user', personId: alias.personId });
      await assert.rejects(C.resolve(db, actor, await input(alias), auth), { status: 409 });
      const merged = await seed('merged');
      await db.doc('communityPeople/' + merged.personId).update({ mergedInto: 'canonical-other' });
      await assert.rejects(C.resolve(db, actor, await input(merged), auth), { status: 409 });
      const denied = await seed('denied'),
        deniedInput = await input(denied);
      await db.doc('adminAllowlist/' + actor.token.email).update({ modules: ['membership-admin'] });
      await assert.rejects(C.resolve(db, actor, deniedInput, auth), { status: 403 });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-community'] });
      await C.resolve(db, actor, { ...deniedInput, action: 'reject' }, auth);
      assert.equal((await db.doc('_communityAccountLinks/' + denied.uid).get()).exists, false);
      const logs = await db
        .collection('auditLog')
        .where('action', '==', 'membership.identity_reviewed')
        .get();
      assert.equal(logs.size, 4);
      for (const x of logs.docs) {
        assert.equal(JSON.stringify(x.data()).includes('Independent identity evidence'), false);
        assert.equal(JSON.stringify(x.data()).includes('@example.invalid'), false);
      }
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
