const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  S = require('./notification-schedule'),
  C = require('./notification-catalog.json'),
  R = require('./notification-runtime-policy'),
  Plan = require('./membership-notification-plan'),
  F = require('./membership-fees-model');
test('notification catalog/runtime/schedule are identical inside both Functions deployment roots', () => {
  for (const name of [
    'notification-catalog.json',
    'notification-recipients.js',
    'notification-runtime-policy.js',
    'notification-schedule.js'
  ])
    assert.equal(
      fs.readFileSync(path.join(__dirname, name), 'utf8'),
      fs.readFileSync(path.join(__dirname, '../../Centralised Calendar/functions', name), 'utf8')
    );
});
test('approved renewal dates, bounded recurrence and source deadlines use Sydney calendar dates', () => {
  const dates = { 90: '2027-04-01', 60: '2027-05-01', 30: '2027-05-31', 7: '2027-06-23' };
  for (const [days, on] of Object.entries(dates))
    assert.equal(S.addDays('2027-06-30', -Number(days)), on);
  assert.equal(S.addDays('2027-07-31', -7), '2027-07-24');
  const def = C.rules.find((r) => r.id === 'membership.renewal-90'),
    rule = R.defaults(def);
  assert.equal(S.due(rule, '2027-06-30', { now: Date.parse('2027-03-31T21:59:59Z') }), false);
  assert.equal(S.due(rule, '2027-06-30', { now: Date.parse('2027-03-31T22:00:00Z') }), true);
  const repeat = {
    ...rule.schedule,
    offsetDays: 2,
    frequency: 'days',
    interval: 1,
    count: 366,
    durationDays: 365
  };
  assert.deepEqual(S.occurrences('2027-06-30', repeat), ['2027-06-28', '2027-06-29', '2027-06-30']);
  const monthly = { ...repeat, startDate: '2027-01-31', frequency: 'months', count: 5 };
  assert.deepEqual(S.occurrences('2027-05-31', monthly), [
    '2027-01-31',
    '2027-02-28',
    '2027-03-31',
    '2027-04-30',
    '2027-05-31'
  ]);
});
test('future channels and unsafe schedules fail closed; event notices cannot accept invented repeats', () => {
  const d = C.rules[0],
    base = R.defaults(d);
  for (const change of [
    { channels: ['sms'] },
    { channels: ['whatsapp'] },
    { channels: [] },
    { schedule: { ...base.schedule, offsetDays: -1 } },
    { schedule: { ...base.schedule, count: 367 } },
    { schedule: { ...base.schedule, timeOfDay: '25:01' } },
    { schedule: { ...base.schedule, frequency: 'hourly' } }
  ])
    assert.throws(() => S.clean({ ...base, ...change }, d), { status: 400 });
  assert.throws(
    () =>
      S.clean(
        base,
        C.rules.find((d) => d.kind === 'event')
      ),
    { status: 400 }
  );
});
test('renewal planning stops paid bills, never trusts imported flags, and deduplicates overlapping rule dates', () => {
  const member = {
      membershipId: 'member',
      personId: 'person',
      category: 'ordinary',
      status: 'active'
    },
    fee = F.quote('ordinary', 2027, 'renewal'),
    period = {
      periodId: 'period',
      membershipId: 'member',
      personId: 'person',
      feeSnapshot: fee,
      expectedCents: 14000,
      verifiedPaidCents: 0,
      startDate: '2027-07-01',
      endDate: '2028-06-30'
    },
    billing = {
      state: 'fee-issued',
      category: 'ordinary',
      periodId: 'period',
      membershipId: 'member',
      personId: 'person',
      feeSnapshot: fee
    },
    rules = C.rules
      .filter((d) => d.adapter === 'membership-renewal')
      .map((definition) => ({ definition, rule: R.defaults(definition) }));
  for (const on of ['2027-04-01', '2027-05-01', '2027-05-31', '2027-06-23', '2027-07-24'])
    assert.equal(
      Plan.candidates(member, period, billing, rules, {
        now: Date.parse(on + 'T01:00:00Z'),
        opensOn: '2027-04-01'
      }).items.length,
      1
    );
  assert.equal(
    Plan.eligibility(member, { ...period, verifiedPaidCents: 14000 }, billing).reason,
    'paid'
  );
  assert.equal(Plan.eligibility(member, period, null).eligible, false);
  assert.equal(Plan.eligibility({ ...member, status: 'ceased' }, period, billing).eligible, false);
  rules[1].rule.schedule.offsetDays = 90;
  assert.equal(
    Plan.candidates(member, period, billing, rules, {
      now: Date.parse('2027-04-01T01:00:00Z'),
      opensOn: '2027-04-01'
    }).items.length,
    1
  );
  assert.equal(
    Plan.candidates(member, period, billing, rules, {
      now: Date.parse('2027-04-01T01:00:00Z'),
      opensOn: '2027-05-31'
    }).items.length,
    0
  );
});
