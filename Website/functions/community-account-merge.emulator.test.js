const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth');
const A = require('./community-account-merge'),
  Merge = require('./community-merge'),
  Change = require('./community-contact-change'),
  Portal = require('./my-mwa-store'),
  M = require('./community-identity');
const skip = !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST;
const DAY = 86400000,
  on = { on: true },
  PASSWORD = 'Local-Only-Test-Password-2026',
  REASON = 'Same person, seen face to face with photo identification.';
const officer = (uid, email) => ({
  uid,
  token: {
    uid,
    email,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
});
const secretary = officer('b8-secretary', 'b8-secretary@example.invalid'),
  president = officer('b8-president', 'b8-president@example.invalid'),
  owner = officer('b8-owner', 'admin@muhammadiwelfare.org.au');
async function world(fn) {
  const app = initializeApp({ projectId: 'demo-mwa-auth' }, 'b8-' + randomUUID()),
    db = getFirestore(app),
    auth = getAuth(app),
    created = [];
  const data = async (path) => (await db.doc(path).get()).data();
  async function signIn(email) {
    const res = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true })
      }
    );
    return res.ok;
  }
  /** A person with an active My MWA account, signed up through the normal route. */
  async function accountHolder(label) {
    const uid = 'u-' + randomUUID(),
      email = `${label}-${uid.slice(2, 10)}@example.invalid`,
      mobile = '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    await auth.createUser({
      uid,
      email,
      emailVerified: true,
      phoneNumber: mobile,
      password: PASSWORD
    });
    created.push(uid);
    assert.equal(await signIn(email), true);
    const who = { uid, email, mobile, passwordAuthenticated: true };
    await Portal.activate(db, who, {
      privacyAccepted: true,
      profile: { firstName: 'Synthetic', lastName: 'Twin', suburb: label }
    });
    return { ...who, personId: (await data('_communityAccountLinks/' + uid)).personId };
  }
  /** A member record with no account and an old, unverified email. */
  async function member(personId = 'm-' + randomUUID(), withProfile = true) {
    const email = `old-${personId.slice(2, 12)}@example.invalid`,
      membershipId = 'ms-' + randomUUID();
    if (withProfile) {
      await db.doc('communityPeople/' + personId).set({
        personId,
        revision: 1,
        profile: { firstName: 'Synthetic', lastName: 'Twin', email, mobile: '', suburb: 'Old' }
      });
      await db
        .doc('_communityContactIndex/' + M.hash(['email', email]))
        .set({ personIds: [personId] });
    }
    await db.doc('memberships/' + membershipId).set({
      personId,
      membershipId,
      membershipNumber: 'SYN-' + membershipId.slice(3, 9),
      category: 'ordinary',
      status: 'active',
      joinedAt: '2020-03-01'
    });
    return { personId, email, membershipId };
  }
  const activity = async (personId, id = randomUUID()) => {
    await db.doc('_communitySourceLinks/' + id).set({
      personId,
      sourceType: 'event-contact',
      module: 'events-bookings',
      role: 'contact',
      sourceId: id
    });
    return '_communitySourceLinks/' + id;
  };
  async function send(personA, personB, keepPersonId, extra = {}, options = {}) {
    const pair = { personA, personB, keepPersonId },
      p = await A.preview(db, auth, secretary, pair, options);
    return A.request(
      db,
      auth,
      secretary,
      {
        ...pair,
        reviewToken: p.reviewToken,
        identityChecked: true,
        method: 'in-person',
        reason: REASON,
        confirmed: true,
        operationId: randomUUID(),
        ...extra
      },
      { ...on, ...options }
    );
  }
  const revision = async (id) => (await data('_communityAccountMerges/' + id)).revision;
  const act = async (fn, actor, requestId, extra = {}, options = {}) =>
    fn(
      db,
      auth,
      actor,
      { requestId, revision: await revision(requestId), confirmed: true, ...extra },
      { ...on, ...options }
    );
  const approve = (id, options) => act(A.decide, owner, id, { decision: 'approve' }, options);
  try {
    for (const [o, office] of [
      [secretary, 'secretary'],
      [president, 'president'],
      [owner, '']
    ]) {
      await db.doc('users/' + o.uid).set({ role: 'admin', email: o.token.email });
      await db.doc('adminAllowlist/' + o.token.email).set({
        uid: o.uid,
        membershipOffice: office,
        modules: ['membership-community', 'membership-admin', 'events-bookings']
      });
    }
    await fn({
      db,
      auth,
      data,
      signIn,
      accountHolder,
      member,
      activity,
      send,
      act,
      approve,
      revision
    });
  } finally {
    // Later suites share this Authentication emulator and count its accounts.
    if (created.length) await auth.deleteUsers(created);
    await deleteApp(app);
  }
}
const steady = ({ revision: _r, updatedAt: _u, ...rest }) => rest;

