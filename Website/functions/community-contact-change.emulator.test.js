const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth'),
  M = require('./community-identity'),
  Change = require('./community-contact-change'),
  Approval = require('./community-contact-approval'),
  Link = require('./community-identity-link'),
  Claims = require('./claim-review'),
  Code = require('./community-email-code'),
  Store = require('./my-mwa-store');
const FLAGS = ['MWA_COMMUNITY_CONTACT_CHANGE_ENABLED', 'MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED'],
  DAY = 24 * 60 * 60000,
  bad = (status) => ({ status }),
  options = {
    timeout: 120000,
    skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST
  };
/** One synthetic community: three officers, and helpers that use the real services. */
async function world(t) {
  const app = initializeApp({ projectId: 'demo-mwa-auth' }, 'contact-change-' + randomUUID()),
    db = getFirestore(app),
    auth = getAuth(app),
    tag = randomUUID().slice(0, 8),
    uids = [],
    sent = [],
    flags = FLAGS.map((name) => [name, process.env[name]]);
  for (const name of FLAGS) process.env[name] = 'true';
  t.after(async () => {
    for (const [name, value] of flags)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    await auth.deleteUsers(uids).catch(() => {});
    await deleteApp(app);
  });
  const mail = (name) => `${name}-${tag}@example.invalid`,
    phone = () => '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
    get = async (path) => (await db.doc(path).get()).data(),
    link = (uid) => get('_communityAccountLinks/' + uid),
    keyOf = (field, value) => M.hash([field, value]),
    key = 'k'.repeat(40);
  async function officer(office, modules = ['membership-community', 'membership-admin']) {
    const uid = office + '-' + tag,
      email = mail(office);
    await db.doc('users/' + uid).set({ role: 'admin', email });
    await db.doc('adminAllowlist/' + email).set({ uid, modules, membershipOffice: office });
    return {
      uid,
      token: { uid, email, email_verified: true, firebase: { sign_in_provider: 'google.com' } }
    };
  }
  /** An account whose contacts were verified `age` milliseconds ago. */
  async function account(name, { email = mail(name), mobile = phone(), age = 30 * DAY } = {}) {
    const { uid } = await auth.createUser({
      ...(email ? { email, emailVerified: true, password: 'synthetic-password-1' } : {}),
      ...(mobile ? { phoneNumber: mobile } : {})
    });
    uids.push(uid);
    const who = { uid, email, mobile, passwordAuthenticated: true };
    await Store.activate(db, who, {
      privacyAccepted: true,
      profile: { firstName: name, lastName: 'Synthetic' }
    });
    const at = new Date(Date.now() - age).toISOString();
    await db.doc('_communityAccountLinks/' + uid).update({
      'contactVerifiedAt.email': email ? at : null,
      'contactVerifiedAt.mobile': mobile ? at : null
    });
    return who;
  }
  /** A member record from before My MWA, owned by nobody. */
  async function member(name, { email = '', mobile = '' } = {}) {
    const personId = `${name}-record-${tag}`;
    await db.doc('communityPeople/' + personId).set({
      personId,
      revision: 1,
      profile: { firstName: name, lastName: 'Synthetic', email, mobile }
    });
    const record = {
      personId,
      membershipNumber: '00' + tag,
      category: 'ordinary',
      status: 'active',
      joinedAt: '2001-02-03'
    };
    await db.doc(`memberships/${name}-${tag}`).set(record);
    for (const hash of M.contactHashes({ email, mobile }))
      await db.doc('_communityContactIndex/' + hash).set({ personIds: [personId] });
    return { personId, record, membership: () => get(`memberships/${name}-${tag}`) };
  }
  const mailer = (now) => ({
      enabled: true,
      key,
      now,
      network: randomUUID(),
      deliver: async (message) => sent.push(message)
    }),
    lastCode = () => /code is (\d{6})/.exec(sent.at(-1).body)[1];
  async function changeEmail(who, email, now = Date.now()) {
    await Code.send(db, who, { email }, mailer(now));
    return Code.confirm(db, auth, who, { code: lastCode() }, mailer(now));
  }
  /** The browser proves the new number on the same sign-in account between the two steps. */
  async function changeMobile(who, mobile, now = Date.now()) {
    await Change.prepareMobile(db, who, { now });
    await auth.updateUser(who.uid, { phoneNumber: mobile });
    return Change.completeMobile(db, auth, { ...who, mobile }, { now });
  }
  async function decide(actor, reviewId, personId, action, extra = {}) {
    const { reviewToken } = await Claims.preview(db, actor, { reviewId, personId });
    return Claims.resolve(
      db,
      actor,
      {
        reviewId,
        personId,
        reviewToken,
        action,
        method: 'in-person',
        identityChecked: true,
        notes: 'Synthetic face-to-face identity check.',
        ...extra
      },
      auth
    );
  }
  const notices = async (uid) =>
    (await db.collection('_communityContactNotices').where('uid', '==', uid).get()).docs.map((d) =>
      d.data()
    );
  return {
    db,
    auth,
    tag,
    key,
    sent,
    mail,
    phone,
    get,
    link,
    keyOf,
    officer,
    account,
    member,
    mailer,
    lastCode,
    changeEmail,
    changeMobile,
    decide,
    notices
  };
}
const checked = { identityChecked: true, notes: 'Synthetic face-to-face identity check.' };

