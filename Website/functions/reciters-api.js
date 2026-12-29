// Reciters (#453): invitations, EOIs, decisions, Going / Not going answers and final lists.
'use strict';
const { randomBytes, randomUUID } = require('node:crypto');
const R = require('./reciters-model'),
  T = require('./reciters-timeline'),
  Identity = require('./community-identity'),
  Names = require('./community-recording-model'),
  { resolveAdmin } = require('./moduleAccess'),
  { requireAppCheck } = require('./app-check-gate'),
  { extractClientIp } = require('./clientIp');
const MODULE = 'speakers-reciters';
const iso = (now = Date.now()) => new Date(now).toISOString();
const data = (snap) => (snap.exists ? { id: snap.id, ...snap.data() } : null);
const chunk = (list, size) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, i * size + size)
  );
function audit(db, tx, actor, action, entityId, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: MODULE,
    entityType: 'reciter',
    entityId,
    action,
    userId: actor?.uid || null,
    userEmail: actor?.email || '',
    timestamp: iso(),
    ...details
  });
}
async function readAll(db, reader, paths) {
  const out = new Map();
  for (const part of chunk([...new Set(paths)], 300)) {
    const snaps = await reader.getAll(...part.map((path) => db.doc(path)));
    snaps.forEach((snap, i) => out.set(part[i], data(snap)));
  }
  return out;
}
// Counts attempts for one caller. The key is hashed: no address or number is kept.
async function limit(db, name, max, minutes, now = Date.now()) {
  const slot = Math.floor(now / (minutes * 60000)),
    ref = db.doc('_reciterLimits/' + R.hash(name + ':' + slot));
  await db.runTransaction(async (tx) => {
    const count = (await tx.get(ref)).data()?.count || 0;
    if (count >= max) throw R.fault(429, 'Too many attempts. Please try again later.');
    tx.set(ref, { count: count + 1, expiresAt: now + minutes * 120000 });
  });
}

// ── Identification ──────────────────────────────────────────────────────────
/** Community people with exactly this mobile, following merged records once. */
async function peopleWith(db, phone) {
  const index = await db.doc('_communityContactIndex/' + Identity.hash(['mobile', phone])).get(),
    ids = (index.data()?.personIds || []).filter(Identity.validId).slice(0, 20),
    found = new Map();
  if (!ids.length) return [];
  for (const person of (
    await readAll(
      db,
      db,
      ids.map((id) => 'communityPeople/' + id)
    )
  ).values()) {
    const kept =
      person?.mergedInto && Identity.validId(person.mergedInto)
        ? data(await db.doc('communityPeople/' + person.mergedInto).get())
        : person;
    if (kept && !kept.mergedInto && Names.fullName(kept.profile)) found.set(kept.id, kept);
  }
  return [...found.values()];
}
const profileRef = (db, phone) => db.doc('reciterProfiles/' + R.hash('mobile:' + phone));
const displayName = (person) =>
  [person.profile.firstName, person.profile.lastName].filter(Boolean).join(' ').trim();
