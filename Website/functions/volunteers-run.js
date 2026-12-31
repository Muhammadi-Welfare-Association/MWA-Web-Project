// Volunteers (#473): running calls. The same actions serve a Volunteer Lead in My MWA, who reaches
// only their own calls, and a Volunteer Coordinator in the admin console, who reaches every call.
'use strict';
const { randomBytes } = require('node:crypto');
const V = require('./volunteers-model'),
  S = require('./volunteers-store'),
  A = require('./reciters-api'),
  M = require('./community-identity'),
  Names = require('./community-recording-model'),
  { ADULT_NUMBER, blank } = require('./volunteers-api');
const { iso, data } = S;
const DAY = 86400000,
  MAX_LEADS = 10;
const NOT_YOURS = 'This call is not on your list. It may have been passed to someone else.';

// ── Leads ───────────────────────────────────────────────────────────────────
const leadRef = (db, personId) => db.doc('volunteerLeads/' + V.id(personId));
/** The appointed Lead behind a My MWA person, read fresh so a removal takes effect at once. */
async function leadFor(db, personIds, reader = db) {
  const snaps = await reader.getAll(...personIds.map((id) => leadRef(db, id)));
  return snaps.map(data).find((lead) => lead?.active) || null;
}
async function requireLead(db, viewer, reader) {
  if (viewer.all) return null;
  const lead = await leadFor(db, viewer.personIds, reader);
  if (!lead) throw V.fault(403, 'You are not a Volunteer Lead. Please contact MWA.');
  return lead;
}
const activeLeads = async (db) =>
  (await db.collection('volunteerLeads').where('active', '==', true).get()).docs
    .map(data)
    .sort((a, b) => a.name.localeCompare(b.name));
/** Reads a call inside a change, and stops anyone who may not run it. */
async function open(db, tx, viewer, callId, revision) {
  const lead = await requireLead(db, viewer, tx),
    found = await S.loadCall(db, callId, { tx, signups: await S.signupsFor(db, callId, tx) });
  if (!found) throw V.fault(404, 'This call is no longer available.');
  if (lead && !found.call.leads.includes(lead.id)) throw V.fault(403, NOT_YOURS);
  if (revision !== undefined && found.call.revision !== revision)
    throw V.fault(409, 'This call changed. Refresh before saving.');
  return found;
}
/** Coordinators appoint only someone who can already sign in to My MWA. */
async function hasAccount(db, personId, reader = db) {
  const owner = (await reader.get(db.doc('_communityPersonAccounts/' + personId))).data();
  if (!M.validId(owner?.uid)) return false;
  const link = (await reader.get(db.doc('_communityAccountLinks/' + owner.uid))).data();
  return link?.status === 'active' && link.personId === personId;
}
const direct = { get: (ref) => ref.get() };
async function findPerson(db, input) {
  const phone = V.mobile(input.mobile);
  return {
    people: await Promise.all(
      (await A.peopleWith(db, phone)).map(async (person) => ({
        personId: person.id,
        name: A.displayName(person),
        account: await hasAccount(db, person.id, direct),
        lead: (await leadRef(db, person.id).get()).data()?.active === true
      }))
    )
  };
}
async function leads(db) {
  const rows = await activeLeads(db);
  return {
    leads: await Promise.all(
      rows.map(async (lead) => ({
        personId: lead.id,
        name: lead.name,
        mobile: (await S.personFor(db, lead.id))?.profile.mobile || '',
        since: lead.appointedAt
      }))
    )
  };
}
async function setLead(db, input, viewer) {
  const personId = V.id(input.personId),
    ref = leadRef(db, personId);
  if (typeof input.active !== 'boolean') throw V.fault(400, 'Choose appoint or remove.');
  await db.runTransaction(async (tx) => {
    const current = data(await tx.get(ref)),
      stamp = iso();
    if (!input.active) {
      if (!current?.active) return;
      const calls = await tx.get(
        db.collection('volunteerCalls').where('leads', 'array-contains', personId)
      );
      tx.update(ref, { active: false, removedAt: stamp, removedBy: viewer.uid });
      // Being appointed again later does not bring the old calls back.
      for (const doc of calls.docs)
        tx.update(doc.ref, {
          leads: doc.data().leads.filter((id) => id !== personId),
          revision: doc.data().revision + 1,
          updatedAt: stamp
        });
      S.audit(db, tx, viewer, 'volunteers.lead_removed', personId, { calls: calls.size });
      return;
    }
    if (current?.active) return;
    const person = data(await tx.get(db.doc('communityPeople/' + personId)));
    if (!person || person.mergedInto || !(await hasAccount(db, personId, tx)))
      throw V.fault(409, 'This person needs a My MWA account before they can be a Volunteer Lead.');
    tx.set(ref, {
      name: A.displayName(person),
      active: true,
      appointedAt: stamp,
      appointedBy: viewer.uid
    });
    S.audit(db, tx, viewer, 'volunteers.lead_appointed', personId);
  });
  return leads(db);
}