test(
  'a verified email is replaced, then the mobile is locked for seven days',
  options,
  async (t) => {
    const w = await world(t),
      who = await w.account('change'),
      fresh = w.mail('fresh');
    process.env.MWA_COMMUNITY_CONTACT_CHANGE_ENABLED = 'false';
    await assert.rejects(w.changeEmail(who, fresh), bad(409));
    process.env.MWA_COMMUNITY_CONTACT_CHANGE_ENABLED = 'true';
    await assert.rejects(w.changeEmail({ ...who, passwordAuthenticated: false }, fresh), bad(403));
    await assert.rejects(w.changeEmail(who, who.email), bad(409));
    const before = await w.link(who.uid),
      result = await w.changeEmail(who, fresh),
      after = await w.link(who.uid);
    assert.equal(result.signInRequired, true);
    assert.equal(after.personId, before.personId);
    assert.deepEqual(after.verifiedContacts, { email: fresh, mobile: who.mobile });
    assert.equal((await w.auth.getUser(who.uid)).email, fresh);
    assert.equal(
      await w.get('_communityLoginIdentifiers/' + w.keyOf('email', who.email)),
      undefined
    );
    assert.equal(await w.get('_communityContactIndex/' + w.keyOf('email', who.email)), undefined);
    // The old address is warned, and the warning does not say what the new address is.
    const [notice] = await w.notices(who.uid);
    assert.equal(notice.to, who.email);
    const id = (await w.db.collection('_communityContactNotices').where('uid', '==', who.uid).get())
        .docs[0].id,
      delivered = [];
    await Change.deliver(w.db, id, async (m) => delivered.push(m));
    await Change.deliver(w.db, id, async (m) => delivered.push(m));
    assert.equal(delivered.length, 1);
    assert.doesNotMatch(JSON.stringify(delivered), new RegExp(fresh));
    const now = { ...who, email: fresh },
      session = await Store.session(w.db, now);
    assert.ok(session.contactLocks.mobile);
    assert.equal(session.contactLocks.email, null);
    assert.equal(session.contactNotice.field, 'email');
    await assert.rejects(Change.prepareMobile(w.db, now), bad(409));
    // Confirming the same mobile again neither shortens nor extends any wait.
    await Store.linkMobile(w.db, now);
    assert.equal((await w.link(who.uid)).contactVerifiedAt.mobile, after.contactVerifiedAt.mobile);
    const later = Date.now() + Change.WAIT + 60000,
      mobile = w.phone();
    assert.equal((await w.changeMobile(now, mobile, later)).signInRequired, true);
    assert.equal((await w.link(who.uid)).verifiedContacts.mobile, mobile);
    assert.equal(
      await w.get('_communityLoginIdentifiers/' + w.keyOf('mobile', who.mobile)),
      undefined
    );
    assert.ok((await w.notices(who.uid)).some((n) => n.field === 'mobile' && n.to === fresh));
    await assert.rejects(w.changeEmail({ ...now, mobile }, w.mail('too-soon'), later), bad(409));
  }
);

