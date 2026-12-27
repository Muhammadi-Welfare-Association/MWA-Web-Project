// Reciters (#456): closing times, reminders, and what happens when a calendar event changes.
// Each active event keeps what reciters were last told (`told`). A worker compares it with the
// calendar, so a quick correction sends nothing and no message depends on trigger order.
'use strict';
const R = require('./reciters-model'),
  { dateKey, midnight } = require('./donation-records');
const HOUR = 3600000,
  DAY = 24 * HOUR;
// A change must stay the same this long before anyone is told, unless the event is close.
const SETTLE_MS = 15 * 60000;
const WAITING = ['pending', 'approved', 'going'];
const iso = (time) => new Date(time).toISOString();
const snapshot = (event) => ({
  title: event.title || 'MWA programme',
  startAt: event.startAt,
  venueName: event.venueName || ''
});
/** The time in Sydney at `hour` o'clock, `days` before the event's date. Safe across DST. */
function at(startAt, days, hour) {
  const day = new Date(dateKey(startAt) + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() - days);
  const date = day.toISOString().slice(0, 10),
    start = midnight(date);
  // Clocks change at 2 or 3 am, so noon can be 11 or 13 hours after midnight.
  for (const shift of [0, -HOUR, HOUR]) {
    const time = Number(new Date(start)) + hour * HOUR + shift,
      shown = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Australia/Sydney',
        hour: '2-digit',
        hourCycle: 'h23'
      }).format(new Date(time));
    if (Number(shown) === hour) return time;
  }
  return Number(new Date(start)) + hour * HOUR;
}
/**
 * When EOIs close: noon two days before, or earlier if the coordinator chose more days.
 * An invitation sent after that, or within 24 hours of it, is a late call until noon the day before.
 */
function closing(startAt, { calledAt, closeDays } = {}) {
  const called = Date.parse(calledAt) || 0;
  for (const days of [...new Set([closeDays || 2, 2])]) {
    const time = at(startAt, days, 12);
    if (called <= time - DAY) return { closesAt: iso(time), late: false };
  }
  return { closesAt: iso(at(startAt, 1, 12)), late: true };
}
const isOpen = (event, state, now = Date.now()) =>
  R.open(event, event.id, now) && Date.parse(closing(event.startAt, state).closesAt) > now;
/** The last moment a new invitation can still be answered. */
const canInvite = (event, now = Date.now()) => isOpen(event, { calledAt: iso(now) }, now);
/** The state to keep for an event that now has an invitation or a reciter. */
function begin(event, state) {
  return state?.active
    ? { active: true }
    : { active: true, told: snapshot(event), change: null, sent: {} };
}
function difference(told, event) {
  if (told.startAt !== event.startAt) return 'moved';
  return told.venueName !== (event.venueName || '') ? 'venue' : '';
}
/** What a calendar change means for one EOI; null when this person is not told. */
function changed(eoi, kind, told, now) {
  if (!WAITING.includes(eoi.status)) return null;
  // A message still waiting to go out will already carry the new details.
  const moving = ['moved', 'moved_pending'].includes(eoi.mail),
    waiting =
      (kind !== 'cancelled' && ['received', 'approved'].includes(eoi.mail)) ||
      (kind === 'venue' && moving),
    selected = eoi.status !== 'pending';
  return {
    ...(kind === 'cancelled' ? { status: 'cancelled' } : {}),
    ...(kind === 'moved' && selected ? { status: 'approved' } : {}),
    ...(waiting
      ? {}
      : {
          mail: kind === 'moved' && !selected ? 'moved_pending' : kind,
          mailSince: now,
          mailState: '',
          smsState: '',
          smsId: '',
          was: moving ? eoi.was : told
        }),
    dropout: false
  };
}
const patch = (eoi, change, stamp) => ({
  ...change,
  revision: eoi.revision + 1,
  updatedAt: stamp
});
const eoisFor = (db, tx, eventId) =>
  tx
    .get(db.collection('reciterEOIs').where('eventId', '==', eventId))
    .then((found) => found.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
const read = async (tx, ref) => {
  const snap = await tx.get(ref);
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
};
function audit(db, tx, action, entityId, details) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'speakers-reciters',
    entityType: 'reciter',
    entityId,
    action,
    userId: null,
    userEmail: '',
    timestamp: iso(Date.now()),
    ...details
  });
}

