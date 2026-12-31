// Volunteers (#473): the pure rules for volunteer calls, jobs and sign-ups. No Firestore here.
'use strict';
const Identity = require('./community-identity'),
  Niaz = require('./niaz-model'),
  R = require('./reciters-model'),
  { dateKey, midnight } = require('./donation-records');
const { fault, id, text, email, hash, mobile } = R;
const HOUR = 3600000,
  GROUPS = { ladies: 'Ladies', gents: 'Gents' },
  MAX_JOBS = 40,
  MAX_EVENTS = 12,
  ACTIVITY = 'activity',
  YOUNG = 'Young volunteer',
  // Entries this module keeps on an event's Volunteers list. Anything else was typed by hand.
  EVENT_ITEM = 'vol_';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A Sydney date and clock time as an instant. Safe on the days the clocks change. */
function at(date, time) {
  const start = Number(new Date(midnight(date))),
    [hours, minutes] = time.split(':').map(Number),
    plain = start + hours * HOUR + minutes * 60000;
  for (const shift of [0, -HOUR, HOUR]) {
    const shown = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Australia/Sydney',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(new Date(plain + shift));
    if (shown === time) return plain + shift;
  }
  return plain;
}
const nextDay = (date) =>
  new Date(Date.parse(date + 'T12:00:00Z') + 24 * HOUR).toISOString().slice(0, 10);