// ── Calls ───────────────────────────────────────────────────────────────────
/** What the call form needs: upcoming MWA programmes and the Leads who can share a call. */
async function start(db, input, viewer) {
  const lead = await requireLead(db, viewer),
    found = await db
      .collection('events')
      .where('startAt', '>', iso())
      .where('startAt', '<', iso(Date.now() + 270 * DAY))
      .orderBy('startAt')
      .limit(600)
      .get();
  return {
    me: lead?.id || '',
    leads: (await activeLeads(db)).map(({ id, name }) => ({ personId: id, name })),
    events: found.docs
      .map(data)
      .filter(
        (event) => V.occasions({ eventIds: [event.id] }, new Map([[event.id, event]]))[0].live
      )
      .map((event) => ({
        id: event.id,
        title: event.title || 'MWA programme',
        startAt: event.startAt,
        endAt: event.endAt || '',
        venueName: event.venueName || ''
      }))
  };
}
/** The Lead's calls, or every call for a Coordinator, with the soonest upcoming first. */
async function calls(db, input, viewer) {
  const lead = await requireLead(db, viewer),
    all = db.collection('volunteerCalls'),
    found = await (
      lead
        ? all.where('leads', 'array-contains', lead.id)
        : all.orderBy('createdAt', 'desc').limit(300)
    ).get(),
    rows = found.docs.map(data),
    events = await S.eventsFor(db, db, [...new Set(rows.flatMap((call) => call.eventIds))]),
    names = new Map((await activeLeads(db)).map((row) => [row.id, row.name])),
    now = Date.now(),
    items = await Promise.all(
      rows.map(async (call) => {
        const places = V.occasions(call, events),
          times = places.filter((place) => place.startAt),
          last = Math.max(0, ...times.map((p) => Date.parse(p.endAt) || Date.parse(p.startAt))),
          past = last < now - DAY / 4,
          signups = past ? [] : await S.signupsFor(db, call.id),
          jobs = V.board(call, places, signups);
        return {
          id: call.id,
          kind: call.kind,
          group: call.group,
          title: call.title,
          status: call.status,
          open: jobs.some((job) => job.open),
          past,
          startAt: times[0]?.startAt || '',
          places: places.map(({ title, startAt, live }) => ({ title, startAt, live })),
          leads: call.leads.map((id) => names.get(id)).filter(Boolean),
          people: signups.filter((row) => row.status === 'in').length,
          unsure: signups.filter((row) => row.status === 'in' && V.unsure(row).length).length,
          short: past ? 0 : jobs.filter((job) => job.signed < job.needed).length
        };
      })
    );
  return {
    items: items.sort(
      (a, b) =>
        Number(a.past) - Number(b.past) ||
        (a.past ? b.startAt.localeCompare(a.startAt) : a.startAt.localeCompare(b.startAt))
    )
  };
}
/** Nobody could be reached by email or by text, or we cannot tell, so the Lead should call. */
const unreached = (email, text) =>
  email !== 'sent' &&
  !['sent', 'delivered'].includes(text) &&
  (['no-email', 'check'].includes(email) || !!text);
