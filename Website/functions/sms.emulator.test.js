const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  R = require('./reciters-model'),
  S = require('./sms-service'),
  Settings = require('./sms-settings'),
  N = require('./reciters-notifications');
const options = { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  DAY = 86400000,
  owner = { uid: 'owner', email: 'admin@example.org' },
  // Noon in Sydney, give or take an hour, so quiet hours never matter by accident.
  noon = Date.parse(new Date().toISOString().slice(0, 10) + 'T01:30:00Z') + DAY;
/** A stand-in for DataFlows. `mode` is how it answers the next sends. */
function dataflows() {
  const api = { mode: 'ok', sent: [], status: 'Queued' };
  api.fetch = async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    const json = (body, status = 200) => ({ status, json: async () => body });
    if (init.method === 'GET')
      return json({
        status: 'success',
        data: {
          data: api.sent.map((row, i) => ({
            uid: 'u' + i,
            to: row.recipient,
            message: row.message,
            customer_status: api.status
          }))
        }
      });
    if (api.mode === 'refuse')
      return json({ status: 'error', message: 'Number 61400000001 is not allowed' });
    const row = JSON.parse(init.body);
    api.sent.push(row);
    if (api.mode === 'timeout') throw Error('timed out');
    return json({ status: 'success', data: { campaign_id: 'c', sms_count: 1 } });
  };
  return api;
}
async function setup(work, { on = true, limit = 100, coordinatorMobiles = [] } = {}) {
  const app = initializeApp(
      { projectId: 'demo-mwa-sms-' + randomUUID().slice(0, 8) },
      randomUUID()
    ),
    db = getFirestore(app),
    sms = dataflows(),
    mails = [],
    smsOptions = { token: 'test-token', fetch: sms.fetch },
    run = async (now = noon) => {
      mails.length = 0;
      await N.run(db, { now, send: async (_, mail) => mails.push(mail), smsOptions });
      return mails.map((mail) => mail.to);
    },
    add = (status, extra = {}, startAt = noon + DAY / 2) => {
      const id = R.eoiId('Ali', 'e1');
      return Promise.all([
        db.doc('events/e1').set({
          title: 'Majlis',
          departmentName: 'MWA Programs',
          status: 'confirmed',
          startAt: new Date(startAt).toISOString(),
          endAt: new Date(startAt + 7200000).toISOString(),
          venueName: 'Hall'
        }),
        db.doc('reciterEOIs/' + id).set({
          eventId: 'e1',
          key: 'Ali',
          name: 'Ali Test',
          mobile: '+61400000001',
          personId: null,
          email: 'ali@example.org',
          offered: ['Soz'],
          approved: ['Soz'],
          other: '',
          status,
          mail: '',
          mailSince: 1,
          mailState: '',
          dropout: false,
          revision: 1,
          ...extra
        })
      ]);
    },
    eoi = async () => (await db.doc('reciterEOIs/' + R.eoiId('Ali', 'e1')).get()).data(),
    usage = async (now = noon) => (await S.usageRef(db, now).get()).data() || {},
    text = (key, more) =>
      S.send(
        db,
        { to: '+61400000001', text: 'Hello', key, service: 'reciters' },
        { ...smsOptions, now: noon, ...more }
      );
  try {
    await db.doc(S.SETTINGS).set({
      modules: { reciters: on },
      senderId: 'MWA',
      monthlyLimit: limit,
      coordinatorMobiles,
      revision: 1
    });
    await work({ db, sms, mails, run, add, eoi, usage, text });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
test('a message is sent once, whatever happened the first time', options, () =>
  setup(async ({ db, sms, text, usage }) => {
    assert.equal((await text('a')).state, 'sent');
    assert.equal((await text('a')).state, 'sent');
    const both = await Promise.all([text('b'), text('b')]);
    assert.ok(both.some((row) => row.state === 'sent'));
    assert.equal(sms.sent.length, 2);
    sms.mode = 'timeout';
    assert.equal((await text('c')).state, 'check');
    sms.mode = 'ok';
    assert.equal((await text('c')).state, 'check', 'it may have gone, so it is not repeated');
    assert.equal(sms.sent.length, 3);
    assert.equal((await usage()).parts, 3);
    // Their list shows it did go after all.
    sms.status = 'Delivered';
    await S.refresh(db, 'reciters', { now: noon, token: 'test-token', fetch: sms.fetch });
    assert.equal((await text('c')).state, 'sent');
    const kept = JSON.stringify(
      (await db.collection('_smsMessages').get()).docs.map((d) => d.data())
    );
    assert.doesNotMatch(kept, /400000001|Hello/, 'no number or words are kept');
  })
);
test('a refusal is not charged, and the reason is shown without the number', options, () =>
  setup(async ({ db, sms, text, usage }) => {
    sms.mode = 'refuse';
    assert.equal((await text('a')).state, 'failed');
    assert.deepEqual([(await usage()).parts, (await usage()).messages], [0, 0]);
    assert.equal((await Settings.view(db, noon)).usage.problem, 'Number [number] is not allowed');
    assert.equal((await text('x', { token: '' })).state, 'failed');
  })
);
test('the monthly limit stops SMS, tells the owner once, and email still goes', options, () =>
  setup(
    async ({ db, sms, run, add, eoi, text, mails }) => {
      await text('a');
      await add('approved', { mail: 'approved' });
      assert.deepEqual((await run()).sort(), ['admin@muhammadiwelfare.org.au', 'ali@example.org']);
      assert.match(mails.map((mail) => mail.subject).join(), /Monthly limit reached/);
      assert.equal(sms.sent.length, 1);
      assert.deepEqual([(await eoi()).smsState, (await eoi()).mailState], ['limit', 'sent']);
      assert.deepEqual(await run(), []);
      // A new month starts again.
      assert.equal((await text('b', { now: noon + 32 * DAY })).state, 'sent');
      assert.equal((await db.collection('_smsUsage').get()).size, 2);
    },
    { limit: 1 }
  )
);
test('a request to confirm goes by SMS and email, then shows delivery', options, () =>
  setup(async ({ db, sms, run, add, eoi, mails }) => {
    await add('approved', { mail: 'approved' });
    assert.deepEqual(await run(), ['ali@example.org']);
    assert.equal(sms.sent.length, 1);
    assert.deepEqual([sms.sent[0].recipient, sms.sent[0].sender_id], ['61400000001', 'MWA']);
    const token = /#r=([A-Za-z0-9_-]{22})$/.exec(sms.sent[0].message)[1];
    assert.ok(mails[0].body.includes('#r=' + token), 'the same link in both');
    assert.ok((await db.doc('_reciterLinks/' + R.hash(token)).get()).exists);
    assert.deepEqual([(await eoi()).smsState, (await eoi()).mailState], ['sent', 'sent']);
    sms.status = 'Delivered';
    assert.deepEqual(await run(), []);
    assert.equal((await eoi()).smsState, 'delivered');
    assert.equal(sms.sent.length, 1);
  })
);
test('an email that fails and is retried never sends a second SMS', options, () =>
  setup(async ({ db, sms, run, add }) => {
    await add('approved', { mail: 'approved' });
    await assert.rejects(
      N.run(db, {
        now: noon,
        send: async () => {
          throw Error('mail');
        },
        smsOptions: { token: 'test-token', fetch: sms.fetch }
      })
    );
    assert.deepEqual(await run(), ['ali@example.org']);
    assert.equal(sms.sent.length, 1);
  })
);
test('an unanswered request goes by both; an ordinary reminder by email only', options, () =>
  setup(async ({ sms, run, add, eoi }) => {
    await add('approved', { mail: 'reply' }, noon + DAY / 2);
    assert.deepEqual(await run(), ['ali@example.org']);
    assert.equal(sms.sent.length, 1);
    await add('going', { mail: 'soon', mailSince: 2 }, noon + DAY / 2);
    assert.deepEqual(await run(), ['ali@example.org']);
    assert.equal(sms.sent.length, 1);
    assert.equal((await eoi()).mail, '');
    // With no email, the text is the only message.
    await add('going', { mail: 'soon', mailSince: 3, noEmail: true, email: '' }, noon + DAY / 2);
    assert.deepEqual(await run(), []);
    assert.equal(sms.sent.length, 2);
  })
);
test('days away, someone with an email is not texted; a cancellation always is', options, () =>
  setup(async ({ sms, run, add }) => {
    await add('approved', { mail: 'approved' }, noon + 5 * DAY);
    assert.deepEqual(await run(), ['ali@example.org']);
    assert.equal(sms.sent.length, 0);
    await add(
      'pending',
      { mail: 'received', mailSince: 2, noEmail: true, email: '' },
      noon + 5 * DAY
    );
    assert.deepEqual(await run(), []);
    assert.match(sms.sent[0].message, /we have received your offer to recite/);
    // Moved from tomorrow to next week is urgent today.
    const was = { startAt: new Date(noon + DAY / 2).toISOString() };
    await add('approved', { mail: 'moved', mailSince: 3, was }, noon + 5 * DAY);
    await run();
    assert.equal(sms.sent.length, 2);
    const gone = { startAt: new Date(noon + 5 * DAY).toISOString(), title: 'Majlis' };
    await add('cancelled', { mail: 'cancelled', mailSince: 4, was: gone });
    await run();
    assert.match(sms.sent.at(-1).message, /cancelled: Majlis/);
  })
);
test(
  'at night a text and its email wait until morning; an email alone goes at once',
  options,
  async () => {
    const night = noon + 11 * 3600000;
    await setup(async ({ sms, run, add }) => {
      const was = { startAt: new Date(noon + 5 * DAY).toISOString(), title: 'Majlis' };
      await add('approved', { mail: 'approved' }, noon + 5 * DAY);
      assert.deepEqual(await run(night), ['ali@example.org'], 'no text is due');
      await add('cancelled', { mail: 'cancelled', mailSince: 2, was }, noon + 5 * DAY);
      assert.deepEqual(await run(night), []);
      assert.equal(sms.sent.length, 0);
      assert.deepEqual(await run(night + 13 * 3600000), ['ali@example.org']);
      assert.equal(sms.sent.length, 1);
    });
    await setup(
      async ({ sms, run, add, eoi }) => {
        await add('approved', { mail: 'approved' });
        assert.deepEqual(await run(night), ['ali@example.org']);
        assert.equal(sms.sent.length, 0);
        assert.equal((await eoi()).smsState, '');
      },
      { on: false }
    );
  }
);
test('a rejection sends nothing, and a late drop-out texts the coordinator', options, () =>
  setup(
    async ({ sms, run, add }) => {
      await add('rejected', { mail: 'approved' });
      assert.deepEqual(await run(), []);
      assert.equal(sms.sent.length, 0);
      const out = { dropout: true, answeredAt: '2027-01-01T00:00:00.000Z' };
      await add('not_going', out, noon + 5 * DAY);
      await run();
      assert.equal(sms.sent.length, 0, 'early drop-outs go by email only');
      await add('not_going', out, noon + DAY - 60000);
      await run();
      assert.deepEqual(
        sms.sent.map((row) => row.recipient),
        ['61400000009']
      );
      assert.match(sms.sent[0].message, /Ali is not going: Majlis/);
    },
    { coordinatorMobiles: ['+61400000009'] }
  )
);
test(
  'settings: stale saves are refused, audited without numbers, and a test SMS works',
  options,
  () =>
    setup(
      async ({ db, sms, run }) => {
        const input = {
          modules: { reciters: true },
          senderId: 'MWA',
          monthlyLimit: 50,
          coordinatorMobiles: ['0400 000 009'],
          revision: 1
        };
        assert.equal((await Settings.save(db, owner, input)).modules[0].on, true);
        await assert.rejects(Settings.save(db, owner, input), { status: 409 });
        await Settings.save(db, owner, { ...input, modules: {}, revision: 2 });
        const now = Date.now();
        assert.equal(
          (await Settings.test(db, owner, { mobile: '0400000005' })).test.state,
          'waiting'
        );
        await assert.rejects(Settings.test(db, owner, { mobile: '0400000005' }), { status: 429 });
        await run(now);
        await run(now);
        assert.deepEqual(
          sms.sent.map((row) => row.recipient),
          ['61400000005'],
          'the test works while the switch is off'
        );
        const saved = (await db.doc(S.SETTINGS).get()).data();
        assert.deepEqual([saved.test.state, saved.test.to], ['sent', undefined]);
        const log = JSON.stringify(
          (await db.collection('auditLog').get()).docs.map((d) => d.data())
        );
        assert.doesNotMatch(log, /4000000/);
      },
      { on: false }
    )
);
