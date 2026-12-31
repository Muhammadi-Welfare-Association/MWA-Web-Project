const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Identity = require('./community-identity'),
  V = require('./volunteers-model'),
  A = require('./volunteers-api'),
  Run = require('./volunteers-run'),
  Own = require('./volunteers-own'),
  N = require('./volunteers-notifications');
const DAY = 86400000,
  options = { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  boss = { uid: 'coordinator', email: 'coordinator@example.org', all: true },
  lead = (personId) => ({ uid: 'uid-' + personId, email: '', personIds: [personId], all: false }),
  leila = lead('leila'),
  omar = lead('omar');
const TYPED = { id: 'typed', name: 'Typed Name', phone: '0400', duty: 'Tea' };
const event = (id, days, extra = {}) => ({
  title: 'Programme ' + id,
  departmentName: 'MWA Programs',
  status: 'confirmed',
  startAt: new Date(Date.now() + days * DAY).toISOString(),
  endAt: new Date(Date.now() + days * DAY + 7200000).toISOString(),
  venueName: 'Test hall',
  ...extra
});
const act = (path, input, viewer = boss, get = false) => Run.route(path, get, viewer);
const go = (db, path, input, viewer = boss) => act(path, input, viewer)(db, input, viewer);
const see = (db, path, input = {}, viewer = boss) =>
  act(path, input, viewer, true)(db, input, viewer);
async function setup(work) {
  const app = initializeApp(
      { projectId: 'demo-mwa-volunteers-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app);
  try {
    await db.doc('events/e1').set(event('e1', 10, { volunteers: [TYPED] }));
    await db.doc('events/e2').set(event('e2', 12));
    await db.doc('events/hire').set(event('hire', 12, { departmentName: 'Venue hire' }));
    await db.doc('events/past').set(event('past', -2));
    const person = async (id, firstName, lastName, mobile, email = '') => {
      const profile = { firstName, lastName, mobile, email };
      // Already verified through a form, so these tests start at the choices themselves.
      await db.doc('communityPeople/' + id).set({
        personId: id,
        profile,
        revision: 1,
        formVerified: { mobile: { value: mobile }, ...(email ? { email: { value: email } } : {}) }
      });
      const ref = db.doc('_communityContactIndex/' + Identity.hash(['mobile', mobile])),
        old = (await ref.get()).data()?.personIds || [];
      await ref.set({ personIds: [...old, id] });
    };
    await person('ali', 'Ali', 'Test', '+61400000001', 'ali@example.org');
    await person('zain', 'Zain', 'Shared', '+61400000002', 'zain@example.org');
    await person('sara', 'Sara', 'Shared', '+61400000002');
    await person('member', 'Mona', 'Member', '+61400000004', 'mona@example.org');
    await db.doc('memberships/m1').set({ personId: 'member', status: 'active' });
    for (const [id, name, mobile] of [
      ['leila', 'Leila', '+61400000005'],
      ['omar', 'Omar', '+61400000006']
    ]) {
      await person(id, name, 'Lead', mobile, id + '@example.org');
      await db.doc('_communityPersonAccounts/' + id).set({ uid: 'uid-' + id });
      await db.doc('_communityAccountLinks/uid-' + id).set({
        personId: id,
        status: 'active',
        verifiedContacts: { mobile }
      });
      await go(db, '/lead', { personId: id, active: true });
    }
    const call = await go(
        db,
        '/save',
        {
          kind: 'event',
          group: 'ladies',
          title: 'Kitchen team',
          eventIds: ['e1', 'e2'],
          jobs: [
            { at: 'e1', name: 'Kitchen', needed: 2 },
            { at: 'e1', name: 'Handing out water', needed: 1, minors: true },
            { at: 'e2', name: 'Parking', needed: 1 }
          ]
        },
        leila
      ),
      job = (name) => call.jobs.find((row) => row.name === name).id;
    await work(db, call, {
      kitchen: job('Kitchen'),
      water: job('Handing out water'),
      parking: job('Parking')
    });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
const all = async (db) =>
  (await db.collection('volunteerSignups').get()).docs.map((doc) => ({
    id: doc.id,
    ...doc.data()
  }));
const listOf = async (db, id) => (await db.doc('events/' + id).get()).data().volunteers || [];
const mailer = (fail) => {
  const sent = [];
  return {
    sent,
    to: (address) => sent.filter((mail) => mail.to === address),
    send: async (db, mail) => {
      if (fail) throw Object.assign(Error('unsure'), { deliveryUncertain: true });
      sent.push(mail);
    }
  };
};
const token = (mail) => /#v=([A-Za-z0-9_-]{22})/.exec(mail.body)[1];
const verify = async (db, contact) => {
  const sessionId = randomUUID().replace(/-/g, ''),
    challengeId = 'c'.repeat(8) + randomUUID().replace(/-/g, '');
  await db.doc('_bookingVerificationChallenges/' + challengeId).set({
    purpose: 'public-booking',
    scope: 'contact',
    method: contact.includes('@') ? 'email' : 'mobile',
    contact,
    status: 'verified',
    expiresAt: Timestamp.fromMillis(Date.now() + 600000),
    sessionIdHash: V.hash(sessionId)
  });
  await db.doc('_bookingVerificationSessions/' + V.hash(sessionId)).set({ challengeId });
  return { challengeId, sessionId };
};
const PARENT = { name: 'Parent Test', mobile: '0400000099', email: 'parent@example.org' };

test(
  'a known number signs up at once, a repeat adds nothing, and no name is shown before',
  options,
  () =>
    setup(async (db, call, job) => {
      assert.deepEqual(await A.lookup(db, { mobile: '0400000001' }), {
        mobile: '+61400000001',
        verified: true,
        email: true,
        adult: false
      });
      const input = { callId: call.id, mobile: '0400000001', jobs: [job.kitchen] };
      await assert.rejects(A.submit(db, input), { status: 400 }, 'the age is asked once');
      const first = await A.submit(db, { ...input, age: 'adult' });
      assert.deepEqual(first, { jobs: [job.kitchen], others: [] });
      // 18 or over is remembered, so it is not asked again.
      assert.equal((await A.lookup(db, { mobile: '0400000001' })).adult, true);
      assert.deepEqual(await A.submit(db, input), first, 'a repeat looks exactly the same');
      await A.submit(db, { ...input, jobs: [job.parking] });
      const [row, ...rest] = await all(db);
      assert.equal(rest.length, 0);
      assert.deepEqual(row.jobs, [job.kitchen, job.parking], 'an earlier job is never removed');
      // The public page has numbers only.
      const page = await A.view(db, call.id);
      assert.equal(page.group, 'ladies');
      assert.equal(page.jobs.find((item) => item.id === job.kitchen).signed, 1);
      assert.doesNotMatch(JSON.stringify(page), /Ali|\+614|leila|Leila/);
      const next = await A.submit(db, { ...input, mobile: '0400000004' });
      assert.deepEqual(next.others, [{ name: 'Ali T.', jobs: [job.kitchen, job.parking] }]);
    })
);
test('a new number needs codes and a name; a shared one cannot be used', options, () =>
  setup(async (db, call, job) => {
    const input = {
      callId: call.id,
      mobile: '0400000010',
      age: 'adult',
      jobs: [job.kitchen],
      firstName: 'New',
      lastName: 'Person',
      emailVerification: await verify(db, 'new@example.org')
    };
    await assert.rejects(A.submit(db, input), { status: 401 });
    await assert.rejects(
      A.submit(db, { ...input, verification: await verify(db, '+61400000011') }),
      { status: 401 }
    );
    assert.equal((await all(db)).length, 0);
    assert.deepEqual(await A.lookup(db, { mobile: '0400000010' }), {
      mobile: '+61400000010',
      verified: false
    });
    await A.submit(db, { ...input, verification: await verify(db, '+61400000010') });
    const [row] = await all(db),
      person = (await db.doc('communityPeople/' + row.personId).get()).data();
    assert.equal(row.name, 'New Person');
    assert.equal(person.profile.email, 'new@example.org');
    const mail = mailer();
    await N.run(db, mail);
    assert.equal(mail.to('new@example.org').length, 1);

    const shared = { callId: call.id, mobile: '0400000002', age: 'adult', jobs: [job.kitchen] };
    await assert.rejects(A.submit(db, shared), { status: 401 });
    const verification = await verify(db, '+61400000002');
    await assert.rejects(
      A.submit(db, { ...shared, verification, noEmail: true, name: 'Zain Shared' }),
      /more than one MWA record/
    );
    assert.equal((await all(db)).length, 1);
  })
);
test('many people signing up at the same moment all get on the list and the event', options, () =>
  setup(async (db, call, job) => {
    await db.doc('events/e1').update({ volunteers: [TYPED] });
    const phones = Array.from({ length: 60 }, (_, i) => '+614100000' + String(i).padStart(2, '0'));
    await Promise.all(
      phones.map(async (phone, i) => {
        await db.doc('volunteerProfiles/' + V.hash('mobile:' + phone)).set({
          name: 'Person Number',
          mobile: phone,
          verified: true,
          createdAt: '2027-01-01'
        });
        // Under-18s skip the community recorder, so this measures sign-ups alone.
        return A.submit(db, {
          callId: call.id,
          mobile: phone,
          noEmail: true,
          age: 'under18',
          guardian: { ...PARENT, mobile: '+614200000' + String(i).padStart(2, '0') },
          jobs: [job.water]
        });
      })
    );
    assert.equal((await all(db)).length, 60);
    await N.run(db, mailer());
    const names = await listOf(db, 'e1');
    assert.equal(names.length, 61, 'more than 50 people fit');
    assert.deepEqual(names[0], TYPED, 'a name typed by hand is kept');
    assert.equal((await A.view(db, call.id)).jobs.find((j) => j.id === job.water).signed, 60);
    assert.ok((await all(db)).every((row) => row.listed));
  })
);
test(
  'under-18s: parent details, open jobs only, no name shown, and both are emailed',
  options,
  () =>
    setup(async (db, call, job) => {
      const input = {
        callId: call.id,
        mobile: '0400000001',
        age: 'under18',
        guardian: PARENT,
        jobs: [job.water]
      };
      await assert.rejects(A.submit(db, { ...input, guardian: undefined }), { status: 400 });
      await assert.rejects(
        A.submit(db, { ...input, guardian: { ...PARENT, mobile: '0400 000 001' } }),
        /must be different/
      );
      await assert.rejects(
        A.submit(db, { ...input, jobs: [job.water, job.kitchen] }),
        /18 or over/
      );
      // A member is 18 or over, and so is anyone who said so before.
      await assert.rejects(A.submit(db, { ...input, mobile: '0400000004' }), {
        message: A.ADULT_NUMBER
      });
      assert.equal((await all(db)).length, 0);
      await A.submit(db, input);
      assert.equal((await A.lookup(db, { mobile: '0400000001' })).adult, false, 'asked every call');
      await assert.rejects(
        A.submit(db, { ...input, age: 'adult', jobs: [job.kitchen] }),
        /contact the Volunteer Lead/
      );
      const seen = await A.submit(db, {
        ...input,
        mobile: '0400000004',
        jobs: [job.kitchen],
        age: undefined
      });
      assert.deepEqual(seen.others, [{ name: 'Young volunteer', jobs: [job.water] }]);
      assert.deepEqual(
        (await listOf(db, 'e1')).map((item) => [item.name, item.phone, item.duty]),
        [
          ['Typed Name', '0400', 'Tea'],
          ['Young volunteer', '', 'Ladies: Handing out water'],
          ['Mona Member', '', 'Ladies: Kitchen']
        ]
      );
      const mail = mailer();
      await N.run(db, mail);
      const [parent] = mail.to('parent@example.org'),
        [young] = mail.to('ali@example.org');
      assert.match(parent.body, /Ali has signed up/);
      assert.notEqual(token(parent), token(young));
      await N.run(db, mail);
      assert.equal(mail.sent.length, 3, 'nothing is sent twice');
      // The Lead sees the full name, the mark and the parent.
      const shown = (await see(db, '/call', { id: call.id }, leila)).people.find((p) => p.minor);
      assert.equal(shown.name, 'Ali Test');
      assert.equal(shown.guardian.mobile, '+61400000099');
      // The parent's link shows only that child's jobs, and can only drop out.
      const view = await A.linkView(db, { token: token(parent) });
      assert.deepEqual([view.jobs.length, view.others.length], [1, 0]);
      await assert.rejects(A.linkChange(db, { token: token(parent), jobs: [job.water] }), {
        status: 403
      });
      const gone = await A.linkChange(db, { token: token(parent), jobs: [] });
      assert.deepEqual(gone.own, []);
      const told = mailer();
      await N.run(db, told);
      assert.match(told.to('leila@example.org')[0].body, /can’t make it \(their parent/);
    })
);
test('a private link changes nothing until used, then tells the Lead at once', options, () =>
  setup(async (db, call, job) => {
    await A.submit(db, {
      callId: call.id,
      mobile: '0400000001',
      age: 'adult',
      jobs: [job.kitchen, job.parking]
    });
    const mail = mailer();
    await N.run(db, mail);
    const key = token(mail.sent[0]),
      before = await all(db);
    assert.equal(
      (await db.collection('_volunteerLinks').get()).docs.some((d) =>
        JSON.stringify([d.id, d.data()]).includes(key)
      ),
      false,
      'only a hash of the link is stored'
    );
    const view = await A.linkView(db, { token: key });
    assert.deepEqual(view.own, [job.kitchen, job.parking]);
    assert.deepEqual(await all(db), before);
    await assert.rejects(A.linkView(db, { token: 'x'.repeat(22) }), { status: 404 });
    await A.linkChange(db, { token: key, jobs: [job.kitchen] });
    assert.equal((await listOf(db, 'e2')).length, 0);
    const told = mailer();
    await N.run(db, told);
    assert.match(told.sent[0].subject, /gave up a job/);
    assert.match(told.sent[0].body, /Parking/);
    assert.doesNotMatch(told.sent[0].body, /\+614/);
    await A.linkChange(db, { token: key, jobs: [] });
    assert.deepEqual(await listOf(db, 'e1'), [TYPED]);
    assert.equal((await all(db))[0].status, 'out');
    // Changing their mind while the call is open is fine.
    assert.deepEqual((await A.linkChange(db, { token: key, jobs: [job.water] })).own, [job.water]);
    await db.doc('events/e1').update({ startAt: new Date(Date.now() - 1000).toISOString() });
    await assert.rejects(A.linkChange(db, { token: key, jobs: [] }), /already started/);
  })
);
test('Leads reach only their own calls, and lose them the moment they are removed', options, () =>
  setup(async (db, call, job) => {
    await A.submit(db, {
      callId: call.id,
      mobile: '0400000001',
      age: 'adult',
      jobs: [job.kitchen]
    });
    const [row] = await all(db),
      id = call.id,
      person = { id, signupId: row.id, revision: row.revision, tell: false };
    assert.equal((await see(db, '/calls', {}, omar)).items.length, 0);
    await assert.rejects(see(db, '/call', { id }, omar), { status: 403 });
    for (const [path, input] of [
      ['/save', { id, revision: 1, ...call }],
      ['/status', { id, revision: call.revision, status: 'closed' }],
      [
        '/add',
        { id, name: 'A B', mobile: '0400000001', age: 'adult', jobs: [job.kitchen], tell: false }
      ],
      ['/person', { ...person, jobs: [job.water], age: 'adult' }],
      ['/remove', person]
    ])
      await assert.rejects(go(db, path, input, omar), { status: 403 }, path);
    for (const path of ['/lead', '/find-person'])
      assert.throws(() => act(path, {}, leila), { status: 404 }, 'Leads cannot appoint Leads');
    assert.throws(() => act('/leads', {}, leila, true), { status: 404 });
    // A signup from another call cannot be reached through your own.
    const own = await go(
      db,
      '/save',
      { ...call, id: undefined, group: 'gents', leads: ['omar'] },
      omar
    );
    await assert.rejects(go(db, '/remove', { ...person, id: own.id }, omar), { status: 404 });

    await go(db, '/lead', { personId: 'leila', active: false });
    await assert.rejects(see(db, '/call', { id }, leila), { status: 403 });
    await assert.rejects(go(db, '/remove', person, leila), { status: 403 });
    const passed = await see(db, '/call', { id });
    assert.deepEqual(passed.leads, [], 'the call passes to the Coordinators');
    await go(db, '/lead', { personId: 'leila', active: true });
    assert.equal((await see(db, '/calls', {}, leila)).items.length, 0, 'old calls do not return');
    await assert.rejects(go(db, '/lead', { personId: 'ali', active: true }), /My MWA account/);
    assert.equal((await go(db, '/find-person', { mobile: '0400000001' })).people[0].account, false);
  })
);
test('a Lead adds, moves, corrects and removes people, choosing who is told', options, () =>
  setup(async (db, call, job) => {
    const id = call.id;
    let now = await go(
      db,
      '/add',
      {
        id,
        name: 'Hana Phoned',
        mobile: '0400000020',
        age: 'adult',
        jobs: [job.kitchen],
        tell: true
      },
      leila
    );
    const find = () => now.people.find((p) => p.name === 'Hana Phoned');
    await assert.rejects(
      go(
        db,
        '/add',
        { id, name: 'Hana', mobile: '0400000020', age: 'adult', jobs: [job.water], tell: false },
        leila
      ),
      /already on this list/
    );
    await assert.rejects(
      go(
        db,
        '/add',
        {
          id,
          name: 'Kid',
          mobile: '0400000004',
          age: 'under18',
          guardian: PARENT,
          jobs: [job.water],
          tell: false
        },
        leila
      ),
      { message: A.ADULT_NUMBER }
    );
    // Typing another name for a known number links nobody and gives nothing away.
    const wrong = await go(
      db,
      '/add',
      {
        id,
        name: 'Someone Else',
        mobile: '0400000001',
        age: 'adult',
        jobs: [job.water],
        tell: true
      },
      leila
    );
    assert.doesNotMatch(JSON.stringify(wrong), /Ali|ali@example/);
    const mail = mailer();
    await N.run(db, mail);
    assert.equal(mail.sent.length, 0);
    now = await see(db, '/call', { id }, leila);
    assert.equal(find().callThem, true, 'no email, so the Lead is asked to call');

    const change = (extra) => ({
      id,
      signupId: find().id,
      revision: find().revision,
      tell: false,
      ...extra
    });
    await assert.rejects(
      go(db, '/person', change({ age: 'under18', guardian: PARENT, jobs: [job.kitchen] }), leila),
      /18 or over/
    );
    now = await go(
      db,
      '/person',
      change({ age: 'under18', guardian: PARENT, jobs: [job.water], tell: true }),
      leila
    );
    assert.equal(find().minor, true);
    assert.equal((await A.lookup(db, { mobile: '0400000020' })).adult, undefined);
    await N.run(db, mail);
    assert.equal(mail.to('parent@example.org').length, 1);
    await assert.rejects(
      go(db, '/remove', change({ revision: 1 }), leila),
      /changed/,
      'an old screen cannot overwrite'
    );
    now = await see(db, '/call', { id }, leila);
    now = await go(db, '/remove', change({}), leila);
    assert.equal(find().status, 'removed');
    assert.equal(
      (await listOf(db, 'e1')).some((item) => /Hana|Young/.test(item.name)),
      false
    );

    // Someone with an email on record is told only when the Lead says so.
    await A.submit(db, { callId: id, mobile: '0400000004', jobs: [job.kitchen] });
    await N.run(db, mail);
    const mona = (await see(db, '/call', { id }, leila)).people.find(
      (p) => p.name === 'Mona Member'
    );
    await go(db, '/remove', { id, signupId: mona.id, revision: mona.revision, tell: true }, leila);
    await N.run(db, mail);
    assert.match(mail.to('mona@example.org').at(-1).subject, /taken you off|taken off/);
    const key = token(mail.to('mona@example.org')[0]);
    assert.equal((await A.linkView(db, { token: key })).removed, true);
    await assert.rejects(A.linkChange(db, { token: key, jobs: [job.kitchen] }), { status: 409 });
  })
);
test('editing, closing, reopening and cancelling a call', options, () =>
  setup(async (db, call, job) => {
    const id = call.id,
      base = { ...call, id, leads: ['leila'] },
      join = { callId: id, mobile: '0400000004', jobs: [job.kitchen] };
    for (const eventIds of [['hire'], ['past'], ['missing']])
      await assert.rejects(
        go(db, '/save', {
          ...base,
          id: undefined,
          eventIds,
          jobs: [{ at: eventIds[0], name: 'X', needed: 1 }]
        }),
        { status: 409 }
      );
    await A.submit(db, join);
    const only = (names) => call.jobs.filter((row) => names.includes(row.name));
    await assert.rejects(go(db, '/save', { ...base, jobs: only(['Parking']) }), /Move or remove/);
    await assert.rejects(go(db, '/save', { ...base, group: 'gents' }), /label cannot change/);
    let now = await go(db, '/save', {
      ...base,
      jobs: call.jobs.map((row) => (row.id === job.kitchen ? { ...row, name: 'Cooking' } : row))
    });
    assert.equal((await listOf(db, 'e1'))[1].duty, 'Ladies: Cooking');
    await assert.rejects(go(db, '/save', base), /changed/, 'an old screen cannot overwrite');
    now = await go(db, '/status', { id, revision: now.revision, status: 'closed' });
    await assert.rejects(A.submit(db, { ...join, mobile: '0400000001', age: 'adult' }), /closed/);
    now = await go(db, '/status', { id, revision: now.revision, status: 'open' });
    // A cancelled event stops taking sign-ups; the other event on the call carries on.
    await db.doc('events/e1').update({ status: 'cancelled' });
    await assert.rejects(A.submit(db, { ...join, mobile: '0400000001', age: 'adult' }), /closed/);
    await A.submit(db, { ...join, mobile: '0400000001', age: 'adult', jobs: [job.parking] });
    now = await see(db, '/call', { id });
    now = await go(db, '/status', { id, revision: now.revision, status: 'cancelled' });
    assert.deepEqual(await listOf(db, 'e2'), []);
    await assert.rejects(A.view(db, id), { status: 410 });
    await assert.rejects(
      go(db, '/status', { id, revision: now.revision, status: 'open' }),
      /cancelled/
    );
  })
);
test(
  'an activity call works without a calendar event, and My MWA shows your own jobs',
  options,
  () =>
    setup(async (db) => {
      const date = new Date(Date.now() + 5 * DAY).toLocaleDateString('en-CA', {
          timeZone: 'Australia/Sydney'
        }),
        call = await go(
          db,
          '/save',
          {
            kind: 'activity',
            group: 'gents',
            title: 'Clean the shed',
            date,
            from: '09:00',
            to: '11:00',
            place: 'Shed',
            bring: 'Gloves',
            jobs: [{ at: 'activity', name: 'Sweeping', needed: 2 }]
          },
          leila
        ),
        who = {
          uid: 'uid-omar',
          mobile: '+61400000006',
          accountAuthenticated: true,
          provider: 'phone',
          authTime: Date.now()
        },
        value = { accountUid: who.uid };
      await A.submit(
        db,
        { callId: call.id, age: 'adult', jobs: [call.jobs[0].id] },
        { mobile: '+61400000006', name: 'Omar Lead', fullName: 'omar lead', personId: 'omar' }
      );
      const mail = mailer();
      await N.run(db, mail);
      assert.match(mail.to('omar@example.org')[0].body, /Please bring: Gloves/);
      const real = require('./my-mwa-history').context;
      require('./my-mwa-history').context = async () => ({ personId: 'omar' });
      try {
        const own = await Own.list(db, who, value);
        assert.equal(own.lead, true);
        assert.equal(own.calls[0].title, 'Clean the shed');
        // Open calls leave out the one they are already on (#482).
        assert.deepEqual(
          own.open.map((item) => item.title),
          ['Kitchen team']
        );
        await db
          .doc('volunteerSignups/' + own.calls[0].signupId)
          .update({ unsure: [call.jobs[0].id] });
        const asked = (await Own.list(db, who, value)).calls[0],
          sure = await Own.change(db, who, {
            ...value,
            signupId: asked.signupId,
            confirm: true,
            ask: asked.ask.key
          });
        assert.deepEqual([asked.ask.jobs.length, sure.ask.jobs.length], [1, 0]);
        await assert.rejects(Own.list(db, who, { accountUid: 'other' }), { status: 409 });
        assert.equal((await Own.run(db, who, '/calls', true, value)).items.length, 0);
        const left = await Own.change(db, who, {
          ...value,
          signupId: own.calls[0].signupId,
          jobs: []
        });
        assert.deepEqual(left.own, []);
        const [ali] = (
          await go(db, '/add', {
            id: call.id,
            name: 'Ali Test',
            mobile: '0400000001',
            age: 'adult',
            jobs: [call.jobs[0].id],
            tell: false
          })
        ).people.filter((p) => p.name === 'Ali Test');
        await assert.rejects(Own.change(db, who, { ...value, signupId: ali.id, jobs: [] }), {
          status: 404
        });
      } finally {
        require('./my-mwa-history').context = real;
      }
    })
);
test(
  'an email that may not have arrived is never repeated: the Lead is asked to call',
  options,
  () =>
    setup(async (db, call, job) => {
      await A.submit(db, { callId: call.id, mobile: '0400000004', jobs: [job.kitchen] });
      await N.run(db, mailer(true));
      const mail = mailer();
      await N.run(db, mail);
      assert.equal(mail.sent.length, 0);
      assert.equal((await see(db, '/call', { id: call.id })).people[0].callThem, true);
    })
);
test(
  'requests: admin screens need Volunteer access, and only the MWA website can post',
  options,
  () =>
    setup(async (db, call) => {
      const origins = new Set(['https://example.org']),
        ask = async (method, path, { headers = {}, body, query = {} } = {}) => {
          const all = { Origin: 'https://example.org', ...headers },
            out = { code: 200 };
          await A.handle(
            {
              method,
              path: '/api/volunteers' + path,
              query,
              body,
              ip: '203.0.113.9',
              headers: {},
              get: (name) => all[name],
              is: () => true
            },
            {
              set() {},
              status(code) {
                out.code = code;
                return this;
              },
              json(value) {
                out.body = value;
              }
            },
            {
              db,
              origins,
              getAuth: () => ({
                verifyIdToken: async (id) => {
                  if (id === 'bad') throw Error('x');
                  return { uid: id, email: id + '@example.org', email_verified: true };
                }
              }),
              appCheck: { env: { MWA_APPCHECK_VOLUNTEERS_MODE: 'off' } }
            }
          );
          return out;
        };
      assert.equal((await ask('GET', '/call', { query: { id: call.id } })).code, 200);
      assert.equal((await ask('GET', '/admin/calls')).code, 401);
      assert.equal(
        (await ask('GET', '/admin/calls', { headers: { Authorization: 'Bearer bad' } })).code,
        401
      );
      assert.equal(
        (await ask('GET', '/admin/calls', { headers: { Authorization: 'Bearer someone' } })).code,
        403
      );
      assert.equal(
        (await ask('POST', '/lookup', { headers: { Origin: 'https://evil.example' }, body: {} }))
          .code,
        403
      );
      assert.equal((await ask('GET', '/submit')).code, 404);
      for (let i = 0; i < 30; i++) await ask('POST', '/lookup', { body: { mobile: '0400000001' } });
      assert.equal((await ask('POST', '/lookup', { body: { mobile: '0400000001' } })).code, 429);
    })
);