/** Says only whether the number is known and shared. Never a name. */
async function lookup(db, input) {
  const phone = R.mobile(input.mobile),
    people = await peopleWith(db, phone);
  if (people.length) return { mobile: phone, known: true, shared: people.length > 1 };
  return { mobile: phone, known: (await profileRef(db, phone).get()).exists, shared: false };
}
async function verifiedMobile(db, verification, phone) {
  const proof = await require('./niaz-api').identity(
    { get: () => '', body: { verification } },
    db,
    () => null
  );
  if (proof.phone !== phone)
    throw R.fault(401, 'Verify the same mobile number you entered, then submit again.');
}
/** Adds a new reciter to the Community Database, or its review queue when it needs checking. */
async function recordPerson(db, profileId) {
  try {
    await require('./community-recording').record(db, 'reciter', profileId, { enabled: true });
  } catch (error) {
    // The EOI still counts. The next submission from this number tries again.
    console.error('A new reciter could not be added to the Community Database.', error);
  }
}
async function identify(db, input, account) {
  // Signed in to My MWA: their own record, whatever else the form sent.
  if (account) {
    const shared = (await peopleWith(db, account.mobile)).length > 1;
    return {
      mobile: account.mobile,
      key: R.personKey(account.mobile, shared ? account.fullName : ''),
      name: account.name,
      personId: account.personId,
      needsIdentity: false
    };
  }
  const phone = R.mobile(input.mobile),
    people = await peopleWith(db, phone);
  if (people.length === 1)
    return {
      mobile: phone,
      key: R.personKey(phone),
      name: displayName(people[0]),
      personId: people[0].id,
      needsIdentity: false
    };
  if (people.length > 1) {
    const name = R.text(input.name || '', 'your full name', 160, true),
      matches = people.filter(
        (person) => Names.fullName(person.profile) === Identity.normalName(name)
      );
    return {
      mobile: phone,
      key: R.personKey(phone, name),
      name,
      personId: matches.length === 1 ? matches[0].id : null,
      needsIdentity: matches.length !== 1
    };
  }
  const ref = profileRef(db, phone);
  let profile = data(await ref.get());
  if (!profile) {
    const first = R.text(input.firstName || '', 'your first name', 80, true),
      last = R.text(input.lastName || '', 'your last name', 80, true);
    await verifiedMobile(db, input.verification, phone);
    profile = { name: first + ' ' + last, mobile: phone, verified: true, createdAt: iso() };
    await ref.set(profile);
  }
  await recordPerson(db, ref.id);
  const [created] = await peopleWith(db, phone);
  return {
    mobile: phone,
    key: R.personKey(phone),
    name: profile.name,
    personId: created?.id || null,
    needsIdentity: !created
  };
}

// ── Public form ─────────────────────────────────────────────────────────────
const publicEvent = (event) => ({
  id: event.id,
  title: event.title || 'MWA programme',
  startAt: event.startAt,
  venueName: event.venueName || ''
});
/** Reciter settings by event id. */
async function statesFor(db, reader, ids) {
  const found = await readAll(
    db,
    reader,
    ids.map((id) => 'reciterEvents/' + id)
  );
  return new Map([...found].map(([path, state]) => [path.slice(14), state || {}]));
}
async function openInvitation(db, inviteId) {
  const invite = data(await db.doc('reciterInvitations/' + R.id(inviteId)).get());
  if (!invite || invite.status !== 'open')
    throw R.fault(410, 'This invitation is closed. Please contact the MWA reciter coordinator.');
  return invite;
}
async function invitation(db, inviteId) {
  const invite = await openInvitation(db, inviteId),
    events = await readAll(
      db,
      db,
      invite.eventIds.map((id) => 'events/' + id)
    ),
    states = await statesFor(db, db, invite.eventIds);
  return {
    id: invite.id,
    title: invite.title,
    note: invite.note || '',
    events: [...events.values()]
      .filter((event) => event && T.isOpen(event, states.get(event.id)))
      .map((event) => ({
        ...publicEvent(event),
        ...T.closing(event.startAt, states.get(event.id))
      }))
      .sort((a, b) => a.startAt.localeCompare(b.startAt))
  };
}
/** Remembers who has offered to recite or been added, for the Community Database tag (#455). */
const remember = (db, tx, personId) =>
  tx.set(db.doc('reciterPeople/' + personId), { personId, lastAt: iso() }, { merge: true });
