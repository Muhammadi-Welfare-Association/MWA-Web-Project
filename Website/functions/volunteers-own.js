// Volunteers (#473): a signed-in person's own jobs in My MWA, and a Lead's Volunteer calls area.
'use strict';
const S = require('./volunteers-store'),
  Api = require('./volunteers-api'),
  Run = require('./volunteers-run'),
  M = require('./community-identity'),
  Own = require('./my-mwa-history');
async function context(db, who, value) {
  if (value?.accountUid !== who?.uid) M.fail(409, 'Your session changed. Sign in again.');
  const { personId } = await db.runTransaction((tx) => Own.context(db, tx, who));
  return S.ownIds(db, personId);
}
// The same numbers are shown to everyone, so one reading serves everyone for a minute.
const FRESH_MS = 60000,
  cache = new WeakMap();
/** Calls that still take sign-ups, with numbers only: no names, Leads or mobiles (#482). */
async function openCalls(db, now = Date.now()) {
  const held = cache.get(db);
  if (held && Math.abs(now - held.at) < FRESH_MS) return held.rows;
  const found = await db
      .collection('volunteerCalls')
      .where('status', '==', 'open')
      .where('watch', '==', true)
      .limit(60)
      .get(),
    rows = await Promise.all(
      found.docs.map(async (doc) => {
        const { places, jobs, call } = await S.loadCall(db, doc.id, {
            signups: await S.signupsFor(db, doc.id),
            now
          }),
          open = jobs.filter((job) => job.open);
        return {
          id: call.id,
          group: call.group,
          title: call.title,
          places: places
            .filter((place) => open.some((job) => job.at === place.id))
            .map(({ id, title, startAt, endAt, venueName }) => ({
              id,
              title,
              startAt,
              endAt,
              venueName
            })),
          jobs: open.map(({ id, at, name, needed, signed, unsure, minors }) => ({
            id,
            at,
            name,
            needed,
            signed,
            unsure,
            minors
          }))
        };
      })
    ),
    kept = rows
      .filter((row) => row.jobs.length)
      .sort((a, b) => a.places[0].startAt.localeCompare(b.places[0].startAt));
  cache.set(db, { at: now, rows: kept });
  return kept;
}
/** Their own sign-ups whose jobs are still to come. */
async function list(db, who, value, { now = Date.now() } = {}) {
  const personIds = await context(db, who, value),
    found = await db.collection('volunteerSignups').where('personId', 'in', personIds).get(),
    rows = [],
    joined = new Set();
  for (const signup of found.docs.map(S.data)) {
    if (signup.status !== 'in') continue;
    joined.add(signup.callId);
    const own = await Api.mine(db, signup);
    if (
      !own.cancelled &&
      own.jobs.some((job) => {
        const place = own.places.find((item) => item.id === job.at);
        return (
          own.own.includes(job.id) &&
          !place.cancelled &&
          Date.parse(job.startAt || place.startAt) > now
        );
      })
    )
      rows.push(own);
  }
  return {
    accountUid: who.uid,
    lead: !!(await Run.leadFor(db, personIds)),
    open: (await openCalls(db, now)).filter((call) => !joined.has(call.id)),
    calls: rows.sort((a, b) => a.places[0].startAt.localeCompare(b.places[0].startAt))
  };
}
async function change(db, who, value) {
  const personIds = await context(db, who, value),
    signup = S.data(await S.signupRef(db, value.signupId).get());
  if (!signup || !personIds.includes(signup.personId))
    M.fail(404, 'This is no longer on your list. Refresh the page.');
  if (value.confirm === true) return Api.confirm(db, signup.id, { ask: value.ask });
  return Api.change(db, signup.id, { jobs: value.jobs, ask: value.ask });
}
/** `/volunteer-calls/…` for a Lead. Every action checks again that they are still a Lead. */
async function run(db, who, path, get, value) {
  const personIds = await context(db, who, value),
    viewer = { uid: who.uid, email: who.email || '', personIds, all: false };
  if (!get) await S.limit(db, 'lead:' + who.uid, 300, 60);
  return Run.route(path, get, viewer)(db, value, viewer);
}
module.exports = { openCalls, list, change, run };
