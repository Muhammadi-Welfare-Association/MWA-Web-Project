const M = require('./niaz-model');
const C = require('./generated/calendar-runtime.cjs');
const { dateKey } = require('./donation-records');

const titleKey = (value) =>
  String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
function hijriParts(event, overrides) {
  const saved = event?.hijriDate;
  if (
    Number.isInteger(saved?.year) &&
    Number.isInteger(saved?.month) &&
    Number.isInteger(saved?.day)
  )
    return saved;
  return C.getHijriParts(dateKey(event.startAt), overrides);
}
function sameAnnualEvent(current, prior, overrides) {
  if (
    !M.eligible(current, 'current') ||
    !M.eligible(prior, 'prior') ||
    titleKey(current.title) !== titleKey(prior.title)
  )
    return false;
  const a = hijriParts(current, overrides),
    b = hijriParts(prior, overrides);
  return a.year > 0 && b.year === a.year - 1 && a.month === b.month && a.day === b.day;
}
function canCarryAssignment(row) {
  return (
    row.status === 'approved' &&
    row.origin !== 'event_donation' &&
    row.origin !== 'sandbox-donation' &&
    row.type !== 'cash_donation'
  );
}
async function carryoverForEvent(db, eventId, event) {
  if (!M.eligible(event, eventId) || !Number.isFinite(Date.parse(event.startAt)))
    return { ignored: true };
  const marker = db.doc('niazAnnualCarryover/' + M.id(eventId));
  if ((await marker.get()).exists) return { replayed: true };
  const settings = await db.doc('calendarSettings/hijri').get(),
    overrides = settings.exists ? settings.data().overrides || [] : [];
  if (!Array.isArray(overrides))
    throw M.fault(409, 'Hijri settings need review before annual sponsor carryover.');
  const currentTime = Date.parse(event.startAt);
  const from = new Date(currentTime - 390 * 86400000).toISOString(),
    to = new Date(currentTime - 320 * 86400000).toISOString();
  const candidates = await db
    .collection('events')
    .where('startAt', '>=', from)
    .where('startAt', '<', to)
    .orderBy('startAt')
    .limit(251)
    .get();
  if (candidates.size > 250)
    throw M.fault(413, 'Annual programme matching needs a scoped coordinator review.');
  const matches = candidates.docs.filter((doc) => sameAnnualEvent(event, doc.data(), overrides));
  if (matches.length > 1)
    throw M.fault(
      409,
      'Several prior programmes match this title and Hijri date. Coordinator review is required.'
    );
  if (!matches.length) return { unmatched: true };
  const prior = matches[0];
  const source = await db
    .collection('niazSponsorships')
    .where('eventId', '==', prior.id)
    .where('status', '==', 'approved')
    .limit(101)
    .get();
  if (source.size > 100)
    throw M.fault(413, 'Annual sponsor carryover needs a scoped coordinator review.');
  const eligible = source.docs.filter((doc) => canCarryAssignment(doc.data()));
  if (!eligible.length) return { noOffers: true };
  return db.runTransaction(async (tx) => {
    const locked = await tx.get(marker),
      currentEvent = await tx.get(db.doc('events/' + eventId));
    if (locked.exists) return { replayed: true };
    if (
      !M.eligible(currentEvent.data(), eventId) ||
      !sameAnnualEvent(currentEvent.data(), prior.data(), overrides)
    )
      throw M.fault(409, 'The programme changed during annual carryover. Review it again.');
    const target = await tx.get(
      db
        .collection('niazSponsorships')
        .where('eventId', '==', eventId)
        .where('status', '==', 'approved')
        .limit(101)
    );
    if (target.size > 100)
      throw M.fault(413, 'Too many target assignments for automatic carryover.');
    const coverage = await tx.get(db.doc('niazEventCoverage/' + eventId));
    const refs = eligible.map((doc) =>
      db.doc(
        'niazSponsorships/' + M.assignmentKey(doc.data().sponsorId, eventId, 'annual_carryover')
      )
    );
    const priorRefs = await Promise.all(refs.map((ref) => tx.get(ref)));
    const sponsors = await Promise.all(
      eligible.map((doc) => tx.get(db.doc('niazSponsors/' + M.id(doc.data().sponsorId))))
    );
    const existingIds = new Set(target.docs.map((doc) => doc.data().sponsorId));
    const additions = eligible.filter(
      (doc, index) =>
        sponsors[index].data()?.active === true &&
        !existingIds.has(doc.data().sponsorId) &&
        !priorRefs[index].exists
    );
    const joint = coverage.data()?.mwaArranged === true || target.size + additions.length > 1;
    const stamp = new Date().toISOString();
    if (joint)
      for (const doc of target.docs)
        if (doc.data().role === 'sole')
          tx.update(doc.ref, {
            role: 'joint',
            revision: (doc.data().revision || 0) + 1,
            updatedAt: stamp
          });
    for (const doc of additions) {
      const ref = db.doc(
        'niazSponsorships/' + M.assignmentKey(doc.data().sponsorId, eventId, 'annual_carryover')
      );
      tx.create(ref, {
        sponsorId: doc.data().sponsorId,
        eventId,
        sourceAssignmentId: doc.id,
        sourceEventId: prior.id,
        origin: 'annual_carryover',
        type: 'one_time',
        seriesId: '',
        role: joint ? 'joint' : 'sole',
        status: 'approved',
        arrangementConfirmed: false,
        revision: 1,
        year: Number(dateKey(currentEvent.data().startAt).slice(0, 4)),
        createdAt: stamp,
        updatedAt: stamp
      });
    }
    tx.create(marker, {
      sourceEventId: prior.id,
      hijriDate: hijriParts(currentEvent.data(), overrides),
      matchedTitle: titleKey(currentEvent.data().title),
      created: stamp,
      assignmentCount: additions.length
    });
    require('./niaz-api').audit(
      db,
      tx,
      { uid: null, email: '' },
      'niaz.annual_carryover',
      eventId,
      { sourceEventId: prior.id, assignmentCount: additions.length }
    );
    return { created: additions.length, sourceEventId: prior.id };
  });
}
async function scanExistingEvents(db, time = new Date()) {
  const checkpoint = db.doc('_niazPrivate/annualCarryoverScan'),
    saved = (await checkpoint.get()).data() || {};
  const lower = time.toISOString(),
    upper = new Date(time.getTime() + 390 * 86400000).toISOString();
  let query = db
    .collection('events')
    .where('startAt', '>=', lower)
    .where('startAt', '<', upper)
    .orderBy('startAt')
    .orderBy('__name__');
  if (saved.cursorId) {
    const previous = await db.doc('events/' + saved.cursorId).get();
    if (previous.exists) query = query.startAfter(previous);
  }
  const batch = await query.limit(21).get(),
    items = batch.docs.slice(0, 20);
  for (const event of items) {
    if (!M.eligible(event.data(), event.id)) continue;
    await require('./niaz-lifecycle').triggerAction(db, 'annual-carryover', event.id, () =>
      carryoverForEvent(db, event.id, event.data())
    );
  }
  await checkpoint.set({
    cursorId: batch.size > 20 ? items.at(-1).id : null,
    updatedAt: new Date().toISOString()
  });
  return { scanned: items.length, more: batch.size > 20 };
}
module.exports = {
  titleKey,
  hijriParts,
  sameAnnualEvent,
  canCarryAssignment,
  carryoverForEvent,
  scanExistingEvents
};