async function submit(db, input, account) {
  const invite = await openInvitation(db, input.inviteId),
    wanted = R.choices(input.choices);
  if (wanted.some((row) => !invite.eventIds.includes(row.eventId)))
    throw R.fault(400, 'Choose events from this invitation.');
  const events = await readAll(
    db,
    db,
    wanted.map((row) => 'events/' + row.eventId)
  );
  const states = await statesFor(
    db,
    db,
    wanted.map((row) => row.eventId)
  );
  for (const row of wanted) {
    const event = events.get('events/' + row.eventId);
    if (!event || !T.isOpen(event, states.get(row.eventId)))
      throw R.fault(409, 'One of these events has closed. Refresh the page and try again.');
  }
  const person = await identify(db, input, account);
  await limit(db, 'submit:' + person.key, 20, 60);
  await db.runTransaction(async (tx) => {
    const refs = wanted.map((row) => db.doc('reciterEOIs/' + R.eoiId(person.key, row.eventId))),
      snaps = await tx.getAll(...refs),
      stamp = iso();
    wanted.forEach((row, i) => {
      const current = data(snaps[i]),
        offer = { offered: row.recitations, other: row.other };
      if (!current) {
        tx.create(refs[i], {
          eventId: row.eventId,
          inviteId: invite.id,
          source: 'form',
          key: person.key,
          name: person.name,
          mobile: person.mobile,
          personId: person.personId,
          needsIdentity: person.needsIdentity,
          email: '',
          ...offer,
          approved: [],
          status: 'pending',
          newOffer: null,
          mail: 'received',
          mailSince: Date.now(),
          mailState: '',
          smsState: '',
          smsId: '',
          dropout: false,
          revision: 1,
          createdAt: stamp,
          updatedAt: stamp
        });
      } else if (['pending', 'withdrawn', 'cancelled'].includes(current.status))
        tx.update(refs[i], {
          ...offer,
          status: 'pending',
          personId: person.personId || current.personId,
          needsIdentity: person.personId ? false : current.needsIdentity,
          revision: current.revision + 1,
          updatedAt: stamp
        });
      // Already decided: the decision stands and only the coordinator sees the new choices.
      else
        tx.update(refs[i], {
          newOffer: { ...offer, at: stamp },
          revision: current.revision + 1,
          updatedAt: stamp
        });
    });
    if (person.personId) remember(db, tx, person.personId);
    audit(db, tx, null, 'reciters.eoi_submitted', invite.id, { events: wanted.length });
  });
  // The same reply every time, so the form never reveals an earlier decision.
  return { received: wanted.length };
}

