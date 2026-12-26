// Reciters (#455): what a signed-in person sees and does for themselves in My MWA.
// Only events they were approved for are ever returned: a pending or rejected EOI stays private.
'use strict';
const R = require('./reciters-model'),
  A = require('./reciters-api'),
  M = require('./community-identity'),
  Names = require('./community-recording-model'),
  Portal = require('./my-mwa-model'),
  Own = require('./my-mwa-history');
const PAST = 50;
function session(who, value) {
  if (value?.accountUid !== who?.uid) M.fail(409, 'Your session changed. Sign in again.');
}
/** This person's EOIs, including those kept under a record since merged into theirs. */
async function selected(db, who) {
  const { personId } = await db.runTransaction((tx) => Own.context(db, tx, who)),
    merged = await db
      .collection('communityPeople')
      .where('mergedInto', '==', personId)
      .limit(29)
      .get(),
    found = await db
      .collection('reciterEOIs')
      .where('personId', 'in', [personId, ...merged.docs.map((doc) => doc.id)])
      .get();
  return (
    found.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((eoi) => R.SELECTED.includes(eoi.status))
      // Until the approval has been sent the coordinator can still undo it, so it is not shown.
      .filter((eoi) => !(eoi.status === 'approved' && eoi.mail === 'approved'))
  );
}
async function list(db, who, value, { now = Date.now() } = {}) {
  session(who, value);
  const eois = await selected(db, who),
    events = await A.readAll(
      db,
      db,
      eois.map((eoi) => 'events/' + eoi.eventId)
    ),
    rows = eois
      .map((eoi) => ({ eoi, event: events.get('events/' + eoi.eventId) }))
      .filter(({ event }) => event && R.confirmed(event))
      .map(({ eoi, event }) => ({
        id: event.id,
        title: event.title || 'MWA programme',
        startAt: event.startAt,
        venueName: event.venueName || '',
        recitations: R.label(eoi.approved, eoi.other),
        answer: eoi.status === 'approved' ? null : eoi.status
      }))
      .sort((a, b) => a.startAt.localeCompare(b.startAt)),
    past = rows.filter((row) => !R.upcoming(row, now) && row.answer === 'going').reverse();
  return {
    accountUid: who.uid,
    events: rows.filter((row) => R.upcoming(row, now)),
    past: past.slice(0, PAST).map(({ answer: _, ...row }) => row),
    more: past.length > PAST
  };
}
async function answer(db, who, value) {
  session(who, value);
  const eventId = R.id(value.eventId),
    eoi = (await selected(db, who)).find((row) => row.eventId === eventId);
  if (!eoi) M.fail(404, 'This event is no longer on your list. Refresh the page.');
  return A.answer(db, eoi.id, value.answer);
}
/** Their own name and mobile from a verified My MWA account; mobile is empty if none is recorded. */
async function person(db, who) {
  return db.runTransaction(async (tx) => {
    const { personId } = await Own.context(db, tx, who),
      { profile } = (await tx.get(db.doc('communityPeople/' + personId))).data();
    return {
      personId,
      name: [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim(),
      fullName: Names.fullName(profile),
      mobile: M.mobile(profile.mobile) || ''
    };
  });
}
async function signedIn(req, db, getAuth) {
  const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!bearer) M.fail(401, 'Sign in to My MWA.');
  let token, user;
  try {
    token = await getAuth().verifyIdToken(bearer[1], true);
    user = await getAuth().getUser(token.uid);
  } catch {
    M.fail(401, 'Sign in again to continue.');
  }
  return person(db, Portal.identity(token, user));
}
module.exports = { list, answer, person, signedIn };
