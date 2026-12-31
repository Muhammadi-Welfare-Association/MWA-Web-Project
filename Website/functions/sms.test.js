const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./sms-service'),
  { clean } = require('./sms-settings'),
  Matrix = require('./message-matrix'),
  N = require('./reciters-notifications'),
  Volunteers = require('./volunteers-notifications');
const FORBIDDEN = /approv|select|reject|accept|chosen/i,
  startAt = '2027-02-04T08:30:00.000Z',
  row = (title = 'Weekly programme') => ({
    eoi: { status: 'approved', approved: ['Noha'], offered: ['Noha'], other: '', was: { startAt } },
    event: { title, startAt, venueName: 'Community hall' }
  }),
  KINDS = ['received', 'approved', 'moved', 'reply', 'soon', 'moved_pending', 'venue', 'cancelled'],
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
      if (title === 'Majlis') assert.match(text, /^MWA: Muhammad, /);
      else assert.match(text, /^MWA: /);
      if (['approved', 'moved', 'reply'].includes(kind)) assert.ok(text.endsWith(link), text);
    }
});
test('no message to a reciter says approved, selected or rejected', () => {
  for (const kind of KINDS)
    for (const rows of [[row()], [row(), row('Second')]]) {
      const mail = N.compose(kind, 'Ali', rows, link);
      assert.doesNotMatch(mail.subject + mail.body, FORBIDDEN, kind);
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
    modules: { reciters: true, volunteers: false },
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

test('any number of programmes or volunteer jobs is still one SMS', () => {
  const rows = Array.from({ length: 24 }, (_, i) => row('Programme ' + i));
  for (const hasEmail of [true, false])
    for (const kind of KINDS) {
      const text = N.composeSms(kind, 'Muhammad-Abdullah Khan', rows, link, hasEmail);
      assert.equal(S.parts(text), 1, `${kind}: ${text.length} ${text}`);
      if (kind !== 'received') assert.match(text, /24 programmes/);
    }
  const own = link.replace('reciters/#r', 'volunteers/#v');
  for (const kind of [
    'signed',
    'parent',
    'changed',
    'removed',
    'reminder',
    'moved',
    'back',
    'details',
    'cancelled',
    'several'
  ])
    // Only these are ever about something with no date.
    for (const at of ['reminder', 'moved', 'back'].includes(kind) ? [startAt] : [startAt, ''])
      for (const dates of [1, 12])
        for (const more of [
          {},
          { ask: true, venue: 'مسجد Main Hall '.repeat(9), hasEmail: false }
        ]) {
          const text = Volunteers.composeSms(kind, {
            name: 'Muhammad-Abdullah',
            young: 'Muhammad-Abdullah',
            at,
            dates,
            link: own,
            ...more
          });
          assert.equal(S.parts(text), 1, `${kind}: ${text.length} ${text}`);
          assert.doesNotMatch(text, / {2}|undefined|Invalid/, text);
        }
});
test('who gets an email and who gets an SMS', () => {
  const now = Date.parse('2027-02-01T01:00:00Z'),
    hours = (n) => new Date(now + n * 3600000).toISOString(),
    [reciters, volunteers] = ['reciters', 'volunteers'].map((id) =>
      Matrix.values(Matrix.section(id))
    ),
    pick = (rule, hasEmail, n) =>
      Object.values(Matrix.decide(rule, { hasEmail, startAt: hours(n), now }));
  assert.deepEqual(pick(reciters.approved, true, 25), [true, false]);
  assert.deepEqual(pick(reciters.approved, true, 23), [true, true]);
  assert.deepEqual(pick(reciters.approved, false, 500), [false, true]);
  assert.deepEqual(pick(reciters.cancelled, true, 500), [true, true]);
  assert.deepEqual(pick(volunteers.signed, true, 2), [true, false]);
  // "Day before only" goes by the calendar, not by hours.
  assert.deepEqual(pick(volunteers.short, true, 33), [true, true]);
  assert.deepEqual(pick(volunteers.short, true, 40), [true, false]);
  // Anything saved that is not a listed choice falls back to what was agreed.
  const def = Matrix.section('reciters');
  assert.equal(Matrix.values(def, { soon: { text: 'often' } }).soon.text, 'no');
  assert.equal(Matrix.clean(def, { ...reciters, soon: { email: 'yes' } }), null);
  assert.deepEqual(Matrix.clean(def, reciters), reciters);
});