// ── Going / Not going ───────────────────────────────────────────────────────
async function linkFor(db, token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(token))
    throw R.fault(404, 'This link is not valid. Open it again from your message.');
  const link = data(await db.doc('_reciterLinks/' + R.hash(token)).get());
  if (!link) throw R.fault(404, 'This link is not valid. Open it again from your message.');
  // An EOI for a merged event points to the one that was kept.
  const eois = new Map();
  let ids = link.eoiIds;
  for (let step = 0; ids.length && step < 5; step++) {
    const rows = await readAll(
      db,
      db,
      ids.map((id) => 'reciterEOIs/' + id)
    );
    ids = [];
    for (const row of rows.values())
      if (row?.movedTo) ids.push(R.id(row.movedTo));
      else if (row) eois.set(row.id, row);
  }
  return { id: link.id, eois: [...eois.values()] };
}
async function replyView(db, input) {
  const link = await linkFor(db, input.token),
    rows = link.eois.filter((row) => R.SELECTED.includes(row.status)),
    events = await readAll(
      db,
      db,
      rows.map((row) => 'events/' + row.eventId)
    );
  return {
    events: rows
      .map((row) => {
        const event = events.get('events/' + row.eventId);
        return event && R.open(event, event.id)
          ? {
              ...publicEvent(event),
              recitations: R.label(row.approved, row.other),
              answer: row.status === 'approved' ? null : row.status
            }
          : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.startAt.localeCompare(b.startAt))
  };
}
/** Shared by the reciter's link and the coordinator recording a phone reply. */
async function answer(db, eoiKey, value, { actor = null, revision } = {}) {
  if (!['going', 'not_going'].includes(value)) throw R.fault(400, 'Choose Going or Not going.');
  const ref = db.doc('reciterEOIs/' + R.id(eoiKey));
  return db.runTransaction(async (tx) => {
    const eoi = data(await tx.get(ref));
    if (!eoi) throw R.fault(404, 'This EOI is no longer available.');
    if (revision !== undefined && eoi.revision !== revision)
      throw R.fault(409, 'This EOI changed. Refresh before saving.');
    if (!R.SELECTED.includes(eoi.status))
      throw R.fault(409, 'This programme is not waiting for your answer.');
    const eventRef = db.doc('events/' + eoi.eventId),
      event = data(await tx.get(eventRef)),
      stateRef = db.doc('reciterEvents/' + eoi.eventId),
      state = data(await tx.get(stateRef));
    if (!event || !R.open(event, event.id))
      throw R.fault(409, 'This event has started or is no longer going ahead.');
    if (eoi.status === value) return { answer: value };
    const stamp = iso(),
      going = value === 'going',
      list = R.markAnswer(event.reciters, ref.id, going);
    tx.update(ref, {
      status: value,
      answeredAt: stamp,
      answeredBy: actor ? 'coordinator' : 'reciter',
      // An approval email still waiting is no longer needed once a phone reply is recorded.
      ...(actor || eoi.mail === 'reply' ? { mail: '' } : {}),
      mailState: '',
      smsState: '',
      smsId: '',
      dropout: !going && !actor,
      revision: eoi.revision + 1,
      updatedAt: stamp
    });
    if (list) tx.update(eventRef, { reciters: list, updatedAt: stamp });
    if (state?.finalisedAt) tx.update(stateRef, { stale: true, updatedAt: stamp });
    audit(db, tx, actor, 'reciters.' + value, ref.id, { eventId: eoi.eventId });
    return { answer: value };
  });
}
async function reply(db, input) {
  const link = await linkFor(db, input.token),
    eventId = R.id(input.eventId),
    row = link.eois.find((item) => item.eventId === eventId);
  if (!row) throw R.fault(404, 'This event is not part of your link.');
  await limit(db, 'reply:' + link.id, 60, 60);
  return answer(db, row.id, input.answer);
}

// ── Coordinator ─────────────────────────────────────────────────────────────
const eoiView = (eoi, clash = []) => ({
  id: eoi.id,
  eventId: eoi.eventId,
  key: eoi.key,
  name: eoi.name,
  mobile: eoi.mobile,
  needsIdentity: eoi.needsIdentity === true,
  source: eoi.source,
  offered: eoi.offered,
  other: eoi.other || '',
  approved: eoi.approved,
  newOffer: eoi.newOffer || null,
  status: eoi.status,
  mailWaiting: eoi.mail === 'approved',
  mailState: eoi.mailState || '',
  mailAbout: eoi.mailAbout || '',
  smsState: eoi.smsState || '',
  clash,
  revision: eoi.revision,
  createdAt: eoi.createdAt
});
const LIMIT = 500;
async function board(db, query) {
  const from = Date.parse(query.from),
    to = Date.parse(query.to);
  if (!(from < to) || to - from > 400 * 86400000)
    throw R.fault(400, 'Choose a date range of up to 13 months.');
  const found = await db
    .collection('events')
    .where('startAt', '>=', iso(from))
    .where('startAt', '<', iso(to))
    .orderBy('startAt')
    .limit(LIMIT + 1)
    .get();
  if (found.size > LIMIT) throw R.fault(413, 'Choose a shorter date range: too many events.');
  const events = found.docs.map(data),
    eois = [];
  for (const ids of chunk(
    events.map((event) => event.id),
    30
  ))
    eois.push(
      ...(await db.collection('reciterEOIs').where('eventId', 'in', ids).get()).docs.map(data)
    );
  const clash = R.clashes(eois, events),
    used = new Set(eois.map((eoi) => eoi.eventId)),
    shown = events.filter((event) => used.has(event.id) || R.confirmed(event)),
    states = await readAll(
      db,
      db,
      shown.map((event) => 'reciterEvents/' + event.id)
    );
  return {
    events: shown.map((event) => {
      const state = states.get('reciterEvents/' + event.id);
      return {
        ...publicEvent(event),
        ...T.closing(event.startAt, state || {}),
        closeDays: state?.closeDays || 2,
        canInvite: T.canInvite(event),
        seriesId: event.seriesId || '',
        active: R.confirmed(event),
        // The list on the event itself, including names typed in by hand.
        listed: (event.reciters || []).map(({ id, name, role }) => ({
          id,
          name,
          role: role || ''
        })),
        needed: state?.needed || { total: 0, byType: {} },
        finalisedAt: state?.finalisedAt || null,
        stale: state?.stale === true
      };
    }),
    eois: eois.map((eoi) => eoiView(eoi, clash.get(eoi.id)))
  };
}
/** How often and how recently people recited in the last 12 months, by EOI key. */
async function history(db, input) {
  const keys = input.keys,
    now = Date.now(),
    since = now - 365 * 86400000;
  if (
    !Array.isArray(keys) ||
    keys.length > LIMIT ||
    keys.some((key) => !/^[a-f0-9]{64}$/.test(key))
  )
    throw R.fault(400, 'Choose up to 500 reciters.');
  const going = [];
  for (const some of chunk([...new Set(keys)], 30))
    going.push(
      ...(
        await db
          .collection('reciterEOIs')
          .where('key', 'in', some)
          .where('status', '==', 'going')
          .get()
      ).docs.map(data)
    );
  const events = await readAll(
      db,
      db,
      going.map((eoi) => 'events/' + eoi.eventId)
    ),
    items = Object.fromEntries(keys.map((key) => [key, { count: 0, last: null }]));
  for (const eoi of going) {
    const event = events.get('events/' + eoi.eventId),
      time = Date.parse(event?.startAt),
      item = items[eoi.key];
    if (!event || !R.confirmed(event) || !(time >= since && time < now)) continue;
    item.count++;
    if (!item.last || event.startAt > item.last) item.last = event.startAt;
  }
  return { items };
}
async function decide(db, input, actor) {
  const action = input.decision;
  if (!['approve', 'reject', 'withdraw'].includes(action))
    throw R.fault(400, 'Choose approve, reject or withdraw.');
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50)
    throw R.fault(400, 'Choose between 1 and 50 EOIs.');
  const items = input.items.map((item) => ({ id: R.id(item?.id), revision: item.revision }));
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw R.fault(400, 'Each EOI can be chosen once.');
  if (input.recitations !== undefined && items.length > 1)
    throw R.fault(400, 'Choose recitations for one EOI at a time.');
  return db.runTransaction(async (tx) => {
    const eois = (await tx.getAll(...items.map((item) => db.doc('reciterEOIs/' + item.id)))).map(
        data
      ),
      events = await readAll(
        db,
        tx,
        eois.filter(Boolean).map((eoi) => 'events/' + eoi.eventId)
      ),
      states = await statesFor(
        db,
        tx,
        eois.filter(Boolean).map((eoi) => eoi.eventId)
      ),
      stamp = iso();
    const changes = eois.map((eoi, i) => {
      if (!eoi || eoi.revision !== items[i].revision)
        throw R.fault(409, 'An EOI changed. Refresh before deciding.');
      if (action === 'approve') {
        const event = events.get('events/' + eoi.eventId);
        if (!event || !R.open(event, event.id))
          throw R.fault(409, 'The event has started or is no longer going ahead.');
        if (!['pending', 'rejected', 'withdrawn', 'cancelled'].includes(eoi.status))
          throw R.fault(409, eoi.name + ' is already approved for this event.');
        const offer = eoi.newOffer || eoi,
          chosen = input.recitations
            ? R.recitations(input.recitations, offer.other).recitations
            : offer.offered;
        if (chosen.some((item) => !offer.offered.includes(item)))
          throw R.fault(400, 'Approve only recitations this person offered.');
        return {
          status: 'approved',
          offered: offer.offered,
          other: offer.other || '',
          approved: chosen,
          newOffer: null,
          mail: 'approved',
          mailSince: Date.now(),
          mailState: '',
          smsState: '',
          smsId: ''
        };
      }
      // Someone already told they are approved must hear it from a person, not from silence.
      const unsent = eoi.status === 'approved' && eoi.mail === 'approved';
      if (eoi.status !== 'pending' && !(action === 'reject' && unsent))
        throw R.fault(
          409,
          eoi.name +
            ' has already been decided. If they were approved, call them and record Not going.'
        );
      return {
        status: action === 'reject' ? 'rejected' : 'withdrawn',
        approved: [],
        // No rejection message. An approval still waiting is cancelled; a receipt still goes.
        ...(unsent || action === 'withdraw' ? { mail: '' } : {})
      };
    });
    if (action === 'approve')
      for (const [eventId, state] of states)
        if (!state.active)
          tx.set(
            db.doc('reciterEvents/' + eventId),
            T.begin(events.get('events/' + eventId), state),
            { merge: true }
          );
    changes.forEach((change, i) => {
      const past = { approve: 'approved', reject: 'rejected', withdraw: 'withdrawn' }[action];
      tx.update(db.doc('reciterEOIs/' + items[i].id), {
        ...change,
        decidedAt: stamp,
        decidedBy: actor.uid,
        revision: eois[i].revision + 1,
        updatedAt: stamp
      });
      audit(db, tx, actor, 'reciters.' + past, items[i].id, { eventId: eois[i].eventId });
    });
    return { decided: items.length };
  });
}
async function addReciter(db, input, actor) {
  const eventId = R.id(input.eventId),
    name = R.text(input.name || '', 'the reciter’s name', 120, true),
    phone = R.mobile(input.mobile || '', false),
    address = R.email(input.email),
    chosen = R.recitations(input.recitations, input.other),
    status = input.going === true ? 'going' : 'approved',
    people = phone ? await peopleWith(db, phone) : [],
    key = phone
      ? R.personKey(phone, people.length > 1 ? name : '')
      : R.hash('manual:' + randomUUID()),
    ref = db.doc('reciterEOIs/' + R.eoiId(key, eventId));
  if (status === 'approved' && !phone && !address)
    throw R.fault(400, 'Add a mobile or email, or mark them as already Going.');
  return db.runTransaction(async (tx) => {
    const event = data(await tx.get(db.doc('events/' + eventId)));
    if (!event || !R.open(event, eventId))
      throw R.fault(409, 'Choose an upcoming, confirmed MWA programme.');
    if ((await tx.get(ref)).exists)
      throw R.fault(409, 'This mobile already has an EOI for this event. Update that one instead.');
    const stamp = iso(),
      stateRef = db.doc('reciterEvents/' + eventId),
      state = data(await tx.get(stateRef));
    tx.set(stateRef, { ...T.begin(event, state), updatedAt: stamp }, { merge: true });
    tx.create(ref, {
      eventId,
      inviteId: null,
      source: 'manual',
      key,
      name,
      mobile: phone,
      personId: people.length === 1 ? people[0].id : null,
      needsIdentity: false,
      email: address,
      offered: chosen.recitations,
      other: chosen.other,
      approved: chosen.recitations,
      status,
      newOffer: null,
      mail: status === 'approved' ? 'approved' : '',
      mailSince: Date.now(),
      mailState: '',
      smsState: '',
      smsId: '',
      dropout: false,
      decidedAt: stamp,
      decidedBy: actor.uid,
      revision: 1,
      createdAt: stamp,
      updatedAt: stamp
    });
    if (people.length === 1) remember(db, tx, people[0].id);
    audit(db, tx, actor, 'reciters.added', ref.id, { eventId });
    return { id: ref.id };
  });
}
/** Writes the reciters who are going to the event, keeping entries typed in by hand. */
async function finalise(db, input, actor) {
  const eventId = R.id(input.eventId);
  if (!Array.isArray(input.order) || input.order.length > 50)
    throw R.fault(400, 'A final list can have up to 50 reciters.');
  const order = input.order.map(R.id);
  if (new Set(order).size !== order.length) throw R.fault(400, 'Each reciter can be listed once.');
  return db.runTransaction(async (tx) => {
    const eventRef = db.doc('events/' + eventId),
      event = data(await tx.get(eventRef)),
      going = (await tx.get(db.collection('reciterEOIs').where('eventId', '==', eventId))).docs
        .map(data)
        .filter((eoi) => eoi.status === 'going');
    if (!event || !R.confirmed(event)) throw R.fault(409, 'Choose a confirmed MWA programme.');
    if (going.length !== order.length || going.some((eoi) => !order.includes(eoi.id)))
      throw R.fault(409, 'Who is going has changed. Refresh before finalising.');
    const byId = new Map(going.map((eoi) => [eoi.id, eoi])),
      typed = (event.reciters || []).filter((item) => !String(item.id).startsWith(R.EVENT_ITEM)),
      reciters = [...order.map((id) => R.eventItem(id, byId.get(id))), ...typed],
      stamp = iso();
    if (reciters.length > 50) throw R.fault(400, 'An event can list up to 50 reciters.');
    tx.update(eventRef, { reciters, updatedAt: stamp });
    tx.set(
      db.doc('reciterEvents/' + eventId),
      { finalisedAt: stamp, finalisedBy: actor.uid, stale: false, updatedAt: stamp },
      { merge: true }
    );
    audit(db, tx, actor, 'reciters.finalised', eventId, { count: order.length });
    return { finalisedAt: stamp, count: reciters.length };
  });
}
async function saveNeeded(db, input, actor) {
  const eventId = R.id(input.eventId),
    value = R.needed(input.needed),
    closeDays = input.closeDays ?? 2;
  if (!Number.isInteger(closeDays) || closeDays < 2 || closeDays > 30)
    throw R.fault(400, 'EOIs can close between 2 and 30 days before the event.');
  return db.runTransaction(async (tx) => {
    const event = data(await tx.get(db.doc('events/' + eventId)));
    if (!event || !R.confirmed(event)) throw R.fault(409, 'Choose a confirmed MWA programme.');
    tx.set(
      db.doc('reciterEvents/' + eventId),
      { needed: value, closeDays, updatedAt: iso() },
      { merge: true }
    );
    audit(db, tx, actor, 'reciters.needed_saved', eventId);
    return { needed: value, closeDays };
  });
}
async function invitations(db) {
  const found = await db
    .collection('reciterInvitations')
    .orderBy('createdAt', 'desc')
    .limit(100)
    .get();
  return {
    items: found.docs
      .map(data)
      .map(({ id, title, note, eventIds, status, revision, createdAt }) => ({
        id,
        title,
        note: note || '',
        eventIds,
        status,
        revision,
        createdAt
      }))
  };
}
/** Records that reciters were invited now, which sets the closing time for each event. */
function callFor(db, tx, eventIds, events, states) {
  for (const id of eventIds)
    tx.set(
      db.doc('reciterEvents/' + id),
      {
        ...T.begin(events.get('events/' + id), states.get(id)),
        calledAt: iso(),
        updatedAt: iso()
      },
      { merge: true }
    );
}
async function saveInvitation(db, input, actor) {
  const title = R.text(input.title || '', 'the invitation title', 120, true),
    note = R.text(input.note || '', 'the message', 1000);
  if (
    !Array.isArray(input.eventIds) ||
    !input.eventIds.length ||
    input.eventIds.length > R.MAX_EVENTS
  )
    throw R.fault(400, `Choose between 1 and ${R.MAX_EVENTS} events.`);
  const eventIds = [...new Set(input.eventIds.map(R.id))],
    // Long and random: only people given the link can open the form.
    ref = db.doc('reciterInvitations/' + randomBytes(12).toString('hex'));
  return db.runTransaction(async (tx) => {
    const events = await readAll(
      db,
      tx,
      eventIds.map((id) => 'events/' + id)
    );
    if (eventIds.some((id) => !R.open(events.get('events/' + id), id)))
      throw R.fault(409, 'Choose only upcoming, confirmed MWA programmes.');
    if (eventIds.some((id) => !T.canInvite(events.get('events/' + id))))
      throw R.fault(
        409,
        'It is too late to invite for one of these events. Add its reciters by hand instead.'
      );
    const states = await statesFor(db, tx, eventIds);
    callFor(db, tx, eventIds, events, states);
    const value = {
      title,
      note,
      eventIds,
      status: 'open',
      revision: 1,
      createdBy: actor.uid,
      createdAt: iso(),
      updatedAt: iso()
    };
    tx.create(ref, value);
    audit(db, tx, actor, 'reciters.invitation_created', ref.id, { events: eventIds.length });
    return { id: ref.id, title, note, eventIds, status: 'open', revision: 1 };
  });
}
async function setInvitationOpen(db, input, actor) {
  if (typeof input.open !== 'boolean') throw R.fault(400, 'Choose open or closed.');
  const ref = db.doc('reciterInvitations/' + R.id(input.id));
  return db.runTransaction(async (tx) => {
    const invite = data(await tx.get(ref));
    if (!invite) throw R.fault(404, 'Invitation unavailable.');
    if (invite.revision !== input.revision)
      throw R.fault(409, 'This invitation changed. Refresh before saving.');
    const status = input.open ? 'open' : 'closed';
    if (input.open) {
      const events = await readAll(
          db,
          tx,
          invite.eventIds.map((id) => 'events/' + id)
        ),
        states = await statesFor(db, tx, invite.eventIds);
      callFor(
        db,
        tx,
        invite.eventIds.filter((id) => {
          const event = events.get('events/' + id);
          return event && T.canInvite(event);
        }),
        events,
        states
      );
    }
    tx.update(ref, { status, revision: invite.revision + 1, updatedAt: iso() });
    audit(db, tx, actor, 'reciters.invitation_' + status, ref.id);
    return { status, revision: invite.revision + 1 };
  });
}

