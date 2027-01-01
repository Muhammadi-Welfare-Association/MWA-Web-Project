const test = require('node:test'),
  assert = require('node:assert/strict');
const B = require('./aalim-board'),
  K = require('./mwa-ai-aalim'),
  A = require('./mwa-ai'),
  Settings = require('./mwa-ai-settings');
const NOW = Date.parse('2027-01-01T01:00:00Z'),
  DAY = 86400000;
const ORIGIN = 'https://refreshed.muhammadiwelfare.org.au';
// A small copy of the database: documents by path, simple filters, and transactions in order.
function database(saved = {}) {
  const data = new Map(Object.entries(saved));
  let next = 0;
  const snap = (path) => ({
    exists: data.has(path),
    id: path.split('/').at(-1),
    ref: doc(path),
    data: () => data.get(path)
  });
  const doc = (path) => ({
    path,
    get: async () => snap(path),
    set: async (value) => void data.set(path, value)
  });
  const collection = (name, tests = []) => ({
    doc: (id = 'auto' + ++next) => doc(name + '/' + id),
    where: (field, op, value) =>
      collection(name, [
        ...tests,
        (d) => (op === '==' ? d[field] === value : field in d && d[field] <= value)
      ]),
    limit: () => collection(name, tests),
    orderBy: () => collection(name, tests),
    get: async () => ({
      docs: [...data.keys()]
        .filter((p) => p.startsWith(name + '/') && tests.every((t) => t(data.get(p))))
        .map(snap)
    })
  });
  const writes = {
    set: (ref, value) => data.set(ref.path, value),
    create: (ref, value) => {
      assert(!data.has(ref.path), 'already there');
      data.set(ref.path, value);
    },
    update: (ref, value) => data.set(ref.path, { ...data.get(ref.path), ...value }),
    delete: (ref) => data.delete(ref.path)
  };
  return {
    data,
    doc,
    collection,
    all: (name) => [...data].filter(([p]) => p.startsWith(name + '/')).map(([, d]) => d),
    batch: () => ({ ...writes, commit: async () => {} }),
    runTransaction: async (fn) => fn({ ...writes, get: (ref) => ref.get() })
  };
}
let visitors = 0;
const ask = (db, question, more = {}) =>
  B.submit(db, { question, followsSistani: true, identity: 'visitor-' + ++visitors, ...more }, NOW);
