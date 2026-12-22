const test = require('node:test'),
  assert = require('node:assert/strict');
const { eventAnswer, matches, startDescription } = require('./mwa-ai-events');
function database(events = [], keyDates = [], overrides = [], full = false) {
  return {
    doc: (p) => {
      assert.equal(p, 'calendarSettings/hijri');
      return { get: async () => ({ exists: true, data: () => ({ overrides }) }) };
    },
    collection: (name) => {
      const rows = name === 'events' ? events : keyDates;
      const q = {
        where() {
          return q;
        },
        orderBy() {
          return q;
        },
        select(...fields) {
          assert(!fields.includes('notes') && !fields.includes('email'));
          return q;
        },
        limit() {
          return q;
        },
        get: async () => ({
          docs: rows.map((r) => ({ data: () => r })),
          size: full ? 501 : rows.length
        })
      };
      return q;
    }
  };
}
const now = new Date('2026-11-13T00:00:00Z'),
  event = {
    title: 'Wiladat Bibi Fatima Zahra (sa)',
    startAt: '2026-11-29T09:07:00Z',
    startPrayer: { key: 'maghreb', offset: 0 },
    status: 'confirmed',
    departmentName: 'MWA Programs',
    visibility: 'public'
  };
test('Milad alias finds actual title and corrects an unambiguous nearby wrong date', async () => {
  const result = await eventAnswer(
    database([event]),
    { eventKind: 'programme', eventQuery: 'Milad', eventDate: '2026-11-30' },
    now
  );
  assert.match(result.answer, /29 November 2026, rather than 30 November 2026/);
  assert.match(result.answer, /Maghrebain/);
  assert.match(result.answer, /8:07 pm/);
  assert.doesNotMatch(result.answer, /fixed start/);
});
test('fixed times and prayer offsets remain distinct', () => {
  assert.match(startDescription({ ...event, startPrayer: null }), /fixed start time/);
  assert.match(
    startDescription({ ...event, startPrayer: { key: 'maghreb', offset: 30 } }),
    /30 minutes after Maghrebain/
  );
});
test('private, pending and masked bookings never appear or trigger corrections', async () => {
  for (const e of [
    { ...event, status: 'pending' },
    { ...event, status: 'cancelled' },
    { ...event, departmentName: 'Venue Hire' },
    { ...event, departmentName: 'Venue Hire', visibility: 'public' }
  ]) {
    const result = await eventAnswer(
      database([e]),
      { eventKind: 'programme', eventQuery: 'Milad', eventDate: '2026-11-30' },
      now
    );
    assert.doesNotMatch(result.answer, /Fatima/);
    assert.match(result.answer, /could not find/);
  }
});
test('ambiguous or truncated searches never assert a corrected date', async () => {
  const query = { eventKind: 'programme', eventQuery: 'Milad', eventDate: '2026-11-30' };
  const many = await eventAnswer(
    database([event, { ...event, title: 'Milad gathering', startAt: '2026-11-28T09:00:00Z' }]),
    query,
    now
  );
  assert.match(many.answer, /Which programme/);
  assert.doesNotMatch(many.answer, /rather than/);
  const limited = await eventAnswer(database([event], [], [], true), query, now);
  assert.doesNotMatch(limited.answer, /rather than/);
  assert.match(limited.answer, /too many/);
});
test('exact Imam Ali observance wins over Imam Ali al-Hadi; disabled entries excluded and overrides used', async () => {
  const dates = [
    { name: 'Wiladat Imam Ali (as)', category: 'Wiladat', month: 7, day: 13 },
    { name: 'Wiladat Imam Ali al-Hadi (as)', category: 'Wiladat', month: 12, day: 15 },
    { name: 'Wiladat Imam Ali (as)', month: 7, day: 13, enabled: false }
  ];
  const result = await eventAnswer(
    database([], dates, [{ hYear: 1448, hMonth: 7, gDate: '2026-12-12' }]),
    { eventKind: 'islamic', eventQuery: 'birth imam ali', eventYear: 1448 },
    now
  );
  assert.match(result.answer, /13 Rajab 1448 AH/);
  assert.match(result.answer, /24 December 2026/);
  assert.doesNotMatch(result.answer, /al-Hadi/);
  assert.match(result.answer, /moon sighting/);
});
test('unavailable reads give no guessed date or time', async () => {
  const result = await eventAnswer(
    {
      collection() {
        throw Error('offline');
      }
    },
    { eventKind: 'programme', eventQuery: 'milad' },
    now
  );
  assert.match(result.answer, /could not refresh/);
});

