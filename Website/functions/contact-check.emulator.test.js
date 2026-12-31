// The mobile and email check before an EOI or a volunteer sign-up (#490), with made-up people.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  R = require('./reciters-model'),
  C = require('./contact-check'),
  A = require('./reciters-api'),
  N = require('./reciters-notifications'),
  Queue = require('./community-review-queue');
const options = { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  DAY = 86400000,
  coordinator = { uid: 'coordinator', email: 'coordinator@example.org' };
async function prove(db, contact, { minutes = 10, status = 'verified' } = {}) {
  const sessionId = randomUUID().replace(/-/g, ''),
    challengeId = 'c'.repeat(8) + randomUUID().replace(/-/g, '');
  await db.doc('_bookingVerificationChallenges/' + challengeId).set({
    purpose: 'public-booking',
    scope: 'contact',
    method: contact.includes('@') ? 'email' : 'mobile',
    contact,
    status,
    expiresAt: Timestamp.fromMillis(Date.now() + minutes * 60000),
    sessionIdHash: R.hash(sessionId)
  });
  await db.doc('_bookingVerificationSessions/' + R.hash(sessionId)).set({ challengeId });
  return { challengeId, sessionId };
}
async function setup(work) {
  const app = initializeApp(
      { projectId: 'demo-mwa-contact-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app);
  try {
    const startAt = new Date(Date.now() + 10 * DAY).toISOString();
    await db.doc('events/e1').set({
      title: 'Programme',
      departmentName: 'MWA Programs',
      status: 'confirmed',
      startAt,
      endAt: startAt,
      venueName: 'Test hall'
    });
    const add = async (id, firstName, lastName, mobile, email, extra = {}) => {
      await db.doc('communityPeople/' + id).set({
        personId: id,
        profile: { firstName, lastName, mobile, email },
        revision: 1,
        ...extra
      });
      for (const [field, value] of [
        ['mobile', mobile],
        ['email', email]
      ])
        if (value) {
          const ref = db.doc('_communityContactIndex/' + M.hash([field, value])),
            old = (await ref.get()).data()?.personIds || [];
          await ref.set({ personIds: [...old, id] });
        }
    };
    await add('ali', 'Ali', 'Test', '+61400000001', 'ali@example.org');
    await add('hana', 'Hana', 'Test', '+61400000002', '');
    await add('zain', 'Zain', 'Family', '+61400000003', '');
    await add('sara', 'Sara', 'Family', '+61400000003', '');
    await add('email-only', 'Omar', 'Email', '', 'omar@example.org');
    const invite = await A.saveInvitation(db, { title: 'Test', eventIds: ['e1'] }, coordinator);
    await work(db, {
      add,
      person: async (id) => (await db.doc('communityPeople/' + id).get()).data(),
      send: (extra) =>
        A.submit(db, {
          inviteId: invite.id,
          choices: [{ eventId: 'e1', recitations: ['Naat'] }],
          ...extra
        }),
      eois: async () => (await db.collection('reciterEOIs').get()).docs.map((doc) => doc.data()),
      queue: async () =>
        (await db.collection('_communityReviewQueue').get()).docs.map((doc) => ({
          id: doc.id,
          ...doc.data()
        }))
    });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
const phone = (n) => '+6140000000' + n;

test('nothing is said about a number until it is verified, and once is enough', options, () =>
  setup(async (db, t) => {
    // Known, shared and unknown numbers all look the same.
    for (const n of [1, 3, 9])
      assert.deepEqual(await C.lookup(db, { mobile: phone(n) }), {
        mobile: phone(n),
        verified: false
      });
    await assert.rejects(t.send({ mobile: phone(1), noEmail: true }), { status: 401 });
    await assert.rejects(t.send({ mobile: phone(3), noEmail: true }), /Verify your mobile/);
    for (const bad of [
      await prove(db, phone(2)),
      await prove(db, phone(1), { minutes: -1 }),
      await prove(db, phone(1), { status: 'awaiting-phone' }),
      { ...(await prove(db, phone(1))), sessionId: 'x'.repeat(32) }
    ])
      await assert.rejects(C.details(db, { mobile: phone(1), verification: bad }, 'reciter'), {
        status: 401
      });
    assert.equal((await t.person('ali')).formVerified, undefined);
    const verification = await prove(db, phone(1));
    assert.deepEqual(await C.details(db, { mobile: phone(1), verification }, 'reciter'), {
      mobile: phone(1),
      verified: true,
      isNew: false,
      email: false,
      hint: 'a•••@example.org'
    });
    assert.deepEqual(await C.lookup(db, { mobile: phone(1) }), {
      mobile: phone(1),
      verified: true,
      email: false
    });
    // The office can still correct it, and a corrected number must be verified again.
    assert.equal((await t.person('ali')).contactVerification, undefined);
    await db.doc('communityPeople/ali').update({ 'profile.mobile': phone(8) });
    await db.doc('_communityContactIndex/' + M.hash(['mobile', phone(8)])).set({
      personIds: ['ali']
    });
    assert.equal((await C.lookup(db, { mobile: phone(8) })).verified, false);
  })
);
test('email: verified, or "I don’t have an email" chosen again every time', options, () =>
  setup(async (db, t) => {
    const mobile = phone(1),
      verification = await prove(db, mobile);
    await assert.rejects(t.send({ mobile, verification }), /Add your email/);
    await assert.rejects(t.send({ mobile, verification, noEmail: 'yes' }), { status: 400 });
    await t.send({ mobile, verification, noEmail: true });
    let [eoi] = await t.eois();
    assert.deepEqual([eoi.noEmail, eoi.email, eoi.personId], [true, '', 'ali']);
    // They said no email, so the unproved one on their record is not used.
    const sent = [];
    await N.run(db, { send: async (_, mail) => sent.push(mail) });
    assert.equal(sent.filter((mail) => mail.to === 'ali@example.org').length, 0);
    // Next visit: no mobile code, but the choice was not remembered.
    await assert.rejects(t.send({ mobile }), /Add your email/);
    // An email needs the mobile code of the same visit, as well as its own.
    const emailVerification = await prove(db, 'ali@example.org');
    await assert.rejects(C.email(db, { mobile, emailVerification }, 'reciter'), { status: 401 });
    await assert.rejects(
      C.email(db, { mobile, verification, emailVerification: verification }, 'reciter'),
      /Verify your email/
    );
    assert.deepEqual(await C.email(db, { mobile, verification, emailVerification }, 'reciter'), {
      saved: true
    });
    await t.send({ mobile });
    [eoi] = await t.eois();
    assert.deepEqual([eoi.noEmail, eoi.email], [false, '']);
    assert.equal((await t.eois()).length, 1);
    assert.equal((await C.lookup(db, { mobile })).email, true);
  })
);
test('a missing email is filled in only for the person’s own name', options, () =>
  setup(async (db, t) => {
    const mobile = phone(2),
      save = async (address, name) =>
        C.email(
          db,
          {
            mobile,
            name,
            verification: await prove(db, mobile),
            emailVerification: await prove(db, address)
          },
          'volunteer'
        );
    assert.deepEqual(await save('hana@example.org'), { needName: true });
    await assert.rejects(save('hana@example.org', 'Somebody Else'), /doesn’t match/);
    assert.equal((await t.person('hana')).profile.email, '');
    await assert.rejects(save('ali@example.org', 'Hana Test'), /another MWA record/);
    assert.deepEqual(await save('hana@example.org', ' hana  TEST '), { saved: true });
    const person = await t.person('hana');
    assert.equal(person.profile.email, 'hana@example.org');
    assert.equal(person.revision, 2);
    assert.deepEqual(
      (await db.doc('_communityContactIndex/' + M.hash(['email', 'hana@example.org'])).get()).data()
        .personIds,
      ['hana']
    );
    // Nobody else can use it now.
    await t.add('new', 'New', 'Person', phone(7), '');
    await assert.rejects(
      C.email(
        db,
        {
          mobile: phone(7),
          name: 'New Person',
          verification: await prove(db, phone(7)),
          emailVerification: await prove(db, 'hana@example.org')
        },
        'reciter'
      ),
      /another MWA record/
    );
  })
);
test('a different email is used for messages and left for the office to change', options, () =>
  setup(async (db, t) => {
    const mobile = phone(1),
      verification = await prove(db, mobile),
      emailVerification = await prove(db, 'ali.new@example.org');
    assert.deepEqual(await C.email(db, { mobile, verification, emailVerification }, 'reciter'), {
      needName: true
    });
    await C.email(db, { mobile, verification, emailVerification, name: 'Ali Test' }, 'reciter');
    assert.equal((await t.person('ali')).profile.email, 'ali@example.org');
    const [item] = await t.queue();
    assert.deepEqual(
      [item.reason, item.personId, item.suggestion],
      ['new-contact', 'ali', { email: 'ali.new@example.org' }]
    );
    await t.send({ mobile });
    assert.equal((await t.eois())[0].email, 'ali.new@example.org');
    const sent = [];
    await N.run(db, { send: async (_, mail) => sent.push(mail.to) });
    assert.ok(sent.includes('ali.new@example.org') && !sent.includes('ali@example.org'));
    // Once the office changes the record to something else, it must be verified again.
    await db.doc('communityPeople/ali').update({ 'profile.email': 'office@example.org' });
    assert.equal((await C.lookup(db, { mobile })).email, false);
  })
);
test('a shared number stops the form and goes to the office once', options, () =>
  setup(async (db, t) => {
    const mobile = phone(3),
      input = async () => ({ mobile, verification: await prove(db, mobile) });
    await assert.rejects(C.details(db, await input(), 'reciter'), /more than one MWA record/);
    await assert.rejects(C.details(db, await input(), 'reciter'), { status: 409 });
    await assert.rejects(t.send({ ...(await input()), noEmail: true, name: 'Zain Family' }), {
      status: 409
    });
    assert.equal((await t.eois()).length, 0);
    let items = await t.queue();
    assert.equal(items.length, 1);
    assert.deepEqual(
      [items[0].reason, items[0].candidates, items[0].contact.mobile, items[0].status],
      ['shared-contact', ['sara', 'zain'], mobile, 'open']
    );
    // The office closes it with the existing review list.
    const officer = {
      uid: 'officer',
      token: { email: 'officer@example.org', email_verified: true }
    };
    await db.doc('users/officer').set({ role: 'admin', email: officer.token.email });
    await db.doc('adminAllowlist/' + officer.token.email).set({
      uid: 'officer',
      membershipOffice: 'secretary',
      modules: ['membership-community', 'membership-admin', 'speakers-reciters']
    });
    await Queue.act(db, officer, {
      id: items[0].id,
      action: 'dismiss',
      reason: 'other',
      revision: items[0].revision
    });
    // Still shared, so it comes back; sorted out, so the form goes on.
    await assert.rejects(C.details(db, await input(), 'reciter'), { status: 409 });
    items = await t.queue();
    assert.deepEqual([items.length, items[0].status], [1, 'open']);
    await db.doc('_communityContactIndex/' + M.hash(['mobile', mobile])).set({
      personIds: ['sara']
    });
    assert.equal((await C.details(db, await input(), 'reciter')).isNew, false);
    await t.send({ mobile, noEmail: true });
    assert.equal((await t.eois())[0].personId, 'sara');
  })
);
test('someone new is saved with both contacts verified', options, () =>
  setup(async (db, t) => {
    const mobile = phone(9),
      verification = await prove(db, mobile),
      emailVerification = await prove(db, 'nadia@example.org');
    assert.deepEqual(await C.details(db, { mobile, verification }, 'reciter'), {
      mobile,
      verified: true,
      isNew: true,
      email: false,
      hint: ''
    });
    const expires = (
      await db.doc('_bookingVerificationChallenges/' + verification.challengeId).get()
    )
      .data()
      .expiresAt.toMillis();
    assert.ok(expires > Date.now() + 25 * 60000, 'there is time to fill in the form');
    assert.deepEqual(await C.email(db, { mobile, verification, emailVerification }, 'reciter'), {
      saved: false
    });
    const input = { mobile, verification, emailVerification };
    await assert.rejects(t.send(input), /first name/);
    await t.send({ ...input, firstName: 'Nadia', lastName: 'New' });
    const [eoi] = await t.eois(),
      person = await t.person(eoi.personId);
    assert.deepEqual([person.profile.mobile, person.profile.email], [mobile, 'nadia@example.org']);
    assert.deepEqual(await C.lookup(db, { mobile }), { mobile, verified: true, email: true });
    await t.send({ mobile });
    assert.equal((await t.eois()).length, 1);
  })
);
test('someone we know only by email gets their mobile added, not a second record', options, () =>
  setup(async (db, t) => {
    const before = (await db.collection('communityPeople').get()).size,
      form = async (names) => ({
        mobile: phone(9),
        verification: await prove(db, phone(9)),
        emailVerification: await prove(db, 'omar@example.org'),
        ...names
      });
    await assert.rejects(t.send(await form({ firstName: 'Someone', lastName: 'Else' })), {
      status: 409
    });
    assert.equal((await t.eois()).length, 0);
    await t.send(await form({ firstName: 'Omar', lastName: 'Email' }));
    assert.equal((await t.person('email-only')).profile.mobile, phone(9));
    assert.equal((await t.eois())[0].personId, 'email-only');
    assert.equal((await db.collection('communityPeople').get()).size, before);
  })
);
test('a My MWA account keeps its own contacts', options, () =>
  setup(async (db, t) => {
    await db.doc('_communityPersonAccounts/hana').set({ uid: 'uid-hana' });
    await db.doc('communityPeople/hana').update({ contactVerification: { mobile: true } });
    const account = { personId: 'hana', name: 'Hana Test', mobile: phone(2) };
    assert.deepEqual(await C.member(db, account), {
      name: 'Hana Test',
      mobile: phone(2),
      verified: true,
      email: false
    });
    await assert.rejects(
      C.email(
        db,
        {
          mobile: phone(2),
          name: 'Hana Test',
          verification: await prove(db, phone(2)),
          emailVerification: await prove(db, 'hana@example.org')
        },
        'reciter'
      ),
      /My MWA account/
    );
    await assert.rejects(C.ready(db, {}, account, 'reciter'), /Add your email/);
    assert.equal((await C.ready(db, { noEmail: true }, account, 'reciter')).person.id, 'hana');
    await assert.rejects(C.ready(db, {}, { ...account, mobile: '' }, 'reciter'), /My MWA/);
    assert.equal(
      (await C.member(db, { personId: 'ali', name: 'Ali', mobile: phone(1) })).verified,
      false
    );
  })
);
