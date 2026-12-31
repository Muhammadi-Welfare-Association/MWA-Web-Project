// Volunteers stage 2 (#482): changes, cancellations, merged events, reminders and open calls.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Identity = require('./community-identity'),
  V = require('./volunteers-model'),
  A = require('./volunteers-api'),
  Run = require('./volunteers-run'),
  Own = require('./volunteers-own'),
  T = require('./volunteers-timeline'),
  Sms = require('./sms-service'),
  Matrix = require('./message-matrix'),
  N = require('./volunteers-notifications');
const DAY = 86400000,
  MINUTE = 60000,
  options = { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  boss = { uid: 'boss', email: 'boss@example.org', all: true },
  iso = (time) => new Date(time).toISOString();
const go = (db, path, input) => Run.route(path, false, boss)(db, input, boss),
  see = (db, id) => Run.route('/call', true, boss)(db, { id }, boss);
const times = (days, from = '19:00', to = '21:00') => {
  const date = new Date(Date.now() + days * DAY).toLocaleDateString('en-CA', {
    timeZone: 'Australia/Sydney'
  });
  return { startAt: iso(V.at(date, from)), endAt: iso(V.at(date, to)) };
};
const event = (id, days, extra = {}) => ({
  title: 'Programme ' + id,
  departmentName: 'MWA Programs',
  status: 'confirmed',
  venueName: 'Test hall',
  ...times(days),
  ...extra
});
async function setup(work) {
  const app = initializeApp(
      { projectId: 'demo-mwa-volunteers-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app);
  try {
    await db.doc('events/e1').set(event('e1', 10));
    await db.doc('events/e2').set(event('e2', 12));
    for (const [id, mobile, email] of [
      ['ali', '+61400000001', 'ali@example.org'],
      ['mona', '+61400000004', 'mona@example.org'],
      ['noel', '+61400000007', ''],
      ['leila', '+61400000005', 'leila@example.org']
    ]) {
      const profile = { firstName: id[0].toUpperCase() + id.slice(1), lastName: 'Test', mobile };
      await db.doc('communityPeople/' + id).set({
        personId: id,
        profile: { ...profile, email },
        revision: 1,
        formVerified: { mobile: { value: mobile }, ...(email ? { email: { value: email } } : {}) }
      });
      await db
        .doc('_communityContactIndex/' + Identity.hash(['mobile', mobile]))
        .set({ personIds: [id] });
    }
    await db.doc('volunteerLeads/leila').set({ name: 'Leila Test', active: true });
    const call = await go(db, '/save', {
        kind: 'event',
        group: 'ladies',
        title: 'Kitchen team',
        eventIds: ['e1', 'e2'],
        leads: ['leila'],
        jobs: [
          { at: 'e1', name: 'Kitchen', needed: 2 },
          { at: 'e1', name: 'Setting up', needed: 1, from: '17:00', to: '18:30', minors: true },
          { at: 'e2', name: 'Parking', needed: 1 }
        ]
      }),
      job = Object.fromEntries(
        call.jobs.map((row) => [row.name.split(' ')[0].toLowerCase(), row.id])
      );
    await work({ db, call, job, ...tools(db, call) });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
/** Runs the worker at a chosen time, and collects the emails instead of sending them. */
function tools(db, call) {
  const mobiles = { ali: '0400000001', mona: '0400000004', noel: '0400000007' };
  // A stand-in for DataFlows: nothing leaves this computer.
  const phoneCompany = {
    sent: [],
    status: 'Queued',
    fetch: async (url, init) => {
      const json = (data) => ({ status: 200, json: async () => ({ status: 'success', data }) });
      if (init.method === 'GET')
        return json({
          data: phoneCompany.sent.map((row) => ({
            to: row.recipient,
            message: row.message,
            customer_status: phoneCompany.status
          }))
        });
      const row = JSON.parse(init.body);
      assert.equal(Sms.parts(row.message), 1, row.message);
      phoneCompany.sent.push(row);
      return json({ sms_count: 1 });
    }
  };
  const run = async (now = Date.now(), fail) => {
    const sent = [];
    await N.run(db, {
      now,
      smsOptions: { token: 'test-token', fetch: phoneCompany.fetch },
      send: async (_, mail) => {
        fail?.(mail, sent);
        assert.ok(!sent.some((old) => old.key === mail.key), 'the same message twice');
        assert.doesNotMatch(mail.body, /\+614|0400/, 'no mobile in an email');
        sent.push(mail);
      }
    });
    return Object.assign(sent, {
      to: (name) => sent.filter((mail) => mail.to === name + '@example.org')
    });
  };
  return {
    run,
    phoneCompany,
    /** Texts to one mobile since the last call. */
    texts: (who) => {
      const to = '61' + (mobiles[who] || who).slice(1),
        found = phoneCompany.sent.filter((row) => row.recipient === to && !row.read);
      found.forEach((row) => (row.read = true));
      return found.map((row) => row.message);
    },
    textsOn: () =>
      db.doc(Sms.SETTINGS).set({
        modules: { volunteers: true },
        senderId: 'MWA',
        monthlyLimit: 100,
        revision: 1
      }),
    join: (who, jobs, extra = {}) =>
      A.submit(db, {
        callId: call.id,
        mobile: mobiles[who],
        noEmail: who === 'noel',
        age: 'adult',
        jobs,
        ...extra
      }),
    person: async (name) =>
      (await db.collection('volunteerSignups').get()).docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .find((row) => row.name.toLowerCase().startsWith(name)),
    names: async (id) => (await db.doc('events/' + id).get()).data().volunteers || [],
    // First run starts the wait; the second is after it has settled.
    settle: async (now = Date.now()) => {
      assert.equal((await run(now)).length, 0, 'nothing is sent before a change settles');
      return run(now + 16 * MINUTE);
    }
  };
}
const token = (mail) => /#v=([A-Za-z0-9_-]{22})/.exec(mail.body)[1];

test('a moved event: everyone affected is asked, stays listed, and answers once', options, () =>
  setup(async ({ db, call, job, join, run, settle, person, names }) => {
    await join('ali', [job.kitchen, job.parking]);
    await join('mona', [job.parking]);
    await join('noel', [job.setting]);
    const first = token((await run()).to('ali')[0]);
    // A quick correction sends nothing.
    await db.doc('events/e1').update(times(11));
    assert.equal((await run()).length, 0);
    await db.doc('events/e1').update(times(10));
    assert.equal((await run(Date.now() + 5 * MINUTE)).length, 0);
    assert.equal((await run(Date.now() + 40 * MINUTE)).length, 0);

    await db.doc('events/e1').update(times(11, '18:00', '20:00'));
    const sent = await settle();
    assert.equal(sent.to('mona').length, 0, 'the other event has not changed');
    const [mail] = sent.to('ali');
    assert.match(mail.subject, /can you still come/);
    assert.match(mail.body, /6:00\s?pm[^]*Before, it was:[^]*7:00\s?pm/i);
    assert.match(mail.body, /other jobs have not changed:[^]*Parking/);
    const [note] = sent.to('leila');
    assert.match(note.subject, /has moved/);
    assert.match(note.body, /2 people signed up[^]*Setting up, 5:00/, 'fixed job hours are listed');
    assert.equal((await run(Date.now() + 60 * MINUTE)).length, 0, 'told once');

    let shown = await see(db, call.id);
    const row = (name) => shown.people.find((item) => item.name.startsWith(name));
    assert.deepEqual(row('Ali').unsure, [job.kitchen]);
    assert.deepEqual([row('Noel').callThem, row('Noel').about], [true, 'moved']);
    const kitchen = shown.jobs.find((item) => item.id === job.kitchen);
    assert.deepEqual([kitchen.signed, kitchen.unsure], [1, 1], 'still counted');
    assert.ok((await names('e1')).some((item) => item.name === 'Ali Test'));

    // Opening either link answers nothing, and an old page cannot answer a newer question.
    const view = await A.linkView(db, { token: first });
    assert.deepEqual(view.ask.jobs, [job.kitchen]);
    assert.deepEqual((await person('ali')).unsure, [job.kitchen]);
    await db.doc('events/e1').update(times(11, '18:30', '20:00'));
    await assert.rejects(A.linkConfirm(db, { token: first, ask: view.ask.key }), /changed again/);
    const fresh = await A.linkView(db, { token: token(mail) });
    const done = await A.linkConfirm(db, { token: first, ask: fresh.ask.key });
    assert.deepEqual([done.ask.jobs, done.own.length], [[], 2]);
    // The Lead rings someone without an email and marks them confirmed.
    shown = await see(db, call.id);
    shown = await go(db, '/confirm', {
      id: call.id,
      signupId: row('Noel').id,
      revision: row('Noel').revision
    });
    assert.deepEqual([row('Noel').unsure, row('Noel').callThem], [[], false]);
  })
);
test('someone who joins after the change has seen the new time and is not asked', options, () =>
  setup(async ({ db, job, join, run }) => {
    await join('ali', [job.kitchen]);
    await run();
    await db.doc('events/e1').update(times(11));
    await run();
    await join('mona', [job.kitchen]);
    const sent = await run(Date.now() + 20 * MINUTE);
    assert.match(sent.to('ali')[0].subject, /can you still come/);
    assert.deepEqual(
      sent.to('mona').map((mail) => mail.subject),
      ['MWA - You are signed up to volunteer']
    );
  })
);
test(
  'a new venue or finish time is news without a question; close to the start it goes at once',
  options,
  () =>
    setup(async ({ db, job, join, run, settle, person }) => {
      await join('ali', [job.kitchen]);
      await run();
      await db.doc('events/e1').update({ venueName: 'Other hall' });
      const [mail] = (await settle()).to('ali');
      assert.match(mail.subject, /details have changed/);
      assert.match(mail.body, /Other hall/);
      assert.doesNotMatch(mail.body, /not confirmed/);
      assert.deepEqual((await person('ali')).unsure, []);
      const start = Date.parse(times(10).startAt);
      await db.doc('events/e1').update({ venueName: 'Third hall' });
      assert.equal((await run(start - 3 * 3600000)).to('ali').length, 1);
      await db.doc('events/e1').update({ venueName: 'Fourth hall' });
      assert.equal((await run(start + MINUTE)).to('ali').length, 0, 'not after it has started');
    })
);
test(
  'a cancelled event tells its own people, keeps their other jobs, and can come back',
  options,
  () =>
    setup(async ({ db, job, join, run, settle, person }) => {
      await join('ali', [job.kitchen, job.parking]);
      await join('mona', [job.parking]);
      await run();
      // Waiting for a decision is not a cancellation.
      await db.doc('events/e1').update({ status: 'pending' });
      assert.equal((await settle()).length, 0);
      await db.doc('events/e1').update({ status: 'cancelled' });
      let sent = await settle();
      assert.deepEqual([sent.to('ali').length, sent.to('mona').length], [1, 0]);
      assert.match(sent.to('ali')[0].subject, /cancelled/);
      assert.match(sent.to('ali')[0].body, /not going ahead[^]*Kitchen[^]*not changed:[^]*Parking/);
      assert.match(sent.to('leila')[0].subject, /not going ahead/);
      // No reminder or short-job alert for it.
      const eve = T.schedule(times(10).startAt);
      for (const item of eve) assert.equal((await run(item.at + MINUTE)).length, 0, item.kind);
      await db.doc('events/e1').update({ status: 'confirmed' });
      sent = await settle();
      assert.match(sent.to('ali')[0].subject, /Going ahead after all/);
      assert.deepEqual((await person('ali')).unsure, [job.kitchen]);
      // Deleted from the calendar altogether.
      await db.doc('events/e1').delete();
      sent = await settle(Date.now() + 30 * MINUTE);
      assert.match(sent.to('ali')[0].body, /not going ahead[^]*Programme e1/);
    })
);
test('a cancelled call tells everyone once, including somebody only just signed up', options, () =>
  setup(async ({ db, call, job, join, run }) => {
    await join('ali', [job.kitchen]);
    await run();
    await join('mona', [job.parking]);
    await join('noel', [job.parking]);
    const now = await see(db, call.id);
    await go(db, '/status', { id: call.id, revision: now.revision, status: 'cancelled' });
    const sent = await run();
    assert.deepEqual(
      sent.map((mail) => mail.subject),
      Array(2).fill('MWA - Volunteering cancelled')
    );
    const noel = (await see(db, call.id)).people.find((item) => item.name.startsWith('Noel'));
    assert.deepEqual([noel.callThem, noel.about], [true, 'cancelled']);
    assert.equal((await run(Date.now() + DAY)).length, 0);
  })
);
test('an activity: a new date from the Lead asks people, without emailing the Lead', options, () =>
  setup(async ({ db, run, settle }) => {
    const date = (days) => times(days).startAt.slice(0, 10),
      input = {
        kind: 'activity',
        group: 'gents',
        title: 'Clean the shed',
        date: date(5),
        from: '09:00',
        to: '11:00',
        place: 'Shed',
        leads: ['leila'],
        jobs: [{ at: 'activity', name: 'Sweeping', needed: 1 }]
      },
      shed = await go(db, '/save', input);
    await A.submit(db, {
      callId: shed.id,
      mobile: '0400000001',
      age: 'adult',
      jobs: [shed.jobs[0].id]
    });
    await run();
    await go(db, '/save', { ...input, id: shed.id, revision: 1, date: date(6), jobs: shed.jobs });
    const sent = await settle();
    assert.deepEqual([sent.to('ali').length, sent.to('leila').length], [1, 0]);
  })
);
test('merged events: jobs and people move, old links work, and no name is doubled', options, () =>
  setup(async ({ db, call, job, join, run, settle, person, names }) => {
    await join('ali', [job.kitchen, job.parking]);
    const key = token((await run()).to('ali')[0]),
      typed = { id: 'merged_1', name: 'Typed Name', phone: '', duty: 'Tea' },
      kept = await names('e2');
    // What the calendar leaves behind: e1 is gone and both lists are on e2.
    await db.doc('events/e2').update({
      volunteers: [typed, ...kept, ...(await names('e1'))],
      mergeOperationId: 'm1'
    });
    await db.doc('_eventMerges/e1').set({ keptId: 'e2', removedId: 'e1' });
    await db.doc('events/e1').delete();
    const sent = await settle();
    assert.match(sent.to('ali')[0].subject, /can you still come/, 'e2 is on another date');
    const now = await see(db, call.id);
    assert.deepEqual(now.eventIds, ['e2']);
    assert.ok(now.jobs.every((item) => item.at === 'e2'));
    const list = await names('e2');
    assert.deepEqual(
      list.map((item) => [item.name, item.duty]),
      [
        ['Typed Name', 'Tea'],
        ['Ali Test', 'Ladies: Kitchen, Parking']
      ]
    );
    assert.deepEqual((await A.linkView(db, { token: key })).ask.jobs, [job.kitchen]);
    assert.deepEqual((await person('ali')).jobs, [job.kitchen, job.parking]);
    assert.equal((await run()).length, 0);
  })
);
test(
  'a merge that changes the time also tells the Lead of a call on the removed event',
  options,
  () =>
    setup(async ({ db, call, job, join, run, settle }) => {
      await join('ali', [job.kitchen]);
      await go(db, '/save', {
        ...(await see(db, call.id)),
        eventIds: ['e1'],
        leads: ['leila'],
        jobs: call.jobs.filter((row) => row.at === 'e1')
      });
      await run();
      await db.doc('_eventMerges/e1').set({ keptId: 'e2', removedId: 'e1' });
      await db.doc('events/e1').delete();
      const sent = await settle();
      assert.equal(sent.to('ali').length, 1);
      assert.match(sent.to('leila')[0].subject, /has moved/);
    })
);
test(
  'reminders at 5 pm the day before: once per person, not for late or new sign-ups',
  options,
  () =>
    setup(async ({ db, call, job, join, run, settle, person }) => {
      await join('ali', [job.kitchen, job.setting, job.parking]);
      await join('mona', [job.kitchen]);
      await join('noel', [job.kitchen]);
      await run();
      const [, , remind] = T.schedule(times(10).startAt);
      assert.equal((await run(remind.at - MINUTE)).to('ali').length, 0);
      // Joined at 5:01 pm: the confirmation is enough.
      await db.doc('volunteerSignups/' + (await person('mona')).id).update({
        joinedAt: iso(remind.at + MINUTE)
      });
      const sent = await run(remind.at + 2 * MINUTE);
      assert.equal(sent.to('mona').length, 0);
      const [mail] = sent.to('ali');
      assert.match(mail.subject, /volunteering tomorrow/);
      assert.match(mail.body, /Kitchen[^]*Setting up, 5:00/);
      assert.doesNotMatch(mail.body, /Parking/, 'only that day’s jobs');
      assert.equal((await run(remind.at + 10 * MINUTE)).length, 0);
      const noel = (await see(db, call.id)).people.find((item) => item.name.startsWith('Noel'));
      assert.equal(noel.about, 'reminder');
      // Hours late is dropped, not sent.
      const later = T.schedule(times(12).startAt)[2];
      assert.equal((await run(later.at + T.WINDOW)).to('ali').length, 0);
    })
);
test('a reminder asks again when someone has not confirmed', options, () =>
  setup(async ({ db, job, join, run, settle }) => {
    await join('ali', [job.kitchen]);
    await run();
    await db.doc('events/e1').update(times(9));
    await settle();
    const [mail] = (await run(T.schedule(times(9).startAt)[2].at + MINUTE)).to('ali');
    assert.match(mail.subject, /Tomorrow: can you still come/);
  })
);
test(
  'short jobs: the Lead hears at 9 am two days and one day before, with the right numbers',
  options,
  () =>
    setup(async ({ db, job, join, run }) => {
      // The call was made well before the alerts.
      await join('ali', [job.kitchen]);
      await run();
      const [two, one] = T.schedule(times(10).startAt);
      const [mail, ...rest] = await run(two.at + MINUTE);
      assert.equal(rest.length, 0);
      assert.equal(mail.to, 'leila@example.org');
      assert.match(mail.body, /Kitchen: 1 more needed \(1 signed up, 2 needed\)/);
      assert.match(mail.body, /Setting up: 1 more needed/);
      assert.doesNotMatch(mail.body, /Parking/);
      assert.equal((await run(two.at + 6 * MINUTE)).length, 0);
      await join('mona', [job.kitchen, job.setting]);
      await run();
      assert.equal((await run(one.at + MINUTE)).length, 0, 'nothing when no job is short');
    })
);
test('alert and reminder times are Sydney times on the days the clocks change', () => {
  const clock = (value) =>
    new Date(value).toLocaleString('en-GB', {
      timeZone: 'Australia/Sydney',
      dateStyle: 'short',
      timeStyle: 'short'
    });
  for (const [start, expected] of [
    ['2027-10-03T09:00:00.000Z', ['01/10/2027, 09:00', '02/10/2027, 09:00', '02/10/2027, 17:00']],
    ['2027-10-04T09:00:00.000Z', ['02/10/2027, 09:00', '03/10/2027, 09:00', '03/10/2027, 17:00']],
    ['2027-04-05T09:00:00.000Z', ['03/04/2027, 09:00', '04/04/2027, 09:00', '04/04/2027, 17:00']]
  ])
    assert.deepEqual(
      T.schedule(start).map((item) => clock(item.at)),
      expected
    );
});
test('200 people are each told once, even when the job is interrupted', options, () =>
  setup(async ({ db, call, job, join, run, settle }) => {
    await join('ali', [job.kitchen]);
    await run();
    const { id: _, ...one } = (await db.collection('volunteerSignups').get()).docs.map((doc) => ({
        id: doc.id,
        ...doc.data()
      }))[0],
      batch = db.batch();
    for (let i = 0; i < 199; i++)
      batch.set(db.doc('volunteerSignups/bulk' + i), {
        ...one,
        personId: null,
        name: 'Person Number',
        email: `p${i}@example.org`
      });
    await batch.commit();
    await db.doc('events/e1').update(times(11));
    await run();
    const got = [],
      at = Date.now() + 16 * MINUTE;
    let left = 70;
    await assert.rejects(
      run(at, (mail) => {
        if (left-- <= 0) throw Error('interrupted');
        got.push(mail.to);
      })
    );
    assert.ok(got.length < 200);
    await run(at + 5 * MINUTE, (mail) => got.push(mail.to));
    const people = got.filter((to) => to !== 'leila@example.org');
    assert.equal(people.length, 200);
    assert.equal(new Set(people).size, 200);
    assert.equal((await run(at + 10 * MINUTE)).length, 0);
    assert.equal((await see(db, call.id)).jobs.find((item) => item.id === job.kitchen).unsure, 200);
  })
);
test('under-18s: only the young person hears about a change, and others see no name', options, () =>
  setup(async ({ db, job, join, run, settle }) => {
    await join('ali', [job.setting], {
      age: 'under18',
      guardian: { name: 'Parent Test', mobile: '0400000099', email: 'parent@example.org' }
    });
    const first = await run(),
      parent = token(first.to('parent')[0]);
    await db.doc('events/e1').update(times(11));
    const sent = await settle();
    assert.deepEqual([sent.to('ali').length, sent.to('parent').length], [1, 0]);
    const view = await A.linkView(db, { token: parent });
    assert.deepEqual(view.ask.jobs, []);
    await assert.rejects(A.linkConfirm(db, { token: parent, ask: 'x' }), { status: 403 });
    const seen = await join('mona', [job.kitchen]);
    assert.deepEqual(
      seen.others.map((row) => row.name),
      ['Young volunteer']
    );
  })
);
test('open calls in My MWA show numbers only, and nothing closed, cancelled or past', options, () =>
  setup(async ({ db, call, job, join }) => {
    await join('ali', [job.kitchen]);
    const copy = async (group) =>
      go(db, '/save', { ...call, id: undefined, group, leads: ['leila'], title: 'Second' });
    const second = await copy('gents');
    const later = () => Date.now() + Math.random() * DAY; // Steps past the one-minute memory.
    let open = await Own.openCalls(db, later());
    assert.deepEqual(open.map((item) => item.group).sort(), ['gents', 'ladies']);
    assert.doesNotMatch(JSON.stringify(open), /Ali|Leila|leila|\+61|note|leads/);
    await go(db, '/status', { id: second.id, revision: 1, status: 'closed' });
    await db.doc('events/e1').update({ status: 'cancelled' });
    open = await Own.openCalls(db, Date.now() + 2 * DAY);
    assert.deepEqual(
      open.map((item) => item.id),
      [call.id]
    );
    assert.deepEqual(
      open[0].jobs.map((item) => item.name),
      ['Parking']
    );
    assert.equal((await Own.openCalls(db, Date.now() + 20 * DAY)).length, 0);
  })
);

/** Noon in Sydney, so night-time rules never matter by accident. */
const noon = () =>
  V.at(new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' }), '12:00');
test('texts: everything for someone with no email, only what is urgent for others', options, () =>
  setup(async ({ db, job, join, run, texts, textsOn, person, phoneCompany }) => {
    await textsOn();
    const now = noon() + DAY;
    await join('ali', [job.kitchen]);
    await join('noel', [job.kitchen, job.parking]);
    let sent = await run(now);
    assert.equal(sent.to('ali').length, 1);
    assert.deepEqual(texts('ali'), [], 'an email is enough');
    const [welcome, ...none] = texts('noel');
    assert.equal(none.length, 0);
    assert.match(welcome, /2 dates from .+ Change or cancel: https:.+#v=[A-Za-z0-9_-]{22}$/);
    assert.equal((await person('noel')).smsState, 'sent');
    // Moved with more than a day to go: a text only where there is no email.
    await db.doc('events/e1').update({ ...times(11), updatedAt: 'x' });
    await run(now);
    sent = await run(now + 16 * MINUTE);
    assert.equal(sent.to('ali').length, 1);
    assert.deepEqual(texts('ali'), []);
    assert.match(texts('noel')[0], /new time .+ Still coming\? https:/);
    // Cancelled: everyone is texted, whenever it is.
    await db.doc('events/e1').update({ status: 'cancelled' });
    await run(now + 20 * MINUTE);
    await run(now + 40 * MINUTE);
    assert.match(texts('ali')[0], /is cancelled\. Thank you for offering\.$/);
    assert.match(texts('noel')[0], /is cancelled/);
    // The phone company could not deliver it, so the Lead is asked to call.
    phoneCompany.status = 'Undelivered';
    await run(now + 60 * MINUTE);
    const row = await person('noel');
    assert.deepEqual([row.smsState, row.mailState, row.about], ['failed', 'no-email', 'cancelled']);
    assert.equal(
      (await see(db, (await person('noel')).callId)).people.find((p) => p.name === 'Noel Test')
        .callThem,
      true
    );
  })
);
test('texts: within a day, volunteers and Leads are texted too, and never at night', options, () =>
  setup(async ({ db, job, join, run, texts, textsOn }) => {
    await textsOn();
    const now = noon() + DAY,
      soon = { startAt: iso(now + 20 * 3600000), endAt: iso(now + 22 * 3600000) };
    await db.doc('events/e1').update(soon);
    await join('ali', [job.kitchen]);
    await run(now);
    texts('ali');
    texts('0400000005');
    await db.doc('events/e1').update({ venueName: 'Other hall' });
    await run(now);
    await run(now + 16 * MINUTE);
    assert.match(texts('ali')[0], /new venue for .+: Other hall\.$/);
    assert.match(texts('0400000005')[0], /^MWA Volunteers: the event on .+ has changed\. See your/);
    // Someone signing up late in the evening for next week is texted in the morning.
    const night = now + 11 * 3600000;
    await db.doc('events/e1').update(times(10));
    await run(night);
    await run(night + 16 * MINUTE);
    texts('ali');
    await join('noel', [job.parking]);
    await run(night + 20 * MINUTE);
    assert.deepEqual(texts('noel'), []);
    await run(night + 10 * 3600000);
    assert.equal(texts('noel').length, 1);
  })
);
test('the choices in Notification Settings decide, and texts off means emails only', options, () =>
  setup(async ({ db, job, join, run, texts, textsOn, person }) => {
    const now = noon() + DAY;
    await join('noel', [job.kitchen]);
    await run(now);
    assert.deepEqual(texts('noel'), []);
    assert.equal((await person('noel')).mailState, 'no-email');
    await textsOn();
    const { values } = await Matrix.read(db, 'volunteers');
    values.signed = { email: 'no', text: 'yes', noEmail: 'no' };
    await Matrix.ref(db, 'volunteers').set({ values, revision: 1 });
    await join('ali', [job.kitchen]);
    await join('noel', [job.kitchen, job.parking]);
    const sent = await run(now + MINUTE);
    assert.equal(sent.to('ali').length, 0);
    assert.equal(texts('ali').length, 1);
    assert.deepEqual(texts('noel'), []);
  })
);
