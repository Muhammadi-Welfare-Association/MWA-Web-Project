const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Identity = require('./community-identity'),
  R = require('./reciters-model'),
  A = require('./reciters-api'),
  Own = require('./reciters-own'),
  Directory = require('./community-directory');
const DAY = 86400000,
  actor = { uid: 'coordinator', email: 'coordinator@example.org' },
  origin = 'https://example.org',
  options = { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  ali = { uid: 'ali-login', email: 'ali@example.org', mobile: '', googleAuthenticated: true },
  mine = { accountUid: 'ali-login' };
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
      { projectId: 'demo-mwa-reciters-own-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app);
  try {
    for (const [id, days] of [
      ['e1', 10],
      ['e2', 12],
      ['e3', 14],
      ['old', -30],
      ['older', -400]
    ])
      await db.doc('events/' + id).set(event(id, days));
    const person = async (id, firstName, mobile, email, extra = {}) => {
      const profile = { firstName, lastName: 'Test', mobile, email };
      await db.doc('communityPeople/' + id).set({
        personId: id,
        profile,
        revision: 1,
        formVerified: { mobile: { value: mobile }, email: { value: email } },
        ...extra
      });
      if (extra.mergedInto) return;
      const ref = db.doc('_communityContactIndex/' + Identity.hash(['mobile', mobile])),
        old = (await ref.get()).data()?.personIds || [];
      await ref.set({ personIds: [...old, id] });
    };
    await person('ali', 'Ali', '+61400000001', 'ali@example.org');
    await person('ali-old', 'Ali', '+61400000009', '', { mergedInto: 'ali' });
    await person('zain', 'Zain', '+61400000002', 'zain@example.org');
    await db.doc('_communityAccountLinks/ali-login').set({
      status: 'active',
      personId: 'ali',
      verifiedContacts: { email: 'ali@example.org' }
    });
    await db.doc('_communityPersonAccounts/ali').set({ uid: 'ali-login' });
    const eoi = (eventId, status, extra = {}) => {
      const key = R.personKey('+61400000001');
      return db.doc('reciterEOIs/' + R.eoiId(extra.key || key, eventId)).set({
        eventId,
        key,
        name: 'Ali Test',
        mobile: '+61400000001',
        personId: 'ali',
        offered: ['Soz'],
        other: '',
        approved: R.SELECTED.includes(status) ? ['Soz'] : [],
        status,
        mail: '',
        mailState: '',
        revision: 1,
        ...extra
      });
    };
    await work(db, eoi);
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
test('My MWA shows only approved events, never a pending or rejected offer', options, () =>
  setup(async (db, eoi) => {
    const show = async () => (await Own.list(db, ali, mine)).events.map((row) => row.id);
    for (const status of ['pending', 'rejected', 'withdrawn', 'cancelled']) {
      await eoi('e1', status);
      assert.deepEqual(await show(), [], status);
      await assert.rejects(
        Own.answer(db, ali, { ...mine, eventId: 'e1', answer: 'going' }),
        { status: 404 },
        status
      );
    }
    // The coordinator can still undo an approval that has not been sent.
    await eoi('e1', 'approved', { mail: 'approved' });
    assert.deepEqual(await show(), []);
    await eoi('e1', 'approved');
    // An offer kept under a record that was merged into theirs, and another person's.
    await eoi('e2', 'going', { personId: 'ali-old', key: 'a'.repeat(64) });
    await eoi('e3', 'approved', { personId: 'zain', key: 'b'.repeat(64) });
    assert.deepEqual(await show(), ['e1', 'e2']);
    const [row] = (await Own.list(db, ali, mine)).events;
    assert.deepEqual(Object.keys(row).sort(), [
      'answer',
      'id',
      'recitations',
      'startAt',
      'title',
      'venueName'
    ]);
    await Own.answer(db, ali, { ...mine, eventId: 'e1', answer: 'not_going' });
    assert.equal((await Own.list(db, ali, mine)).events[0].answer, 'not_going');
    await assert.rejects(Own.answer(db, ali, { ...mine, eventId: 'e3', answer: 'going' }), {
      status: 404
    });
    await assert.rejects(Own.list(db, ali, { accountUid: 'someone' }), { status: 409 });
    await assert.rejects(Own.list(db, { ...ali, uid: 'other' }, { accountUid: 'other' }), {
      status: 403
    });
  })
);
test('past recitations and the last 12 months count only those who were going', options, () =>
  setup(async (db, eoi) => {
    await eoi('old', 'going');
    await eoi('older', 'going');
    await eoi('e1', 'going');
    const own = await Own.list(db, ali, mine),
      key = R.personKey('+61400000001');
    assert.deepEqual(
      own.past.map((row) => row.id),
      ['old', 'older']
    );
    const { items } = await A.history(db, { keys: [key, 'c'.repeat(64)] });
    assert.equal(items[key].count, 1);
    assert.equal(items[key].last, (await db.doc('events/old').get()).data().startAt);
    assert.deepEqual(items['c'.repeat(64)], { count: 0, last: null });
    await eoi('old', 'not_going');
    assert.equal((await A.history(db, { keys: [key] })).items[key].count, 0);
    await assert.rejects(A.history(db, { keys: ['x'] }), { status: 400 });
  })
);
test('someone signed in to My MWA offers without a mobile step, as themselves only', options, () =>
  setup(async (db) => {
    const invite = await A.saveInvitation(db, { title: 'Test', eventIds: ['e1', 'e2'] }, actor),
      call = async (path, body, uid) => {
        const out = {},
          headers = { Origin: origin, ...(uid ? { Authorization: 'Bearer ' + uid } : {}) },
          res = {
            set: () => res,
            status: (code) => ((out.code = code), res),
            json: (value) => ((out.body = value), res)
          };
        await A.handle(
          {
            method: 'POST',
            path: '/api/reciters' + path,
            query: {},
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
              verifyIdToken: async (id) => ({
                uid: id,
                email: 'ali@example.org',
                email_verified: true,
                auth_time: Math.floor(Date.now() / 1000),
                firebase: { sign_in_provider: 'google.com' }
              }),
              getUser: async (id) => ({
                uid: id,
                email: 'ali@example.org',
                emailVerified: true,
                providerData: [{ providerId: 'google.com', email: 'ali@example.org' }]
              })
            })
          }
        );
        return out;
      },
      choices = [{ eventId: 'e1', recitations: ['Soz'] }];
    assert.deepEqual((await call('/me', {}, 'ali-login')).body, {
      name: 'Ali Test',
      mobile: '+61400000001',
      verified: true,
      email: true
    });
    assert.equal((await call('/me', {})).code, 401);
    assert.equal((await call('/me', {}, 'stranger')).code, 403);
    // A name or number in the request is ignored in favour of the signed-in record.
    const sent = await call(
      '/submit',
      { inviteId: invite.id, choices, mobile: '0400000002', name: 'Zain Test' },
      'ali-login'
    );
    assert.deepEqual(sent.body, { received: 1 });
    // The same person using the mobile step later does not make a second EOI.
    await A.submit(db, { inviteId: invite.id, mobile: '0400000001', choices });
    const saved = (await db.collection('reciterEOIs').get()).docs.map((doc) => doc.data());
    assert.equal(saved.length, 1);
    assert.equal(saved[0].personId, 'ali');
    assert.equal(saved[0].mobile, '+61400000001');
    assert.deepEqual((await Own.list(db, ali, mine)).events, [], 'the offer itself stays private');
  })
);
test('the board warns about overlapping approvals', options, () =>
  setup(async (db, eoi) => {
    await db.doc('events/same').set(event('same', 10));
    await eoi('e1', 'approved');
    await eoi('same', 'pending');
    await eoi('e2', 'going');
    const board = await A.board(db, {
        from: new Date(Date.now()).toISOString(),
        to: new Date(Date.now() + 20 * DAY).toISOString()
      }),
      clash = Object.fromEntries(board.eois.map((row) => [row.eventId, row.clash]));
    assert.deepEqual(clash, { e1: [], same: ['Programme e1'], e2: [] });
  })
);
test('anyone who offered has the Reciter tag, for officers with reciters access', options, () =>
  setup(async (db) => {
    const invite = await A.saveInvitation(db, { title: 'Test', eventIds: ['e1'] }, actor);
    await A.submit(db, {
      inviteId: invite.id,
      mobile: '0400000001',
      choices: [{ eventId: 'e1', recitations: ['Soz'] }]
    });
    for (const [uid, modules] of [
      ['both', ['membership-community', 'speakers-reciters']],
      ['community', ['membership-community']]
    ]) {
      await db.doc('users/' + uid).set({ role: 'admin', email: uid + '@example.org' });
      await db.doc(`adminAllowlist/${uid}@example.org`).set({ uid, modules });
      const officer = { uid, token: { email: uid + '@example.org', email_verified: true } },
        list = await Directory.list(db, officer),
        tagged = list.items
          .filter((row) => row.engagement.includes('reciter'))
          .map((row) => row.personId);
      assert.deepEqual(tagged, uid === 'both' ? ['ali'] : []);
    }
  })
);
