'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  C = require('./membership-campaign-model'),
  Core = require('./enquiries-core'),
  Directory = require('./community-directory-model');
const DAY = 86400000,
  now = Date.parse('2027-06-01T00:00:00Z'),
  ago = (days) => new Date(now - days * DAY).toISOString(),
  seen = Directory.access(['membership-admin', 'niaz']);
test('a campaign needs a name and can only choose non-members with tags the officer may see', () => {
  const c = C.clean({ name: '  Muharram   2027 ', filters: { tags: ['niaz-applicant'] } }, seen);
  assert.equal(c.name, 'Muharram 2027');
  assert.deepEqual(c.filters, {
    suburb: '',
    tags: ['niaz-applicant'],
    membership: '',
    activity: ''
  });
  for (const bad of [
    { name: 'x' },
    { name: 'Members', filters: { membership: 'financial' } },
    { name: 'Hidden tag', filters: { tags: ['donor'] } }
  ])
    assert.throws(() => C.clean(bad, seen), { status: 400 });
  const row = (personId, membership) => ({
    personId,
    membership,
    engagement: [],
    profile: {},
    lastActivity: null
  });
  assert.deepEqual(
    C.matched(
      ['never', 'former', 'financial', 'member', 'applicant'].map((m) => row(m, m)),
      C.filters({}, seen),
      '2027-06-01'
    ).map((r) => r.personId),
    ['never', 'former']
  );
});
test('at most one invitation every 90 days, across campaigns', () => {
  const s = (state, days, extra) => ({
    id: 's',
    round: 'invite',
    state,
    sentAt: ago(days),
    ...extra
  });
  assert.equal(C.invitedRecently([s('sent', 89)], { now }), true);
  assert.equal(C.invitedRecently([s('sent', 90)], { now }), false);
  assert.equal(C.invitedRecently([s('attention', 5)], { now }), true);
  assert.equal(C.invitedRecently([s('not-sent', 5)], { now }), false);
  assert.equal(C.invitedRecently([s('pending', 0)], { now }), true);
  assert.equal(C.invitedRecently([s('pending', 0)], { now, waiting: false }), false);
  assert.equal(C.invitedRecently([s('sent', 1)], { now, except: 's' }), false);
});
test('one reminder, no sooner than 14 days, only while nobody has followed up', () => {
  const invite = (days, extra) => ({
      id: 'i',
      campaignId: 'c',
      round: 'invite',
      state: 'sent',
      sentAt: ago(days),
      ...extra
    }),
    due = (sends, stage = 'invitation-sent') =>
      C.reminderReason(sends, { campaignId: 'c', now, stage });
  assert.equal(due([invite(14)]), null);
  assert.equal(due([invite(13)]), 'too-soon');
  assert.equal(due([]), 'not-invited');
  assert.equal(due([invite(20, { state: 'attention' })]), 'not-invited');
  assert.equal(due([invite(20)], 'interested'), 'officer-follow-up');
  assert.equal(
    due([
      invite(40),
      { id: 'r', campaignId: 'c', round: 'reminder', state: 'sent', sentAt: ago(9) }
    ]),
    'already-reminded'
  );
  assert.equal(due([invite(100), invite(5, { id: 'j', campaignId: 'd' })]), 'newer-invitation');
});
test('applications are credited to the latest delivered email within 180 days, once per person', () => {
  const send = (campaignId, personId, days, extra) => ({
      campaignId,
      personId,
      round: 'invite',
      state: 'sent',
      sentAt: ago(days),
      ...extra
    }),
    r = C.results({
      campaigns: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' }
      ],
      sends: [
        send('a', 'p1', 150),
        send('b', 'p1', 50),
        send('a', 'p2', 200),
        send('a', 'old', 30),
        send('a', 'p4', 30, { returned: true }),
        send('a', 'p5', 30, { state: 'not-sent', reason: 'could-not-send' }),
        send('a', 'p6', 30, { state: 'not-sent', reason: 'do-not-contact' }),
        send('a', 'p7', 30, { state: 'attention' }),
        send('a', 'old', 10, { round: 'reminder', unsubscribedAt: ago(1) })
      ],
      applications: [
        { applicantPersonId: 'p1', submittedAt: ago(40), state: 'approved' },
        { applicantPersonId: 'p1', submittedAt: ago(45), state: 'withdrawn' },
        { applicantPersonId: 'p2', submittedAt: ago(10), state: 'submitted' },
        { applicantPersonId: 'kept', submittedAt: ago(5), state: 'submitted' },
        { applicantPersonId: 'p4', submittedAt: ago(5), state: 'approved' }
      ],
      canonical: (id) => (id === 'old' ? 'kept' : id)
    }),
    [a, b] = r.campaigns;
  assert.deepEqual(
    [a.sent, a.failed, a.skipped, a.uncertain, a.reminders, a.unsubscribed, a.applied, a.admitted],
    [3, 2, 1, 1, 1, 1, 1, 0]
  );
  assert.deepEqual([b.sent, b.applied, b.admitted, b.appliedRate], [1, 1, 1, 1]);
  assert.equal(a.appliedRate, 1 / 3);
  assert.deepEqual(r.notFromCampaign, { applied: 2, admitted: 1 });
});
test('every message has apply, contact and unsubscribe, with the mail-app header', () => {
  const token = 'a'.repeat(43);
  for (const round of ['invite', 'reminder']) {
    const m = C.message({ firstName: 'Fatima' }, round, token);
    assert.match(m.body, /\/membership\n/);
    assert.match(m.body, /info@muhammadiwelfare\.org\.au/);
    assert.ok(m.body.endsWith(C.UNSUBSCRIBE + token));
  }
  const raw = (unsubscribeUrl) =>
    Buffer.from(
      Core.rawEmail({
        to: 'a@example.org',
        subject: 's',
        body: 'b',
        messageId: '<x@y>',
        unsubscribeUrl
      }),
      'base64url'
    ).toString();
  assert.match(
    raw(C.UNSUBSCRIBE + token),
    /List-Unsubscribe: <https:\/\/refreshed[^>]+>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click/
  );
  assert.doesNotMatch(raw(), /List-Unsubscribe/);
  assert.throws(() => raw('https://example.org/x'), { status: 400 });
});
