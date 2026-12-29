const test = require('node:test'),
  assert = require('node:assert/strict'),
  V = require('./volunteers-model');
let n = 0;
const newId = () => 'j' + ++n;
const activity = (extra = {}) => ({
  kind: 'activity',
  group: 'gents',
  title: 'Clean the shed',
  date: '2027-03-06',
  from: '09:00',
  to: '11:00',
  place: 'Shed',
  jobs: [{ at: 'activity', name: 'Sweeping', needed: 2 }],
  ...extra
});
test('Sydney times are right in summer, in winter and when the clocks change', () => {
  const iso = (date, time) => new Date(V.at(date, time)).toISOString();
  assert.equal(iso('2027-01-10', '18:30'), '2027-01-10T07:30:00.000Z');
  assert.equal(iso('2027-07-10', '18:30'), '2027-07-10T08:30:00.000Z');
  // Daylight saving ends on 4 April 2027 and starts on 3 October 2027.
  assert.equal(iso('2027-04-04', '18:30'), '2027-04-04T08:30:00.000Z');
  assert.equal(iso('2027-10-03', '18:30'), '2027-10-03T07:30:00.000Z');
});
test('a job after midnight belongs to the evening event, and a finish can be the next day', () => {
  const call = {
      ...V.call(
        activity({
          from: '19:00',
          to: '23:00',
          jobs: [
            { at: 'activity', name: 'Cleaning up', needed: 2, from: '00:30', to: '01:30' },
            { at: 'activity', name: 'Parking', needed: 2, from: '22:00', to: '00:15' },
            { at: 'activity', name: 'Setting up', needed: 1, from: '08:00' }
          ]
        }),
        null,
        newId
      ),
      status: 'open'
    },
    [cleaning, parking, setup] = V.board(call, V.occasions(call), [], 0);
  assert.equal(cleaning.startAt, '2027-03-06T13:30:00.000Z');
  assert.equal(parking.endAt, '2027-03-06T13:15:00.000Z');
  assert.equal(setup.startAt, '2027-03-05T21:00:00.000Z');
});
test('a call needs a label, a title for an activity, and sensible jobs', () => {
  for (const [bad, message] of [
    [{ group: 'all' }, /Ladies or Gents/],
    [{ kind: 'poll' }, /Event or Activity/],
    [{ title: ' ' }, /title/],
    [{ from: '25:00' }, /start time/],
    [{ jobs: [] }, /between 1 and 40/],
    [{ jobs: [{ at: 'activity', name: 'X', needed: 0 }] }, /how many people/],
    [{ jobs: [{ at: 'e1', name: 'X', needed: 1 }] }, /event for each job/],
    [{ jobs: [{ at: 'activity', name: 'X', needed: 1, to: '10:00' }] }, /start time/]
  ])
    assert.throws(() => V.call(activity(bad), null, newId), message);
  const call = V.call(activity(), null, newId);
  assert.equal(call.jobs[0].minors, false, 'jobs are for 18 or over unless opened');
  // Editing keeps the job's id; an unknown id is never trusted.
  const again = V.call(
    activity({
      jobs: [
        { ...call.jobs[0], name: 'Mopping' },
        { id: 'forged', at: 'activity', name: 'Bins', needed: 1 }
      ]
    }),
    call,
    newId
  );
  assert.equal(again.jobs[0].id, call.jobs[0].id);
  assert.notEqual(again.jobs[1].id, 'forged');
});
test('short jobs come first and a job with enough people stays open', () => {
  const call = {
    ...V.call(
      activity({
        jobs: [
          { at: 'activity', name: 'Full', needed: 1 },
          { at: 'activity', name: 'Short', needed: 2 }
        ]
      }),
      null,
      newId
    ),
    status: 'open'
  };
  const signups = [{ status: 'in', jobs: [call.jobs[0].id] }],
    before = Date.parse('2027-03-01'),
    rows = V.board(call, V.occasions(call), signups, before);
  assert.deepEqual(
    rows.map((job) => [job.name, job.signed, job.open]),
    [
      ['Short', 0, true],
      ['Full', 1, true]
    ]
  );
  const closed = (extra, now = before) =>
    V.board({ ...call, ...extra }, V.occasions(call), [], now).some((job) => job.open);
  assert.equal(closed({ status: 'closed' }), false);
  assert.equal(closed({ closesAt: '2027-02-28T00:00:00.000Z' }), false);
  assert.equal(closed({}, Date.parse('2027-03-06T00:00:00Z')), false);
});
test('names: never a web address, and only a first name and initial are shown', () => {
  assert.equal(V.personName('  Ali   Test ', 'x'), 'Ali Test');
  assert.equal(V.personName('S.Ali', 'x'), 'S.Ali');
  for (const bad of ['http://x', 'win.com', 'a@b', '0400', '<b>', ''])
    assert.throws(() => V.personName(bad, 'x'));
  assert.equal(V.shortName({ name: 'Ali Abbas Test' }), 'Ali T.');
  assert.equal(V.shortName({ name: 'Ali' }), 'Ali');
  assert.equal(V.shortName({ name: 'Ali Test', minor: true }), 'Young volunteer');
});
test('the event list is marked, has no mobile, hides young names and keeps typed ones', () => {
  const call = {
      status: 'open',
      group: 'ladies',
      jobs: [
        { id: 'a', at: 'e1', name: 'Kitchen' },
        { id: 'b', at: 'e2', name: 'Parking' }
      ]
    },
    signup = {
      id: 'f'.repeat(64),
      status: 'in',
      name: 'Sara Test',
      mobile: '+61400000001',
      jobs: ['a', 'b']
    },
    item = V.eventItem(call, 'e1', signup);
  assert.deepEqual(item, {
    id: 'vol_' + 'f'.repeat(32),
    name: 'Sara Test',
    phone: '',
    duty: 'Ladies: Kitchen'
  });
  assert.equal(V.eventItem(call, 'e1', { ...signup, minor: true }).name, 'Young volunteer');
  assert.equal(V.eventItem({ ...call, status: 'cancelled' }, 'e1', signup), null);
  assert.equal(V.eventItem(call, 'e1', { ...signup, status: 'out' }), null);
  const typed = { id: 'x', name: 'Typed', phone: '1', duty: 'Tea' };
  assert.deepEqual(V.eventList([typed, { id: 'vol_old', name: 'Old' }], [item]), [typed, item]);
});
