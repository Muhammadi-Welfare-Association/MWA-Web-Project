const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./sms-service'),
  { clean } = require('./sms-settings'),
  N = require('./reciters-notifications');
const FORBIDDEN = /approv|select|reject|accept|chosen/i,
  startAt = '2027-02-04T08:30:00.000Z',
  row = (title = 'Weekly programme') => ({
    eoi: { status: 'approved', approved: ['Noha'], offered: ['Noha'], other: '', was: { startAt } },
    event: { title, startAt, venueName: 'Community hall' }
  }),
  KINDS = ['approved', 'moved', 'reply', 'soon', 'moved_pending', 'venue', 'cancelled'],
  link = 'https://refreshed.muhammadiwelfare.org.au/reciters/#r=' + 'x'.repeat(22);
test('one programme always fits in one SMS, and the link is never cut', () => {
  for (const kind of KINDS)
    for (const title of [
      'Majlis',
      'A very long programme title '.repeat(6),
      'مجلس عزا',
      '“Wiladat” – night'
    ]) {
      const text = N.composeSms(kind, 'Muhammad Abdul-Rahman', [row(title)], link);
      assert.equal(S.parts(text), 1, `${kind}: ${text.length} ${text}`);
      assert.match(text, /^MWA: Muhammad, /);
      if (['approved', 'moved', 'reply'].includes(kind)) assert.ok(text.endsWith(link), text);
    }
});
test('no message to a reciter says approved, selected or rejected', () => {
  for (const kind of [...KINDS, 'received'])
    for (const rows of [[row()], [row(), row('Second')]]) {
      const mail = N.compose(kind, 'Ali', rows, link);
      assert.doesNotMatch(mail.subject + mail.body, FORBIDDEN, kind);
      if (kind !== 'received')
        assert.doesNotMatch(N.composeSms(kind, 'Ali', rows, link), FORBIDDEN);
    }
  const receipt = N.compose('received', 'Ali', [row()], '').body;
  assert.match(receipt, /submitted/);
  assert.match(receipt, /places were not available/);
});
test('SMS length, plain letters and Australian mobiles', () => {
  assert.equal(S.parts('a'.repeat(160)), 1);
  assert.equal(S.parts('a'.repeat(161)), 2);
  assert.equal(S.parts('س'.repeat(71)), 2);
  assert.equal(S.plain('“Café” – مجلس'), '"Cafe" -');
  assert.equal(S.recipient('+61412345678'), '61412345678');
  for (const bad of ['', '0412345678', '+61298765432', '+923001234567'])
    assert.equal(S.recipient(bad), '');
});
test('nobody is texted at night unless the event is within a day', () => {
  const night = Date.parse('2027-02-01T12:00:00Z'), // 11 pm in Sydney
    day = Date.parse('2027-02-01T02:00:00Z');
  assert.equal(N.resting(night, startAt), true);
  assert.equal(N.resting(day, startAt), false);
  assert.equal(N.resting(night, '2027-02-02T08:00:00Z'), false);
});
test('settings are checked, and SMS needs a sender name and a limit', () => {
  const input = {
    modules: { reciters: true, other: true },
    senderId: 'MWA',
    monthlyLimit: 200,
    coordinatorMobiles: ['0412 345 678', '+61 412 345 678'],
    revision: 0
  };
  assert.deepEqual(clean(input), {
    modules: { reciters: true },
    senderId: 'MWA',
    monthlyLimit: 200,
    coordinatorMobiles: ['+61412345678']
  });
  for (const bad of [
    { senderId: '' },
    { monthlyLimit: 0 },
    { monthlyLimit: 1.5 },
    { senderId: 'Much too long a name' },
    { senderId: '12345' },
    { coordinatorMobiles: ['02 9876 5432'] },
    { revision: undefined }
  ])
    assert.throws(() => clean({ ...input, ...bad }), { status: 400 });
});