test('Google for the old mailbox stops opening a changed account', options, async (t) => {
  const w = await world(t),
    who = await w.account('google'),
    fresh = w.mail('google-new');
  await w.auth.updateUser(who.uid, {
    providerToLink: { providerId: 'google.com', uid: 'google-' + w.tag, email: who.email }
  });
  await w.db.doc('_communityAccountLinks/' + who.uid).update({ signInProvider: 'google.com' });
  await w.changeEmail({ ...who, passwordAuthenticated: false, googleAuthenticated: true }, fresh);
  const user = await w.auth.getUser(who.uid);
  assert.equal(user.email, fresh);
  assert.equal(
    user.providerData.some((p) => p.providerId === 'google.com'),
    false
  );
  assert.equal((await w.link(who.uid)).signInProvider, undefined);
});

test(
  'a first contact has no wait, but cannot then be used to replace the other',
  options,
  async (t) => {
    const w = await world(t),
      who = await w.account('first', { mobile: '' }),
      mobile = w.phone();
    await w.auth.updateUser(who.uid, { phoneNumber: mobile });
    const both = { ...who, mobile };
    assert.equal((await Store.linkMobile(w.db, both)).ok, true);
    await assert.rejects(w.changeEmail(both, w.mail('takeover')), bad(409));
  }
);

test('an administrator cannot change a sign-in email from My MWA', options, async (t) => {
  const w = await world(t),
    who = await w.account('admin');
  await w.db.doc('adminAllowlist/' + who.email).set({ uid: who.uid, modules: [] });
  await assert.rejects(w.changeEmail(who, w.mail('other')), bad(409));
  await assert.rejects(Change.prepareMobile(w.db, who), bad(409));
  const { personId } = await w.link(who.uid),
    secretary = await w.officer('secretary');
  await assert.rejects(
    Approval.request(w.db, secretary, { personId, kind: 'recover', ...checked }),
    bad(409)
  );
});

test('waiving the wait needs two different officers and works once', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary'),
    president = await w.officer('president'),
    treasurer = await w.officer('treasurer'),
    who = await w.account('waiver', { age: 1 * DAY }),
    { personId } = await w.link(who.uid),
    ask = { personId, kind: 'waive', field: 'email', ...checked };
  await assert.rejects(Approval.request(w.db, president, ask), bad(403));
  await assert.rejects(
    Approval.request(w.db, secretary, { ...ask, identityChecked: false }),
    bad(400)
  );
  const { reviewId } = await Approval.request(w.db, secretary, ask),
    approve = { reviewId, action: 'approve' };
  await assert.rejects(Approval.request(w.db, secretary, ask), bad(409));
  await assert.rejects(Approval.decide(w.db, secretary, approve), bad(403));
  // The same person cannot approve by moving into the second office.
  const entry = w.db.doc('adminAllowlist/' + secretary.token.email);
  await entry.update({ membershipOffice: 'treasurer' });
  await assert.rejects(Approval.decide(w.db, secretary, approve), bad(403));
  await entry.update({ membershipOffice: 'secretary' });
  await assert.rejects(w.changeEmail(who, w.mail('early')), bad(409));
  await Approval.decide(w.db, treasurer, approve);
  await assert.rejects(Change.prepareMobile(w.db, who), bad(409));
  await assert.rejects(w.changeEmail(who, w.mail('late'), Date.now() + DAY + 60000), bad(409));
  const fresh = w.mail('waived');
  await w.changeEmail(who, fresh);
  assert.equal((await w.get('_communityClaimReviews/' + reviewId)).status, 'used');
  await assert.rejects(w.changeEmail({ ...who, email: fresh }, w.mail('again')), bad(409));
});