const personView = (row) => ({
  id: row.id,
  name: row.name,
  mobile: row.mobile,
  minor: row.minor,
  guardian: row.guardian,
  jobs: row.jobs,
  status: row.status,
  source: row.source,
  noEmail: row.noEmail === true,
  callThem: unreached(row.mailState, row.smsState),
  about: row.about || '',
  unsure: row.status === 'in' ? V.unsure(row) : [],
  callParent: row.minor && unreached(row.parentState, row.parentSmsState),
  waiting: !!row.mail || !!row.parentMail,
  revision: row.revision,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
});
async function detail(db, input, viewer) {
  const lead = await requireLead(db, viewer),
    signups = await S.signupsFor(db, V.id(input.id)),
    found = await S.loadCall(db, input.id, { signups });
  if (!found) throw V.fault(404, 'This call is no longer available.');
  if (lead && !found.call.leads.includes(lead.id)) throw V.fault(403, NOT_YOURS);
  const { call, places, jobs } = found,
    names = new Map((await activeLeads(db)).map((row) => [row.id, row.name]));
  return {
    id: call.id,
    kind: call.kind,
    group: call.group,
    title: call.title,
    note: call.note,
    eventIds: call.eventIds,
    activity: call.activity,
    closesAt: call.closesAt,
    status: call.status,
    revision: call.revision,
    leads: call.leads.map((id) => ({ personId: id, name: names.get(id) || 'Volunteer Lead' })),
    places,
    jobs,
    people: signups.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(personView)
  };
}
async function save(db, input, viewer) {
  const creating = !input.id;
  if (!creating && !Number.isSafeInteger(input.revision))
    throw V.fault(400, 'Refresh before saving.');
  const ref = creating
      ? // Long and random: only people given the link can open the call.
        db.doc('volunteerCalls/' + randomBytes(12).toString('hex'))
      : S.callRef(db, input.id),
    eventIds = await db.runTransaction(async (tx) => {
      const lead = await requireLead(db, viewer, tx),
        found = creating ? null : await open(db, tx, viewer, ref.id, input.revision),
        before = found?.call,
        value = V.call(input, before, () => randomBytes(6).toString('hex')),
        signups = found ? await S.signupsFor(db, ref.id, tx) : [],
        going = signups.filter((row) => row.status === 'in');
      if (before?.status === 'cancelled')
        throw V.fault(409, 'A cancelled call cannot be changed. Copy it to make a new one.');
      if (before && before.group !== value.group && going.length)
        throw V.fault(409, 'People have signed up, so the Ladies or Gents label cannot change.');
      const added = value.eventIds.filter((id) => !before?.eventIds.includes(id)),
        events = await S.eventsFor(db, tx, value.eventIds),
        places = V.occasions({ ...value, title: value.title }, events),
        now = Date.now();
      if (places.some((p) => added.includes(p.id) && !(p.live && Date.parse(p.startAt) > now)))
        throw V.fault(409, 'Choose only upcoming, confirmed MWA programmes.');
      if (
        value.kind === 'activity' &&
        value.activity.startAt !== before?.activity.startAt &&
        Date.parse(value.activity.startAt) <= now
      )
        throw V.fault(400, 'Choose a date and time that has not passed.');
      if (value.closesAt && value.closesAt !== before?.closesAt) {
        if (Date.parse(value.closesAt) <= now)
          throw V.fault(400, 'Choose a closing time that has not passed.');
        if (value.closesAt > (places.at(-1).startAt || value.closesAt))
          throw V.fault(400, 'Close sign-ups before the start, or leave the closing time empty.');
      }
      // Nobody is left on a job that has gone, moved to another event, or become adults only.
      for (const old of before?.jobs || []) {
        const on = going.filter((row) => row.jobs.includes(old.id)),
          job = value.jobs.find((row) => row.id === old.id);
        if (on.length && (!job || job.at !== old.at))
          throw V.fault(409, `People have signed up for ${old.name}. Move or remove them first.`);
        if (job && !job.minors && on.some((row) => row.minor))
          throw V.fault(409, `Someone under 18 has signed up for ${old.name}. Move them first.`);
      }
      let chosen = before?.leads || (lead ? [lead.id] : []);
      if (input.leads !== undefined) {
        if (!Array.isArray(input.leads) || input.leads.length > MAX_LEADS)
          throw V.fault(400, `Choose up to ${MAX_LEADS} Volunteer Leads.`);
        const wanted = [...new Set(input.leads.map(V.id))],
          fresh = wanted.filter((id) => !chosen.includes(id)),
          checked = fresh.length ? await tx.getAll(...fresh.map((id) => leadRef(db, id))) : [];
        if (checked.some((snap) => !snap.data()?.active))
          throw V.fault(409, 'One of these people is no longer a Volunteer Lead. Refresh first.');
        if (lead && !wanted.includes(lead.id))
          throw V.fault(400, 'You need to stay on your own call. A Coordinator can move it.');
        chosen = wanted;
      }
      const stamp = iso(),
        record = {
          ...value,
          title: value.title || places[0].title,
          leads: chosen,
          watch: true, // The worker looks at this call until it is over (#482).
          updatedAt: stamp
        };
      if (creating)
        tx.create(ref, {
          ...record,
          status: 'open',
          listed: true,
          revision: 1,
          createdBy: viewer.uid,
          createdAt: stamp
        });
      else tx.update(ref, { ...record, listed: !going.length, revision: before.revision + 1 });
      S.audit(
        db,
        tx,
        viewer,
        creating ? 'volunteers.call_created' : 'volunteers.call_changed',
        ref.id,
        {
          jobs: value.jobs.length
        }
      );
      return going.length ? [...new Set([...before.eventIds, ...value.eventIds])] : [];
    });
  // A renamed job shows on the event as well.
  if (eventIds.length) await S.sync(db, [ref], eventIds);
  return detail(db, { id: ref.id }, viewer);
}
async function setStatus(db, input, viewer) {
  if (!['open', 'closed', 'cancelled'].includes(input.status))
    throw V.fault(400, 'Choose open, closed or cancelled.');
  const ref = S.callRef(db, input.id),
    eventIds = await db.runTransaction(async (tx) => {
      const { call } = await open(db, tx, viewer, ref.id, input.revision ?? null);
      if (call.status === 'cancelled')
        throw V.fault(409, 'A cancelled call cannot be reopened. Copy it to make a new one.');
      if (call.status === input.status) return [];
      tx.update(ref, {
        status: input.status,
        watch: true,
        listed: input.status !== 'cancelled' || !call.eventIds.length,
        revision: call.revision + 1,
        updatedAt: iso()
      });
      S.audit(db, tx, viewer, 'volunteers.call_' + input.status, ref.id);
      return input.status === 'cancelled' ? call.eventIds : [];
    });
  if (eventIds.length) await S.sync(db, [ref], eventIds);
  return detail(db, { id: ref.id }, viewer);
}