test(
  'an account joins a membership, only after approval, and an undo puts both back',
  { skip },
  () =>
    world(async (w) => {
      const { db, auth, data } = w,
        a = await w.accountHolder('join'),
        m = await w.member(),
        link = await w.activity(a.personId),
        paths = [
          'communityPeople/' + a.personId,
          'communityPeople/' + m.personId,
          '_communityAccountLinks/' + a.uid,
          '_communityPersonAccounts/' + a.personId,
          '_communityPersonAccounts/' + m.personId,
          '_communityLoginIdentifiers/' + M.hash(['email', a.email]),
          '_communityContactIndex/' + M.hash(['email', a.email]),
          '_communityContactIndex/' + M.hash(['email', m.email]),
          '_communityAliases/' + a.personId,
          link
        ],
        snapshot = async () => Promise.all(paths.map(async (p) => steady((await data(p)) || {}))),
        before = await snapshot(),
        membership = await data('memberships/' + m.membershipId);
      const p = await A.preview(db, auth, secretary, { personA: a.personId, personB: m.personId });
      assert.equal(p.survivorId, m.personId);
      assert.equal(p.both, false);
      assert.equal(p.activityMoving, 1);
      for (const who of [president, owner])
        await assert.rejects(
          A.preview(db, auth, who, { personA: a.personId, personB: m.personId }),
          { status: 403 }
        );
      // A contact of the account being kept is not proof of who the person is.
      const weak = { method: 'existing-contact', contactType: 'email', contact: a.email };
      await assert.rejects(w.send(a.personId, m.personId, null, weak), { status: 400 });
      const sent = await w.send(a.personId, m.personId, null, { ...weak, contact: m.email }),
        id = sent.requestId;
      assert.deepEqual(await snapshot(), before);
      await assert.rejects(w.send(m.personId, a.personId, null), { status: 409 });
      for (const who of [secretary, president])
        await assert.rejects(w.act(A.decide, who, id, { decision: 'approve' }), { status: 403 });
      // Ordinary new activity does not send the request back.
      const later = await w.activity(a.personId);
      const done = await w.approve(id);
      assert.equal(done.status, 'approved');
      assert.equal(done.accountPending, false);
      const person = await data('communityPeople/' + m.personId);
      assert.equal(person.profile.email, a.email);
      assert.equal(person.profile.suburb, 'Old');
      assert.equal(person.contactVerification.email, true);
      assert.equal((await data('communityPeople/' + a.personId)).mergedInto, m.personId);
      assert.equal((await data('_communityAliases/' + a.personId)).canonicalPersonId, m.personId);
      assert.equal((await data('_communityAccountLinks/' + a.uid)).personId, m.personId);
      assert.equal((await data(link)).personId, m.personId);
      assert.equal((await data(later)).personId, m.personId);
      assert.deepEqual(await data('memberships/' + m.membershipId), membership);
      assert.equal((await Portal.session(db, a)).accountStatus, 'active');
      assert.equal(await w.signIn(a.email), true);
      // The simple recovery cannot half-undo this kind of merge.
      await assert.rejects(
        Merge.recoveryPreview(db, secretary, { mergeId: done.mergeId }),
        /its own request/
      );
      const since = await w.activity(m.personId);
      const check = await w.act(A.undoPreview, secretary, id);
      assert.deepEqual(
        check.newActivity.map((x) => x.type),
        ['event-contact']
      );
      await w.act(A.undoRequest, secretary, id, { reason: REASON });
      const undone = await w.act(A.undoDecide, owner, id, { decision: 'approve' });
      assert.equal(undone.status, 'undone');
      assert.deepEqual(await snapshot(), before);
      assert.equal((await data(since)).personId, m.personId);
      assert.equal((await Portal.session(db, a)).accountStatus, 'active');
    })
);

