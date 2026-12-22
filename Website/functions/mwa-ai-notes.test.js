const test = require('node:test'),
  assert = require('node:assert/strict');
const N = require('./mwa-ai-notes');
const OWNER = 'admin@muhammadiwelfare.org.au';
const actor = { uid: 'owner', token: { uid: 'owner', email: OWNER, email_verified: true } };
const stranger = { uid: 'other', token: { uid: 'other', email: 'x@example.com' } };
function database() {
  const data = new Map([['users/owner', { role: 'admin', email: OWNER }]]),
    audit = [];
  const ref = (path) => ({
    path,
    get: async () => ({ exists: data.has(path), data: () => data.get(path) })
  });
  return {
    data,
    audit,
    doc: ref,
    collection: () => ({ doc: () => ({ audit: true }) }),
    runTransaction: async (fn) =>
      fn({
        get: (r) => r.get(),
        set: (r, value) => data.set(r.path, value),
        create: (r, value) => audit.push(value)
      })
  };
}
const fails = (promise, status, pattern) =>
  assert.rejects(promise, (e) => e.status === status && pattern.test(e.message));
test('the starting notes are used until officers save, then saved notes replace them and are audited', async () => {
  const db = database();
  const first = await N.view(db, actor);
  assert.equal(first.revision, 0);
  assert.deepEqual(
    first.notes.map(
      (n) => n.text.match(/Salman Kazmi|Azeem Zaidi|Qamber Rizvi|Iram Rizvi|parking/)[0]
    ),
    ['parking', 'Salman Kazmi', 'Azeem Zaidi', 'Qamber Rizvi', 'Iram Rizvi']
  );
  assert.match(await N.forKhadim(db), /^- There is ample parking/);
  const notes = [
    ...first.notes.slice(1).map((n, i) => (i === 0 ? { ...n, enabled: false } : n)),
    { id: 'new-1', text: '  The hall seats   about 300 people. ', enabled: true }
  ];
  const saved = await N.save(db, actor, { notes, revision: 0 }, Date.parse('2026-12-22T00:00:00Z'));
  assert.equal(saved.revision, 1);
  assert.equal(saved.notes.at(-1).text, 'The hall seats about 300 people.');
  assert.equal(db.audit.length, 1);
  assert.equal(db.audit[0].module, 'tools-automation');
  assert.equal(db.audit[0].note, 'MWA Khadim notes: 1 added, 1 turned off, 1 deleted');
  const used = await N.forKhadim(db);
  assert.match(used, /The hall seats about 300 people\./);
  assert.doesNotMatch(used, /parking|Salman Kazmi/);
  // A stale save is refused; saving the same notes again changes nothing.
  await fails(N.save(db, actor, { notes, revision: 0 }), 409, /changed by someone else/);
  await N.save(db, actor, { notes: saved.notes, revision: 1 });
  assert.equal(db.audit.length, 1);
});
test('only Tools & Automation officers can see or change the notes', async () => {
  const db = database();
  await fails(N.view(db, stranger), 403, /access/);
  await fails(N.save(db, stranger, { notes: [], revision: 0 }), 403, /access/);
});
test('notes that are empty, too long, too many or hold card or bank numbers are refused', async () => {
  const db = database(),
    note = (text, id = 'n1') => ({ notes: [{ id, text, enabled: true }], revision: 0 });
  await fails(N.save(db, actor, note('   ')), 400, /Note 1 is empty/);
  await fails(N.save(db, actor, note('x'.repeat(301))), 400, /longer than 300/);
  const many = Array.from({ length: 51 }, (_, i) => ({ id: 'n' + i, text: 'Fact', enabled: true }));
  await fails(N.save(db, actor, { notes: many, revision: 0 }), 400, /50 notes or fewer/);
  for (const text of [
    'Donate to 4111 1111 1111 1111',
    'Pay to BSB 062-000 account 1234 5678',
    'Card number ends in 1234',
    'IBAN please'
  ])
    await fails(N.save(db, actor, note(text)), 400, /card or bank account number/);
  // Phone numbers and emails are allowed.
  for (const text of [
    'For Niaz, contact Salman on 0412 345 678.',
    'Call +61 412 345 678 or email info@example.org.'
  ])
    assert.equal(N.privateNumber(text), false, text);
  await fails(
    N.save(db, actor, { notes: [{ id: 'BAD ID', text: 'x', enabled: true }], revision: 0 }),
    400,
    /Reload/
  );
  assert.equal(db.audit.length, 0);
});
test('unreadable notes never stop Khadim answering', async () => {
  assert.equal(
    await N.forKhadim({ doc: () => ({ get: async () => Promise.reject(Error('x')) }) }),
    ''
  );
});
