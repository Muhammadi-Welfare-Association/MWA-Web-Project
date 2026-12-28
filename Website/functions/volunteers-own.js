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
/** Their own sign-ups whose jobs are still to come. */
async function list(db, who, value, { now = Date.now() } = {}) {
  const personIds = await context(db, who, value),
    found = await db.collection('volunteerSignups').where('personId', 'in', personIds).get(),
    rows = [];
  for (const signup of found.docs.map(S.data)) {
    if (signup.status !== 'in') continue;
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
    calls: rows.sort((a, b) => a.places[0].startAt.localeCompare(b.places[0].startAt))
  };
}
async function change(db, who, value) {
  const personIds = await context(db, who, value),
    signup = S.data(await S.signupRef(db, value.signupId).get());
  if (!signup || !personIds.includes(signup.personId))
    M.fail(404, 'This is no longer on your list. Refresh the page.');
  return Api.change(db, signup.id, { jobs: value.jobs });
}
/** `/volunteer-calls/…` for a Lead. Every action checks again that they are still a Lead. */
async function run(db, who, path, get, value) {
  const personIds = await context(db, who, value),
    viewer = { uid: who.uid, email: who.email || '', personIds, all: false };
  if (!get) await S.limit(db, 'lead:' + who.uid, 300, 60);
  return Run.route(path, get, viewer)(db, value, viewer);
}
module.exports = { list, change, run };