test('a lost account is recovered with a one-time code given in person', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary'),
    president = await w.officer('president'),
    who = await w.account('lost'),
    { personId } = await w.link(who.uid),
    opts = (now = Date.now()) => ({ ...w.mailer(now), on: true }),
    ask = { personId, kind: 'recover', ...checked },
    password = 'Synthetic-New-Password-1';
  const { reviewId } = await Approval.request(w.db, secretary, ask);
  await assert.rejects(Approval.issue(w.db, secretary, { reviewId }, { key: w.key }), bad(409));
  await Approval.decide(w.db, president, { reviewId, action: 'approve' });
  await assert.rejects(Approval.issue(w.db, president, { reviewId }, { key: w.key }), bad(403));
  const first = await Approval.issue(w.db, secretary, { reviewId }, { key: w.key }),
    { code } = await Approval.issue(w.db, secretary, { reviewId }, { key: w.key }),
    fresh = w.mail('recovered');
  assert.doesNotMatch(
    JSON.stringify(await w.get('_communityClaimReviews/' + reviewId)),
    new RegExp(code.slice(6))
  );
  await assert.rejects(
    Approval.start(w.db, { code: first.code, email: fresh }, opts()),
    bad(400),
    'a replaced code no longer works'
  );
  await assert.rejects(
    Approval.start(w.db, { code, email: fresh }, opts(Date.now() + DAY + 60000)),
    bad(400)
  );
  await Approval.start(w.db, { code: code.toLowerCase(), email: fresh }, opts());
  assert.equal(w.sent.at(-1).to, fresh);
  const emailCode = w.lastCode(),
    wrong = emailCode === '111111' ? '222222' : '111111';
  await assert.rejects(
    Approval.finish(w.db, w.auth, { code, emailCode: wrong, password }, opts()),
    bad(400)
  );
  assert.equal((await w.auth.getUser(who.uid)).email, who.email);
  await Approval.finish(w.db, w.auth, { code, emailCode, password }, opts());
  const after = await w.link(who.uid);
  assert.deepEqual(after.verifiedContacts, { email: fresh, mobile: who.mobile });
  assert.ok((await w.notices(who.uid)).some((n) => n.to === who.email));
  await assert.rejects(Change.prepareMobile(w.db, { ...who, email: fresh }), bad(409));
  await assert.rejects(
    Approval.finish(w.db, w.auth, { code, emailCode, password }, opts()),
    bad(400)
  );
});

test('five wrong recovery codes end that code', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary'),
    president = await w.officer('president'),
    who = await w.account('guess'),
    { personId } = await w.link(who.uid),
    { reviewId } = await Approval.request(w.db, secretary, {
      personId,
      kind: 'recover',
      ...checked
    });
  await Approval.decide(w.db, president, { reviewId, action: 'approve' });
  const { code } = await Approval.issue(w.db, secretary, { reviewId }, { key: w.key }),
    guess = code.slice(0, 6) + (code.endsWith('2') ? '33333-33333' : '22222-22222'),
    // Later than the sign-in rate limit window, so only the code's own limit is being tested.
    at = (n) => ({ ...w.mailer(Date.now() + n * 16 * 60000), on: true });
  for (let i = 0; i < Approval.ATTEMPTS; i++)
    await assert.rejects(
      Approval.start(w.db, { code: guess, email: w.mail('g') }, at(i)),
      bad(400)
    );
  await assert.rejects(Approval.start(w.db, { code, email: w.mail('g') }, at(6)), bad(400));
});

test(
  'a shared family email can be rejected, and a different email then works',
  options,
  async (t) => {
    const w = await world(t),
      secretary = await w.officer('secretary'),
      shared = w.mail('family'),
      owner = await w.account('parent', { email: shared }),
      who = await w.account('child', { email: '' }),
      review = () => `${who.uid}-email-${M.hash(shared).slice(0, 16)}`;
    for (let round = 0; round < 2; round++) {
      const now = Date.now() + round * 2 * 60000;
      assert.equal((await w.changeEmail(who, shared, now)).status, 'assisted-review');
      assert.equal((await w.link(who.uid)).identityAssistancePending, true);
      // Rejecting does not pretend that the person's identity was confirmed.
      await w.decide(secretary, review(), (await w.link(who.uid)).personId, 'reject', {
        identityChecked: false,
        notes: 'Synthetic: this address belongs to another family member.'
      });
      assert.equal((await w.link(who.uid)).identityAssistancePending, false);
    }
    const own = w.mail('child-own');
    await w.changeEmail(who, own, Date.now() + 10 * 60000);
    assert.equal((await w.link(who.uid)).verifiedContacts.email, own);
    assert.equal((await w.link(owner.uid)).verifiedContacts.email, shared);
  }
);

test('closing one request keeps the hold while another is open', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary'),
    who = await w.account('two'),
    { personId } = await w.link(who.uid);
  for (const mobile of [w.phone(), w.phone()]) await Store.requestAssistance(w.db, who, { mobile });
  const open = await w.db.collection('_communityClaimReviews').where('uid', '==', who.uid).get();
  assert.equal(open.size, 2);
  await w.decide(secretary, open.docs[0].id, personId, 'recovery-required');
  await w.decide(secretary, open.docs[1].id, personId, 'reject');
  assert.equal((await w.link(who.uid)).identityAssistancePending, true);
  await w.decide(secretary, open.docs[0].id, personId, 'reject');
  assert.equal((await w.link(who.uid)).identityAssistancePending, false);
});

