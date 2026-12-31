// Volunteers (#482): what happens when an event or activity changes, and the day-before reminders.
// Each sign-up keeps what that person was last shown for each job (`seen`). A worker compares it
// with the calendar, so nobody is told twice, a quick correction sends nothing, and a run that is
// interrupted simply carries on next time.
'use strict';
const V = require('./volunteers-model'),
  S = require('./volunteers-store'),
  { at, SETTLE_MS } = require('./reciters-timeline'),
  { dateKey } = require('./donation-records'),
  { shortWhen } = require('./message-texts');
const HOUR = 3600000,
  DAY = 24 * HOUR,
  WINDOW = 3 * HOUR;
const iso = (time) => new Date(time).toISOString();
const ahead = (value, now) => Date.parse(value) > now;

/** Runs `work` for each row, a few at a time. */
async function each(rows, work) {
  for (let i = 0; i < rows.length; i += 10) await Promise.all(rows.slice(i, i + 10).map(work));
}

// ── Merged events ───────────────────────────────────────────────────────────
/**
 * Moves a call's jobs to the event that was kept. Sign-ups belong to jobs, so they move with them,
 * and every link still works because the call and the sign-ups keep their own ids.
 */
async function followMerge(db, callId, now) {
  const eventIds = await db.runTransaction(async (tx) => {
    const call = S.data(await tx.get(S.callRef(db, callId)));
    if (!call?.eventIds.length) return [];
    const events = await S.eventsFor(db, tx, call.eventIds),
      moved = new Map();
    for (const id of call.eventIds) {
      if (events.get(id)) continue;
      const kept = (await tx.get(db.doc('_eventMerges/' + id))).data()?.keptId;
      if (kept) moved.set(id, kept);
    }
    if (!moved.size) return [];
    const next = (id) => moved.get(id) || id,
      // What people were told about the removed event now stands for the kept one.
      told = { ...call.told };
    for (const [from, to] of moved) {
      if (told[from] && !told[to]) told[to] = told[from];
      delete told[from];
    }
    tx.update(S.callRef(db, callId), {
      eventIds: [...new Set(call.eventIds.map(next))],
      jobs: call.jobs.map((job) => ({ ...job, at: next(job.at) })),
      told,
      changes: {},
      listed: false,
      revision: call.revision + 1,
      updatedAt: iso(now)
    });
    S.audit(db, tx, null, 'volunteers.event_merged', callId, { events: [...moved.keys()] });
    return [...new Set(call.eventIds.map(next))];
  });
  if (eventIds.length) await S.sync(db, [S.callRef(db, callId)], eventIds);
}

// ── Changes and cancellations ───────────────────────────────────────────────
/** Brings one sign-up up to date with the jobs in `ids`, and queues any news for that person. */
async function inform(db, signupId, call, places, jobs, ids, now) {
  const ref = S.signupRef(db, signupId);
  return db.runTransaction(async (tx) => {
    const signup = S.data(await tx.get(ref));
    if (signup?.status !== 'in') return;
    const change = V.news(signup, { call, places, jobs }, ids, now);
    if (!change) return;
    const { told, ...patch } = change;
    tx.update(ref, {
      ...patch,
      ...(told ? { mailSince: now, mailState: '', smsState: '' } : {}),
      revision: signup.revision + 1,
      updatedAt: iso(now)
    });
  });
}
/**
 * Compares a call with the calendar and queues what people need to hear. Returns the call with the
 * places that are settled, or null when there is nothing more to do for it now.
 */