test(
  'two accounts: the chosen one is untouched, the other is closed and can be reopened',
  { skip },
  () =>
    world(async (w) => {
      const { db, auth, data } = w,
        keep = await w.accountHolder('keep'),
        shut = await w.accountHolder('shut');
      await w.member(shut.personId, false);
      await auth.updateUser(shut.uid, {
        providerToLink: { providerId: 'google.com', uid: 'g-' + shut.uid, email: shut.email }
      });
      await db.doc('membershipRecruitment/' + keep.personId).set({
        personId: keep.personId,
        revision: 1,
        consentStatus: 'opted-out',
        stage: 'not-contacted',
        updatedAt: new Date().toISOString()
      });
      const pair = { personA: keep.personId, personB: shut.personId },
        choose = await A.preview(db, auth, secretary, pair);
      assert.equal(choose.choose, true);
      assert.ok(choose.records.every((r) => r.account.lastSignIn));
      await assert.rejects(
        A.preview(
          db,
          auth,
          secretary,
          { ...pair, keepPersonId: keep.personId },
          { now: Date.now() + 31 * DAY }
        ),
        /last 30 days/
      );
      const { requestId: id } = await w.send(pair.personA, pair.personB, keep.personId);
      const keptBefore = (await auth.getUser(keep.uid)).toJSON();
      // Firebase fails once: the decision stands, the portal refuses, and an officer can finish it.
      const failing = {
        getUser: (uid) => auth.getUser(uid),
        updateUser: async () => {
          throw Object.assign(Error('offline'), { code: 'auth/internal-error' });
        }
      };
      const quiet = console.error;
      console.error = () => {};
      let done;
      try {
        done = await A.decide(
          db,
          failing,
          owner,
          { requestId: id, revision: await w.revision(id), decision: 'approve', confirmed: true },
          on
        );
      } finally {
        console.error = quiet;
      }
      assert.deepEqual([done.status, done.accountPending], ['approved', true]);
      await assert.rejects(Portal.session(db, shut), /another My MWA account/);
      await assert.rejects(w.act(A.undoPreview, secretary, id), /Finish closing/);
      assert.equal((await w.act(A.finish, secretary, id)).accountPending, false);
      // The closed account: out everywhere, contacts free, nothing deleted.
      const closed = await auth.getUser(shut.uid);
      assert.equal(closed.disabled, true);
      assert.equal(closed.phoneNumber, undefined);
      assert.ok(!closed.providerData.some((p) => p.providerId === 'google.com'));
      assert.equal(await w.signIn(shut.email), false);
      await assert.rejects(auth.getUserByEmail(shut.email), { code: 'auth/user-not-found' });
      assert.equal(
        await data('_communityLoginIdentifiers/' + M.hash(['email', shut.email])),
        undefined
      );
      // The kept account: same sign-in, now on the member's record.
      assert.deepEqual((await auth.getUser(keep.uid)).toJSON(), keptBefore);
      const link = await data('_communityAccountLinks/' + keep.uid);
      assert.equal(link.personId, shut.personId);
      assert.deepEqual(link.verifiedContacts, { email: keep.email, mobile: keep.mobile });
      const person = await data('communityPeople/' + shut.personId);
      assert.deepEqual([person.profile.email, person.profile.mobile], [keep.email, keep.mobile]);
      assert.equal(
        (await data('membershipRecruitment/' + shut.personId)).consentStatus,
        'opted-out'
      );
      const notices = (
        await db
          .collection('_communityContactNotices')
          .where('to', 'in', [keep.email, shut.email])
          .get()
      ).docs;
      assert.deepEqual(
        notices.map((d) => d.data().field),
        ['account-closed', 'account-closed']
      );
      const mail = [];
      await Change.deliver(db, notices[0].id, async (m) => mail.push(m));
      assert.match(mail[0].body, /s\*\*\*@example\.invalid was closed/);
      assert.ok(!mail[0].body.includes(shut.email) && !mail[0].body.includes(keep.email));
      await Change.deliver(db, notices[0].id, async (m) => mail.push(m));
      assert.equal(mail.length, 1);
      // Undo: the closed account signs in again with its old password and contacts.
      await w.act(A.undoRequest, secretary, id, { reason: REASON });
      assert.equal(
        (await w.act(A.undoDecide, owner, id, { decision: 'approve' })).accountPending,
        false
      );
      assert.equal(await w.signIn(shut.email), true);
      const back = await auth.getUser(shut.uid);
      assert.deepEqual(
        [back.disabled, back.email, back.emailVerified, back.phoneNumber],
        [false, shut.email, true, shut.mobile]
      );
      assert.ok(back.providerData.some((p) => p.providerId === 'google.com'));
      assert.equal((await Portal.session(db, shut)).accountStatus, 'active');
      assert.equal((await Portal.session(db, keep)).accountStatus, 'active');
      assert.equal((await data('_communityAccountLinks/' + keep.uid)).personId, keep.personId);
      assert.equal((await data('communityPeople/' + shut.personId)).profile.email, shut.email);
    })
);