// ── Merged events ───────────────────────────────────────────────────────────
const RANK = ['going', 'approved', 'not_going', 'pending', 'rejected', 'withdrawn', 'cancelled'];
const union = (a, b) => R.RECITATIONS.filter((item) => a.includes(item) || b.includes(item));
/** One EOI from a person's EOIs for both events. The furthest-along answer is kept. */
function combine(a, b) {
  const [first, second] = RANK.indexOf(a.status) <= RANK.indexOf(b.status) ? [a, b] : [b, a];
  return {
    ...first,
    offered: union(first.offered, second.offered),
    approved: R.SELECTED.includes(second.status)
      ? union(first.approved, second.approved)
      : first.approved,
    other: first.other || second.other || '',
    newOffer: first.newOffer || second.newOffer || null,
    personId: first.personId || second.personId,
    needsIdentity: first.needsIdentity && second.needsIdentity,
    email: first.email || second.email || '',
    revision: Math.max(a.revision, b.revision)
  };
}
async function merge(db, tx, removedId, keptId, state, now) {
  const stamp = iso(now),
    keptRef = db.doc('events/' + keptId),
    keptStateRef = db.doc('reciterEvents/' + keptId),
    event = await read(tx, keptRef),
    keptState = await read(tx, keptStateRef),
    moving = await eoisFor(db, tx, removedId),
    staying = await eoisFor(db, tx, keptId),
    invites = await tx.get(
      db.collection('reciterInvitations').where('eventIds', 'array-contains', removedId)
    ),
    byId = new Map(staying.map((eoi) => [eoi.id, eoi])),
    diff = event && state.told ? difference(state.told, event) : '',
    renamed = new Map();
  for (const eoi of [...staying, ...moving])
    renamed.set(
      JSON.stringify([eoi.name.slice(0, 120), R.eventItem(eoi.id, eoi).role]),
      R.eoiId(eoi.key, keptId)
    );
  for (const old of moving) {
    const id = R.eoiId(old.key, keptId),
      { id: _, ...value } = old,
      told = diff ? { ...value, ...changed(old, diff, state.told, now) } : value,
      other = byId.get(id),
      { id: __, ...next } = other ? combine(other, told) : told;
    tx.set(db.doc('reciterEOIs/' + id), {
      ...next,
      eventId: keptId,
      revision: next.revision + 1,
      updatedAt: stamp
    });
    // Links already emailed still work: they follow this to the kept EOI.
    tx.set(db.doc('reciterEOIs/' + old.id), { movedTo: id, updatedAt: stamp });
  }
  if (event) {
    // Merging gives list entries new ids. Restore ours so finalising again never duplicates them.
    const seen = new Set(),
      list = (event.reciters || [])
        .map((item) => {
          const eoi = renamed.get(JSON.stringify([item.name, item.role || '']));
          return eoi && String(item.id).startsWith('merged_')
            ? { ...item, id: R.itemId(eoi) }
            : item;
        })
        .filter((item) => !seen.has(item.id) && seen.add(item.id));
    if (JSON.stringify(list) !== JSON.stringify(event.reciters || []))
      tx.update(keptRef, { reciters: list, updatedAt: stamp });
    const hasNeeded = (value) => !!value && (value.total > 0 || Object.keys(value.byType).length);
    tx.set(
      keptStateRef,
      {
        ...begin(event, keptState),
        needed: (hasNeeded(keptState?.needed) ? keptState : state).needed || {
          total: 0,
          byType: {}
        },
        calledAt: [keptState?.calledAt, state.calledAt].filter(Boolean).sort().pop() || null,
        closeDays: keptState?.closeDays || state.closeDays || null,
        ...(keptState?.finalisedAt || state.finalisedAt
          ? { finalisedAt: keptState?.finalisedAt || state.finalisedAt, stale: true }
          : {}),
        updatedAt: stamp
      },
      { merge: true }
    );
  }
  for (const doc of invites.docs)
    tx.update(doc.ref, {
      eventIds: [...new Set(doc.data().eventIds.map((id) => (id === removedId ? keptId : id)))],
      revision: doc.data().revision + 1,
      updatedAt: stamp
    });
  tx.update(db.doc('reciterEvents/' + removedId), {
    active: false,
    mergedInto: keptId,
    updatedAt: stamp
  });
  audit(db, tx, 'reciters.event_merged', keptId, { removedId, moved: moving.length });
}

