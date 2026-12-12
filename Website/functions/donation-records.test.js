const test = require('node:test'),
  assert = require('node:assert/strict');
const { validate } = require('./donations');
const {
  mobile,
  indexFields,
  searchTerm,
  publicEvent,
  midnight,
  eventForDonation,
  listRecords
} = require('./donation-records');
const now = new Date('2026-11-02T01:00:00Z'),
  base = {
    name: 'Test Donor',
    email: 'test@example.com',
    amount: '100',
    fund: 'General Donation',
    recurringOptIn: false
  };
test('all general funds accept name/mobile/notes and explicit recurrence', () => {
  for (const fund of [
    'General Donation',
    '313 Contribution',
    'Youth Fund',
    'Donation for MWA School'
  ]) {
    const d = validate(
      {
        ...base,
        fund,
        mobile: '0412 345 678',
        notes: 'Support',
        recurringOptIn: true,
        recurring: { amount: '20', frequency: 'monthly', firstDate: '2026-11-02' }
      },
      now
    );
    assert.equal(d.mobile, '+61412345678');
    assert.equal(d.name, 'Test Donor');
    assert.equal(d.recurring.amount, 2000);
  }
});
test('past first date rejected at Sydney midnight while today allowed', () => {
  const time = new Date('2026-11-01T13:00:00Z');
  assert.throws(() =>
    validate(
      {
        ...base,
        recurringOptIn: true,
        recurring: { amount: '20', frequency: 'monthly', firstDate: '2026-11-01' }
      },
      time
    )
  );
  assert.ok(
    validate(
      {
        ...base,
        recurringOptIn: true,
        recurring: { amount: '20', frequency: 'monthly', firstDate: '2026-11-02' }
      },
      time
    ).recurring
  );
});
test('event Niaz requires allocation and rejects recurrence, general permits it', () => {
  assert.throws(() => validate({ ...base, fund: 'Niaz Contribution' }, now));
  const input = {
    ...base,
    fund: 'Niaz Contribution',
    niaz: { scope: 'event', date: '2026-11-05', eventId: 'test-event' }
  };
  assert.equal(validate(input, now).niaz.eventId, 'test-event');
  assert.throws(() => validate({ ...input, recurringOptIn: true }, now), /one-off/);
  assert.ok(
    validate(
      {
        ...base,
        fund: 'Niaz Contribution',
        niaz: { scope: 'general' },
        recurringOptIn: true,
        recurring: { amount: '5', frequency: 'weekly', firstDate: '2026-11-03' }
      },
      now
    ).recurring
  );
});
test('Khums requires an allowed Marja and allocation', () => {
  assert.throws(() => validate({ ...base, fund: 'Khums Contribution' }, now));
  for (const marja of ['Ayatullah Syed Ali Sistani', 'Ayatullah Syed Ali Khamenei'])
    for (const type of ['Sehm-e-Imam', 'Sehm-e-Sadat', 'Both Sehm'])
      assert.deepEqual(
        validate({ ...base, fund: 'Khums Contribution', khums: { marja, type } }, now).khums,
        { marja, type }
      );
  assert.throws(() =>
    validate(
      { ...base, fund: 'Khums Contribution', khums: { marja: 'unknown', type: 'Both Sehm' } },
      now
    )
  );
});
test('contact fields are bounded and name is required', () => {
  for (const patch of [
    { name: '' },
    { name: 'x'.repeat(101) },
    { mobile: 'invalid' },
    { notes: 'x'.repeat(2001) }
  ])
    assert.throws(() => validate({ ...base, ...patch }, now));
});
test('search normalises email and mobile and does not require lost ID', () => {
  const d = indexFields(
    { name: 'Jane Smith', email: 'Jane@Example.com', mobile: '0412 345 678', recurring: {} },
    'abc'
  );
  for (const text of ['JANE@example.com', '0412345678', '+61 412 345 678', 'Jane S', 'MWA-ABC'])
    assert.ok(d.searchKeys.includes(searchTerm(text)));
  assert.equal(mobile('61412345678'), '+61412345678');
  assert.equal(d.recurringMode, 'recurring');
});
test('public event list excludes pending/private and whitelists details', () => {
  assert.equal(publicEvent({ status: 'pending', visibility: 'public' }, 'x'), null);
  assert.equal(publicEvent({ status: 'confirmed', visibility: 'private' }, 'x'), null);
  const e = publicEvent(
    {
      status: 'confirmed',
      departmentName: 'MWA Programs',
      contactEmail: 'private',
      title: 'Program'
    },
    'x'
  );
  assert.equal(e.title, 'Program');
  assert.equal(e.contactEmail, undefined);
});
test('event checkout rechecks availability and chosen Sydney date', async () => {
  const db = {
    doc: () => ({
      get: async () => ({
        data: () => ({
          status: 'confirmed',
          visibility: 'public',
          title: 'Test',
          startAt: '2026-11-04T22:00:00Z'
        })
      })
    })
  };
  assert.equal(
    (await eventForDonation(db, { scope: 'event', date: '2026-11-05', eventId: 'x' })).title,
    'Test'
  );
  await assert.rejects(() =>
    eventForDonation(db, { scope: 'event', date: '2026-11-04', eventId: 'x' })
  );
});
test('Sydney date boundaries handle DST changes', () => {
  assert.equal(new Date(midnight('2026-10-04')).toISOString(), '2026-10-03T14:00:00.000Z');
  assert.equal(new Date(midnight('2026-10-05')).toISOString(), '2026-10-04T13:00:00.000Z');
});
test('search uses indexed predicates and bounded stable pagination', async () => {
  const calls = [];
  const q = {
    where: (...a) => (calls.push(['where', ...a]), q),
    orderBy: (...a) => (calls.push(['orderBy', ...a]), q),
    limit: (n) => (calls.push(['limit', n]), q),
    get: async () => ({ docs: [], size: 0 })
  };
  const result = await listRecords(
    { collection: () => q },
    {
      search: 'A@EXAMPLE.COM',
      fund: 'General Donation',
      recurringMode: 'recurring',
      from: '2026-11-01',
      to: '2026-11-02'
    }
  );
  assert.ok(calls.some((c) => c[1] === 'searchKeys' && c[3] === 'a@example.com'));
  assert.ok(calls.some((c) => c[0] === 'limit' && c[1] === 51));
  assert.equal(result.next, null);
  await assert.rejects(() => listRecords({}, { to: 'bad' }), /valid dates/);
});

test('Fitra requires an explicit valid category and retains allocation', () => {
  for (const category of ['Syed', 'Non-Syed'])
    assert.deepEqual(validate({ ...base, fund: 'Fitra', fitra: { category } }, now).fitra, {
      category
    });
  for (const fitra of [undefined, {}, { category: 'Other' }])
    assert.throws(() => validate({ ...base, fund: 'Fitra', fitra }, now), /Syed/);
  assert.equal(validate({ ...base, fitra: { category: 'Syed' } }, now).fitra, undefined);
});

test('export cutoff is validated before queries', async () => {
  await assert.rejects(
    () => listRecords({ collection: () => ({}) }, { asOf: 'invalid' }),
    /timestamp/
  );
});