test(
  'open applications, payments, reviews, admins and unconfirmed memberships are refused',
  { skip },
  () =>
    world(async (w) => {
      const { db, auth } = w,
        a = await w.accountHolder('refuse'),
        m = await w.member(),
        pair = { personA: a.personId, personB: m.personId },
        refused = (reason) => assert.rejects(A.preview(db, auth, secretary, pair), reason);
      const during = async (path, value, reason) => {
        await db.doc(path).set(value);
        await refused(reason);
        await db.doc(path).delete();
      };
      await during(
        'membershipApplications/ap-' + a.uid,
        { applicantPersonId: a.personId, state: 'pending_approval' },
        /open application/
      );
      await during(
        'membershipApplications/ap2-' + a.uid,
        { applicantPersonId: a.personId, state: 'approved' },
        /open application/
      );
      const period = 'pd-' + a.uid;
      await db.doc('membershipPeriods/' + period).set({ personId: m.personId });
      await during(
        '_membershipStripeCheckouts/rn_' + period,
        { status: 'checkout-ready' },
        /payment on hold or in progress/
      );
      await during(
        '_membershipPaymentExceptions/ex-' + a.uid,
        { applicationId: 'rn_' + period, status: 'needs-review' },
        /payment on hold or in progress/
      );
      await during(
        '_communityClaimReviews/' + a.uid + '-membership-claim',
        { uid: a.uid, personId: a.personId, status: 'pending' },
        /open identity request/
      );
      await during('users/' + a.uid, { role: 'admin' }, /Admin Team/);
      await during('adminAllowlist/' + m.email, { uid: 'someone' }, /Admin Team/);
      const shared = '_communityContactIndex/' + M.hash(['email', m.email]);
      await db.doc(shared).set({ personIds: [m.personId, 'third-person'] });
      await refused(/another person's record/);
      await db.doc(shared).set({ personIds: [m.personId] });
      await during(
        'memberships/second-' + a.uid,
        { personId: a.personId, status: 'ceased' },
        /no confirmed membership number/
      );
      const plain = 'plain-' + randomUUID(),
        other = 'plain-' + randomUUID();
      for (const personId of [plain, other])
        await db
          .doc('communityPeople/' + personId)
          .set({ personId, revision: 1, profile: { firstName: 'Plain', lastName: 'Person' } });
      await assert.rejects(
        A.preview(db, auth, secretary, { personA: plain, personB: other }),
        /simple merge/
      );
      assert.equal((await A.preview(db, auth, secretary, pair)).survivorId, m.personId);
      // Switched off by default.
      await assert.rejects(w.send(a.personId, m.personId, null, {}, { on: false }), {
        status: 503
      });
    })
);

test('changed, rejected, withdrawn and expired requests change nothing', { skip }, () =>
  world(async (w) => {
    const { db, data } = w,
      a = await w.accountHolder('wait'),
      m = await w.member(),
      send = () => w.send(a.personId, m.personId, null);
    let id = (await send()).requestId;
    await db.doc('communityPeople/' + m.personId).update({ 'profile.suburb': 'Moved' });
    const back = await w.approve(id);
    assert.equal(back.status, 'returned');
    assert.match(back.reason, /changed/);
    id = (await send()).requestId;
    assert.equal(
      (await w.act(A.decide, owner, id, { decision: 'reject', reason: REASON })).status,
      'rejected'
    );
    id = (await send()).requestId;
    const stale = await w.revision(id);
    assert.equal(
      (await A.withdraw(db, secretary, { requestId: id, revision: stale })).status,
      'withdrawn'
    );
    await assert.rejects(w.approve(id), { status: 409 });
    id = (await send()).requestId;
    await assert.rejects(w.approve(id, { now: Date.now() + 15 * DAY }), /expired/);
    const seen = await A.list(db, president, { now: Date.now() + 15 * DAY });
    assert.equal(seen.role, 'viewer');
    assert.equal(seen.items.find((i) => i.requestId === id).status, 'expired');
    assert.equal((await data('communityPeople/' + a.personId)).mergedInto, undefined);
    assert.equal((await data('_communityAccountLinks/' + a.uid)).personId, a.personId);
  })
);

test(
  'an undo is refused after a payment, a reused contact, another merge or 30 days',
  { skip },
  () =>
    world(async (w) => {
      const { db, auth, data } = w,
        keep = await w.accountHolder('stay'),
        shut = await w.accountHolder('gone'),
        { requestId: id } = await w.send(keep.personId, shut.personId, keep.personId);
      await w.approve(id);
      const refused = (reason, options) =>
        assert.rejects(w.act(A.undoPreview, secretary, id, {}, options), reason);
      await refused(/30 days/, { now: Date.now() + 31 * DAY });
      const receipt = db.doc('_membershipReceipts/' + randomUUID());
      await receipt.set({ personId: keep.personId });
      await refused(/payment, bill/);
      await receipt.delete();
      const alias = db.doc('_communityAliases/' + randomUUID());
      await alias.set({ canonicalPersonId: keep.personId });
      await refused(/merged again/);
      await alias.delete();
      // The person may add the released mobile to the kept account; that also stops an undo.
      const stranger = await auth.createUser({ email: shut.email });
      await refused(/now used by another account/);
      await auth.deleteUser(stranger.uid);
      const login = db.doc('_communityLoginIdentifiers/' + M.hash(['mobile', shut.mobile]));
      await login.set({ uid: keep.uid, personId: keep.personId });
      await refused(/used again since/);
      await login.delete();
      // A change between asking and approving sends the undo back.
      await w.act(A.undoRequest, secretary, id, { reason: REASON });
      await receipt.set({ personId: keep.personId });
      const back = await w.act(A.undoDecide, owner, id, { decision: 'approve' });
      assert.equal(back.status, 'undo-returned');
      assert.equal((await data('_communityAccountMerges/' + id)).status, 'approved');
      assert.equal((await auth.getUser(shut.uid)).disabled, true);
    })
);