test('Gregorian year searches include both occurrences when it spans three Hijri years', async () => {
  const result = await eventAnswer(
    database([], [{ name: 'Islamic New Year', category: 'Event', month: 1, day: 1 }]),
    { eventKind: 'islamic', eventQuery: 'Islamic New Year', eventYear: 2008 },
    now
  );
  assert.equal((result.answer.match(/Muharram/g) || []).length, 2);
});

test('an Islamic day is worked out even when Key Islamic Dates does not list it', async () => {
  const { run, clean } = require('./mwa-ai-lookups');
  const ask = async (query, year) =>
    (await run(database([], []), clean([{ kind: 'islamic-date', query, year }]), {}, now))[0].text;
  assert.match(await ask('first of muharram', 1449), /1 Muharram 1449 AH = \w+day,? \d+ June 2027/);
  assert.match(await ask('muharram', 0), /Muharram 1449 AH/);
  assert.match(await ask('muharram', 2027), /1 Muharram 1449 AH — .*2027/);
  assert.match(await ask('birth imam nobody', 0), /could not find/);
});

test('a programme comes with its speaker, venue, audience and details, and no private field', async () => {
  const about = {
    ...event,
    speakerName: 'Maulana Example',
    venueName: 'Main Hall',
    audience: 'ladies',
    programDetails: 'Majlis then dinner. For Niaz contact the Niaz desk.',
    notes: 'SECRET',
    contactName: 'SECRET',
    contactPhone: 'SECRET'
  };
  const ask = async (rows, eventQuery) =>
    (await eventAnswer(database(rows), { eventKind: 'programme', eventQuery }, now)).answer;
  const told = await ask([about], 'Milad');
  for (const part of [
    /Speaker: Maulana Example/,
    /Venue: Main Hall/,
    /For: ladies only/,
    /For Niaz contact the Niaz desk/
  ])
    assert.match(told, part);
  assert.doesNotMatch(told, /SECRET/);
  assert.match(await ask([{ ...event, speakerName: 'TBC' }], 'Milad'), /Speaker: to be confirmed/);
  assert.match(await ask([event], 'Milad'), /Speaker: not listed/);
  assert.match(await ask([about], 'Maulana Example'), /Wiladat Bibi Fatima/);
  const weekly = [1, 8].map((d) => ({ ...about, startAt: `2026-12-0${d}T09:00:00Z` }));
  assert.match(await ask(weekly, 'Milad'), /This programme repeats/);
});

test('usual spellings of weekly programmes are found, even with a date that cannot be read', async () => {
  const weekly = (title) => ({ ...event, title });
  const rows = ['Salatul Jummah - Friday Prayers', 'Weekly | Dua e Tawssul', 'Dua e Nutba'].map(
    weekly
  );
  for (const [eventQuery, title] of [
    ['Juma', /Salatul Jummah/],
    ['Jumuah prayer', /Salatul Jummah/],
    ['Dua e Tawassul', /Tawssul/],
    ['Dua Nudba', /Nutba/]
  ])
    assert.match(
      (
        await eventAnswer(
          database(rows),
          { eventKind: 'programme', eventQuery, eventDate: 'next-month' },
          now
        )
      ).answer,
      title
    );
});

test('a weekly programme asked about between two dates gives the one still to come', async () => {
  const rows = ['2026-11-10', '2026-11-17'].map((d) => ({
    ...event,
    title: 'Weekly | Dua e Tawssul',
    startAt: d + 'T09:00:00Z'
  }));
  const { answer } = await eventAnswer(
    database(rows),
    { eventKind: 'programme', eventQuery: 'Tawassul', eventDate: 'today' },
    now
  );
  assert.match(answer, /17 November 2026/);
  assert.doesNotMatch(answer, /10 November/);
});
test('asked on a Tuesday about Thursday, a weekly programme not on that Thursday gives the next one (#369)', async () => {
  const tuesday = new Date('2026-12-22T02:00:00Z');
  const rows = ['2026-12-17', '2026-12-31'].map((d) => ({
    ...event,
    title: 'Weekly | Dua e Kumail & Majlis',
    startAt: d + 'T09:22:00Z'
  }));
  const { answer } = await eventAnswer(
    database(rows),
    { eventKind: 'programme', eventQuery: 'Dua e Kumail', eventDate: 'thursday' },
    tuesday
  );
  assert.match(answer, /31 December 2026, rather than .*24 December 2026/);
  assert.doesNotMatch(answer, /17 December/);
});
