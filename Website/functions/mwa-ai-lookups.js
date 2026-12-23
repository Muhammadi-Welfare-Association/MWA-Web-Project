'use strict';
// Runs the public lookups Gemini asked for and checks its wording against the results (#286).
// Gemini chooses from this fixed list; the server alone reads and formats every fact.
const { hijriDay } = require('./mwa-ai-hijri');
const KINDS = [
  'programme',
  'programme-list',
  'islamic-date',
  'prayer',
  'gregorian-to-hijri',
  'hijri-to-gregorian',
  'membership',
  'school',
  'tutoring',
  'registrations',
  'venue',
  'guide',
  'document'
];
const MAX = 3;
const TITLES = {
  programme: 'MWA programmes',
  'programme-list': 'MWA programmes',
  'islamic-date': 'Key Islamic dates',
  prayer: 'Prayer times',
  'gregorian-to-hijri': 'Calendar conversion',
  'hijri-to-gregorian': 'Calendar conversion'
};
const PERIODS = ['today', 'this-week', 'next-week'];
const PRAYERS = ['all', 'fajr', 'zohrain', 'maghreb', 'asr', 'isha', 'sunrise', 'sunset'];
const AUDIENCES = Object.keys(require('./mwa-ai-venues').AUDIENCES);
const text = (value, size) => (typeof value === 'string' ? value.trim().slice(0, size) : '');
function clean(lookups) {
  const seen = new Set();
  return (Array.isArray(lookups) ? lookups : [])
    .filter((item) => item && KINDS.includes(item.kind))
    .map((item) => ({
      kind: item.kind,
      query: text(item.query, 160),
      date: text(item.date, 20) || (item.kind === 'prayer' ? 'today' : ''),
      year: Number.isInteger(item.year) ? item.year : 0,
      prayerName: PRAYERS.includes(item.prayerName) ? item.prayerName : 'all',
      period: PERIODS.includes(item.period) ? item.period : 'this-week',
      ...(item.kind === 'venue' && {
        startTime: text(item.startTime, 5),
        endTime: text(item.endTime, 5),
        audience: AUDIENCES.includes(item.audience) ? item.audience : '',
        eventType: text(item.eventType, 80).replace(/[\r\n]+/g, ' ')
      })
    }))
    .filter((item) => {
      const key = JSON.stringify(item);
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, MAX);
}
// "First of Muharram" is a day to work out, not an occasion to look up by name.
function asHijriDate(item) {
  if (item.kind !== 'islamic-date') return item;
  const found = hijriDay(item.query),
    year = found?.year || item.year;
  // A Gregorian year needs the occasion search, which handles both calendars.
  if (!found || year >= 1900) return item;
  const two = (n) => String(n).padStart(2, '0');
  return {
    ...item,
    kind: 'hijri-to-gregorian',
    date: (year ? year + '-' : '') + two(found.month) + '-' + two(found.day)
  };
}
async function one(reader, item, content, now, documents) {
  if (item.kind === 'programme' || item.kind === 'islamic-date')
    return require('./mwa-ai-events').eventAnswer(
      reader,
      {
        eventKind: item.kind === 'programme' ? 'programme' : 'islamic',
        eventQuery: item.query,
        eventDate: item.date,
        eventYear: item.year
      },
      now
    );
  if (item.kind === 'programme-list')
    return require('./mwa-ai-programmes').programmeAnswer(reader, item.period, now);
  if (['prayer', 'gregorian-to-hijri', 'hijri-to-gregorian'].includes(item.kind))
    return require('./mwa-ai-calendar').calendarAnswer(
      reader,
      { calendarKind: item.kind, calendarDate: item.date, prayerName: item.prayerName },
      now
    );
  if (item.kind === 'document')
    return require('./mwa-ai-documents').answer(documents.db, item.query, documents.list);
  if (item.kind === 'guide') return require('./mwa-ai-guides').guideAnswer(item.query);
  if (item.kind === 'venue') return require('./mwa-ai-venues').venueAnswer(reader, item, now);
  return require('./mwa-ai-public-info').infoAnswer(reader, item.kind, content, now);
}
async function run(reader, asked, content, now = new Date(), documents = { list: [] }) {
  const lookups = asked.map(asHijriDate);
  const results = await Promise.all(
    lookups.map((item) => one(reader, item, content, now, documents))
  );
  return results.map((result, i) => ({
    kind: lookups[i].kind,
    title: result.title || TITLES[lookups[i].kind],
    text: result.answer,
    links: result.links || [],
    ...(result.guide && { guide: lookups[i].query }),
    ...(result.document && { document: lookups[i].query })
  }));
}
// Urdu and Arabic digits count as the same numbers; 08, 8 and 1,300 / 1300 match.
const ascii = (value) =>
  String(value)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/(\d),(?=\d{3}\b)/g, '$1');
const CLOCK = /(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s?m\b)?/gi;
function figures(value) {
  const source = ascii(value),
    clocks = [];
  const rest = source.replace(CLOCK, (_, hour, minute, half) => {
    clocks.push({ time: Number(hour) + ':' + minute, half: (half || '').toLowerCase() });
    return ' ';
  });
  return { clocks, numbers: (rest.match(/\d+(?:\.\d+)?/g) || []).map((n) => String(Number(n))) };
}
// True only when every clock time and number in the reply appears in the server's facts. Plain
// numbers (never clock times) may also repeat the visitor's own question.
function grounded(reply, facts, question = '') {
  // The numbers in front of steps are only counting, on lines of their own or 1, 2, 3 in a sentence.
  let step = 1;
  const text = String(reply)
    .replace(/(^|\s)(\d{1,2})[.)۔](?=\s)/g, (all, gap, n) => (+n === step ? (step++, gap) : all))
    .replace(/^\s*\d{1,2}[.)]\s/gm, '');
  const said = figures(text),
    known = figures(facts),
    numbers = new Set([...known.numbers, ...figures(question).numbers]);
  return (
    said.clocks.every((c) =>
      known.clocks.some((k) => k.time === c.time && (!c.half || !k.half || c.half === k.half))
    ) && said.numbers.every((n) => numbers.has(n))
  );
}
module.exports = { KINDS, PERIODS, PRAYERS, AUDIENCES, MAX, clean, run, grounded };
