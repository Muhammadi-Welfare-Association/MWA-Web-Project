const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./reciters-model');

test('the form and the server use the same recitation list', async () => {
  const ui = await import('../website/reciters-model.mjs');
  assert.deepEqual([...ui.RECITATIONS], R.RECITATIONS);
  assert.deepEqual(Object.keys(ui.STATUS_LABELS), R.STATUSES);
});
test('each event needs its own recitations, and Other needs a description', () => {
  assert.deepEqual(R.choices([{ eventId: 'e1', recitations: ['Noha', 'Soz'] }]), [
    { eventId: 'e1', recitations: ['Soz', 'Noha'], other: '' }
  ]);
  for (const bad of [
    [],
    [{ eventId: 'e1', recitations: [] }],
    [{ eventId: 'e1', recitations: ['Qawwali'] }],
    [{ eventId: 'e1', recitations: ['Other'] }],
    [
      { eventId: 'e1', recitations: ['Soz'] },
      { eventId: 'e1', recitations: ['Noha'] }
    ]
  ])
    assert.throws(() => R.choices(bad), { status: 400 });
});
test('only complete mobiles are accepted, in one stored form', () => {
  assert.equal(R.mobile('0400 000 001'), '+61400000001');
  assert.equal(R.mobile('+61400000001'), '+61400000001');
  assert.equal(R.mobile('', false), '');
  for (const bad of ['', '04000', undefined, {}])
    assert.throws(() => R.mobile(bad), { status: 400 });
});
test('one person has one EOI per event; a shared number is told apart by name', () => {
  const key = R.personKey('+61400000001');
  assert.equal(R.eoiId(key, 'e1'), R.eoiId(R.personKey('+61400000001'), 'e1'));
  assert.notEqual(R.eoiId(key, 'e1'), R.eoiId(key, 'e2'));
  assert.notEqual(
    R.personKey('+61400000001', 'Ali Raza'),
    R.personKey('+61400000001', 'Sara Raza')
  );
  assert.equal(R.personKey('+61400000001', 'Ali  RAZA'), R.personKey('+61400000001', 'ali raza'));
});
test('event entries hold names and recitations, never a mobile', () => {
  const id = R.eoiId('key', 'e1'),
    item = R.eventItem(id, {
      name: 'Test Reciter',
      mobile: '+61400000001',
      approved: R.RECITATIONS,
      other: 'Test'
    });
  assert.match(item.id, /^[A-Za-z0-9_-]{1,40}$/);
  assert.ok(item.role.length <= 60 && item.notes.length <= 500);
  assert.doesNotMatch(JSON.stringify(item), /400000001/);
  const kept = require('../../Centralised Calendar/functions/programExtras').sanitizeProgramExtras({
    reciters: [item]
  }).reciters;
  assert.deepEqual(kept, [item]);
});
test('a changed answer marks the final list once and can be undone', () => {
  const id = R.eoiId('key', 'e1'),
    list = [
      { id: 'typed', name: 'Typed', role: '', notes: '' },
      { id: R.itemId(id), name: 'A', role: 'Soz', notes: 'Early' }
    ],
    marked = R.markAnswer(list, id, false);
  assert.equal(marked[1].notes, 'Not going · Early');
  assert.equal(R.markAnswer(marked, id, false), null);
  assert.equal(R.markAnswer(marked, id, true)[1].notes, 'Early');
  assert.equal(R.markAnswer([list[0]], id, false), null);
});
test('numbers needed are whole and limited', () => {
  assert.deepEqual(R.needed({ total: 3, byType: { Noha: 2, Soz: 0 } }), {
    total: 3,
    byType: { Noha: 2 }
  });
  assert.throws(() => R.needed({ total: 51 }), { status: 400 });
  assert.throws(() => R.needed({ byType: { Song: 1 } }), { status: 400 });
});
test('clashes compare real times, and match people by key or community record', () => {
  const at = (id, start, end) => ({
      id,
      title: id,
      status: 'confirmed',
      departmentName: 'MWA Programs',
      startAt: `2027-02-01T${start}:00.000Z`,
      ...(end ? { endAt: `2027-02-01T${end}:00.000Z` } : {})
    }),
    events = [at('a', '08:00', '10:00'), at('b', '09:30'), at('c', '10:00', '11:00')],
    row = (id, eventId, status, extra = {}) => ({ id, eventId, status, key: 'k', ...extra }),
    list = (rows) => Object.fromEntries(R.clashes(rows, events));
  assert.deepEqual(list([row('1', 'a', 'pending'), row('2', 'b', 'going')]), { 1: ['b'] });
  assert.deepEqual(list([row('1', 'a', 'going'), row('2', 'c', 'going')]), {}, 'back to back');
  assert.deepEqual(list([row('1', 'a', 'pending'), row('2', 'b', 'rejected')]), {});
  assert.deepEqual(list([row('1', 'a', 'going'), row('2', 'b', 'going', { key: 'other' })]), {});
  assert.deepEqual(
    list([
      row('1', 'a', 'approved', { personId: 'p' }),
      row('2', 'b', 'pending', { key: 'other', personId: 'p' })
    ]),
    { 2: ['a'] }
  );
});
