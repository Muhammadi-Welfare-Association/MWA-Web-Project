const test = require('node:test'),
  assert = require('node:assert/strict');
const T = require('./test-data'),
  E = require('./registration-response-email'),
  M = require('./niaz-model');
const FORM = '00000000-0000-4000-8000-000000000001',
  OWNER = { uid: 'o', email: 'admin@muhammadiwelfare.org.au' };
// Documents by path, with the queries this service uses. A failed transaction writes nothing.
function database(start = {}) {
  const records = new Map(Object.entries(start)),
    versions = new Map();
  let clock = 1,
    next = 0;
  for (const path of records.keys()) versions.set(path, clock++);
  const value = (data, field) => field.split('.').reduce((at, key) => at?.[key], data);
  const snap = (path) => ({
    exists: records.has(path),
    id: path.split('/').at(-1),
    ref: doc(path),
    updateTime: { seconds: versions.get(path), nanoseconds: 0 },
    data: () => structuredClone(records.get(path))
  });
  const doc = (path) => ({
    path,
    id: path.split('/').at(-1),
    get: async () => snap(path),
    collection: (name) => collection(path + '/' + name)
  });
  function query(parent, filters = [], order = null, max = Infinity) {
    const self = {
      where: (field, op, wanted) => query(parent, [...filters, [field, op, wanted]], order, max),
      orderBy: (field, direction) => query(parent, filters, [field, direction], max),
      limit: (count) => query(parent, filters, order, count),
      get: async () => {
        let docs = [...records.keys()]
          .filter((path) => path.slice(0, path.lastIndexOf('/')) === parent)
          .sort()
          .map(snap)
          .filter((s) =>
            filters.every(([field, op, wanted]) => {
              const have = value(s.data(), field);
              if (have === undefined) return false;
              if (op === '==') return have === wanted;
              if (op === 'array-contains') return have.includes(wanted);
              return op === '>=' ? have >= wanted : op === '<=' ? have <= wanted : have < wanted;
            })
          );
        if (order && order[0] !== '__name__') {
          docs = docs
            .filter((s) => value(s.data(), order[0]) !== undefined)
            .sort((a, b) => (value(a.data(), order[0]) < value(b.data(), order[0]) ? -1 : 1));
          if (order[1] === 'desc') docs.reverse();
        }
        docs = docs.slice(0, max);
        return { docs, size: docs.length, empty: !docs.length };
      }
    };
    return self;
  }
  const collection = (path) => ({
    ...query(path),
    doc: (id = 'auto' + ++next) => doc(path + '/' + id),
    add: async (data) => put(path + '/auto' + ++next, data)
  });
  const put = (path, data) => {
    records.set(path, data);
    versions.set(path, clock++);
  };
  return {
    records,
    put,
    doc,
    collection,
    recursiveDelete: async (ref) => {
      for (const path of [...records.keys()])
        if (path === ref.path || path.startsWith(ref.path + '/')) records.delete(path);
    },
    runTransaction: async (work) => {
      const writes = [];
      const result = await work({
        get: async (at) => {
          assert.equal(writes.length, 0, 'all reads come before writes');
          return at.get();
        },
        create: (ref, data) => {
          if (records.has(ref.path)) throw Error('already exists ' + ref.path);
          writes.push([ref.path, data]);
        },
        set: (ref, data) => writes.push([ref.path, data]),
        update: (ref, data) => writes.push([ref.path, { ...records.get(ref.path), ...data }]),
        delete: (ref) => writes.push([ref.path])
      });
      for (const [path, data] of writes)
        if (data === undefined) records.delete(path);
        else put(path, data);
      return result;
    }
  };
}
const response = (more = {}) => ({
  reference: 'MWA-R-1',
  formTitle: 'School',
  createdAt: '2026-12-20T01:00:00.000Z',
  fields: [{ id: 'n', type: 'text', label: 'Name' }],
  answers: { n: 'Test Child' },
  attachments: {},
  ...more
});
const file = (name) => ({ key: `registration-attachments/${FORM}/r/${name}`, name });
const saved = (db, except = /^(auditLog|_testData)/) =>
  Object.fromEntries([...db.records].filter(([path]) => !except.test(path)).sort());
