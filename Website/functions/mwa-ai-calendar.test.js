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
  assert.match(b.answer, /2027-02-10/);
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