test('a refused shared mobile is released so another can be added', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary'),
    mobile = w.phone();
  await w.member('household', { mobile });
  const who = await w.account('mobile', { mobile: '' });
  await w.auth.updateUser(who.uid, { phoneNumber: mobile });
  assert.equal((await Store.linkMobile(w.db, { ...who, mobile })).status, 'assisted-review');
  await w.decide(
    secretary,
    `${who.uid}-mobile-${w.keyOf('mobile', mobile).slice(0, 16)}`,
    (await w.link(who.uid)).personId,
    'reject'
  );
  assert.equal((await w.auth.getUser(who.uid)).phoneNumber, undefined);
  const own = w.phone();
  await w.auth.updateUser(who.uid, { phoneNumber: own });
  assert.equal((await Store.linkMobile(w.db, { ...who, mobile: own })).ok, true);
});

test(
  'replacing a mobile with a shared one keeps the existing mobile working',
  options,
  async (t) => {
    const w = await world(t),
      mobile = w.phone(),
      who = await w.account('keep');
    await w.member('neighbour', { mobile });
    assert.equal((await w.changeMobile(who, mobile)).status, 'assisted-review');
    assert.equal((await w.auth.getUser(who.uid)).phoneNumber, who.mobile);
    assert.equal((await w.link(who.uid)).verifiedContacts.mobile, who.mobile);
  }
);

test(
  'a confirmed claim moves the account to the member record and keeps its standing',
  options,
  async (t) => {
    const w = await world(t),
      secretary = await w.officer('secretary'),
      oldEmail = w.mail('old-record'),
      record = await w.member('claim', { email: oldEmail, mobile: w.phone() }),
      who = await w.account('claimant'),
      own = (await w.link(who.uid)).personId;
    await Link.claim(w.db, who, { membershipNumber: record.record.membershipNumber });
    assert.equal((await Link.claim(w.db, who, {})).replayed, true);
    const reviewId = who.uid + '-membership-claim',
      preview = await Claims.preview(w.db, secretary, { reviewId });
    assert.ok(preview.candidates.some((c) => c.personId === record.personId));
    await assert.rejects(
      w.decide(secretary, reviewId, record.personId, 'link', {
        method: 'existing-contact',
        contactType: 'email',
        contact: who.email
      }),
      bad(400)
    );
    await assert.rejects(w.decide(secretary, reviewId, own, 'link'), bad(409));
    const entry = w.db.doc('adminAllowlist/' + secretary.token.email);
    await entry.update({ membershipOffice: '' });
    await assert.rejects(w.decide(secretary, reviewId, record.personId, 'link'), bad(403));
    await entry.update({ membershipOffice: 'secretary' });
    await w.decide(secretary, reviewId, record.personId, 'link');
    assert.deepEqual(await record.membership(), record.record);
    const link = await w.link(who.uid),
      person = await w.get('communityPeople/' + record.personId);
    assert.equal(link.personId, record.personId);
    assert.equal(person.profile.email, who.email);
    assert.equal(person.profile.mobile, who.mobile);
    assert.equal((await w.get('communityPeople/' + own)).mergedInto, record.personId);
    assert.equal(await w.get('_communityPersonAccounts/' + own), undefined);
    assert.equal((await w.get('_communityPersonAccounts/' + record.personId)).uid, who.uid);
    assert.equal(await w.get('_communityContactIndex/' + w.keyOf('email', oldEmail)), undefined);
    assert.deepEqual(
      (await w.get('_communityContactIndex/' + w.keyOf('email', who.email))).personIds,
      [record.personId]
    );
    assert.ok((await w.notices(who.uid)).some((n) => n.to === oldEmail));
    assert.equal((await Store.session(w.db, who)).personId, record.personId);
    const history = await w.db
      .collection('_communityContactHistory')
      .where('personId', '==', record.personId)
      .get();
    assert.ok(history.docs.some((d) => d.data().previous === oldEmail));
  }
);

