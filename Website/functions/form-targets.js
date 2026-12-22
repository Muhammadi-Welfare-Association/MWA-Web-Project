'use strict';
const { midnight, publicEvent } = require('./donation-records');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const target = (form) =>
  form?.competitionId
    ? { kind: 'competition', id: form.competitionId, field: 'competitionId' }
    : form?.eventId
      ? { kind: 'event', id: form.eventId, field: 'eventId' }
      : null;
const marker = (db, item) => db.doc('_registrationFormTargets/' + item.kind + '_' + item.id);
async function claim(tx, db, id, previous, form) {
  if (form.eventId && form.competitionId)
    fail(400, 'Choose either an event or a competition for this form.');
  const next = target(form),
    old = target(previous),
    changed = old?.kind !== next?.kind || old?.id !== next?.id;
  const oldSnap = changed && old ? await tx.get(marker(db, old)) : null;
  if (next) {
    const [markerSnap, linked] = await Promise.all([
      tx.get(marker(db, next)),
      tx.get(db.collection('registrationForms').where(next.field, '==', next.id).limit(50))
    ]);
    if (
      (markerSnap.exists && markerSnap.data().formId !== id) ||
      linked.docs.some((row) => row.id !== id)
    )
      fail(409, 'This event or competition already has a linked form. Choose another.');
    if (!markerSnap.exists)
      tx.create(marker(db, next), {
        kind: next.kind,
        targetId: next.id,
        formId: id,
        createdAt: new Date().toISOString()
      });
  }
  if (oldSnap?.exists && oldSnap.data().formId === id) tx.delete(marker(db, old));
}
async function linkedIds(db, field, ids, currentFormId = '') {
  const found = new Set();
  for (let at = 0; at < ids.length; at += 30) {
    const part = ids.slice(at, at + 30);
    if (!part.length) continue;
    const snap = await db.collection('registrationForms').where(field, 'in', part).get();
    for (const row of snap.docs) {
      const id = row.data()?.[field];
      if (id && row.id !== currentFormId) found.add(id);
    }
  }
  return found;
}
async function competitions(db, actor, currentFormId = '') {
  const collection = db.collection('competitions'),
    query =
      actor.email === 'admin@muhammadiwelfare.org.au'
        ? collection
        : collection.where('adminUids', 'array-contains', actor.uid);
  const snap = await query.orderBy('updatedAt', 'desc').limit(101).get(),
    rows = snap.docs
      .slice(0, 100)
      .filter((row) => ['draft', 'coming-soon'].includes(row.data().status));
  const linked = await linkedIds(
    db,
    'competitionId',
    rows.map((row) => row.id),
    currentFormId
  );
  return {
    items: rows
      .filter((row) => !linked.has(row.id))
      .map((row) => ({
        id: row.id,
        name: row.data().config?.name || 'Untitled competition',
        status: row.data().status
      })),
    more: snap.size > 100
  };
}
async function events(db, month, currentFormId = '') {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    fail(400, 'Choose a calendar month.');
  const [year, number] = month.split('-').map(Number),
    next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
  const from = new Date(midnight(month + '-01')).toISOString(),
    to = new Date(midnight(next + '-01')).toISOString();
  const snap = await db
    .collection('events')
    .where('startAt', '>=', from)
    .where('startAt', '<', to)
    .orderBy('startAt')
    .limit(501)
    .get();
  const rows = snap.docs
      .slice(0, 500)
      .map((row) => publicEvent(row.data(), row.id))
      .filter(Boolean),
    linked = await linkedIds(
      db,
      'eventId',
      rows.map((row) => row.id),
      currentFormId
    );
  return { items: rows.filter((row) => !linked.has(row.id)), more: snap.size > 500 };
}
module.exports = { target, claim, linkedIds, competitions, events };
