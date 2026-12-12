'use strict';
const fail = (message) => {
  throw Object.assign(Error(message), { status: 400 });
};
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function addDays(value, n) {
  if (!date(value) || !Number.isSafeInteger(n)) fail('Choose a real date and whole calendar days.');
  const d = new Date(value + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function local(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(now),
    get = (t) => parts.find((p) => p.type === t).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`
  };
}
function clean(input, definition) {
  if (
    !input ||
    typeof input.enabled !== 'boolean' ||
    !Array.isArray(input.channels) ||
    input.channels.some((c) => c !== 'email') ||
    new Set(input.channels).size !== input.channels.length ||
    (input.enabled && !input.channels.includes('email'))
  )
    fail('Choose email delivery. WhatsApp and SMS are not connected yet.');
  if (!['scheduled', 'recurring'].includes(definition.kind)) {
    if (input.schedule != null)
      fail('This notification is triggered by its source event and has no recurring schedule.');
    return { enabled: input.enabled, channels: [...input.channels].sort(), schedule: null };
  }
  const s = input.schedule;
  if (definition.kind === 'recurring' && (!s || !date(s.startDate)))
    fail('Choose a real start date for the recurring notification.');
  if (
    !s ||
    !Number.isSafeInteger(s.offsetDays) ||
    s.offsetDays < 0 ||
    s.offsetDays > 365 ||
    !['once', 'days', 'weeks', 'months'].includes(s.frequency) ||
    !Number.isSafeInteger(s.interval) ||
    s.interval < 1 ||
    s.interval > 52 ||
    !Number.isSafeInteger(s.count) ||
    s.count < 1 ||
    s.count > 366 ||
    !Number.isSafeInteger(s.durationDays) ||
    s.durationDays < 0 ||
    s.durationDays > 365 ||
    typeof s.timeOfDay !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.timeOfDay)
  )
    fail('Choose valid lead days, recurrence, duration and Sydney send time.');
  if (s.frequency === 'once' && (s.count !== 1 || s.durationDays !== 0))
    fail('A once-only notification has one occurrence and no repeat duration.');
  return {
    enabled: input.enabled,
    channels: [...input.channels].sort(),
    schedule: {
      ...(definition.kind === 'recurring' ? { startDate: s.startDate } : {}),
      offsetDays: s.offsetDays,
      frequency: s.frequency,
      interval: s.interval,
      count: s.count,
      durationDays: s.durationDays,
      timeOfDay: s.timeOfDay
    }
  };
}
function occurrences(anchor, s) {
  if (!date(anchor)) fail('Choose a valid notification anchor.');
  const start = s.startDate || addDays(anchor, -s.offsetDays),
    limit = s.frequency === 'once' ? start : addDays(start, s.durationDays),
    out = [];
  for (let i = 0; i < (s.frequency === 'once' ? 1 : s.count); i++) {
    let on;
    if (s.frequency === 'months') {
      const [y, m, d] = start.split('-').map(Number),
        v = new Date(Date.UTC(y, m - 1 + i * s.interval, 1, 12)),
        last = new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth() + 1, 0, 12)).getUTCDate();
      v.setUTCDate(Math.min(d, last));
      on = v.toISOString().slice(0, 10);
    } else on = addDays(start, i * s.interval * (s.frequency === 'weeks' ? 7 : 1));
    if (on > anchor || on > limit) break;
    out.push(on);
  }
  return out;
}
function due(rule, anchor, { now = Date.now() } = {}) {
  if (!rule.enabled || !rule.channels.includes('email') || !rule.schedule) return false;
  const today = local(now);
  return (
    today.time >= rule.schedule.timeOfDay && occurrences(anchor, rule.schedule).includes(today.date)
  );
}
module.exports = { date, addDays, local, clean, occurrences, due };
