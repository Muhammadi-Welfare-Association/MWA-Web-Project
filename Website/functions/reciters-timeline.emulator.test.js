const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  R = require('./reciters-model'),
  A = require('./reciters-api'),
  T = require('./reciters-timeline'),
  N = require('./reciters-notifications');
const HOUR = 3600000,
  DAY = 24 * HOUR,
  actor = { uid: 'coordinator', email: 'coordinator@example.org' },
  options = { skip: !process.env.FIRESTORE_EMULATOR_HOST };
// 7:30 pm Sydney-ish, well ahead, so tests do not depend on the time they run.
const base = Date.parse(new Date(Date.now() + 20 * DAY).toISOString().slice(0, 10) + 'T09:00:00Z');
const event = (id, startAt = base, extra = {}) => ({
  title: 'Programme ' + id,
  departmentName: 'MWA Programs',
  status: 'confirmed',
  startAt: new Date(startAt).toISOString(),
  endAt: new Date(startAt + 2 * HOUR).toISOString(),
  venueName: 'Test hall',
  ...extra
});
async function setup(work) {
  const app = initializeApp(
      { projectId: 'demo-mwa-reciters-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app),
    sent = [],
    run = async (now = Date.now()) => {
      sent.length = 0;
      await N.run(db, { now, send: async (_, mail) => sent.push(mail) });
      return sent.map((mail) => mail.to + ': ' + mail.subject.replace(/^MWA( Reciters)? - /, ''));
    };
  try {
    await db.doc('events/e1').set(event('e1'));
    await db.doc('events/e2').set(event('e2'));
    await db.doc('adminAllowlist/lead@example.org').set({ modules: ['speakers-reciters'] });
    await A.saveInvitation(db, { title: 'Test', eventIds: ['e1', 'e2'] }, actor);
    const add = (eventId, name, status, extra = {}) =>
        db.doc('reciterEOIs/' + R.eoiId(name, eventId)).set({
          eventId,
          inviteId: null,
          source: 'form',
          key: name,
          name,
          mobile: '+61400000001',
          personId: null,
          needsIdentity: false,
          email: name.toLowerCase() + '@example.org',
          offered: ['Soz'],
          other: '',
          approved: R.SELECTED.includes(status) ? ['Soz'] : [],
          status,
          newOffer: null,
          mail: '',
          mailSince: 1,
          mailState: '',
          dropout: false,
          revision: 1,
          ...extra
        }),
      everyone = async (eventId) => {
        for (const [name, status] of [
          ['Pending', 'pending'],
          ['Approved', 'approved'],
          ['Going', 'going'],
          ['Declined', 'not_going'],
          ['Rejected', 'rejected'],
          ['Withdrawn', 'withdrawn']
        ])
          await add(eventId, name, status);
      },
      status = async (name, eventId = 'e1') =>
        (await db.doc('reciterEOIs/' + R.eoiId(name, eventId)).get()).data()?.status;
    await work({ db, run, sent, add, everyone, status });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}

test('a new time is announced once it settles, and asks for a new answer', options, () =>
  setup(async ({ db, run, sent, everyone, status }) => {
    await everyone('e1');
    const ref = db.doc('events/e1'),
      now = Date.now();
    await ref.update({ startAt: event('e1', base + DAY).startAt });
    assert.deepEqual(await run(now), [], 'waits in case it is corrected');
    await ref.update({ startAt: event('e1').startAt });
    assert.deepEqual(await run(now + 20 * 60000), [], 'corrected, so nobody is told');
    await ref.update({ startAt: event('e1', base + DAY).startAt });
    await run(now + 30 * 60000);
    assert.deepEqual((await run(now + 46 * 60000)).sort(), [
      'approved@example.org: New date or time: please confirm again',
      'going@example.org: New date or time: please confirm again',
      'pending@example.org: New date or time for a programme you offered to recite at'
    ]);
    const pending = sent.find((mail) => mail.to.startsWith('pending')).body,
      going = sent.find((mail) => mail.to.startsWith('going')).body;
    assert.doesNotMatch(pending, /#reply=|approved/);
    assert.match(going, /It was .*#reply=/s);
    assert.equal(await status('Going'), 'approved');
    assert.equal(await status('Rejected'), 'rejected');
    assert.deepEqual(await run(now + 60 * 60000), [], 'told once');
  })
);
test('a new venue tells people without asking again', options, () =>
  setup(async ({ db, run, sent, everyone, status }) => {
    await everyone('e1');
    await db.doc('events/e1').update({ venueName: 'New hall' });
    await run();
    assert.deepEqual((await run(Date.now() + 16 * 60000)).sort(), [
      'approved@example.org: New venue',
      'going@example.org: New venue',
      'pending@example.org: New venue'
    ]);
    assert.match(sent[0].body, /New hall.*It was at Test hall/s);
    assert.equal(await status('Going'), 'going');
  })
);
test('cancelled or deleted events tell only the right people', options, () =>
  setup(async ({ db, run, everyone, status }) => {
    const told = [
      'approved@example.org: Programmes cancelled',
      'going@example.org: Programmes cancelled',
      'pending@example.org: Programmes cancelled'
    ];
    await everyone('e1');
    await everyone('e2');
    await db.doc('events/e1').update({ status: 'cancelled' });
    await db.doc('events/e2').delete();
    await run();
    assert.deepEqual((await run(Date.now() + 16 * 60000)).sort(), told);
    assert.deepEqual(
      [await status('Going'), await status('Going', 'e2'), await status('Rejected')],
      ['cancelled', 'cancelled', 'rejected']
    );
    assert.deepEqual(await run(Date.now() + 40 * 60000), []);
  })
);
test('an event waiting for approval again sends nothing', options, () =>
  setup(async ({ db, run, everyone, status }) => {
    await everyone('e1');
    await db.doc('events/e1').update({ status: 'pending' });
    await run();
    assert.deepEqual(await run(Date.now() + DAY), []);
    assert.equal(await status('Going'), 'going');
  })
);
test('reminders go at their times with the right numbers, once each', options, () =>
  setup(async ({ db, run, sent, everyone }) => {
    await everyone('e1');
    await db.doc('events/e2').delete();
    await run();
    await run(Date.now() + 16 * 60000);
    await A.saveNeeded(db, { eventId: 'e1', needed: { total: 3, byType: { Noha: 1 } } }, actor);
    const at = (days, hour) => T.at(new Date(base).toISOString(), days, hour) + 60000;
    assert.deepEqual(await run(at(2, 12)), ['lead@example.org: Finalise the reciters']);
    assert.match(sent[0].body, /Going \(1\): Going/);
    assert.match(sent[0].body, /no reply yet \(1\): Approved/);
    assert.match(sent[0].body, /still to decide \(1\): Pending/);
    assert.match(sent[0].body, /Still needed: 1 Noha, 2 reciters in total/);
    assert.doesNotMatch(sent[0].body, /400000001/);
    assert.deepEqual(await run(at(2, 12) + 300000), []);
    assert.deepEqual(await run(at(1, 9)), ['approved@example.org: Are you going tomorrow?']);
    assert.deepEqual(await run(at(1, 12)), ['lead@example.org: Check the final list for tomorrow']);
    assert.deepEqual(await run(at(1, 17)), [
      'going@example.org: Reminder: you are reciting tomorrow'
    ]);
    assert.deepEqual(await run(at(1, 17) + 300000), []);
  })
);
test('a closed event leaves the form while later ones stay open', options, () =>
  setup(async ({ db }) => {
    const soon = event('e1', Date.now() + 1.2 * DAY),
      invite = (await db.collection('reciterInvitations').get()).docs[0];
    await db.doc('events/e1').update({ startAt: soon.startAt, endAt: soon.endAt });
    await db.doc('reciterEvents/e1').update({ calledAt: '2026-01-01T00:00:00.000Z' });
    const view = await A.invitation(db, invite.id);
    assert.deepEqual(
      view.events.map((row) => [row.id, row.late]),
      [['e2', false]]
    );
    // Known community member, so only the closing time can refuse it.
    await assert.rejects(
      A.submit(db, {
        inviteId: invite.id,
        mobile: '0400000001',
        choices: [{ eventId: 'e1', recitations: ['Soz'] }]
      }),
      { status: 409 }
    );
    await db.doc('events/e2').update({ startAt: event('e2', Date.now() + 2 * HOUR).startAt });
    await assert.rejects(A.saveInvitation(db, { title: 'x', eventIds: ['e2'] }, actor), {
      status: 409
    });
  })
);
test('merged events move and combine EOIs, and emailed links still work', options, () =>
  setup(async ({ db, run, add }) => {
    await add('e1', 'Both', 'pending', { offered: ['Noha'] });
    await add('e2', 'Both', 'approved', { mail: 'approved', mailSince: 1 });
    await add('e2', 'Only', 'going');
    await run();
    const link = (await db.collection('_reciterLinks').get()).docs[0];
    assert.deepEqual(link.data().eoiIds, [R.eoiId('Both', 'e2')]);
    const token = 'a'.repeat(43);
    await db.doc('_reciterLinks/' + R.hash(token)).set(link.data());
    await db.doc('events/e2').delete();
    await db.doc('_eventMerges/e2').set({ keptId: 'e1', removedId: 'e2' });
    await db.doc('events/e1').update({
      reciters: [
        { id: 'merged_1', name: 'Only', role: 'Soz', notes: '' },
        { id: 'merged_2', name: 'Typed', role: '', notes: '' }
      ]
    });
    assert.deepEqual(await run(), [], 'same time and venue, so nothing to tell');
    const rows = (await db.collection('reciterEOIs').where('eventId', '==', 'e1').get()).docs.map(
      (doc) => doc.data()
    );
    assert.deepEqual(rows.map((row) => [row.name, row.status]).sort(), [
      ['Both', 'approved'],
      ['Only', 'going']
    ]);
    assert.deepEqual(rows.find((row) => row.name === 'Both').offered, ['Soz', 'Noha']);
    assert.equal((await db.collection('reciterEOIs').where('eventId', '==', 'e2').get()).size, 0);
    await A.reply(db, { token, eventId: 'e1', answer: 'going' });
    await A.finalise(
      db,
      { eventId: 'e1', order: [R.eoiId('Only', 'e1'), R.eoiId('Both', 'e1')] },
      actor
    );
    assert.deepEqual(
      (await db.doc('events/e1').get()).data().reciters.map((item) => item.name),
      ['Only', 'Both', 'Typed']
    );
    assert.deepEqual((await db.collection('reciterInvitations').get()).docs[0].data().eventIds, [
      'e1'
    ]);
  })
);
