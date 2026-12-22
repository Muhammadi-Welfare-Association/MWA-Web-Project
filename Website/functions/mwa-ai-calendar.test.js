const test = require('node:test'),
  assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url'),
  path = require('node:path');
const { calendarAnswer, resolveDate } = require('./mwa-ai-calendar');
const db = (overrides) => ({
  doc: (key) => {
    assert.equal(key, 'calendarSettings/hijri');
    return { get: async () => ({ exists: true, data: () => ({ overrides }) }) };
  }
});
test('source dates resolve using Sydney day and next occurrence; invalid dates rejected', () => {
  const now = new Date('2026-12-31T14:00:00Z');
  assert.equal(resolveDate('today', now), '2027-01-01');
  assert.equal(resolveDate('12-25', now), '2027-12-25');
  assert.equal(resolveDate('2026-02-30', now), null);
});
test('weekdays are worked out on the server in Sydney time, today included (#369)', () => {
  // 13:00 UTC on Monday 21 December is already Tuesday 22 December in Sydney.
  const tuesday = new Date('2026-12-21T13:00:00Z');
  assert.equal(resolveDate('thursday', tuesday), '2026-12-24');
  assert.equal(resolveDate('Thursday', tuesday), '2026-12-24');
  assert.equal(resolveDate('this-friday', tuesday), '2026-12-25');
  assert.equal(resolveDate('next friday', tuesday), '2026-12-25');
  assert.equal(resolveDate('tuesday', tuesday), '2026-12-22');
  assert.equal(resolveDate('monday', tuesday), '2026-12-28');
  assert.equal(resolveDate('thursdays', tuesday), null);
});
test('prayer answers match actual frontend algorithms in summer and winter', async () => {
  const source = await import(
    pathToFileURL(path.resolve(__dirname, '../../Centralised Calendar/src/utils/prayerTimes.js'))
  );
  for (const date of ['2026-12-25', '2026-06-25']) {
    const answer = await calendarAnswer(null, {
      calendarKind: 'prayer',
      calendarDate: date,
      prayerName: 'maghreb'
    });
    const [h, m] = source.calculatePrayerTimes(date).maghreb.split(':').map(Number);
    assert(
      answer.answer.includes(
        `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
      )
    );
    assert.match(answer.answer, /Kemps Creek/);
  }
});
test('both conversions use saved app overrides and enforce month length', async () => {
  const overrides = [{ hYear: 1448, hMonth: 9, gDate: '2027-02-10' }];
  const a = await calendarAnswer(db(overrides), {
    calendarKind: 'gregorian-to-hijri',
    calendarDate: '2027-02-10'
  });
  assert.match(a.answer, /1 Ramadan 1448/);
  assert.match(a.answer, /moon sighting/);
  const b = await calendarAnswer(db(overrides), {
    calendarKind: 'hijri-to-gregorian',
    calendarDate: '1448-09-01'
  });
  assert.match(b.answer, /Wednesday,? 10 February 2027/);
  const c = await calendarAnswer(db([]), {
    calendarKind: 'hijri-to-gregorian',
    calendarDate: '1448-02-30'
  });
  assert.match(c.answer, /not valid/);
});
test('calendar read errors never fall back to unadjusted dates', async () => {
  const result = await calendarAnswer(
    {
      doc() {
        throw Error('offline');
      }
    },
    { calendarKind: 'gregorian-to-hijri', calendarDate: 'today' }
  );
  assert.match(result.answer, /could not read/);
});

test('an Islamic day without a year is the next one, and day 30 only where the month has it', async () => {
  const ask = (calendarDate, at) =>
    calendarAnswer(db([]), { calendarKind: 'hijri-to-gregorian', calendarDate }, new Date(at));
  assert.match((await ask('01-01', '2026-12-20T02:00:00Z')).answer, /1 Muharram 1449 AH = .*2027/);
  assert.match((await ask('01-01', '2027-07-20T02:00:00Z')).answer, /1 Muharram 1450 AH = .*2028/);
  assert.match(
    (await ask('12-30', '2026-12-20T02:00:00Z')).answer,
    /30 Dhu al-Hijjah 14\d\d AH = /
  );
  assert.match((await ask('02-30', '2026-12-20T02:00:00Z')).answer, /not valid/);
  assert.match((await ask('13-01', '2026-12-20T02:00:00Z')).answer, /not valid/);
});
test('Islamic days are recognised in the words people use, and occasions are left alone', () => {
  const { hijriDay } = require('./mwa-ai-hijri');
  for (const [said, month, day, year = 0] of [
    ['first of muharram', 1, 1],
    ['1st Muharram 1449', 1, 1, 1449],
    ['Muhram', 1, 1],
    ['start of Ramadan 1448', 9, 1, 1448],
    ['Islamic New Year 1449', 1, 1, 1449],
    ['15 Sha’ban', 8, 15],
    ['tenth of Muharram', 1, 10],
    ['12 Rabi al-Awwal', 3, 12],
    ['20 Jumada al-Thani', 6, 20],
    ['Dhul Hijjah', 12, 1],
    ['18 Zilhaj', 12, 18],
    ['Zilqad', 0],
    ['یکم محرم ۱۴۴۹', 1, 1, 1449],
    ['رمضان', 9, 1]
  ])
    assert.deepEqual(hijriDay(said), month ? { month, day, year } : null, said);
  for (const name of ['birth imam ali', 'Ashura', 'Eid ul Fitr', 'birth imam hasan ramadan', ''])
    assert.equal(hijriDay(name), null, name);
});