const PUBLIC = {
  '/lookup': lookup,
  '/submit': submit,
  '/me': (db, input, account) => ({ name: account.name, mobile: account.mobile }),
  '/reply-view': replyView,
  '/reply': reply
};
const ADMIN = {
  '/admin/decide': decide,
  '/admin/add': addReciter,
  '/admin/history': history,
  '/admin/finalise': finalise,
  '/admin/needed': saveNeeded,
  '/admin/invite': saveInvitation,
  '/admin/invite-status': setInvitationOpen,
  '/admin/answer': (db, input, actor) => {
    if (!Number.isSafeInteger(input.revision))
      throw R.fault(400, 'Refresh before recording a reply.');
    return answer(db, input.id, input.answer, { actor, revision: input.revision });
  }
};
async function coordinator(req, db, getAuth) {
  const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!bearer) throw R.fault(401, 'Sign in with your MWA admin account.');
  let token;
  try {
    token = await getAuth().verifyIdToken(bearer[1], true);
  } catch {
    throw R.fault(401, 'Sign in again.');
  }
  const actor = await resolveAdmin(db, token.uid, token, MODULE);
  if (!actor) throw R.fault(403, 'Speakers & Reciters access is not assigned.');
  return { uid: token.uid, email: Identity.email(token.email) };
}
async function handle(req, res, { db, getAuth, origins, appCheck }) {
  res.set('Cache-Control', 'no-store');
  try {
    const path = req.path.replace(/^\/api\/reciters/, '').replace(/\/$/, '') || '/',
      input = req.body || {},
      find = (routes) => (Object.hasOwn(routes, path) ? routes[path] : null);
    if (req.method === 'GET') {
      if (path === '/invite') return res.json(await invitation(db, req.query.id));
      if (path === '/admin/board') {
        await coordinator(req, db, getAuth);
        return res.json(await board(db, req.query));
      }
      if (path === '/admin/invites') {
        await coordinator(req, db, getAuth);
        return res.json(await invitations(db));
      }
      throw R.fault(404, 'Not found.');
    }
    if (req.method !== 'POST' || !origins.has(req.get('Origin')) || !req.is('application/json'))
      throw R.fault(403, 'Use the MWA website and JSON requests.');
    const open = find(PUBLIC);
    if (open) {
      await requireAppCheck(
        req,
        'RECITERS',
        'reciters' + path.replace('/', '.'),
        R.fault,
        appCheck
      );
      const lookups = path === '/lookup';
      await limit(
        db,
        (lookups ? 'lookup:' : 'public:') + extractClientIp(req),
        lookups ? 30 : 60,
        15
      );
      // Only these two use a My MWA sign-in. Without one the form asks for a mobile number.
      const signed = path === '/me' || (path === '/submit' && !!req.get('Authorization')),
        account = signed ? await require('./reciters-own').signedIn(req, db, getAuth) : null;
      if (path === '/submit' && account && !account.mobile)
        throw R.fault(409, 'Your My MWA record has no mobile number. Enter one on the form.');
      return res.json(await open(db, input, account));
    }
    const action = find(ADMIN);
    if (!action) throw R.fault(404, 'Not found.');
    return res.json(await action(db, input, await coordinator(req, db, getAuth)));
  } catch (error) {
    if (!error.status) console.error('Reciters request failed.', error);
    return res
      .status(error.status || 503)
      .json({ error: error.status ? error.message : 'Reciters is temporarily unavailable.' });
  }
}
module.exports = {
  MODULE,
  handle,
  readAll,
  // Shared with Volunteers (#473).
  peopleWith,
  displayName,
  verifiedMobile,
  lookup,
  invitation,
  submit,
  replyView,
  reply,
  answer,
  board,
  history,
  decide,
  addReciter,
  finalise,
  saveNeeded,
  invitations,
  saveInvitation,
  setInvitationOpen
};
