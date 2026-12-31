const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Identity = require('./community-identity'),
  R = require('./reciters-model'),
  A = require('./reciters-api'),
  Contact = require('./contact-check'),
  N = require('./reciters-notifications');
const DAY = 86400000,
  actor = { uid: 'coordinator', email: 'coordinator@example.org' },
  origin = 'https://example.org';
const event = (id, days, extra = {}) => ({
  title: 'Programme ' + id,
  departmentName: 'MWA Programs',
  status: 'confirmed',
  startAt: new Date(Date.now() + days * DAY).toISOString(),
  endAt: new Date(Date.now() + days * DAY + 7200000).toISOString(),
  venueName: 'Test hall',
  ...extra
});
async function setup(work) {
  const app = initializeApp(
      { projectId: 'demo-mwa-reciters-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app);
  try {
    await db
      .doc('events/e1')
      .set(
        event('e1', 10, { reciters: [{ id: 'typed', name: 'Typed Name', role: '', notes: '' }] })
      );
    await db.doc('events/e2').set(event('e2', 12));
    await db.doc('events/other').set(event('other', 12, { departmentName: 'Venue hire' }));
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
    await person('fam1', 'Zain', 'Shared', '+61400000002', 'zain@example.org');
    await person('fam2', 'Sara', 'Shared', '+61400000002');
    const invite = await A.saveInvitation(
      db,
      { title: 'Test invitation', eventIds: ['e1', 'e2'] },
      actor
    );
    await work(db, invite);
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
const all = async (db) =>
  (await db.collection('reciterEOIs').get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }));
const one = async (db, eventId) => (await all(db)).find((eoi) => eoi.eventId === eventId);
const mailer = () => {
  const sent = [];
  return { sent, send: async (db, mail) => sent.push(mail) };
};
const later = () => Date.now() + N.COMBINE_MS + 60000;
const options = { skip: !process.env.FIRESTORE_EMULATOR_HOST };

test('invitations cover only upcoming confirmed MWA programmes', options, () =>
  setup(async (db, invite) => {
    assert.match(invite.id, /^[a-f0-9]{24}$/);
    for (const id of ['other', 'past', 'missing'])
      await assert.rejects(A.saveInvitation(db, { title: 'x', eventIds: ['e1', id] }, actor), {
        status: 409
      });
    const view = await A.invitation(db, invite.id);
    assert.deepEqual(
      view.events.map((row) => row.id),
      ['e1', 'e2']
    );
    assert.deepEqual(Object.keys(view.events[0]).sort(), [
      'closesAt',
      'id',
      'late',
      'startAt',
      'title',
      'venueName'
    ]);
    await A.setInvitationOpen(db, { id: invite.id, revision: 1, open: false }, actor);
    await assert.rejects(A.invitation(db, invite.id), { status: 410 });
  })
);
test('lookup never returns a name, and an unknown number must be verified', options, () =>
  setup(async (db, invite) => {
    assert.deepEqual(await Contact.lookup(db, { mobile: '0400000001' }), {
      mobile: '+61400000001',
      verified: true,
      email: true
    });
    // A shared number looks exactly like one we do not know.
    for (const mobile of ['0400000002', '0400000003'])
      assert.equal((await Contact.lookup(db, { mobile })).verified, false);
    await assert.rejects(Contact.lookup(db, { mobile: '04000000' }), { status: 400 });
    const input = {
      inviteId: invite.id,
      mobile: '0400000003',
      firstName: 'New',
      lastName: 'Reciter',
      noEmail: true,
      choices: [{ eventId: 'e1', recitations: ['Naat'] }]
    };
    await assert.rejects(A.submit(db, input), { status: 401 });
    const verify = async (contact) => {
      const sessionId = randomUUID().replace(/-/g, ''),
        challengeId = 'c'.repeat(8) + randomUUID().replace(/-/g, '');
      await db.doc('_bookingVerificationChallenges/' + challengeId).set({
        purpose: 'public-booking',
        scope: 'contact',
        method: 'mobile',
        contact,
        status: 'verified',
        expiresAt: Timestamp.fromMillis(Date.now() + 600000),
        sessionIdHash: R.hash(sessionId)
      });
      await db.doc('_bookingVerificationSessions/' + R.hash(sessionId)).set({ challengeId });
      return { challengeId, sessionId };
    };
    await assert.rejects(A.submit(db, { ...input, verification: await verify('+61400000009') }), {
      status: 401
    });
    assert.equal((await all(db)).length, 0);
    await A.submit(db, { ...input, verification: await verify('+61400000003') });
    const eoi = await one(db, 'e1'),
      person = (await db.doc('communityPeople/' + eoi.personId).get()).data();
    assert.equal(eoi.name, 'New Reciter');
    assert.equal(person.profile.mobile, '+61400000003');
    // Next time the number alone is enough, and there is still one EOI.
    assert.equal((await Contact.lookup(db, { mobile: '0400000003' })).verified, true);
    await A.submit(db, { ...input, firstName: '', lastName: '' });
    assert.equal((await all(db)).length, 1);
  })
);
test('a number on two records cannot be used, whatever name is typed', options, () =>
  setup(async (db, invite) => {
    const input = {
      inviteId: invite.id,
      mobile: '0400000002',
      noEmail: true,
      choices: [{ eventId: 'e1', recitations: ['Soz'] }]
    };
    for (const name of [undefined, 'Zain Shared', 'Someone Else'])
      await assert.rejects(A.submit(db, { ...input, name }), { status: 401 });
    assert.equal((await all(db)).length, 0);
  })
);
test('resubmitting never duplicates, changes a decision or reveals it', options, () =>
  setup(async (db, invite) => {
    const send = (recitations) =>
        A.submit(db, {
          inviteId: invite.id,
          mobile: '0400000001',
          choices: [{ eventId: 'e1', recitations }]
        }),
      first = await send(['Soz']);
    assert.deepEqual(await send(['Noha']), first);
    let eoi = await one(db, 'e1');
    assert.deepEqual([eoi.offered, eoi.status], [['Noha'], 'pending']);
    await A.decide(
      db,
      { decision: 'reject', items: [{ id: eoi.id, revision: eoi.revision }] },
      actor
    );
    assert.deepEqual(await send(['Salam']), first);
    eoi = await one(db, 'e1');
    assert.equal(eoi.status, 'rejected');
    assert.deepEqual(eoi.newOffer.offered, ['Salam']);
    assert.equal((await all(db)).length, 1);
    await assert.rejects(
      A.submit(db, {
        inviteId: invite.id,
        mobile: '0400000001',
        choices: [{ eventId: 'other', recitations: ['Soz'] }]
      }),
      { status: 400 }
    );
  })
);
test(
  'approval emails one link, a tap records the answer, and rejection sends nothing',
  options,
  () =>
    setup(async (db, invite) => {
      const submit = () =>
        A.submit(db, {
          inviteId: invite.id,
          mobile: '0400000001',
          choices: [
            { eventId: 'e1', recitations: ['Soz', 'Noha'] },
            { eventId: 'e2', recitations: ['Naat'] }
          ]
        });
      await submit();
      let mail = mailer();
      await N.run(db, mail);
      assert.equal(mail.sent.length, 1);
      assert.match(mail.sent[0].body, /If you don't hear from us before the event/);
      await submit();
      await N.run(db, mail);
      assert.equal(mail.sent.length, 1, 'resubmitting sends no second receipt');
      const [a, b] = [await one(db, 'e1'), await one(db, 'e2')],
        item = (eoi) => ({ id: eoi.id, revision: eoi.revision });
      await assert.rejects(
        A.decide(db, { decision: 'approve', items: [item(a)], recitations: ['Naat'] }, actor),
        { status: 400 }
      );
      await A.decide(db, { decision: 'approve', items: [item(a)], recitations: ['Noha'] }, actor);
      await assert.rejects(A.decide(db, { decision: 'approve', items: [item(a)] }, actor), {
        status: 409
      });
      await A.decide(db, { decision: 'reject', items: [item(b)] }, actor);
      mail = mailer();
      await N.run(db, mail);
      assert.equal(mail.sent.length, 0, 'decisions wait 15 minutes so they go out together');
      await N.run(db, { ...mail, now: later() });
      await N.run(db, { ...mail, now: later() });
      assert.equal(mail.sent.length, 1, 'one approval, once, and nothing for the rejection');
      assert.equal(mail.sent[0].to, 'ali@example.org');
      assert.match(mail.sent[0].body, /Programme e1/);
      assert.doesNotMatch(mail.sent[0].body, /Programme e2|reject/i);
      const token = /#r=([A-Za-z0-9_-]{22})/.exec(mail.sent[0].body)[1];
      assert.doesNotMatch(
        JSON.stringify(
          (await db.collection('_reciterLinks').get()).docs.map((d) => [d.id, d.data()])
        ),
        new RegExp(token)
      );
      const view = await A.replyView(db, { token });
      assert.deepEqual(
        view.events.map((row) => [row.id, row.recitations, row.answer]),
        [['e1', 'Noha', null]]
      );
      assert.equal((await one(db, 'e1')).status, 'approved', 'opening the link changes nothing');
      await assert.rejects(A.reply(db, { token, eventId: 'e2', answer: 'going' }), { status: 404 });
      await assert.rejects(A.replyView(db, { token: 'x'.repeat(43) }), { status: 404 });
      await A.reply(db, { token, eventId: 'e1', answer: 'going' });
      assert.equal((await one(db, 'e1')).status, 'going');

      // Finalise, then drop out.
      const going = await one(db, 'e1');
      await assert.rejects(A.finalise(db, { eventId: 'e1', order: [] }, actor), { status: 409 });
      await A.finalise(db, { eventId: 'e1', order: [going.id] }, actor);
      await A.finalise(db, { eventId: 'e1', order: [going.id] }, actor);
      let list = (await db.doc('events/e1').get()).data().reciters;
      assert.deepEqual(
        list.map((row) => row.name),
        ['Ali Test', 'Typed Name']
      );
      assert.doesNotMatch(JSON.stringify(list), /400000001/);
      await A.reply(db, { token, eventId: 'e1', answer: 'not_going' });
      list = (await db.doc('events/e1').get()).data().reciters;
      assert.equal(list[0].notes, 'Not going');
      assert.equal((await db.doc('reciterEvents/e1').get()).data().stale, true);
      await db.doc('adminAllowlist/lead@example.org').set({ modules: ['speakers-reciters'] });
      mail = mailer();
      await N.run(db, mail);
      await N.run(db, mail);
      assert.deepEqual(
        mail.sent.map((row) => row.to),
        ['lead@example.org']
      );
      assert.doesNotMatch(mail.sent[0].body, /400000001/);
    })
);
test('mail failures: a clear failure retries, an uncertain one asks for a call', options, () =>
  setup(async (db, invite) => {
    await A.submit(db, {
      inviteId: invite.id,
      mobile: '0400000001',
      choices: [{ eventId: 'e1', recitations: ['Soz'] }]
    });
    await N.run(db, mailer());
    const eoi = await one(db, 'e1');
    await A.decide(
      db,
      { decision: 'approve', items: [{ id: eoi.id, revision: eoi.revision }] },
      actor
    );
    const fail = (extra) => async () => {
      throw Object.assign(Error('mail'), extra);
    };
    await assert.rejects(N.run(db, { send: fail({}), now: later() }));
    assert.equal((await one(db, 'e1')).mail, 'approved');
    await N.run(db, { send: fail({ deliveryUncertain: true }), now: later() });
    const after = await one(db, 'e1');
    assert.deepEqual([after.mail, after.mailState], ['', 'check']);
  })
);
test('a coordinator can add reciters, record phone replies and set numbers', options, () =>
  setup(async (db) => {
    const add = {
      eventId: 'e1',
      name: 'Phone Reciter',
      mobile: '0400000008',
      recitations: ['Soz']
    };
    await A.addReciter(db, { ...add, going: true }, actor);
    await assert.rejects(A.addReciter(db, { ...add, going: true }, actor), { status: 409 });
    await assert.rejects(
      A.addReciter(db, { eventId: 'e1', name: 'No contact', recitations: ['Soz'] }, actor),
      { status: 400 }
    );
    const eoi = await one(db, 'e1');
    assert.deepEqual([eoi.status, eoi.mail], ['going', '']);
    await assert.rejects(A.answer(db, eoi.id, 'not_going', { actor, revision: eoi.revision + 1 }), {
      status: 409
    });
    await A.answer(db, eoi.id, 'not_going', { actor, revision: eoi.revision });
    assert.equal((await one(db, 'e1')).dropout, false, 'the coordinator already knows');
    await A.saveNeeded(db, { eventId: 'e1', needed: { total: 2, byType: { Noha: 1 } } }, actor);
    const board = await A.board(db, {
      from: new Date(Date.now() - DAY).toISOString(),
      to: new Date(Date.now() + 30 * DAY).toISOString()
    });
    assert.deepEqual(
      board.events.map((row) => row.id),
      ['e1', 'e2']
    );
    assert.deepEqual(board.events[0].needed, { total: 2, byType: { Noha: 1 } });
    assert.equal(board.eois[0].mobile, '+61400000008');
  })
);
test(
  'admin routes need the module, and public routes need the MWA site and are limited',
  options,
  () =>
    setup(async (db, invite) => {
      const call = async (method, path, { token, body, from = origin, query = {} } = {}) => {
        const headers = { Origin: from, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
          out = { code: 200 },
          res = {
            set: () => res,
            status: (code) => ((out.code = code), res),
            json: (value) => ((out.body = value), res)
          };
        await A.handle(
          {
            method,
            path: '/api/reciters' + path,
            query,
            body,
            ip: '127.0.0.1',
            headers: {},
            socket: {},
            get: (name) => headers[name] || '',
            is: () => true
          },
          res,
          {
            db,
            origins: new Set([origin]),
            getAuth: () => ({
              verifyIdToken: async (uid) => ({
                uid,
                email: uid + '@example.org',
                email_verified: true,
                firebase: { sign_in_provider: 'google.com' }
              })
            })
          }
        );
        return out;
      };
      for (const [uid, modules] of [
        ['reciters', ['speakers-reciters']],
        ['niaz', ['niaz']]
      ]) {
        await db.doc('users/' + uid).set({ role: 'admin', email: uid + '@example.org' });
        await db.doc(`adminAllowlist/${uid}@example.org`).set({ uid, modules });
      }
      assert.equal((await call('GET', '/admin/invites')).code, 401);
      assert.equal((await call('GET', '/admin/invites', { token: 'niaz' })).code, 403);
      assert.equal((await call('GET', '/admin/invites', { token: 'reciters' })).code, 200);
      for (const path of [
        'decide',
        'add',
        'history',
        'finalise',
        'needed',
        'invite',
        'invite-status',
        'answer'
      ])
        assert.equal(
          (await call('POST', '/admin/' + path, { token: 'niaz', body: {} })).code,
          403,
          path
        );
      assert.equal((await call('GET', '/invite', { query: { id: invite.id } })).code, 200);
      const body = { mobile: '0400000001' };
      assert.equal(
        (await call('POST', '/lookup', { body, from: 'https://elsewhere.example' })).code,
        403
      );
      // The count restarts every 15 minutes, which may happen once during this loop.
      let last,
        calls = 0;
      while (calls++ < 61 && last?.code !== 429) last = await call('POST', '/lookup', { body });
      assert.equal(last.code, 429);
      assert.ok(calls > 30, 'the first 30 lookups are allowed');
      assert.equal((await call('POST', '/constructor', { body })).code, 404);
    })
);