async function del(db, module, ids, more = {}) {
  const { items } = await T.preview(db, { module, ids });
  return T.remove(db, OWNER, {
    module,
    ids,
    digests: Object.fromEntries(items.map((item) => [item.id, item.digest])),
    reason: 'Testing the form',
    confirm: 'DELETE',
    ...more
  });
}
const binId = async (db) => (await T.bin(db)).items[0].id;

test('a response goes to the bin, comes back the same, and never sends its email again', async () => {
  const path = `registrationForms/${FORM}/responses/r1`,
    db = database({
      ['registrationForms/' + FORM]: { title: 'School', notifyEmails: ['a@b.org'] },
      [path]: response(),
      [`registrationForms/${FORM}/responses/r2`]: response({ reference: 'MWA-R-2' })
    }),
    before = saved(db);
  assert.deepEqual((await del(db, 'responses', [FORM + '__r1'])).results, [
    { id: FORM + '__r1', ok: true }
  ]);
  assert(!db.records.has(path));
  assert(db.records.has(`registrationForms/${FORM}/responses/r2`), 'others are untouched');
  const [entry] = (await T.bin(db)).items;
  assert.equal(entry.name, 'Test Child');
  assert.equal(Date.parse(entry.purgeAt) - Date.parse(entry.deletedAt), 30 * 86400000);
  const log = [...db.records].filter(([p]) => p.startsWith('auditLog/')).map(([, d]) => d);
  assert.equal(log[0].reference, 'MWA-R-1');
  assert.doesNotMatch(JSON.stringify(log), /Test Child/, 'the history holds no names');
  await T.restore(db, OWNER, { id: entry.id });
  const { restoredAt, ...back } = db.records.get(path);
  assert(restoredAt);
  assert.deepEqual(back, before[path]);
  assert.equal((await T.bin(db)).items.length, 0);
  const send = () => assert.fail('no email');
  assert.deepEqual(await E.deliver(db, FORM, 'r1', { send }), { skipped: 'restored' });
});

test('DELETE, a reason and an unchanged record are all required', async () => {
  const id = FORM + '__r1',
    path = `registrationForms/${FORM}/responses/r1`,
    db = database({ ['registrationForms/' + FORM]: { title: 'S' }, [path]: response() });
  await assert.rejects(del(db, 'responses', [id], { confirm: 'delete' }), /Type DELETE/);
  await assert.rejects(del(db, 'responses', [id], { reason: ' ' }), /reason/);
  await assert.rejects(T.preview(db, { module: 'competitions', ids: ['x'] }), /module/);
  await assert.rejects(T.preview(db, { module: 'responses', ids: ['../x__y/z'] }), /valid record/);
  const { items } = await T.preview(db, { module: 'responses', ids: [id] });
  db.put(path, response({ answers: { n: 'Changed' } }));
  const { results } = await T.remove(db, OWNER, {
    module: 'responses',
    ids: [id],
    digests: { [id]: items[0].digest },
    reason: 'Testing',
    confirm: 'DELETE'
  });
  assert.match(results[0].error, /changed after you checked/);
  assert(db.records.has(path));
});