function span(date, from, to) {
  const start = at(date, from),
    end = to ? at(to <= from ? nextDay(date) : date, to) : 0;
  return {
    startAt: new Date(start).toISOString(),
    endAt: end ? new Date(end).toISOString() : ''
  };
}
/** A job's own hours, on the event's date. Hours just after midnight belong to an evening event. */
function jobTimes(job, occasion) {
  if (!job.from || !occasion?.startAt) return { startAt: '', endAt: '' };
  const date = dateKey(occasion.startAt),
    evening = Date.parse(occasion.startAt) >= at(date, '12:00');
  return span(job.from < '05:00' && evening ? nextDay(date) : date, job.from, job.to);
}
function time(value, label, required = false) {
  const clean = text(value || '', label, 5, required);
  if (clean && !TIME.test(clean)) throw fault(400, 'Check ' + label + '.');
  return clean;
}
/** Names go into emails and lists, so nothing that could be a web address or a message is taken. */
function personName(value, label, max = 80) {
  const clean = text(value || '', label, max, true)
    .normalize('NFKC')
    .replace(/\s+/g, ' ');
  if (
    Identity.hasControl(clean) ||
    /[<>@/:\\\d]|www\.|\.(com|net|org|au|info|io|co|ru|cn)\b/i.test(clean)
  )
    throw fault(400, 'Check ' + label + '. Use letters only.');
  return clean;
}
/** Public pages show a first name and last initial, never a full name. */
function shortName(signup) {
  if (signup.minor) return YOUNG;
  const parts = String(signup.name || '')
    .trim()
    .split(/\s+/);
  return parts.length > 1
    ? parts[0] + ' ' + Array.from(parts.at(-1))[0].toUpperCase() + '.'
    : parts[0];
}
function flag(value, label) {
  if (value !== undefined && typeof value !== 'boolean') throw fault(400, 'Check ' + label + '.');
  return value === true;
}
/** The jobs on a call. A job keeps its id when edited, so its sign-ups stay with it. */
function jobs(input, places, previous = [], newId) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_JOBS)
    throw fault(400, `Add between 1 and ${MAX_JOBS} jobs.`);
  const known = new Set(previous.map((job) => job.id)),
    seen = new Set();
  return input.map((row) => {
    const own = row?.id && known.has(row.id) && !seen.has(row.id) ? row.id : newId(),
      from = time(row?.from, 'the job start time'),
      to = time(row?.to, 'the job finish time');
    seen.add(own);
    if (!places.includes(row?.at)) throw fault(400, 'Choose the event for each job.');
    if (!Number.isInteger(row.needed) || row.needed < 1 || row.needed > 200)
      throw fault(400, 'Say how many people each job needs, from 1 to 200.');
    if (to && !from) throw fault(400, 'Add a start time to each job that has a finish time.');
    return {
      id: own,
      at: row.at,
      name: text(row.name || '', 'each job name', 80, true),
      needed: row.needed,
      from,
      to,
      note: text(row.note || '', 'the job note', 200),
      minors: flag(row.minors, 'who can do each job')
    };
  });
}
/** A whole call as typed by a Lead. Events are checked against the calendar by the caller. */
function call(input, previous, newId) {
  const kind = previous?.kind || input.kind;
  if (!['event', 'activity'].includes(kind)) throw fault(400, 'Choose Event or Activity.');
  if (!Object.hasOwn(GROUPS, String(input.group))) throw fault(400, 'Choose Ladies or Gents.');
  let eventIds = [],
    activity = null;
  if (kind === 'event') {
    if (!Array.isArray(input.eventIds) || !input.eventIds.length)
      throw fault(400, 'Choose at least one event.');
    eventIds = [...new Set(input.eventIds.map(id))];
    if (eventIds.length > MAX_EVENTS)
      throw fault(400, `Choose no more than ${MAX_EVENTS} events for one call.`);
  } else {
    const date = text(input.date || '', 'the date', 10, true),
      from = time(input.from, 'the start time', true),
      to = time(input.to, 'the finish time');
    activity = {
      date,
      from,
      to,
      place: text(input.place || '', 'the place', 200, true),
      bring: text(input.bring || '', 'what to bring', 300),
      ...span(date, from, to)
    };
  }
  let closesAt = '';
  if (input.closesDate)
    closesAt = new Date(
      at(
        text(input.closesDate, 'the closing date', 10),
        time(input.closesTime, 'the closing time', true)
      )
    ).toISOString();
  return {
    kind,
    group: input.group,
    title: text(input.title || '', 'the title', 120, kind === 'activity'),
    note: text(input.note || '', 'the message', 1000),
    eventIds,
    activity,
    closesAt,
    jobs: jobs(input.jobs, kind === 'event' ? eventIds : [ACTIVITY], previous?.jobs, newId)
  };
}
/** Where and when a call happens: its calendar events, or its one activity. */
function occasions(call, events) {
  if (call.kind === 'activity')
    return [
      {
        id: ACTIVITY,
        title: call.title,
        startAt: call.activity.startAt,
        endAt: call.activity.endAt,
        venueName: call.activity.place,
        live: true,
        gone: false
      }
    ];
  return call.eventIds
    .map((eventId) => {
      const event = events.get(eventId);
      return {
        id: eventId,
        title: event?.title || 'Event no longer on the calendar',
        startAt: event?.startAt || '',
        endAt: event?.endAt || '',
        venueName: event?.venueName || '',
        // A cancelled or removed event takes no more sign-ups.
        live: !!event && Niaz.eligible(event, eventId),
        // Certainly not happening. Not live and not gone means the office is still deciding.
        gone: !event || ['cancelled', 'rejected'].includes(event.status)
      };
    })
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
}
/** Jobs whose date or time changed and that this person has not confirmed since. */
const unsure = (signup) => (signup.unsure || []).filter((key) => signup.jobs.includes(key));
/** Every job with its hours, how many have signed up, and what can still be done with it. */
function board(call, places, signups, now = Date.now()) {
  const byId = new Map(places.map((place) => [place.id, place])),
    closed = call.status !== 'open' || (call.closesAt && Date.parse(call.closesAt) <= now);
  return call.jobs
    .map((job, order) => {
      const place = byId.get(job.at),
        hours = jobTimes(job, place),
        eventStart = Date.parse(place?.startAt || ''),
        starts = Date.parse(hours.startAt) || eventStart;
      return {
        ...job,
        ...hours,
        order,
        signed: signups.filter((row) => row.status === 'in' && row.jobs.includes(job.id)).length,
        // Still counted in `signed`: they keep their place until they answer.
        unsure: signups.filter((row) => row.status === 'in' && unsure(row).includes(job.id)).length,
        // Sign-ups stop when the job or its event starts, whichever is first.
        open: !closed && !!place?.live && Math.min(starts, eventStart) > now,
        started: starts <= now
      };
    })
    .sort(
      (a, b) =>
        places.findIndex((place) => place.id === a.at) -
          places.findIndex((place) => place.id === b.at) ||
        Number(b.needed > b.signed) - Number(a.needed > a.signed) ||
        a.order - b.order
    )
    .map(({ order: _, ...job }) => job);
}
const jobIds = (value) => {
  if (!Array.isArray(value) || value.length > MAX_JOBS) throw fault(400, 'Choose from the jobs.');
  return [...new Set(value.map(id))];
};
/**
 * Moves someone from `current` jobs to `wanted` ones. A Lead (`lead`) may also change jobs that
 * have closed or started, but nobody can put an under-18 in a job that is only for adults.
 */
