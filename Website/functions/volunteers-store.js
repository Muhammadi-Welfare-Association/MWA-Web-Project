// Volunteers (#473): reading and writing shared by the public form, Leads, Coordinators and My MWA.
'use strict';
const V = require('./volunteers-model'),
  A = require('./reciters-api'),
  M = require('./community-identity');
const MODULE = 'volunteers';
const iso = (now = Date.now()) => new Date(now).toISOString();
const data = (snap) => (snap.exists ? { id: snap.id, ...snap.data() } : null);
function audit(db, tx, actor, action, entityId, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: MODULE,
    entityType: 'volunteer-call',
    entityId,
    action,
    userId: actor?.uid || null,
    userEmail: actor?.email || '',
    timestamp: iso(),
    ...details
  });
}
// Counts attempts for one caller. The key is hashed: no address or number is kept.
async function limit(db, name, max, minutes, now = Date.now()) {
  const slot = Math.floor(now / (minutes * 60000)),
    ref = db.doc('_volunteerLimits/' + V.hash(name + ':' + slot));
  await db.runTransaction(async (tx) => {
    const count = (await tx.get(ref)).data()?.count || 0;
    if (count >= max) throw V.fault(429, 'Too many attempts. Please try again later.');
    tx.set(ref, { count: count + 1, expiresAt: now + minutes * 120000 });
  });
}
const callRef = (db, callId) => db.doc('volunteerCalls/' + V.id(callId));
const signupRef = (db, id) => db.doc('volunteerSignups/' + V.id(id));
async function eventsFor(db, reader, ids) {
  if (!ids.length) return new Map();
  const found = await A.readAll(
    db,
    reader,
    ids.map((id) => 'events/' + id)
  );
  return new Map([...found].map(([path, event]) => [path.slice(7), event]));
}
async function signupsFor(db, callId, tx) {
  const query = db.collection('volunteerSignups').where('callId', '==', callId);
  return (await (tx ? tx.get(query) : query.get())).docs.map(data);
}
/** A call with its events and jobs worked out. Counts need `signups`; rules alone do not. */
async function loadCall(db, callId, { tx, signups = [], now } = {}) {
  const call = data(await (tx ? tx.get(callRef(db, callId)) : callRef(db, callId).get()));
  if (!call) return null;
  const places = V.occasions(call, await eventsFor(db, tx || db, call.eventIds));
  return { call, places, jobs: V.board(call, places, signups, now) };
}
const adultRef = (db, phone) => db.doc('volunteerAdults/' + V.hash('mobile:' + phone));
/** Members must be 18 or over, so a current membership settles it without asking. */
async function memberAdult(db, people) {
  for (const person of people) {
    const found = await db
      .collection('memberships')
      .where('personId', '==', person.id)
      .limit(20)
      .get();
    if (found.docs.some((doc) => ['active', 'approved', 'suspended'].includes(doc.data().status)))
      return true;
  }
  return false;
}
/** Whether this mobile already belongs to someone aged 18 or over. */
const isAdult = async (db, phone, people) =>
  (await adultRef(db, phone).get()).exists || memberAdult(db, people);
const TRIES = 4;
/**
 * Refreshes this module's entries on one event's Volunteers list. It works everything out again,
 * so running it twice or late is harmless, and names typed by hand are never touched.
 *
 * No transaction: reading every sign-up inside one would lock out people signing up at that moment.
 * The event is read first and saved only if nobody has changed it since, so an older list can never
 * replace a newer one. Returns false if the event stayed too busy.
 */
async function syncEvent(db, eventId) {
  const ref = db.doc('events/' + V.id(eventId));
  for (let turn = 0; turn < TRIES; turn++) {
    if (turn) await new Promise((done) => setTimeout(done, Math.random() * 400 * turn));
    const snap = await ref.get();
    if (!snap.exists) return true;
    const calls = (
        await db.collection('volunteerCalls').where('eventIds', 'array-contains', eventId).get()
      ).docs
        .map(data)
        .sort((a, b) => b.group.localeCompare(a.group) || a.createdAt.localeCompare(b.createdAt)),
      items = [];
    for (const call of calls)
      items.push(
        ...(await signupsFor(db, call.id))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((signup) => V.eventItem(call, eventId, signup))
          .filter(Boolean)
      );
    const before = snap.data().volunteers || [],
      next = V.eventList(before, items);
    if (JSON.stringify(next) === JSON.stringify(before)) return true;
    try {
      await ref.update({ volunteers: next, updatedAt: iso() }, { lastUpdateTime: snap.updateTime });
      return true;
    } catch (error) {
      // 9 and 10: someone else saved the event first.
      if (![9, 10].includes(error.code)) throw error;
    }
  }
  return false;
}
/**
 * Runs just after a change is saved. The change itself is already safe: if the event is busy, the
 * worker finishes the list a few minutes later because the record is still marked `listed: false`.
 */
async function sync(db, refs, eventIds) {
  try {
    const before = await db.getAll(...refs);
    for (const eventId of eventIds) if (!(await syncEvent(db, eventId))) return;
    await db.runTransaction(async (tx) => {
      const now = await tx.getAll(...refs);
      now.forEach((snap, i) => {
        if (snap.exists && snap.data().revision === before[i].data()?.revision)
          tx.update(snap.ref, { listed: true });
      });
    });
  } catch (error) {
    console.error('An event’s volunteer list will be refreshed by the worker.', error);
  }
}
/** Everyone whose record is kept as this person, including records merged into theirs. */
async function ownIds(db, personId) {
  const merged = await db
    .collection('communityPeople')
    .where('mergedInto', '==', personId)
    .limit(29)
    .get();
  return [personId, ...merged.docs.map((doc) => doc.id)];
}
async function personFor(db, personId) {
  if (!M.validId(personId)) return null;
  const read = async (id) => data(await db.doc('communityPeople/' + id).get());
  let person = await read(personId);
  if (M.validId(person?.mergedInto)) person = await read(person.mergedInto);
  return person && !person.mergedInto ? person : null;
}
module.exports = {
  MODULE,
  iso,
  data,
  audit,
  limit,
  callRef,
  signupRef,
  adultRef,
  eventsFor,
  signupsFor,
  loadCall,
  memberAdult,
  isAdult,
  syncEvent,
  sync,
  ownIds,
  personFor
};