test('after go-live nothing received since can be deleted, but older tests can', async () => {
  const at = (id) => `registrationForms/${FORM}/responses/${id}`,
    db = database({
      ['registrationForms/' + FORM]: { title: 'S' },
      [at('old')]: response(),
      [at('new')]: response({ createdAt: '2099-01-01T00:00:00.000Z' }),
      [at('undated')]: response({ createdAt: undefined })
    });
  await assert.rejects(T.goLive(db, OWNER, { confirm: 'yes' }), /WE ARE LIVE/);
  const { liveAt } = await T.goLive(db, OWNER, { confirm: 'WE ARE LIVE' });
  assert.equal((await T.goLive(db, OWNER, { confirm: 'WE ARE LIVE' })).liveAt, liveAt);
  const { results } = await del(
    db,
    'responses',
    ['old', 'new', 'undated'].map((id) => FORM + '__' + id)
  );
  assert.deepEqual(
    results.map((row) => row.ok),
    [true, false, false]
  );
  assert.match(results[1].error, /after go-live/);
});

test('competition entries and linked people are refused', async () => {
  const { createHash } = require('node:crypto'),
    link = createHash('sha256')
      .update(FORM + ':r1')
      .digest('hex'),
    db = database({
      ['registrationForms/' + FORM]: { title: 'S' },
      [`registrationForms/${FORM}/responses/r1`]: response({ competitionId: 'c' }),
      ['_respondentLinks/' + link]: { status: 'linked' }
    });
  const { items } = await T.preview(db, { module: 'responses', ids: [FORM + '__r1'] });
  assert.equal(items[0].blockers.length, 2);
});

test('an enquiry takes its messages and mail with it, and waiting mail stays unsent', async () => {
  const db = database({
      'enquiries/e1': { name: 'Test', topic: 'General', createdAt: '2026-12-01T00:00:00.000Z' },
      'enquiries/e1/messages/initial': { body: 'Hi' },
      'enquiries/e1/readers/u': { readAt: 'x' },
      'enquiries/e2': { name: 'Real', topic: 'General', createdAt: '2026-12-01T00:00:00.000Z' },
      'enquiries/e2/messages/initial': { body: 'Real' },
      'enquiryOutbox/new_e1': { threadId: 'e1', status: 'queued' },
      'enquiryOutbox/new_e2': { threadId: 'e2', status: 'queued' },
      '_enquiryMailThreads/t': { threadId: 'e1' }
    }),
    before = saved(db);
  await del(db, 'enquiries', ['e1']);
  assert.deepEqual(Object.keys(saved(db)), [
    'enquiries/e2',
    'enquiries/e2/messages/initial',
    'enquiryOutbox/new_e2'
  ]);
  await T.restore(db, OWNER, { id: await binId(db) });
  before['enquiryOutbox/new_e1'].status = 'suppressed';
  assert.deepEqual(saved(db), before);
});

test('a booking with money, Niaz or a form is kept; clashes are updated both ways', async () => {
  const event = (more) => ({
      title: 'Test programme',
      startAt: '2026-01-01T00:00:00.000Z',
      createdAt: { toMillis: () => 1 },
      status: 'confirmed',
      conflictWith: [],
      ...more
    }),
    db = database();
  // structuredClone cannot copy a function, so times are plain here.
  db.put('events/a', event({ createdAt: 1, conflictWith: ['b'], hasConflict: true }));
  db.put('events/b', event({ createdAt: 1, conflictWith: ['a'], hasConflict: true }));
  db.put('events/c', event({ createdAt: 1, expenses: [{ amount: 5 }] }));
  db.put('niazSponsorships/s', { eventId: 'c', sponsorId: 'x' });
  db.put('reciterEOIs/r', { eventId: 'c' });
  db.put('volunteerCalls/v', { eventIds: ['c'] });
  db.put('registrationForms/' + FORM, { eventId: 'c' });
  const { items } = await T.preview(db, { module: 'bookings', ids: ['c'] });
  assert.equal(items[0].blockers.length, 5);
  assert.equal((await del(db, 'bookings', ['a'])).results[0].ok, true, 'a past booking can go');
  assert.deepEqual(db.records.get('events/b').conflictWith, []);
  assert.equal(db.records.get('events/b').hasConflict, false);
  await T.restore(db, OWNER, { id: await binId(db) });
  assert.deepEqual(db.records.get('events/b').conflictWith, ['a']);
  assert.deepEqual(db.records.get('events/a').conflictWith, ['b']);
});