async function follow(db, callId, { now, tellCall }) {
  await followMerge(db, callId, now);
  const ref = S.callRef(db, callId),
    call = S.data(await ref.get());
  if (!call?.watch) return null;
  const events = await S.eventsFor(db, db, call.eventIds),
    places = V.occasions(call, events),
    signups = (await S.signupsFor(db, callId)).filter((row) => row.status === 'in'),
    jobs = V.board(call, places, signups, now),
    all = jobs.map((job) => job.id);
  // Saved only if no Lead has changed the call meanwhile; otherwise the next run does it.
  const save = (patch) =>
    db.runTransaction(async (tx) => {
      const current = S.data(await tx.get(ref));
      if (current?.revision === call.revision) tx.update(ref, patch);
    });
  if (call.status === 'cancelled') {
    await each(signups, (row) => inform(db, row.id, call, places, jobs, all, now));
    await save({ watch: false });
    return null;
  }
  // Merging lets the office untick names. Everyone still signed up goes back on the event's list.
  const merged = call.eventIds
    .map((id) => events.get(id)?.mergeOperationId)
    .filter(Boolean)
    .join();
  if (merged !== (call.merged || '')) {
    for (const id of call.eventIds) if (!(await S.syncEvent(db, id))) return null;
    await ref.update({ merged });
  }
  const told = { ...call.told },
    changes = { ...call.changes },
    ready = new Set();
  let dirty = false,
    over = true;
  for (const place of places) {
    const before = told[place.id],
      starts = place.startAt || before?.at;
    // Already started, or gone from the calendar with nobody ever told a time.
    if (starts ? !ahead(starts, now) : before) continue;
    over = false;
    // Awaiting a decision again, or moved to another department: wait without telling anyone.
    if (!place.live && !place.gone) continue;
    const own = jobs.filter((job) => job.at === place.id),
      key = V.placeKey(place, own),
      waiting = changes[place.id];
    if (before?.key === key && !waiting) {
      ready.add(place.id);
      continue;
    }
    const near = [before?.at, place.startAt].some(
      (value) => value && ahead(value, now) && Date.parse(value) - now <= DAY
    );
    if (before && !near) {
      if (waiting?.key !== key) {
        changes[place.id] = { key, since: now };
        dirty = true;
        continue;
      }
      if (now - waiting.since < SETTLE_MS) continue;
    }
    const ids = own.map((job) => job.id),
      here = signups.filter((row) => row.jobs.some((id) => ids.includes(id)));
    await each(here, (row) => inform(db, row.id, call, places, jobs, ids, now));
    const details =
        place.gone && before
          ? { ...before, off: true }
          : { ...V.placeDetails(place), off: place.gone },
      kind = before ? V.difference(before, details) : '';
    // An activity is changed by its own Lead, so only calendar changes are news to them.
    if (kind && call.kind === 'event')
      await tellCall(db, call, {
        now,
        ...changeNote(kind, call, before, details, own, here.length),
        about: 'event',
        startAt: [before.at, details.at].filter((at) => Date.parse(at) > now).sort()[0],
        text: `the event on ${shortWhen(before.at || details.at)} ${kind === 'cancelled' ? 'is cancelled' : 'has changed'}.`,
        key: `change:${callId}:${place.id}:${before.since}`
      });
    told[place.id] = { ...details, key, since: now };
    delete changes[place.id];
    dirty = true;
    ready.add(place.id);
  }
  for (const map of [told, changes])
    for (const id of Object.keys(map))
      if (!places.some((place) => place.id === id)) {
        delete map[id];
        dirty = true;
      }
  if (over) await save({ watch: false });
  else if (dirty) await save({ told, changes });
  return over ? null : { call, places, jobs, ready };
}
/** What a Lead hears when the calendar changes under their call. */
function changeNote(kind, call, before, after, jobs, count) {
  const { day, clock } = V,
    line = (item) => [item.title, item.at && day(item.at), item.venue].filter(Boolean).join(', '),
    timed = jobs.filter((job) => job.startAt),
    asked = kind === 'moved' || kind === 'back',
    people = count === 1 ? '1 person' : `${count} people`;
  const what = {
    cancelled: ['An event is not going ahead', `This event has been cancelled:\n${line(before)}`],
    moved: ['An event has moved', `Now: ${line(after)}\nBefore: ${line(before)}`],
    back: ['An event is going ahead after all', line(after)],
    details: ['Event details have changed', `Now: ${line(after)}\nBefore: ${line(before)}`]
  }[kind];
  return {
    subject: 'MWA Volunteers - ' + what[0],
    body: [
      what[1],
      count
        ? `${people} signed up for it ${count === 1 ? 'is' : 'are'} being ${asked ? 'asked if they can still come' : 'told'}. ` +
          'Your list shows anyone you need to call.'
        : 'Nobody had signed up for it.',
      asked && timed.length
        ? 'These jobs have their own hours, which do not change when an event moves. Please check them:\n' +
          timed
            .map(
              (job) =>
                `  - ${job.name}, ${job.endAt ? `${clock(job.startAt)} to ${clock(job.endAt)}` : `from ${clock(job.startAt)}`}`
            )
            .join('\n')
        : ''
    ]
      .filter(Boolean)
      .join('\n\n')
  };
}

