const test = require('node:test'),
  assert = require('node:assert/strict'),
  T = require('./reciters-timeline');
const DAY = 86400000,
  // Friday 15 January 2027, 7:30 pm in Sydney (UTC+11).
  friday = '2027-01-15T08:30:00.000Z',
  call = (calledAt, extra) => T.closing(friday, { calledAt, ...extra });

test('EOIs close at noon two days before, or earlier when the coordinator chooses', () => {
  assert.deepEqual(call('2027-01-01T00:00:00.000Z'), {
    closesAt: '2027-01-13T01:00:00.000Z',
    late: false
  });
  assert.equal(
    call('2027-01-01T00:00:00.000Z', { closeDays: 5 }).closesAt,
    '2027-01-10T01:00:00.000Z'
  );
  // Called again after the earlier closing time: the normal one applies.
  assert.equal(
    call('2027-01-10T02:00:00.000Z', { closeDays: 5 }).closesAt,
    '2027-01-13T01:00:00.000Z'
  );
});
test('an invitation within 24 hours of closing, or after it, is a late call', () => {
  assert.equal(call('2027-01-12T01:00:00.000Z').late, false);
  for (const at of ['2027-01-12T01:00:00.001Z', '2027-01-13T05:00:00.000Z'])
    assert.deepEqual(call(at), { closesAt: '2027-01-14T01:00:00.000Z', late: true });
});
test('noon and 9 am stay right when daylight saving starts or ends', () => {
  const shown = (time) =>
    new Date(time).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', hour12: false });
  assert.match(shown(T.at('2027-04-05T08:00:00Z', 1, 12)), /^04\/04\/2027, 12:00:00/);
  assert.match(shown(T.at('2027-04-05T08:00:00Z', 1, 9)), /^04\/04\/2027, 09:00:00/);
  assert.match(shown(T.at('2027-10-04T08:00:00Z', 1, 17)), /^03\/10\/2027, 17:00:00/);
});
test('reminders are due at their times, once, and lapse when long missed', () => {
  const state = { calledAt: '2027-01-01T00:00:00.000Z', sent: {} },
    kinds = (time, extra = {}) =>
      T.due(friday, { ...state, ...extra }, Date.parse(time)).map((item) => item.kind);
  assert.deepEqual(kinds('2027-01-13T00:59:00Z'), []);
  assert.deepEqual(kinds('2027-01-13T01:01:00Z'), ['finalise']);
  assert.deepEqual(kinds('2027-01-13T22:01:00Z'), ['reply']);
  assert.deepEqual(kinds('2027-01-14T01:01:00Z'), ['check']);
  assert.deepEqual(kinds('2027-01-14T06:01:00Z'), ['check', 'soon']);
  assert.deepEqual(kinds('2027-01-15T01:00:00Z'), []);
  assert.deepEqual(
    kinds('2027-01-14T01:01:00Z', { sent: { check: '2027-01-14T01:00:00.000Z' } }),
    []
  );
  // A late call has one coordinator reminder.
  assert.deepEqual(
    T.schedule(friday, { calledAt: '2027-01-13T05:00:00Z' }).map((item) => item.kind),
    ['reply', 'check', 'soon']
  );
});
test('only pending, approved and going reciters are told about a change', () => {
  const told = { startAt: friday, venueName: 'Hall', title: 'T' },
    change = (status, kind, mail = '') => T.changed({ status, mail }, kind, told, DAY);
  for (const kind of ['moved', 'venue', 'cancelled'])
    for (const status of ['rejected', 'withdrawn', 'not_going', 'cancelled'])
      assert.equal(change(status, kind), null, status + ' ' + kind);
  assert.deepEqual(
    [change('going', 'moved').status, change('going', 'moved').mail],
    ['approved', 'moved']
  );
  assert.deepEqual(
    [change('pending', 'moved').status, change('pending', 'moved').mail],
    [undefined, 'moved_pending']
  );
  assert.equal(change('going', 'venue').status, undefined);
  assert.equal(change('approved', 'moved', 'approved').mail, undefined, 'one email, new details');
  assert.equal(change('approved', 'venue', 'moved').mail, undefined, 'still asks to confirm');
  assert.equal(change('approved', 'cancelled', 'approved').mail, 'cancelled');
});
test('one person’s EOIs for two merged events become one', () => {
  const base = { other: '', newOffer: null, personId: null, needsIdentity: false, email: '' },
    going = { ...base, status: 'going', offered: ['Soz'], approved: ['Soz'], revision: 3 },
    pending = { ...base, status: 'pending', offered: ['Noha'], approved: [], revision: 5 };
  for (const pair of [
    [going, pending],
    [pending, going]
  ]) {
    const result = T.combine(...pair);
    assert.deepEqual(
      [result.status, result.offered, result.approved, result.revision],
      ['going', ['Soz', 'Noha'], ['Soz'], 5]
    );
  }
});