test('a Niaz sponsor takes only their own offers, assignments and notices', async () => {
  const db = database({
      'niazSponsors/s1': { name: 'Test', createdAt: '2026-12-01T00:00:00.000Z' },
      'niazSponsors/s2': { name: 'Real', createdAt: '2026-12-01T00:00:00.000Z' },
      'niazEOIs/e1': { sponsorId: 's1', eventIds: ['v'] },
      'niazSponsorships/a1': { sponsorId: 's1', eventId: 'v' },
      'niazSponsorships/a2': { sponsorId: 's2', eventId: 'v' },
      '_niazContacts/k': { sponsorId: 's1' },
      '_niazOutbox/o': { eoiId: 'e1', state: 'pending' }
    }),
    before = saved(db);
  const { items } = await T.preview(db, { module: 'niaz-sponsors', ids: ['s1'] });
  assert.deepEqual(items[0].includes, [
    { name: 'Niaz offer', count: 1 },
    { name: 'Niaz assignment', count: 1 }
  ]);
  await del(db, 'niaz-sponsors', ['s1']);
  assert.deepEqual(Object.keys(saved(db)), ['niazSponsors/s2', 'niazSponsorships/a2']);
  await T.restore(db, OWNER, { id: await binId(db) });
  before['_niazOutbox/o'].state = 'suppressed';
  assert.deepEqual(saved(db), before);
});

test('sandbox donations go and their Niaz test total follows; real or running ones stay', async () => {
  const id = '11111111-1111-4111-8111-111111111111',
    ledger = '_niazSandboxLedger/' + M.hash(id),
    total = '_niazSandboxAssociations/' + M.assignmentKey('s', 'v', 'sandbox-donation'),
    db = database({
      ['_stripeSandboxDonations/' + id]: { name: 'T', amount: 500, status: 'paid', createdAt: 5 },
      '_stripeSandboxDonations/real': { livemode: true, createdAt: 5 },
      '_stripeSandboxDonations/running': {
        scheduleId: 's',
        recurringStatus: 'active',
        createdAt: 5
      },
      [ledger]: { sponsorId: 's', eventId: 'v', entry: { netCents: 500 } },
      [total]: { sponsorId: 's', eventId: 'v', netCents: 800, sandbox: true }
    });
  const { items } = await T.preview(db, { module: 'donations', ids: ['real', 'running'] });
  assert.match(items[0].blockers[0], /real payment/);
  assert.match(items[1].blockers[0], /still running/);
  await del(db, 'donations', [id]);
  assert.equal(db.records.get(total).netCents, 300);
  assert(!db.records.has(ledger));
  await T.restore(db, OWNER, { id: await binId(db) });
  assert.equal(db.records.get(total).netCents, 800);
});

test('after 30 days a record and its files are removed; shared family files wait', async () => {
  const at = (id) => `registrationForms/${FORM}/responses/${id}`,
    child = (n) =>
      response({
        family: { reference: 'MWA-F-1', child: n, children: 2 },
        attachments: { shared: file('shared'), own: file('own' + n) }
      }),
    db = database({
      ['registrationForms/' + FORM]: { title: 'S' },
      [at('c1')]: child(1),
      [at('c2')]: child(2)
    }),
    removed = [],
    store = { remove: async (key) => removed.push(key.split('/').at(-1)) },
    later = Date.now() + 31 * 86400000;
  await del(db, 'responses', [FORM + '__c1']);
  assert.deepEqual(await T.purge(db, { store }), { removed: 0 }, 'not before 30 days');
  assert.deepEqual(await T.purge(db, { store, now: later }), { removed: 1 });
  assert.deepEqual(removed, ['own1'], 'the other child still has the shared file');
  assert(![...db.records.keys()].some((path) => path.startsWith('_testDataBin/')));
  await del(db, 'responses', [FORM + '__c2']);
  await T.purge(db, { store, now: later });
  assert.deepEqual(removed.sort(), ['own1', 'own2', 'shared']);
});

