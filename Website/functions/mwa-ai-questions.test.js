const test = require('node:test'),
  assert = require('node:assert/strict');
const Q = require('./mwa-ai-questions'),
  A = require('./mwa-ai');
const NOW = Date.parse('2026-12-26T01:00:00Z');
const day = (n) => new Date(NOW - n * 86400000).toISOString();
// Holds documents by collection, with the few query steps this module uses.
function database(settings = {}, saved = {}) {
  const store = new Map(Object.entries(saved)),
    audit = [];
  let next = 0;
  const query = (test = () => true) => ({
    where: (field, op, value) =>
      query((d) => test(d) && (op === '<' ? d[field] < value : d[field] >= value)),
    orderBy: () => query(test),
    limit: () => query(test),
    get: async () => ({
      size: 0,
      docs: [...store]
        .filter(([, d]) => test(d))
        .sort((a, b) => (a[1].at < b[1].at ? 1 : -1))
        .map(([id, d]) => ({ id, ref: { id }, data: () => d }))
    })
  });
  const doc = (path) => ({
    path,
    get: async () => ({
      exists: path === '_mwaAiSettings/main',
      data: () => ({ enabled: true, ...settings })
    })
  });
  return {
    store,
    audit,
    doc,
    collection: (name) =>
      name === Q.QUESTIONS
        ? {
            ...query(),
            doc: (id = 'q' + ++next) => ({ id, create: async (d) => store.set(id, d) })
          }
        : { ...query(() => false), doc: () => ({ audit: true }) },
    batch: () => {
      const gone = [];
      return {
        delete: (ref) => gone.push(ref.id),
        commit: async () => gone.forEach((id) => store.delete(id))
      };
    },
    runTransaction: async (fn) =>
      fn({
        get: async (ref) => ({ exists: store.has(ref.id), data: () => store.get(ref.id) }),
        set() {},
        delete: (ref) => store.delete(ref.id),
        create: (ref, d) => audit.push(d)
      })
  };
}
const plan = (over = {}) =>
  JSON.stringify({
    religious: false,
    language: 'en',
    lookups: [],
    answer: 'Welcome.',
    destinationIds: [],
    ...over
  });
async function ask(db, data, more = {}) {
  return A.handle(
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
      generateAnswer: async () => more.raw || plan(),
      ...more
    }
  );
}
test('email addresses and phone numbers are removed; ordinary figures stay', () => {
  assert.equal(
    Q.clean('Call me on 0400 000 000 or a.b@example.org  please'),
    'Call me on [number removed] or [email removed] please'
  );
  assert.equal(Q.clean('میرا نمبر ۰۴۰۰ ۰۰۰ ۰۰۰ ہے'), 'میرا نمبر [number removed] ہے');
  assert.equal(Q.clean('+61 (4) 0000-0000'), '[number removed]');
  assert.equal(
    Q.clean('Is Clause 21.3 for 150 guests at 7:30 on 24/12/2026?'),
    'Is Clause 21.3 for 150 guests at 7:30 on 24/12/2026?'
  );
  assert.equal(Q.clean('x'.repeat(900)).length, 500);
});
test('a question is kept only when the switch is on and the chat showed the notice', async () => {
  for (const [on, noticed, count] of [
    [true, true, 1],
    [true, false, 0],
    [false, true, 0]
  ]) {
    const db = database({ questionsEnabled: on });
    await ask(db, { message: 'What are the hall rules?', ...(noticed && { noticed: true }) });
    assert.equal(db.store.size, count);
  }
});
test('only the words, the time and the result are kept', async () => {
  const db = database({ questionsEnabled: true });
  await ask(db, { message: 'Hello, I am on 0400 000 000', noticed: true });
  assert.deepEqual(
    [...db.store.values()],
    [
      {
        question: 'Hello, I am on [number removed]',
        result: 'answered',
        spoken: false,
        at: new Date(NOW).toISOString()
      }
    ]
  );
});
test('results: may not be answered, not found, sent to the Aalim, and a failure', async () => {
  const db = database({ questionsEnabled: true, sistaniEnabled: true }),
    results = () => [...db.store.values()].map((d) => [d.question, d.result]);
  const religious = plan({ religious: true, answer: '' });
  await ask(
    db,
    { message: 'a?', noticed: true },
    { raw: plan({ answer: 'I don’t have that information.' }) }
  );
  // The question about taqleed is not kept; the visitor's own question is, once answered.
  await ask(db, { message: 'b?', noticed: true }, { raw: religious });
  assert.equal(db.store.size, 1);
  await ask(
    db,
    { message: 'Yes', noticed: true, taqleed: { step: 'taqleed', question: 'b?' } },
    { sistani: async () => ({ say: 'missing' }) }
  );
  await ask(
    db,
    { message: 'c?', noticed: true, taqleed: { state: 'declined' } },
    { raw: religious }
  );
  await assert.rejects(
    ask(
      db,
      { message: 'd?', noticed: true },
      {
        generateAnswer: async () => {
          throw Error('down');
        }
      }
    )
  );
  assert.deepEqual(results(), [
    ['a?', 'unsure'],
    ['b?', 'not_found'],
    ['c?', 'aalim'],
    ['d?', 'problem']
  ]);
});
test('a storage problem never breaks the reply', async () => {
  const db = database({ questionsEnabled: true }),
    collection = db.collection;
  db.collection = (name) =>
    name === Q.QUESTIONS
      ? {
          doc: () => ({
            create: async () => {
              throw Error('full');
            }
          })
        }
      : collection(name);
  assert.equal((await ask(db, { message: 'Hello', noticed: true })).answer, 'Welcome.');
});
test('questions are deleted after 30 days and never shown after that', async () => {
  const db = database(
    {},
    { old: { question: 'o', at: day(31) }, recent: { question: 'n', at: day(29) } }
  );
  assert.equal(await Q.cleanup(db, NOW), 1);
  assert.deepEqual([...db.store.keys()], ['recent']);
  assert.equal(await Q.cleanup(db, NOW), 0);
});
test('the list needs Tools & Automation access', async () => {
  const Store = require('./community-store'),
    real = Store.requireAccess,
    asked = [];
  const db = database(
    {},
    {
      a: { question: 'Private words', result: 'answered', spoken: false, at: day(1) },
      old: { question: 'x', at: day(40) }
    }
  );
  try {
    Store.requireAccess = async (d, actor, modules) => {
      asked.push(modules);
      if (actor.uid !== 'officer') throw Object.assign(Error('no'), { status: 403 });
    };
    await assert.rejects(Q.view(db, { uid: 'visitor' }, NOW), /no/);
    await assert.rejects(Q.remove(db, { uid: 'visitor' }, { remove: 'a' }, NOW), /no/);
    assert.equal(db.store.size, 2);
    assert.deepEqual(
      (await Q.view(db, { uid: 'officer' }, NOW)).questions.map((q) => q.id),
      ['a']
    );
    await assert.rejects(Q.remove(db, { uid: 'officer' }, { remove: '../x' }, NOW), /Choose/);
    await Q.remove(db, { uid: 'officer' }, { remove: 'a' }, NOW);
    assert(!db.store.has('a'));
    assert.equal(db.audit[0].action, 'khadim.question_deleted');
    assert(!JSON.stringify(db.audit).includes('Private words'));
    assert(asked.every((m) => m.join() === 'tools-automation'));
  } finally {
    Store.requireAccess = real;
  }
});