test('a claim can wait while the person changes My MWA to match the record', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary'),
    recorded = w.mail('recorded'),
    record = await w.member('wait', { email: recorded }),
    who = await w.account('waiting'),
    reviewId = who.uid + '-membership-claim';
  await Link.claim(w.db, who, { note: 'Synthetic' });
  await w.decide(secretary, reviewId, record.personId, 'await-contact-change');
  assert.equal((await Store.session(w.db, who)).identityRequest.status, 'awaiting-member');
  // Without the Secretary's confirmation this address would have been held for review.
  assert.equal((await w.changeEmail(who, recorded)).signInRequired, true);
  await w.decide(secretary, reviewId, record.personId, 'link');
  const link = await w.link(who.uid);
  assert.equal(link.personId, record.personId);
  assert.equal(link.awaitingPersonId, undefined);
  assert.deepEqual(
    (await w.get('_communityContactIndex/' + w.keyOf('email', recorded))).personIds,
    [record.personId]
  );
  assert.equal((await Store.session(w.db, { ...who, email: recorded })).accountStatus, 'active');
});

test(
  'a claim never takes an owned record or an account with its own application',
  options,
  async (t) => {
    const w = await world(t),
      secretary = await w.officer('secretary'),
      record = await w.member('owned'),
      who = await w.account('taker'),
      own = (await w.link(who.uid)).personId,
      reviewId = who.uid + '-membership-claim',
      owner = w.db.doc('_communityPersonAccounts/' + record.personId);
    await Link.claim(w.db, who, {});
    await owner.set({ uid: 'someone-else', personId: record.personId });
    await assert.rejects(w.decide(secretary, reviewId, record.personId, 'link'), bad(409));
    await assert.rejects(
      w.decide(secretary, reviewId, record.personId, 'await-contact-change'),
      bad(409)
    );
    await owner.delete();
    await w.db.doc('_membershipApplicantIndex/' + own).set({ state: 'pending_approval' });
    await assert.rejects(w.decide(secretary, reviewId, record.personId, 'link'), bad(409));
    assert.equal((await w.link(who.uid)).personId, own);
    await w.decide(secretary, reviewId, own, 'reject');
    assert.equal((await Link.claim(w.db, who, {})).status, 'pending');
  }
);