test('a file that cannot be removed keeps its record in the bin, and it cannot be restored', async (t) => {
  t.mock.method(console, 'error', () => {});
  const db = database({
    ['registrationForms/' + FORM]: { title: 'S' },
    [`registrationForms/${FORM}/responses/r1`]: response({ attachments: { f: file('f') } })
  });
  await del(db, 'responses', [FORM + '__r1']);
  const id = await binId(db),
    store = {
      remove: async () => {
        throw Error('offline');
      }
    };
  assert.deepEqual(await T.purge(db, { store, now: Date.now() + 31 * 86400000 }), { removed: 0 });
  await assert.rejects(T.restore(db, OWNER, { id }), /removed for good/);
});

test('restoring never overwrites a newer record', async () => {
  const path = 'niazEOIs/e1',
    db = database({ [path]: { applicantName: 'T', createdAt: '2026-12-01T00:00:00.000Z' } });
  await del(db, 'niaz-offers', ['e1']);
  db.put(path, { applicantName: 'New' });
  await assert.rejects(T.restore(db, OWNER, { id: await binId(db) }), /newer record/);
  assert.equal(db.records.get(path).applicantName, 'New');
});

test('searching finds records by name, reference and Sydney dates', async () => {
  const at = (id) => `registrationForms/${FORM}/responses/${id}`,
    db = database({
      ['registrationForms/' + FORM]: { title: 'School' },
      'registrationForms/comp': { title: 'C', competitionId: 'x' },
      'registrationForms/comp/responses/z': response(),
      // 11 pm on 19 December in UTC is 10 am on the 20th in Sydney.
      [at('r1')]: response({ createdAt: '2026-12-19T23:00:00.000Z' }),
      [at('r2')]: response({ reference: 'MWA-R-2', answers: { n: 'Zahra' } })
    }),
    ids = async (input) =>
      (await T.records(db, { module: 'responses', ...input })).items.map((row) =>
        row.id.split('__').at(-1)
      );
  assert.deepEqual(await ids({}), ['r2', 'r1']);
  assert.deepEqual(await ids({ search: 'zahra' }), ['r2']);
  assert.deepEqual(await ids({ search: 'mwa-r-1' }), ['r1']);
  assert.deepEqual(await ids({ from: '2026-12-20', to: '2026-12-20' }), ['r2', 'r1']);
  assert.deepEqual(await ids({ to: '2026-12-19' }), []);
  await assert.rejects(ids({ from: 'x' }), /valid first date/);
});

test('only the Super Admin gets in', async () => {
  const ask = async (email) => {
    const db = database({
      ['adminAllowlist/' + email]: { uid: 'u', modules: ['form-builder', 'tools-automation'] },
      'users/u': { role: 'admin', email }
    });
    let status = 200,
      body;
    const res = {
      set: () => res,
      status: (code) => ((status = code), res),
      json: (value) => ((body = value), res)
    };
    await T.handle(
      {
        method: 'GET',
        path: '/api/test-data',
        get: (name) => (name === 'Authorization' ? 'Bearer t' : '')
      },
      res,
      {
        db,
        origins: new Set(),
        getAuth: () => ({
          verifyIdToken: async () => ({
            uid: 'u',
            email,
            email_verified: true,
            firebase: { sign_in_provider: 'google.com' }
          })
        })
      }
    );
    return [status, body];
  };
  const [refused, reason] = await ask('officer@example.org');
  assert.equal(refused, 403);
  assert.match(reason.error, /Super Admin/);
  const [allowed, page] = await ask(OWNER.email);
  assert.equal(allowed, 200);
  assert.equal(page.modules.length, 7);
});