function choose(rows, current, wanted, { minor, lead = false }) {
  const byId = new Map(rows.map((job) => [job.id, job]));
  for (const key of wanted) {
    const job = byId.get(key);
    if (!job) throw fault(409, 'These jobs have changed. Refresh the page and try again.');
    if (minor && !job.minors) throw fault(409, `${job.name} is only for people aged 18 or over.`);
    if (!current.includes(key) && !job.open && !lead)
      throw fault(409, `Sign-ups for ${job.name} have closed.`);
  }
  const lost = current.filter((key) => !wanted.includes(key) && byId.has(key));
  for (const key of lost)
    if (byId.get(key).started && !lead)
      throw fault(
        409,
        `${byId.get(key).name} has already started. Please call the Volunteer Lead.`
      );
  return { added: wanted.filter((key) => !current.includes(key)), lost };
}
/** The parent or guardian of a young volunteer. Their mobile must be their own. */
function guardian(input, own) {
  const name = personName(input?.name, 'the parent or guardian’s full name', 120),
    phone = mobile(input?.mobile);
  if (phone === own)
    throw fault(400, 'The parent or guardian’s mobile must be different from the young person’s.');
  return { name, mobile: phone, email: email(input?.email) };
}
// One sign-up per person per call. A mobile shared by a family also needs the name.
const personKey = (phone, sharedName = '') =>
  hash('volunteer:' + phone + ':' + Identity.normalName(sharedName));
const signupId = (callId, key) => hash(callId + ':' + key);
/** One person's entry on an event's Volunteers list. It never holds a mobile number. */
function eventItem(call, eventId, signup) {
  const names = call.jobs
    .filter((job) => job.at === eventId && signup.jobs.includes(job.id))
    .map((job) => job.name);
  if (call.status === 'cancelled' || signup.status !== 'in' || !names.length) return null;
  const duty = GROUPS[call.group] + ': ' + names.join(', ');
  return {
    id: EVENT_ITEM + signup.id.slice(0, 32),
    name: signup.minor ? YOUNG : signup.name.slice(0, 120),
    phone: '',
    duty: duty.length <= 120 ? duty : duty.slice(0, 117) + '...'
  };
}
/** The event's list with this module's entries replaced and hand-typed ones untouched. */
function eventList(list, items) {
  const typed = (Array.isArray(list) ? list : []).filter(
    (item) => !String(item?.id || '').startsWith(EVENT_ITEM)
  );
  return [...typed, ...items];
}

// ── What each person was last shown (#482) ──────────────────────────────────
const when = (value, options) =>
  new Date(value).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', ...options });
const date = (value) => when(value, { weekday: 'long', day: 'numeric', month: 'long' }),
  day = (value) =>
    when(value, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }),
  clock = (value) => when(value, { hour: 'numeric', minute: '2-digit' });
const count = (job) =>
  `${job.signed} signed up${job.unsure ? `, ${job.unsure} not confirmed` : ''}, ${job.needed} needed`;