// ── People on a call ────────────────────────────────────────────────────────
const told = (value) => {
  if (typeof value !== 'boolean') throw V.fault(400, 'Choose whether to tell this person.');
  return value;
};
/** Someone who replied by phone or WhatsApp. The Lead types the name; none is ever looked up. */
async function add(db, input, viewer) {
  const name = V.personName(input.name, 'the full name', 160),
    phone = V.mobile(input.mobile),
    address = V.email(input.email),
    tell = told(input.tell),
    wanted = V.jobIds(input.jobs),
    minor = input.age === 'under18';
  if (!wanted.length) throw V.fault(400, 'Choose at least one job.');
  if (!['adult', 'under18'].includes(input.age))
    throw V.fault(400, 'Choose 18 or over, or Under 18.');
  // Checked first, so someone who cannot run this call learns nothing about the number.
  await db.runTransaction((tx) => open(db, tx, viewer, V.id(input.id)));
  const people = await A.peopleWith(db, phone),
    known = await S.isAdult(db, phone, people),
    parent = minor ? V.guardian(input.guardian, phone) : null,
    same = people.filter((person) => Names.fullName(person.profile) === M.normalName(name)),
    key = V.personKey(phone, people.length > 1 ? name : ''),
    ref = S.signupRef(db, V.signupId(input.id, key));
  if (minor && known) throw V.fault(409, ADULT_NUMBER);
  const eventIds = await db.runTransaction(async (tx) => {
    const found = await open(db, tx, viewer, input.id),
      { call, jobs } = found,
      current = data(await tx.get(ref)),
      adult = await tx.get(S.adultRef(db, phone)),
      stamp = iso();
    if (call.status === 'cancelled') throw V.fault(409, 'This call has been cancelled.');
    if (current?.status === 'in')
      throw V.fault(409, `${current.name} is already on this list with this mobile.`);
    if (minor && adult.exists) throw V.fault(409, ADULT_NUMBER);
    V.choose(jobs, [], wanted, { minor, lead: true });
    if (!known && !minor && !adult.exists) tx.set(S.adultRef(db, phone), { at: stamp });
    tx.set(ref, {
      ...blank,
      callId: call.id,
      key,
      source: 'lead',
      name,
      mobile: phone,
      email: address,
      personId: same.length === 1 ? same[0].id : null,
      minor,
      guardian: parent,
      jobs: wanted,
      seen: V.seenNow(found, wanted),
      joinedAt: stamp,
      mail: tell ? 'signed' : '',
      mailSince: Date.now(),
      parentMail: tell && minor ? 'signed' : '',
      listed: !call.eventIds.length,
      revision: (current?.revision || 0) + 1,
      createdAt: current?.createdAt || stamp,
      updatedAt: stamp
    });
    S.audit(db, tx, viewer, 'volunteers.person_added', call.id, { signupId: ref.id });
    return call.eventIds;
  });
  if (eventIds.length) await S.sync(db, [ref], eventIds);
  return detail(db, { id: input.id }, viewer);
}
/** Runs one change to somebody already on a call. */
async function edit(db, input, viewer, work) {
  const ref = S.signupRef(db, input.signupId),
    tell = told(input.tell),
    eventIds = await db.runTransaction(async (tx) => {
      const found = await open(db, tx, viewer, V.id(input.id)),
        signup = data(await tx.get(ref));
      if (!signup || signup.callId !== found.call.id)
        throw V.fault(404, 'This person is no longer on the list.');
      if (signup.revision !== input.revision)
        throw V.fault(409, 'This person’s sign-up changed. Refresh before saving.');
      const { action, writes = [], ...patch } = await work(tx, found, signup, tell);
      for (const write of writes) write();
      tx.update(ref, {
        ...patch,
        alerting: false,
        alert: null,
        listed: !found.call.eventIds.length,
        revision: signup.revision + 1,
        updatedAt: iso()
      });
      S.audit(db, tx, viewer, action, found.call.id, { signupId: ref.id });
      return found.call.eventIds;
    });
  if (eventIds.length) await S.sync(db, [ref], eventIds);
  return detail(db, { id: input.id }, viewer);
}
const mail = (kind) => ({ mail: kind, mailSince: Date.now(), mailState: '', smsState: '' });
/** Moves someone to other jobs, or corrects the age they gave. */
const changePerson = (db, input, viewer) =>
  edit(db, input, viewer, async (tx, found, signup, tell) => {
    const { call, jobs } = found;
    if (signup.status !== 'in' || call.status === 'cancelled')
      throw V.fault(409, 'This person is not on the list now. Add them again instead.');
    if (!['adult', 'under18'].includes(input.age))
      throw V.fault(400, 'Choose 18 or over, or Under 18.');
    const minor = input.age === 'under18',
      wanted = V.jobIds(input.jobs),
      guardian = minor ? V.guardian(input.guardian, signup.mobile) : null,
      adult = S.adultRef(db, signup.mobile),
      writes = [];
    if (!wanted.length) throw V.fault(400, 'Choose at least one job, or remove this person.');
    if (minor !== signup.minor) {
      if (minor) {
        // The wrong choice was remembered; a member's age was checked when they joined.
        if (await S.memberAdult(db, await A.peopleWith(db, signup.mobile)))
          throw V.fault(409, 'This mobile belongs to an MWA member, and members are 18 or over.');
        writes.push(() => tx.delete(adult));
      } else writes.push(() => tx.set(adult, { at: iso() }));
    }
    const { added, lost } = V.choose(jobs, signup.jobs, wanted, { minor, lead: true }),
      moved = added.length || lost.length;
    return {
      action: moved ? 'volunteers.person_moved' : 'volunteers.person_corrected',
      writes,
      jobs: wanted,
      seen: { ...signup.seen, ...V.seenNow(found, added) },
      unsure: V.unsure(signup).filter((key) => wanted.includes(key)),
      minor,
      guardian,
      // A message still waiting to go out already carries the new list of jobs.
      ...(tell && moved
        ? mail(['signed', 'news'].includes(signup.mail) ? signup.mail : 'changed')
        : {}),
      ...(!minor
        ? { parentMail: '', parentState: '', parentSmsState: '' }
        : tell && !signup.minor
          ? { parentMail: 'signed', parentState: '', parentSmsState: '' }
          : {})
    };
  });
