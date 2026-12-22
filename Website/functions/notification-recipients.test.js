const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./notification-recipients'),
  C = require('./enquiries-core'),
  Catalog = require('./notification-catalog.json');
function fakeDb(seed = {}) {
  const store = new Map(Object.entries(seed)),
    snap = (path) => ({ exists: store.has(path), data: () => store.get(path) });
  return { store, doc: (path) => ({ path, get: async () => snap(path) }) };
}
test('a list accepts up to five plain addresses and nothing that could alter an email', () => {
  assert.deepEqual(R.clean([' Niaz@Example.org ', 'niaz@example.org', 'a+b@mail.example.com']), [
    'niaz@example.org',
    'a+b@mail.example.com'
  ]);
  assert.deepEqual(R.clean([]), []);
  for (const bad of [
    'x',
    '',
    null,
    'a@b',
    'Name <a@example.org>',
    'a@example.org, b@example.org',
    'a@example.org\r\nBcc: b@example.org',
    '"a"@example.org',
    'a@-example.org'
  ])
    assert.equal(R.clean([bad]), null, String(bad));
  assert.equal(R.clean(Array.from({ length: 6 }, (_, i) => `a${i}@example.org`)), null);
  assert.equal(R.clean('a@example.org'), null);
});
test('no saved list, an emptied list or a damaged one all use the built-in address', async () => {
  const path = '_notificationRecipients/enquiries-tutoring',
    builtIn = ['tutoring@muhammadiwelfare.org.au'];
  for (const seed of [{}, { [path]: { emails: [], revision: 2 } }, { [path]: { emails: ['x'] } }]) {
    const value = await R.read(fakeDb(seed), 'enquiries-tutoring');
    assert.deepEqual([value.emails, value.custom], [builtIn, false]);
  }
  const saved = await R.read(
    fakeDb({ [path]: { emails: ['new@example.org'], revision: 3 } }),
    'enquiries-tutoring'
  );
  assert.deepEqual([saved.emails, saved.custom, saved.revision], [['new@example.org'], true, 3]);
  await assert.rejects(R.read(fakeDb(), 'other'));
});
test('built-in addresses match the current enquiry routing, and every topic has a list', () => {
  for (const topic of C.TOPICS)
    assert.deepEqual(R.group(C.recipientGroup(topic)).defaults, [C.teamMailbox(topic)], topic);
  for (const g of Catalog.recipientGroups) {
    assert(
      Catalog.rules.some((r) => r.module === g.module),
      g.id
    );
    assert.deepEqual(R.clean(g.defaults), g.defaults);
  }
});
test('a reply from a saved team address is a team reply only when Google vouches for it', () => {
  const thread = { email: 'visitor@example.com', status: 'new' },
    msg = (from, pass = true) => ({
      labelIds: [],
      payload: {
        headers: [
          { name: 'From', value: from },
          { name: 'To', value: 'visitor@example.com' },
          {
            name: 'Authentication-Results',
            value: `mx.google.com; dmarc=${pass ? 'pass' : 'fail'} header.from=example.org`
          }
        ]
      }
    }),
    staff = ['helper@example.org'];
  assert.equal(C.inboundDecision(thread, msg('helper@example.org'), staff), 'team');
  assert.equal(C.inboundDecision(thread, msg('helper@example.org', false), staff), 'review');
  assert.equal(C.inboundDecision(thread, msg('helper@example.org')), 'review');
  // The visitor's own address stays the visitor, even when it is also on a list.
  const own = { email: 'helper@example.org', status: 'new' };
  assert.equal(C.inboundDecision(own, msg('helper@example.org'), staff), 'accept');
});
test('one alert email can go to a whole team, and every address is checked', () => {
  const raw = (to) =>
    Buffer.from(
      C.rawEmail({ to, subject: 's', body: 'b', messageId: C.rfcId('x') }),
      'base64url'
    ).toString();
  assert.match(
    raw(['a@example.org', 'b@example.org']),
    /\r\nTo: a@example\.org, b@example\.org\r\n/
  );
  assert.throws(() => raw(['a@example.org', 'b@example.org\r\nBcc: c@example.org']));
});
test('a new Niaz request tells the saved team, or the coordinators while no list is saved', async () => {
  const N = require('./niaz-notifications'),
    event = {
      title: 'Majlis',
      startAt: '2099-01-15T08:00:00.000Z',
      endAt: '2099-01-15T10:00:00.000Z',
      status: 'confirmed',
      visibility: 'public',
      departmentName: 'MWA Programs'
    },
    config = { notificationEnabled: true, coordinatorEmails: ['c@example.org'] },
    seed = {
      'events/e1': event,
      'niazEOIs/r1': { applicantName: 'Visitor', events: [{ eventId: 'e1', status: 'pending' }] },
      '_notificationRecipients/niaz': {
        emails: ['niaz@example.org', 'two@example.org'],
        revision: 1
      }
    },
    job = { kind: 'eoi', eoiId: 'r1', eventId: 'e1' };
  const sent = await N.prepareDelivery(fakeDb(seed), job, config);
  assert.deepEqual(
    sent.map((n) => n.to),
    ['niaz@example.org', 'two@example.org']
  );
  assert.match(sent[0].body, /Visitor has asked to sponsor Niaz for:\n\n- Majlis/);
  const withdrawn = {
    ...seed,
    'niazEOIs/r1': { events: [{ eventId: 'e1', status: 'withdrawn' }] }
  };
  assert.deepEqual(await N.prepareDelivery(fakeDb(withdrawn), job, config), []);
  const none = { ...seed };
  delete none['_notificationRecipients/niaz'];
  await assert.rejects(N.prepareDelivery(fakeDb(none), job, config), { status: 409 });
});
test('the donation alert stays off until donations are live, then names no card details', async () => {
  const Alert = require('./donation-staff-alert'),
    queued = [],
    queueMail = async (db, key, subject, text, extra) =>
      queued.push({ key, subject, text, ...extra }),
    gift = { key: 'd1', reference: 'MWA-1', name: 'Donor', fund: 'General', amount: '$25.00' };
  delete process.env.MWA_DONATIONS_LIVE_ENABLED;
  assert.equal(await Alert.queue(fakeDb(), queueMail, gift), false);
  assert.equal(queued.length, 0);
  process.env.MWA_DONATIONS_LIVE_ENABLED = 'true';
  try {
    assert.equal(await Alert.queue(fakeDb(), queueMail, gift), true);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].to, 'treasurer@muhammadiwelfare.org.au');
    assert.match(queued[0].text, /\$25\.00[^]*General[^]*Donor[^]*MWA-1/);
  } finally {
    delete process.env.MWA_DONATIONS_LIVE_ENABLED;
  }
});