// ── Calendar changes ────────────────────────────────────────────────────────
/** Brings one event's EOIs into line with the calendar. Returns true when reminders may run. */
async function reconcile(db, eventId, now = Date.now()) {
  const stateRef = db.doc('reciterEvents/' + eventId);
  return db.runTransaction(async (tx) => {
    const state = await read(tx, stateRef),
      event = await read(tx, db.doc('events/' + eventId)),
      stamp = iso(now);
    if (!state?.active) return false;
    if (!event) {
      const merged = await read(tx, db.doc('_eventMerges/' + eventId));
      if (merged?.keptId) {
        await merge(db, tx, eventId, merged.keptId, state, now);
        return false;
      }
    }
    const past = Date.parse(state.told.startAt) <= now;
    if (event ? !R.upcoming(event, now) : past) {
      tx.update(stateRef, { active: false, change: null, updatedAt: stamp });
      return false;
    }
    const gone = !event || ['cancelled', 'rejected'].includes(event.status);
    // Awaiting a decision again, or moved to another department: wait without telling anyone.
    if (!gone && !R.confirmed(event)) return false;
    const kind = gone ? 'cancelled' : difference(state.told, event);
    if (!kind) {
      if (state.change) tx.update(stateRef, { change: null, updatedAt: stamp });
      if (state.told.title !== snapshot(event).title)
        tx.update(stateRef, { told: snapshot(event) });
      return true;
    }
    const key = gone ? 'cancelled' : JSON.stringify([event.startAt, event.venueName || '']),
      starts = Math.min(
        Date.parse(state.told.startAt),
        gone ? Infinity : Date.parse(event.startAt)
      );
    if (state.change?.key !== key && starts - now > DAY) {
      tx.update(stateRef, { change: { key, since: now }, updatedAt: stamp });
      return false;
    }
    if (starts - now > DAY && now - state.change.since < SETTLE_MS) return false;
    const eois = await eoisFor(db, tx, eventId);
    let told = 0;
    for (const eoi of eois) {
      const change = changed(eoi, kind, state.told, now);
      if (!change) continue;
      told++;
      tx.update(db.doc('reciterEOIs/' + eoi.id), patch(eoi, change, stamp));
    }
    tx.update(stateRef, {
      change: null,
      ...(gone ? { active: false } : { told: snapshot(event) }),
      ...(state.finalisedAt && kind !== 'venue' ? { stale: true } : {}),
      updatedAt: stamp
    });
    audit(db, tx, 'reciters.event_' + kind, eventId, { told });
    return !gone;
  });
}

// ── Reminders ───────────────────────────────────────────────────────────────
/** Reminder times. A late call has one coordinator reminder instead of two. */
function schedule(startAt, state) {
  const { closesAt, late } = closing(startAt, state);
  return [
    ...(late ? [] : [{ kind: 'finalise', at: Date.parse(closesAt), window: 6 * HOUR }]),
    { kind: 'reply', at: at(startAt, 1, 9), window: 3 * HOUR },
    { kind: 'check', at: at(startAt, 1, 12), window: 6 * HOUR },
    { kind: 'soon', at: at(startAt, 1, 17), window: 3 * HOUR }
  ];
}
/** Reminders due now. One missed by hours is dropped: it would no longer be true. */
const due = (startAt, state, now) =>
  schedule(startAt, state).filter(
    (item) =>
      item.at <= now &&
      now < Math.min(item.at + item.window, Date.parse(startAt)) &&
      state.sent?.[item.kind] !== iso(item.at)
  );
/** Queues a reminder email to reciters: `reply` to those yet to answer, `soon` to those going. */
async function queueReminder(db, eventId, item, now) {
  const status = item.kind === 'reply' ? 'approved' : 'going';
  await db.runTransaction(async (tx) => {
    const ref = db.doc('reciterEvents/' + eventId),
      state = await read(tx, ref),
      eois = await eoisFor(db, tx, eventId);
    if (!state?.active || state.sent?.[item.kind] === iso(item.at)) return;
    for (const eoi of eois)
      if (eoi.status === status && !eoi.mail)
        tx.update(db.doc('reciterEOIs/' + eoi.id), { mail: item.kind, mailSince: now });
    tx.update(ref, { ['sent.' + item.kind]: iso(item.at) });
  });
}
/** What is still short, counting only reciters who are going. Same sum as the coordinator sees. */
function shortage(needed, eois) {
  const going = eois.filter((eoi) => eoi.status === 'going'),
    short = [];
  for (const [type, count] of Object.entries(needed?.byType || {})) {
    const have = going.filter((eoi) => eoi.approved.includes(type)).length;
    if (have < count) short.push(`${count - have} ${type}`);
  }
  const total = (needed?.total || 0) - going.length;
  if (total > 0) short.push(`${total} reciter${total === 1 ? '' : 's'} in total`);
  return short;
}
module.exports = {
  SETTLE_MS,
  WAITING,
  at,
  closing,
  isOpen,
  canInvite,
  begin,
  snapshot,
  difference,
  changed,
  combine,
  reconcile,
  schedule,
  due,
  queueReminder,
  shortage
};