const removePerson = (db, input, viewer) =>
  edit(db, input, viewer, async (tx, found, signup, tell) => {
    if (signup.status !== 'in') throw V.fault(409, 'This person is not on the list now.');
    return {
      action: 'volunteers.person_removed',
      status: 'removed',
      jobs: [],
      news: {},
      unsure: [],
      parentMail: '',
      ...(tell
        ? { ...mail('removed'), lastJobs: signup.jobs }
        : { mail: '', mailState: '', smsState: '' })
    };
  });
/** The Lead has spoken to someone, who can still come after a change. */
const confirmPerson = (db, input, viewer) =>
  edit(db, { ...input, tell: false }, viewer, async (tx, { call }, signup) => {
    if (signup.status !== 'in' || call.status === 'cancelled')
      throw V.fault(409, 'This person is not on the list now.');
    return {
      action: 'volunteers.person_confirmed',
      unsure: [],
      mailState: '',
      smsState: '',
      about: ''
    };
  });

const READ = { '/start': start, '/calls': calls, '/call': detail },
  WRITE = {
    '/save': save,
    '/status': setStatus,
    '/add': add,
    '/person': changePerson,
    '/confirm': confirmPerson,
    '/remove': removePerson
  },
  // Appointing Leads is never open to a Lead.
  COORDINATOR_READ = { '/leads': leads },
  COORDINATOR_WRITE = { '/find-person': findPerson, '/lead': setLead };
function route(path, get, viewer) {
  for (const routes of [
    get ? READ : WRITE,
    ...(viewer.all ? [get ? COORDINATOR_READ : COORDINATOR_WRITE] : [])
  ])
    if (Object.hasOwn(routes, path)) return routes[path];
  throw V.fault(404, 'Not found.');
}
module.exports = { route, leadFor, activeLeads };
