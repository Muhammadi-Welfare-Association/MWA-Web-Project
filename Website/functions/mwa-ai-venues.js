'use strict';
// Venue availability for MWA Khadim (#307). The public calendar shows the same free and busy times
// without signing in. Who booked, what for and any contact detail is never read here.
const C = require('./generated/calendar-runtime.cjs');
const { dateKey } = require('./donation-records');
const { resolveDate } = require('./mwa-ai-calendar');
const HOUR = 3600000;
const SEARCH_DAYS = 14;
const BOOK = {
  id: 'book',
  title: 'Open event booking form',
  href: '/calendar/?action=new-booking'
};
const AUDIENCES = {
  family: 'family event',
  ladies: 'ladies only',
  gents: 'gents only',
  kids: 'kids only'
};
// Suggested times stay within the ordinary day unless the visitor asked for something earlier or later.
const DAY_START = 8 * 60,
  DAY_END = 23 * 60;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const sydney = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Australia/Sydney',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});
const addDays = (date, days) => {
  const day = new Date(date + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
};
// The instant of a Sydney wall-clock time, or null for the hour skipped when daylight saving starts.
function instant(date, minutes) {
  const day = addDays(date, Math.floor(minutes / 1440)),
    left = minutes % 1440,
    clock = [Math.floor(left / 60), left % 60].map((n) => String(n).padStart(2, '0')).join(':');
  for (const offset of [11, 10]) {
    const ms = Date.parse(day + 'T' + clock + ':00Z') - offset * HOUR;
    if (sydney.format(ms).replace(', ', 'T') === day + 'T' + clock) return ms;
  }
  return null;
}
function minutesOf(value) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
const clockText = (minutes) => {
  const left = minutes % 1440,
    hour = Math.floor(left / 60);
  return `${hour % 12 || 12}:${String(left % 60).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
};
const span = (from, length) =>
  `${clockText(from)} to ${clockText(from + length)}` +
  (from < 1440 && from + length > 1440 ? ' the next day' : '');
const dayText = (date) =>
  new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', dateStyle: 'full' }).format(
    new Date(date + 'T12:00:00Z')
  );
function requestedDate(value, now, from) {
  const weekday = WEEKDAYS.indexOf(
    String(value || '')
      .toLowerCase()
      .replace(/^(this|next)[- ]/, '')
  );
  if (weekday < 0) return resolveDate(value, now);
  const today = dateKey(now),
    current = new Date(today + 'T12:00:00Z').getUTCDay();
  const ahead = (weekday - current + 7) % 7;
  // Said on a Saturday morning, Saturday evening is today; once that time has passed it is next week.
  return addDays(today, !ahead && from !== null && instant(today, from) <= now ? 7 : ahead);
}
const plain = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
// One clear match only. "the hall" names nothing, so every suitable hall is checked instead.
function findVenue(venues, query) {
  const wanted = plain(query);
  if (!wanted || ['hall', 'the hall', 'venue', 'mwa', 'mwa hall', 'centre'].includes(wanted))
    return null;
  const exact = venues.filter((v) => plain(v.name) === wanted);
  if (exact.length === 1) return exact[0];
  const words = wanted.split(' ');
  const partial = venues.filter((v) => {
    const name = plain(v.name).split(' ');
    return words.every((word) => name.includes(word));
  });
  return partial.length === 1 ? partial[0] : undefined;
}
// True when the booking form would find no clash, using its own conflict rules.
function checker(venues, bookings, audience, earliest) {
  const byId = new Map(venues.map((v) => [v.id, v]));
  const busy = bookings.map((b) => ({
    ...b,
    _buf: C.resolveBufferHours(byId.get(b.venueId))
  }));
  const relevant = new Map(
    venues.map((v) => [
      v.id,
      busy.filter((b) =>
        C.venueConflictReason({ venueId: v.id, audience }, b, v, byId.get(b.venueId))
      )
    ])
  );
  return (venue, date, from, length) => {
    const start = instant(date, from),
      end = instant(date, from + length);
    if (start === null || end === null || start < earliest) return false;
    if (C.audienceError(venue, audience)) return false;
    const wanted = {
      startAt: new Date(start).toISOString(),
      endAt: new Date(end).toISOString(),
      _buf: C.resolveBufferHours(venue)
    };
    return !relevant.get(venue.id).some((b) => C.rangesConflict(wanted, b, 0));
  };
}
// The closest free start before and after the time asked for, on the same day and for the same length.
function nearestTimes(free, venue, date, from, length) {
  const first = Math.min(DAY_START, from),
    last = Math.max(DAY_END, from + length) - length;
  let earlier = null,
    later = null;
  for (let start = Math.ceil(first / 30) * 30; start <= last; start += 30) {
    if (start === from || !free(venue, date, start, length)) continue;
    if (start < from) earlier = start;
    else if (later === null) later = start;
  }
  return [earlier, later].filter((start) => start !== null);
}
const bullets = (items) => items.map((item) => '• ' + item).join('\n');
const label = (venue) =>
  String(venue.name).slice(0, 80) +
  (Number(venue.capacity) > 0 ? ` (up to ${Number(venue.capacity)} people)` : '');
const CLOSING = 'MWA approves each booking request before it is confirmed.';
async function venueAnswer(reader, request, now = new Date()) {
  const title = 'Venue availability',
    reply = (parts, booking) => ({
      title,
      answer: parts.filter(Boolean).join('\n\n'),
      links: [booking ? { ...BOOK, booking } : BOOK]
    });
  const from = minutesOf(request.startTime),
    date = request.date ? requestedDate(request.date, now, from) : null,
    until = minutesOf(request.endTime),
    audience = Object.hasOwn(AUDIENCES, request.audience) ? request.audience : '';
  const missing = [
    !date && 'the date',
    from === null && 'the start time',
    until === null && 'the finish time',
    !audience && 'whether it is a family, ladies only, gents only or kids only event',
    !request.eventType && 'what type of event it is'
  ].filter(Boolean);
  if (missing.length) return reply(['To check availability, please tell me:\n' + bullets(missing)]);
  if (date < dateKey(now))
    return reply([dayText(date) + ' has already passed. Please give a future date.']);
  // A finish at or before the start means the next day, as on the booking form.
  const length = until > from ? until - from : until + 1440 - from;
  try {
    const { venues: all, bookings } = await reader.venueDiary(
      instant(addDays(date, -SEARCH_DAYS - 3), 0),
      instant(addDays(date, SEARCH_DAYS + 3), 0)
    );
    const venues = all.filter((v) => v.active && v.hireable && v.name);
    const free = checker(
      all,
      bookings,
      audience,
      now.getTime() + C.calendarPolicy.minimumPublicLeadHours * HOUR
    );
    const named = findVenue(venues, request.query);
    const heading = `${dayText(date)}, ${span(from, length)}, ${AUDIENCES[audience]}`;
    const details = {
      title: request.eventType.charAt(0).toUpperCase() + request.eventType.slice(1),
      audience,
      date
    };
    const times = { start: hhmm(from), end: hhmm(until) };
    const unknown =
      named === undefined && 'I could not match that venue name, so I checked every venue.';
    const open = venues.filter((v) => free(v, date, from, length));
    if (named && open.includes(named))
      return reply([heading, `${label(named)} is AVAILABLE at the moment.`, CLOSING], {
        ...details,
        ...times,
        venueId: named.id
      });
    if (!named && open.length)
      return reply(
        [heading, unknown, 'AVAILABLE at the moment:\n' + bullets(open.map(label)), CLOSING],
        { ...details, ...times }
      );
    const start = instant(date, from);
    const why =
      (start !== null &&
        start < now.getTime() + C.calendarPolicy.minimumPublicLeadHours * HOUR &&
        `That time is too soon. Bookings must start at least ${C.calendarPolicy.minimumPublicLeadHours} hours from now.`) ||
      (named && C.audienceError(named, audience)) ||
      '';
    const suitable = (named ? [named] : venues).filter((v) => !C.audienceError(v, audience));
    const sameDay = suitable
      .map((v) => ({ v, starts: nearestTimes(free, v, date, from, length) }))
      .filter((entry) => entry.starts.length);
    const parts = [
      heading,
      unknown,
      named
        ? `${named.name} is NOT AVAILABLE at this time.`
        : 'NO venue is available at this time.',
      why,
      sameDay.length &&
        'Other free times that day:\n' +
          bullets(
            sameDay.map(
              ({ v, starts }) => `${v.name}: ${starts.map((s) => span(s, length)).join(', or ')}`
            )
          ),
      open.length && 'Other venues free at the time you asked for:\n' + bullets(open.map(label))
    ];
    if (!sameDay.length && !open.length) {
      const nearby = [];
      for (let n = 1; n <= SEARCH_DAYS && nearby.length < 3; n++)
        for (const day of [addDays(date, n), addDays(date, -n)]) {
          const choices = suitable.filter((v) => free(v, day, from, length));
          if (choices.length && nearby.length < 3)
            nearby.push(dayText(day) + ': ' + choices.map((v) => v.name).join(', '));
        }
      parts.push(
        nearby.length
          ? 'Nearby dates free at the same time:\n' + bullets(nearby)
          : 'I found no free date within two weeks. Please try another date or contact MWA.'
      );
    }
    return reply([...parts, CLOSING], details);
  } catch {
    return reply([
      'I could not check availability just now. Please try again shortly or open the booking calendar.'
    ]);
  }
}
function hhmm(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
module.exports = { venueAnswer, instant, AUDIENCES, BOOK };