const aalim = { uid: 'a', email: B.AALIM_EMAIL };
const answer = (number, revision = 0, more = {}) => ({
  action: 'publish',
  number,
  revision,
  question: 'May I pray on a plane seat?',
  answer: 'Sample answer.',
  topic: 'Prayer',
  scholar: 'Ayatullah Sistani',
  reference: '',
  ...more
});
test('a question is kept without contact details, numbered, and never saved twice', async () => {
  const db = database();
  const first = await ask(db, 'May I pray on a plane seat? Call 0400 000 000 or a@b.org');
  assert.deepEqual(first, { number: 1001, already: false });
  const [saved] = db.all(B.QUESTIONS);
  assert.equal(
    saved.question,
    'May I pray on a plane seat? Call [number removed] or [email removed]'
  );
  assert(!JSON.stringify([...db.data]).includes('visitor-'), 'the address is never stored');
  assert.equal(saved.deleteAfter, new Date(NOW + 90 * DAY).toISOString());
  await ask(db, 'Is fish halal?');
  assert.deepEqual(await ask(db, '  is FISH halal '), { number: 1002, already: true });
  assert.equal(db.all(B.QUESTIONS).length, 2);
});
test('a script cannot flood the Aalim: a pause, and limits per visitor, per day and in waiting', async () => {
  const db = database(),
    at = (minutes, identity, question = 'Question at ' + minutes + identity) =>
      B.submit(db, { question, followsSistani: true, identity }, NOW + minutes * 60000);
  await at(0, 'one');
  await assert.rejects(at(0.5, 'one'), { status: 429 });
  for (let i = 1; i < B.LIMITS.visitor; i++) await at(i, 'one');
  await assert.rejects(at(30, 'one'), { status: 429 });
  for (let i = B.LIMITS.visitor; i < B.LIMITS.day; i++) await at(31, 'other' + i);
  await assert.rejects(at(32, 'new'), { status: 429 });
  assert.equal(db.all(B.QUESTIONS).length, B.LIMITS.day);
  for (let i = B.LIMITS.day; i < B.LIMITS.waiting; i++)
    db.data.set(B.QUESTIONS + '/x' + i, { status: 'waiting', key: 'x' + i });
  await assert.rejects(at(1440 * 2, 'later'), { status: 429 });
});
test('only published answers are public, without anything private', async () => {
  const db = database();
  await ask(db, 'May I pray on plane seats?');
  assert.deepEqual(await B.published(db), []);
  const after = await B.change(db, aalim, answer(1001), NOW);
  assert.deepEqual([after.waiting.length, after.published.length], [0, 1]);
  const [item] = await B.published(db);
  assert.deepEqual(Object.keys(item).sort(), [
    'answer',
    'number',
    'publishedAt',
    'question',
    'reference',
    'scholar',
    'topic',
    'updatedAt'
  ]);
  assert.equal(db.all(B.QUESTIONS)[0].deleteAfter, undefined, 'a published answer stays');
  const off = await B.change(db, aalim, { action: 'off', number: 1001, revision: 1 }, NOW);
  assert.equal(off.off.length, 1);
  assert.deepEqual(await B.published(db), []);
  const notes = db.all('auditLog');
  assert.deepEqual(
    notes.map((n) => n.action),
    ['aalim_board.published', 'aalim_board.taken_off']
  );
  assert(!JSON.stringify(notes).includes('plane'));
});
test('an answer needs its parts, and an older copy of the page cannot overwrite it', async () => {
  const db = database();
  await ask(db, 'May I pray on plane seats?');
  for (const wrong of [
    { answer: ' ' },
    { question: '' },
    { topic: 'Cars' },
    { scholar: '' },
    { reference: 'http://example.org' },
    { reference: 'javascript:alert(1)' },
    { reference: 'https://user:pw@example.org' }
  ])
    await assert.rejects(B.change(db, aalim, answer(1001, 0, wrong), NOW), { status: 400 });
  await B.change(db, aalim, answer(1001), NOW);
  await assert.rejects(B.change(db, aalim, answer(1001), NOW), { status: 409 });
  await assert.rejects(B.change(db, aalim, answer(999), NOW), { status: 404 });
});
test('an answer can be saved privately and published later; a discarded question never comes back', async () => {
  const db = database();
  await ask(db, 'May I pray on plane seats?');
  const draft = answer(1001, 0, { action: 'save', topic: '', answer: 'Half an answer' });
  const saved = await B.change(db, aalim, draft, NOW + DAY);
  assert.deepEqual([saved.waiting[0].answer, saved.published.length], ['Half an answer', 0]);
  assert.deepEqual(await B.published(db), []);
  assert.equal(saved.waiting[0].deleteAfter, new Date(NOW + 91 * DAY).toISOString());
  await B.change(db, aalim, answer(1001, 1), NOW);
  assert.equal((await B.published(db)).length, 1);
  await assert.rejects(B.change(db, aalim, { ...draft, revision: 2 }, NOW), { status: 400 });
  const { number } = await ask(db, 'What colour is the moon cheese?');
  const gone = await B.change(db, aalim, { action: 'off', number, revision: 0 }, NOW);
  assert.deepEqual([gone.waiting.length, gone.off.length], [0, 1]);
  assert.equal((await ask(db, 'What colour is the moon cheese?')).already, true);
  assert.equal((await B.desk(db)).waiting.length, 0);
  assert.equal(db.all('auditLog').at(-1).action, 'aalim_board.discarded');
});
test('unanswered and unpublished questions go after 90 days; published ones stay', async () => {
  const db = database();
  await ask(db, 'First question here');
  await ask(db, 'Second question here');
  await B.change(db, aalim, answer(1002), NOW);
  assert.equal(await B.cleanup(db, NOW + 89 * DAY), 0);
  assert.equal(await B.cleanup(db, NOW + 90 * DAY), 1);
  assert.deepEqual(
    db.all(B.QUESTIONS).map((q) => q.number),
    [1002]
  );
});
test('one email an hour says that questions wait, without repeating them', async () => {
  const db = database(),
    mail = [],
    send = async (m) => mail.push(m);
  assert.equal(await B.notify(db, send, { now: NOW }), 0);
  await ask(db, 'A private looking question');
  assert.equal(await B.notify(db, send, { now: NOW }), 1);
  await ask(db, 'Another question');
  assert.equal(await B.notify(db, send, { now: NOW + 60000 }), 0);
  assert.equal(await B.notify(db, send, { now: NOW + 3600000 }), 1);
  assert.equal(await B.notify(db, send, { now: NOW + 9000000 }), 0);
  assert.equal(mail.length, 2);
  assert(mail.every((m) => m.to === B.AALIM_EMAIL && !/private looking|Another/.test(m.body)));
  await ask(db, 'A third question');
  const failing = async () => {
    throw Error('mail');
  };
  await assert.rejects(B.notify(db, failing, { now: NOW + 9000000 }));
  assert.equal(await B.notify(db, send, { now: NOW + 9000000 }), 1, 'tried again');
});
async function call(db, { path = '/api/aalim-board/desk', method = 'GET', token, body, headers }) {
  const res = { code: 200, set() {} };
  res.status = (code) => ((res.code = code), res);
  res.json = (value) => ((res.body = value), res);
  const sent = { Authorization: token && 'Bearer x', Origin: ORIGIN, ...headers };
  await B.handle({ path, method, body, get: (name) => sent[name], is: () => true }, res, {
    db,
    origins: new Set([ORIGIN]),
    getAuth: () => ({
      verifyIdToken: async (_, revoked) => {
        assert.equal(revoked, true);
        return token;
      }
    })
  });
  return res;
}
const GOOGLE = {
  uid: 'a',
  email: B.AALIM_EMAIL,
  email_verified: true,
  firebase: { sign_in_provider: 'google.com' }
};
const OWNER = { ...GOOGLE, uid: 'w', email: 'admin@muhammadiwelfare.org.au' };
test('only the Resident Aalim and the Super Admin, signed in with Google, open the private page', async () => {
  const db = database();
  await ask(db, 'May I pray on plane seats?');
  assert.equal((await call(db, { token: GOOGLE })).body.waiting.length, 1);
  assert.equal((await call(db, {})).code, 401);
  for (const token of [
    { ...GOOGLE, email: 'events@muhammadiwelfare.org.au' },
    { ...OWNER, email_verified: false },
    { ...OWNER, firebase: { sign_in_provider: 'password' } },
    { ...GOOGLE, email: 'aalim@muhammadiwelfare.org.au.evil.org' },
    { ...GOOGLE, email_verified: false },
    { ...GOOGLE, firebase: { sign_in_provider: 'password' } },
    { ...GOOGLE, firebase: { sign_in_provider: 'custom' } }
  ])
    for (const method of ['GET', 'POST'])
      assert.equal((await call(db, { token, method, body: answer(1001) })).code, 403);
  const other = { token: GOOGLE, method: 'POST', body: answer(1001) };
  assert.equal((await call(db, { ...other, headers: { Origin: 'https://evil.org' } })).code, 403);
  assert.equal((await call(db, other)).body.published[0].changedBy, 'aalim');
  const edit = { token: OWNER, method: 'POST', body: answer(1001, 1, { answer: 'Edited.' }) };
  const edited = (await call(db, edit)).body.published[0];
  assert.deepEqual([edited.answer, edited.changedBy], ['Edited.', 'admin']);
  assert.equal(db.all('auditLog').at(-1).userEmail, OWNER.email);
  assert(!('changedBy' in (await B.published(db))[0]));
});
test('the public board shows nothing while it is switched off', async () => {
  const db = database();
  await ask(db, 'May I pray on plane seats?');
  await B.change(db, aalim, answer(1001), NOW);
  const open = () => call(db, { path: '/api/aalim-board' });
  assert.deepEqual([(await open()).body.enabled, (await open()).body.items.length], [false, 0]);
  db.data.set(Settings.PATH, { enabled: true, aalimBoardEnabled: true });
  assert.equal((await open()).body.items.length, 1);
});
test('only the Super Admin may switch the board', async () => {
  const officer = { uid: 'o', token: { email: 'x@example.org', email_verified: true } },
    owner = { uid: 'w', token: { email: 'admin@muhammadiwelfare.org.au', email_verified: true } };
  const db = database({
    'users/o': { role: 'admin', email: 'x@example.org', modules: ['tools-automation'] },
    'users/w': { role: 'admin', email: 'admin@muhammadiwelfare.org.au' }
  });
  const on = { enabled: true, voiceEnabled: false, aalimBoardEnabled: true, revision: 0 };
  await assert.rejects(Settings.save(db, officer, on, NOW), { status: 403 });
  assert.equal((await Settings.save(db, owner, on, NOW)).aalimBoardEnabled, true);
  assert.equal(db.all('auditLog')[0].action, 'khadim.aalim_board_enabled');
});
test('only a plain yes sends a question', () => {
  for (const yes of ['Yes', 'yes please', 'Yes, send it', 'ok send', 'جی ہاں', 'ji haan bhej dein'])
    assert.equal(K.consent(yes), 'yes', yes);
  for (const no of ['No', 'no thank you', 'جی نہیں', 'nahi']) assert.equal(K.consent(no), 'no', no);
  for (const other of [
    "please don't",
    'ok but what about fasting',
    'please explain',
    'Yes?',
    'yes but change the words',
    ''
  ])
    assert.equal(K.consent(other), '', other);
});
// Khadim, with the board on, a fixed Sistani.org result and scripted AI replies.
async function khadim(
  data,
  { say = 'missing', found = {}, verdict = {}, summary, on = true, items = [], db } = {}
) {
  db ||= database();
  db.data.set(Settings.PATH, { enabled: true, sistaniEnabled: true, aalimBoardEnabled: on });
  for (const item of items)
    db.data.set(B.QUESTIONS + '/' + item.number, {
      status: 'published',
      publishedAt: '1',
      ...item
    });
  const calls = { ai: [], sistani: 0 };
  const reply = await A.handle(
    { app: {}, data, rawRequest: { ip: 'synthetic' } },
    {
      db,
      env: {
        MWA_AI_ENABLED: 'true',
        GCLOUD_PROJECT: 'x',
        MWA_AI_MODEL: 'gemini-x',
        MWA_AI_LOCATION: 'global'
      },
      token: async () => 'x',
      now: () => new Date(NOW),
      sistani: async () => {
        calls.sistani += 1;
        return say === 'answer' ? { text: 'From Sistani.', sources: [] } : { say };
      },
      generateAnswer: async ({ system, input }) => {
        calls.ai.push({ system, input });
        if (system.includes('BOARD:'))
          return JSON.stringify({
            personal: false,
            question: data.expect || 'Is it allowed?',
            same: [],
            ...found
          });
        if (system.includes('ANSWER was written')) return JSON.stringify({ text: summary });
        if (system.startsWith('You check'))
          return JSON.stringify({
            points: [
              {
                n: 1,
                match: 'same',
                faithful: true,
                precautionLost: false,
                sides: [{ ruling: 'a', reply: 'a', agrees: true }],
                ...verdict
              }
            ]
          });
        return JSON.stringify({
          religious: true,
          language: 'en',
          lookups: [],
          answer: '',
          destinationIds: []
        });
      }
    }
  );
  return { reply, calls, db };
}
const follows = { state: 'follows' };
const ITEM = {
  number: 1001,
  question: 'May I pray on a plane?',
  answer: 'You may, when you can face the qibla.',
  scholar: 'Ayatullah Sistani',
  topic: 'Prayer',
  reference: ''
};
test('Khadim offers to send what Sistani.org does not answer, and sends only after yes', async () => {
  const first = await khadim(
    { message: 'What about a plane?', taqleed: follows },
    { found: { question: 'May I pray on a plane?' } }
  );
  assert.match(first.reply.answer, /could not find a clear answer.*May I pray on a plane\?/s);
  assert.deepEqual(first.reply.taqleed, {
    state: 'follows',
    step: 'send',
    question: 'May I pray on a plane?'
  });
  assert.equal(first.db.all(B.QUESTIONS).length, 0, 'nothing is saved before a yes');
  const no = await khadim({ message: 'No', taqleed: first.reply.taqleed });
  assert.equal(no.db.all(B.QUESTIONS).length, 0);
  assert.match(no.reply.answer, /have not sent anything/);
  const yes = await khadim({ message: 'Yes', taqleed: first.reply.taqleed });
  assert.equal(yes.calls.ai.length, 0);
  assert.match(yes.reply.answer, /number is 1001/);
  assert.deepEqual(yes.reply.taqleed, follows);
  assert.equal(yes.db.all(B.QUESTIONS)[0].question, 'May I pray on a plane?');
  const again = await khadim({ message: 'Is fish halal?', taqleed: first.reply.taqleed });
  assert.equal(again.db.all(B.QUESTIONS).length, 0, 'another question is not a yes');
  assert.notEqual(again.reply.taqleed.step, 'taqleed', 'taqleed is not asked twice');
});
test('Sistani.org comes first; then the board, only when the check says it is the same', async () => {
  const data = { message: 'Can I pray on a plane?', taqleed: follows },
    found = { same: [1001] },
    items = [ITEM];
  const sistani = await khadim(data, { say: 'answer', found, items });
  assert.match(sistani.reply.answer, /From Sistani\./);
  assert(!sistani.reply.answer.includes('qibla'));
  const board = await khadim(data, { found, items });
  assert.match(board.reply.answer, /Resident Aalim has answered.*According to Ayatullah Sistani/);
  assert(board.reply.answer.includes(ITEM.answer));
  assert.equal(board.reply.links[0].href, '/aalim-board/?q=1001');
  const similar = await khadim(data, { found, items, verdict: { match: 'similar' } });
  assert.equal(similar.reply.taqleed.step, 'send');
  assert(!similar.reply.answer.includes('qibla'));
});
test('an answer in another language is a checked summary, or his own words', async () => {
  const data = { message: 'Can I pray on a plane?', taqleed: follows },
    items = [{ ...ITEM, answer: 'اگر قبلہ رخ ہو سکیں تو جائز ہے۔' }],
    found = { same: [1001] },
    summary = 'It is allowed if you can face the qibla.';
  const good = await khadim(data, { found, items, summary });
  assert(good.reply.answer.includes(summary) && /in short/.test(good.reply.answer));
  const changed = await khadim(data, { found, items, summary, verdict: { faithful: false } });
  assert(changed.reply.answer.includes(items[0].answer) && !changed.reply.answer.includes(summary));
});
test('personal questions are never offered to the board', async () => {
  const data = { message: 'My husband left me, am I divorced?', taqleed: follows };
  for (const more of [
    { found: { personal: true } },
    { found: { personal: undefined } },
    { say: 'personal' }
  ]) {
    const { reply } = await khadim(data, more);
    assert.match(reply.answer, /own circumstances/);
    assert.equal(reply.taqleed.step, undefined);
  }
});
test('someone who does not follow Ayatullah Sistani is offered the board', async () => {
  const question = 'May I pray on a plane?';
  const offered = await khadim({ message: 'No', taqleed: { step: 'offer', question } });
  assert.deepEqual(offered.reply.taqleed, { step: 'board', question });
  const declined = await khadim({ message: 'No', taqleed: offered.reply.taqleed });
  assert.deepEqual(declined.reply.taqleed, { state: 'declined' });
  const none = await khadim({ message: 'Yes', taqleed: offered.reply.taqleed });
  assert.equal(none.calls.sistani, 0);
  assert.equal(none.reply.taqleed.step, 'send');
  const sent = await khadim({ message: 'Yes', taqleed: none.reply.taqleed });
  assert.equal(sent.db.all(B.QUESTIONS)[0].followsSistani, false);
  assert.deepEqual(sent.reply.taqleed, { state: 'board' });
});
test('with the board off, Khadim works as before', async () => {
  const off = { on: false };
  const missing = await khadim({ message: 'x y z?', taqleed: follows }, off);
  assert.match(missing.reply.answer, /Please ask our Resident Aalim/);
  assert.equal(missing.calls.ai.length, 1);
  const no = await khadim({ message: 'No', taqleed: { step: 'offer', question: 'x?' } }, off);
  assert.deepEqual(no.reply.taqleed, { state: 'declined' });
  const late = await khadim(
    { message: 'Yes', taqleed: { ...follows, step: 'send', question: 'x?' } },
    off
  );
  assert.equal(late.db.all(B.QUESTIONS).length, 0);
});
test('a visitor can ask directly: browser check, clear agreement and the same limits', async () => {
  const db = database();
  db.data.set(Settings.PATH, { enabled: true, aalimBoardEnabled: true });
  const body = { question: 'May I pray on a plane seat?', follows: 'other', agreed: true };
  const post = async (change = {}, more = {}) => {
    const res = { code: 200, set() {} };
    res.status = (code) => ((res.code = code), res);
    res.json = (value) => ((res.body = value), res);
    await B.handle(
      {
        path: '/api/aalim-board/ask',
        method: 'POST',
        body: { ...body, ...change },
        get: (name) => ({ Origin: more.origin || ORIGIN, 'X-Firebase-AppCheck': 'good' })[name],
        is: () => true,
        ip: '203.0.113.9',
        headers: {},
        socket: {}
      },
      res,
      {
        db,
        origins: new Set([ORIGIN]),
        verifyAppCheck: async () => {
          if (more.bot) throw Object.assign(Error('check'), { status: 403 });
        }
      }
    );
    return res;
  };
  for (const [change, more, code] of [
    [{}, { bot: true }, 403],
    [{}, { origin: 'https://evil.org' }, 403],
    [{ agreed: false }, {}, 400],
    [{ agreed: 'true' }, {}, 400],
    [{ follows: '' }, {}, 400],
    [{ website: 'https://spam.example' }, {}, 400],
    [{ question: 'a@b.org' }, {}, 400],
    [{ question: 'x'.repeat(501) }, {}, 400]
  ])
    assert.equal((await post(change, more)).code, code, JSON.stringify([change, more]));
  assert.equal(db.all(B.QUESTIONS).length, 0);
  const sent = await post();
  assert.deepEqual([sent.code, sent.body], [200, { number: 1001, already: false }]);
  assert.equal(db.all(B.QUESTIONS)[0].followsSistani, false);
  assert.equal((await post()).body.already, true);
  db.data.set(Settings.PATH, { enabled: true, aalimBoardEnabled: false });
  assert.equal((await post({ question: 'Another question?' })).code, 409);
  assert.equal((await call(db, { path: '/api/aalim-board/status' })).body.enabled, false);
});