test('an existing member reclaims at once only when everything matches', options, async (t) => {
  const w = await world(t),
    email = w.mail('returning'),
    mobile = w.phone(),
    record = await w.member('returning', { email, mobile }),
    session = (who) => Store.session(w.db, who),
    reclaim = (who) => Link.reclaim(w.db, who, { confirmed: true });
  // Signing up with the email alone works like any other sign-up and reveals nothing.
  const first = await w.account('returning', { email, mobile: '' });
  await w.db.doc('_communityAccountLinks/' + first.uid).update({ passwordSetupRequired: false });
  assert.equal((await session(first)).reclaim, undefined);
  await assert.rejects(reclaim(first), bad(409));
  await w.auth.updateUser(first.uid, { phoneNumber: mobile });
  const who = { ...first, mobile };
  assert.equal((await Store.linkMobile(w.db, who)).ok, true);
  const offered = await session(who);
  assert.equal(offered.action, 'reclaim-membership');
  assert.equal(offered.canReadMemberDetails, false);
  assert.deepEqual(offered.reclaim, {
    name: 'returning S.',
    number: 'ending ' + w.tag.slice(-3)
  });
  assert.doesNotMatch(
    JSON.stringify(offered),
    new RegExp(record.personId + '|' + record.record.membershipNumber)
  );
  await assert.rejects(Link.reclaim(w.db, who, {}), bad(400));
  await assert.rejects(reclaim({ ...who, passwordAuthenticated: false }), bad(403));
  const own = (await w.link(who.uid)).personId,
    results = await Promise.allSettled([reclaim(who), reclaim(who)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  assert.equal((await w.link(who.uid)).personId, record.personId);
  assert.equal((await w.get('_communityPersonAccounts/' + record.personId)).uid, who.uid);
  assert.equal((await w.get('communityPeople/' + own)).mergedInto, record.personId);
  for (const field of ['email', 'mobile'])
    assert.deepEqual(
      (await w.get('_communityContactIndex/' + w.keyOf(field, who[field]))).personIds,
      [record.personId]
    );
  // The number, join date and standing are untouched, and nothing was charged.
  assert.deepEqual(await record.membership(), record.record);
  const decision = (await w.get(`_communityClaimReviews/${who.uid}-membership-claim`)).decision;
  assert.equal(decision.method, 'verified-contacts-and-name');
  assert.equal((await session(who)).reclaim, undefined);
});

test('a name, contact or sharing difference is never reclaimed at once', options, async (t) => {
  const w = await world(t),
    secretary = await w.officer('secretary');
  async function ready(name, { email, mobile }) {
    const who = await w.account(name, { email, mobile });
    await w.db.doc('_communityAccountLinks/' + who.uid).update({ passwordSetupRequired: false });
    return who;
  }
  const refused = async (who) => {
    assert.equal((await Store.session(w.db, who)).reclaim, undefined);
    await assert.rejects(Link.reclaim(w.db, who, { confirmed: true }), bad(409));
  };
  /** Signing up with a known contact, where the person is held for the Secretary. */
  const held = async (name, contacts) => {
    const { uid } = await w.auth.createUser({ email: contacts.email, emailVerified: true }),
      result = await Store.activate(
        w.db,
        { uid, ...contacts, passwordAuthenticated: true },
        { privacyAccepted: true, profile: { firstName: name, lastName: 'Synthetic' } }
      );
    await w.auth.deleteUser(uid);
    assert.equal(result.accountStatus, 'assisted-review');
  };
  const family = { email: w.mail('home'), mobile: w.phone() };
  await w.member('parent', family);
  await held('child', family);
  // Same name and email, but a new mobile: the Secretary checks the old mobile by phone.
  const oldMobile = w.phone(),
    email = w.mail('moved'),
    record = await w.member('moved', { email, mobile: oldMobile }),
    who = await ready('moved', { email });
  await refused(who);
  await Link.claim(w.db, who, {});
  const reviewId = who.uid + '-membership-claim',
    byContact = (contactType, contact) =>
      w.decide(secretary, reviewId, record.personId, 'link', {
        method: 'existing-contact',
        contactType,
        contact
      });
  await assert.rejects(byContact('email', email), bad(400), 'the claimed contact proves nothing');
  await byContact('mobile', oldMobile);
  assert.equal((await w.link(who.uid)).personId, record.personId);
  assert.equal((await w.get('communityPeople/' + record.personId)).profile.mobile, who.mobile);
  assert.deepEqual(await record.membership(), record.record);
  // A couple share both contacts on their old records. The Secretary attaches the right one.
  const shared = { email: w.mail('couple'), mobile: w.phone() },
    wife = await w.member('wife', shared),
    husband = await w.member('husband', shared);
  for (const hash of M.contactHashes(shared))
    await w.db
      .doc('_communityContactIndex/' + hash)
      .set({ personIds: [wife.personId, husband.personId] });
  const spouse = await ready('wife', shared);
  await refused(spouse);
  await Link.claim(w.db, spouse, {});
  const claim = spouse.uid + '-membership-claim',
    sharedCheck = { method: 'existing-contact', contactType: 'mobile', contact: shared.mobile };
  await assert.rejects(w.decide(secretary, claim, wife.personId, 'link', sharedCheck), bad(400));
  await w.decide(secretary, claim, wife.personId, 'link');
  assert.equal((await w.link(spouse.uid)).personId, wife.personId);
  assert.equal(await w.get('_communityPersonAccounts/' + husband.personId), undefined);
  // A rejected claim can be sent again, but is never completed without the Secretary.
  const exact = { email: w.mail('again'), mobile: w.phone() },
    again = await w.member('again', exact),
    person = await ready('again', exact),
    id = person.uid + '-membership-claim';
  assert.ok((await Store.session(w.db, person)).reclaim);
  await Link.claim(w.db, person, {});
  await w.decide(secretary, id, again.personId, 'reject', {
    identityChecked: false,
    notes: 'Synthetic: the person could not be confirmed.'
  });
  await refused(person);
  assert.equal((await Link.claim(w.db, person, {})).status, 'pending');
  // With the feature off, a known contact goes to the Secretary exactly as before.
  process.env.MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED = 'false';
  const off = { email: w.mail('off'), mobile: w.phone() };
  await w.member('off', off);
  await held('off', off);
  process.env.MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED = 'true';
});