// ── Reminders ───────────────────────────────────────────────────────────────
/** Reminder times for the events of one day. One missed by hours is dropped. */
const schedule = (startAt) => [
  { kind: 'short2', at: at(startAt, 2, 9) },
  { kind: 'short1', at: at(startAt, 1, 9) },
  { kind: 'remind', at: at(startAt, 1, 17) }
];
/** Queues the reminder for one person, unless another message is already on its way to them. */
const queue = (db, signupId, jobs, date, now) =>
  db.runTransaction(async (tx) => {
    const ref = S.signupRef(db, signupId),
      signup = S.data(await tx.get(ref));
    if (signup?.status !== 'in' || signup.mail || signup.remindDay === date) return;
    if (!signup.jobs.some((id) => jobs.includes(id))) return;
    tx.update(ref, {
      mail: 'reminder',
      mailSince: now,
      mailState: '',
      smsState: '',
      remindDay: date
    });
  });
async function remind(db, { call, places, jobs, ready }, { now, tellCall }) {
  const days = new Map();
  for (const place of places)
    if (place.live && ahead(place.startAt, now)) {
      const date = dateKey(place.startAt);
      days.set(date, [...(days.get(date) || []), place]);
    }
  for (const [date, here] of days) {
    // A change still settling would make the reminder wrong.
    if (here.some((place) => !ready.has(place.id))) continue;
    const own = jobs.filter((job) => here.some((place) => place.id === job.at));
    for (const item of schedule(here[0].startAt)) {
      const name = `${item.kind}-${date}`;
      if (
        item.at > now ||
        now >= item.at + WINDOW ||
        now >= Date.parse(here[0].startAt) ||
        call.sent?.[name]
      )
        continue;
      if (item.kind === 'remind') {
        const ids = own.map((job) => job.id);
        await each(
          (await S.signupsFor(db, call.id)).filter(
            // Someone who joined later has just had a confirmation with the same details.
            (row) => row.status === 'in' && !(row.joinedAt > iso(item.at))
          ),
          (row) => queue(db, row.id, ids, date, now)
        );
      } else {
        const short = own.filter((job) => job.signed < job.needed);
        // A call made after the alert was due is new to nobody.
        if (short.length && call.createdAt <= iso(item.at))
          await tellCall(db, call, {
            now,
            about: 'short',
            startAt: here[0].startAt,
            text: `${shortWhen(here[0].startAt)} still needs ${short.reduce((sum, job) => sum + job.needed - job.signed, 0)} more.`,
            subject: `MWA Volunteers - Jobs still short for ${V.date(here[0].startAt)}`,
            body:
              'These jobs still need people:\n\n' +
              here
                .map((place) => {
                  const rows = short.filter((job) => job.at === place.id);
                  return rows.length
                    ? `${place.title}, ${V.day(place.startAt)}\n` +
                        rows
                          .map(
                            (job) =>
                              `  - ${job.name}: ${job.needed - job.signed} more needed (${V.count(job)})`
                          )
                          .join('\n')
                    : '';
                })
                .filter(Boolean)
                .join('\n\n') +
              '\n\nShare the link again, or ask someone from a job that has enough people.',
            key: `${name}:${call.id}`
          });
      }
      await S.callRef(db, call.id).update({ ['sent.' + name]: iso(item.at) });
    }
  }
}
module.exports = { follow, remind, schedule, WINDOW };