const placeDetails = (place) => ({
  title: place.title,
  at: place.startAt,
  startAt: '',
  endAt: place.endAt,
  venue: place.venueName,
  off: false
});
/** The details of one job that matter to the person doing it. */
const glance = (job, place) => ({
  ...placeDetails(place),
  startAt: job.startAt,
  endAt: job.startAt ? job.endAt : place.endAt,
  off: !place.live
});
/** Changes when anything a volunteer at this place should hear about changes. */
const placeKey = (place, jobs) =>
  hash(
    JSON.stringify(
      place.gone
        ? 'gone'
        : [
            place.startAt,
            place.endAt,
            place.venueName,
            jobs.map((job) => [job.id, job.startAt, job.endAt]).sort()
          ]
    )
  );
/** The kind of news between two sets of details, or '' when there is none. */
function difference(before, after) {
  if (after.off) return before.off ? '' : 'cancelled';
  if (before.off) return 'back';
  if (before.at !== after.at || before.startAt !== after.startAt) return 'moved';
  return before.endAt !== after.endAt || before.venue !== after.venue ? 'details' : '';
}
const same = (a, b) =>
  a.off === b.off &&
  a.at === b.at &&
  a.startAt === b.startAt &&
  a.endAt === b.endAt &&
  a.venue === b.venue;
/** `seen` for jobs someone has just chosen: they were looking at these details. */
const seenNow = ({ places, jobs }, ids) =>
  Object.fromEntries(
    jobs
      .filter((job) => ids.includes(job.id))
      .map((job) => [
        job.id,
        glance(
          job,
          places.find((place) => place.id === job.at)
        )
      ])
  );
/**
 * What one person needs to hear about the jobs in `ids`; null when nothing has changed for them.
 * News not yet sent is joined up, so two quick changes are one message about the final details.
 */
function news(signup, { call, places, jobs }, ids, now) {
  const seen = { ...signup.seen },
    pending = signup.mail === 'news' ? { ...signup.news } : {},
    ask = new Set(unsure(signup));
  let changed = false,
    told = false;
  for (const id of signup.jobs.filter((key) => ids.includes(key))) {
    const job = jobs.find((row) => row.id === id),
      place = job && places.find((row) => row.id === job.at),
      last = seen[id];
    if (!place || !last) continue;
    const off = call.status === 'cancelled' || place.gone,
      next = off ? { ...last, off: true } : glance(job, place);
    if (same(last, next)) continue;
    const from = pending[id]?.was || last;
    // Nobody is told about something that has already started.
    if (Date.parse(from.at) <= now || Date.parse(next.at) <= now) continue;
    const kind = difference(from, next),
      asked = pending[id]?.asked || !ask.has(id);
    seen[id] = next;
    changed = true;
    if (!kind) {
      if (pending[id]?.asked) ask.delete(id);
      delete pending[id];
      continue;
    }
    if (kind === 'moved' || kind === 'back') ask.add(id);
    if (kind === 'cancelled') ask.delete(id);
    pending[id] = { kind, was: from, asked };
    told = true;
  }
  if (!changed) return null;
  const waiting = Object.keys(pending).length > 0;
  return {
    seen,
    news: pending,
    unsure: [...ask],
    told,
    ...(waiting ? { mail: 'news' } : signup.mail === 'news' ? { mail: '' } : {})
  };
}
/** Stands for exactly the details being asked about, so an old page cannot confirm a new time. */
function question(signup, { places, jobs }) {
  const rows = unsure(signup)
    .map((id) => jobs.find((job) => job.id === id))
    .map((job) => [job, places.find((place) => place.id === job?.at)])
    .filter(([job, place]) => place?.live && !job.started);
  return {
    jobs: rows.map(([job]) => job.id),
    key: rows.length
      ? hash(JSON.stringify(rows.map(([job, place]) => [job.id, glance(job, place)]))).slice(0, 32)
      : ''
  };
}
module.exports = {
  GROUPS,
  date,
  day,
  clock,
  count,
  unsure,
  placeDetails,
  placeKey,
  difference,
  seenNow,
  news,
  question,
  MAX_JOBS,
  ACTIVITY,
  YOUNG,
  EVENT_ITEM,
  fault,
  id,
  text,
  email,
  hash,
  mobile,
  at,
  personName,
  shortName,
  call,
  occasions,
  board,
  jobIds,
  choose,
  guardian,
  personKey,
  signupId,
  eventItem,
  eventList
};
