// Volunteers (#473): the public call page, private links, and the route handler.
'use strict';
const V = require('./volunteers-model'),
  S = require('./volunteers-store'),
  A = require('./reciters-api'),
  Identity = require('./community-identity'),
  Names = require('./community-recording-model'),
  { resolveAdmin } = require('./moduleAccess'),
  { requireAppCheck } = require('./app-check-gate'),
  { extractClientIp } = require('./clientIp');
const { iso, data } = S;
const ADULT_NUMBER =
  'This mobile belongs to someone aged 18 or over, so it can’t be used to sign up a child. ' +
  'A child without their own mobile can come along with a parent who has signed up.';
const profileRef = (db, phone) => db.doc('volunteerProfiles/' + V.hash('mobile:' + phone));

/** Says only whether the number is known, shared, and already recorded as 18 or over. */
async function lookup(db, input) {
  const phone = V.mobile(input.mobile),
    people = await A.peopleWith(db, phone),
    known = people.length > 0 || (await profileRef(db, phone).get()).exists;
  return {
    mobile: phone,
    known,
    shared: people.length > 1,
    adult: known && (await S.isAdult(db, phone, people))
  };
}
const publicCall = (call) => ({
  id: call.id,
  kind: call.kind,
  group: call.group,
  title: call.title,
  note: call.note,
  bring: call.activity?.bring || '',
  closesAt: call.closesAt
});
const publicJob = ({
  id,
  at,
  name,
  needed,
  note,
  minors,
  startAt,
  endAt,
  signed,
  unsure,
  open
}) => ({
  id,
  at,
  name,
  needed,
  note,
  minors,
  startAt,
  endAt,
  signed,
  unsure,
  open
});
/** What anyone with the link sees: jobs and numbers. No names, and no mobiles. */
async function view(db, callId) {
  const key = V.id(callId),
    found = await S.loadCall(db, key, { signups: await S.signupsFor(db, key) });
  if (!found) throw V.fault(404, 'This volunteer call is not available. Check the link.');
  const { call, places, jobs } = found;
  if (call.status === 'cancelled') throw V.fault(410, 'This volunteer call has been cancelled.');
  return {
    ...publicCall(call),
    places: places.map(({ live: _, gone: __, ...place }) => place),
    jobs: jobs.map(publicJob),
    open: jobs.some((job) => job.open)
  };
}
/** The others on a call, for someone who has signed up: first name and last initial only. */
const others = (signups, ownId) =>
  signups
    .filter((row) => row.status === 'in' && row.id !== ownId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((row) => ({ name: V.shortName(row), jobs: row.jobs }));
/**
 * Who is signing up. Nothing is written for a new number until everything else on the form is right.
 * An under-18 is not added to the Community Database: only this module keeps their name.
 */
async function identify(db, input, account, people, phone, minor) {
  if (account)
    return {
      mobile: phone,
      key: V.personKey(phone, people.length > 1 ? account.fullName : ''),
      name: account.name,
      personId: account.personId
    };
  if (people.length === 1)
    return {
      mobile: phone,
      key: V.personKey(phone),
      name: A.displayName(people[0]),
      personId: people[0].id
    };
  if (people.length > 1) {
    const name = V.personName(input.name, 'your full name', 160),
      matches = people.filter(
        (person) => Names.fullName(person.profile) === Identity.normalName(name)
      );
    return {
      mobile: phone,
      key: V.personKey(phone, name),
      name,
      personId: matches.length === 1 ? matches[0].id : null
    };
  }
  const ref = profileRef(db, phone);
  let profile = data(await ref.get());
  if (!profile) {
    const first = V.personName(input.firstName, 'your first name'),
      last = V.personName(input.lastName, 'your last name'),
      email = V.email(input.email);
    await A.verifiedMobile(db, input.verification, phone);
    profile = { name: first + ' ' + last, mobile: phone, email, verified: true, createdAt: iso() };
    await ref.set(profile);
  }
  let created = null;
  if (!minor) {
    try {
      await require('./community-recording').record(db, 'volunteer', ref.id, { enabled: true });
      [created] = await A.peopleWith(db, phone);
    } catch (error) {
      // The sign-up still counts. The next one from this number tries again.
      console.error('A new volunteer could not be added to the Community Database.', error);
    }
  }
  return {
    mobile: phone,
    key: V.personKey(phone),
    name: profile.name,
    personId: created?.id || null
  };
}
const blank = {
  status: 'in',
  jobs: [],
  email: '',
  mail: '',
  mailSince: 0,
  mailState: '',
  parentMail: '',
  parentState: '',
  alerting: false,
  alert: null,
  // What they were last shown for each job, what is still to be sent, and what they must confirm.
  seen: {},
  news: {},
  unsure: [],
  remindDay: '',
  about: '',
  revision: 0
};
async function submit(db, input, account) {
  const callId = V.id(input.callId),
    wanted = V.jobIds(input.jobs);
  if (!wanted.length) throw V.fault(400, 'Choose at least one job.');
  const phone = account ? account.mobile : V.mobile(input.mobile),
    people = await A.peopleWith(db, phone),
    known = await S.isAdult(db, phone, people);
  if (known && input.age === 'under18') throw V.fault(409, ADULT_NUMBER);
  if (!known && !['adult', 'under18'].includes(input.age))
    throw V.fault(400, 'Choose 18 or over, or Under 18.');
  const minor = !known && input.age === 'under18',
    guardian = minor ? V.guardian(input.guardian, phone) : null,
    check = (found) => {
      if (!found) throw V.fault(404, 'This volunteer call is not available. Check the link.');
      if (found.call.status === 'cancelled')
        throw V.fault(410, 'This volunteer call has been cancelled.');
      V.choose(found.jobs, [], wanted, { minor });
      return found;
    };
  check(await S.loadCall(db, callId));
  const person = await identify(db, input, account, people, phone, minor);
  await S.limit(db, 'submit:' + person.key, 20, 60);
  const ref = S.signupRef(db, V.signupId(callId, person.key)),
    eventIds = await db.runTransaction(async (tx) => {
      const found = check(await S.loadCall(db, callId, { tx })),
        { call } = found,
        { id: _, ...current } = data(await tx.get(ref)) || {},
        adult = await tx.get(S.adultRef(db, phone)),
        stamp = iso();
      if (minor && adult.exists) throw V.fault(409, ADULT_NUMBER);
      // Only a Lead changes the age already given for this call. The reason is not spelled out,
      // so the form never confirms that a number has signed up.
      if (current.minor && !minor)
        throw V.fault(409, 'This could not be saved. Please contact the Volunteer Lead.');
      if (!known && !minor) tx.set(S.adultRef(db, phone), { at: stamp });
      const held = current.status === 'in' ? current.jobs : [],
        added = wanted.filter((key) => !held.includes(key));
      // Signing up again only ever adds jobs: the form never shows or removes an earlier choice.
      if (current.status === 'in' && !added.length) return [];
      tx.set(ref, {
        ...blank,
        source: 'form',
        createdAt: stamp,
        ...current,
        callId,
        key: person.key,
        name: person.name,
        mobile: phone,
        personId: person.personId || current.personId || null,
        minor,
        guardian: minor ? guardian : null,
        status: 'in',
        jobs: [...held, ...added],
        seen: { ...current.seen, ...V.seenNow(found, added) },
        ...(current.status === 'in'
          ? {}
          : { joinedAt: stamp, news: {}, unsure: [], remindDay: '' }),
        // News still waiting to go out lists their other jobs too, so it is not replaced.
        mail: current.mail === 'news' ? 'news' : 'signed',
        mailSince: Date.now(),
        mailState: '',
        parentMail: minor ? 'signed' : '',
        parentState: '',
        alerting: false,
        alert: null,
        listed: !call.eventIds.length,
        revision: (current.revision || 0) + 1,
        updatedAt: stamp
      });
      S.audit(db, tx, null, 'volunteers.signed_up', callId, { jobs: added.length });
      return call.eventIds;
    });
  if (eventIds.length) await S.sync(db, [ref], eventIds);
  // The same reply every time, so a repeat never reveals an earlier sign-up.
  return { jobs: wanted, others: others(await S.signupsFor(db, callId), ref.id) };
}

// ── Private link ────────────────────────────────────────────────────────────
async function linkFor(db, token) {
  const link =
    typeof token === 'string' && /^[A-Za-z0-9_-]{22}$/.test(token)
      ? data(await db.doc('_volunteerLinks/' + V.hash(token)).get())
      : null;
  if (!link) throw V.fault(404, 'This link is not valid. Open it again from your email.');
  return link;
}
/** One person's sign-up as they may see it. A parent sees only the young person's own jobs. */
async function mine(db, signup, parent = false) {
  const signups = parent ? [] : await S.signupsFor(db, signup.callId),
    found = await S.loadCall(db, signup.callId, { signups });
  if (!found) throw V.fault(404, 'This volunteer call is no longer available.');
  const { call, places, jobs } = found,
    own = signup.status === 'in' ? signup.jobs : [],
    ask =
      parent || !own.length || call.status === 'cancelled'
        ? { jobs: [], key: '' }
        : V.question(signup, found);
  return {
    ...publicCall(call),
    signupId: signup.id,
    cancelled: call.status === 'cancelled',
    removed: signup.status === 'removed',
    name: signup.name.split(' ')[0],
    minor: signup.minor,
    parent,
    own,
    ask,
    places: places.map(({ live, gone: _, ...place }) => ({ ...place, cancelled: !live })),
    jobs: jobs
      .filter((job) => !parent || own.includes(job.id))
      .map((job) => ({ ...publicJob(job), started: job.started })),
    others: own.length && !parent ? others(signups, signup.id) : []
  };
}
/** Changes someone's own jobs, or drops them out when none are left. The Lead is told. */
async function change(db, signupId, input, { parent = false } = {}) {
  const ref = S.signupRef(db, signupId),
    wanted = V.jobIds(input.jobs);
  if (parent && wanted.length) throw V.fault(403, 'This link can only be used to drop out.');
  const eventIds = await db.runTransaction(async (tx) => {
    const signup = data(await tx.get(ref));
    if (!signup || signup.status === 'removed')
      throw V.fault(409, 'You are not on this list. Please contact the Volunteer Lead.');
    if (parent && !signup.minor)
      throw V.fault(409, 'This link no longer works. Please contact the Volunteer Lead.');
    const found = await S.loadCall(db, signup.callId, { tx }),
      { call, jobs } = found,
      held = signup.status === 'in' ? signup.jobs.filter((k) => jobs.some((j) => j.id === k)) : [],
      { added, lost } = V.choose(jobs, held, wanted, { minor: signup.minor });
    if (call.status === 'cancelled' && added.length)
      throw V.fault(410, 'This volunteer call has been cancelled.');
    if (!added.length && !lost.length) {
      if (input.ask) await answer(db, tx, signup, input.ask);
      return [];
    }
    const stamp = iso(),
      // Saving from a page that asked the question answers it for the jobs that are kept.
      answered = input.ask && input.ask === V.question(signup, found).key,
      names = jobs.filter((job) => lost.includes(job.id)).map((job) => job.name);
    tx.update(ref, {
      status: wanted.length ? 'in' : 'out',
      jobs: wanted,
      // Nothing still waiting to go out would be right any more.
      ...(wanted.length ? {} : { mail: '', parentMail: '', news: {} }),
      ...(held.length ? {} : { joinedAt: stamp, remindDay: '' }),
      seen: { ...signup.seen, ...V.seenNow(found, added) },
      unsure: answered ? [] : V.unsure(signup).filter((key) => wanted.includes(key)),
      alerting: lost.length > 0,
      alert: lost.length ? { jobs: names, out: !wanted.length, parent, at: stamp } : null,
      listed: !call.eventIds.length,
      revision: signup.revision + 1,
      updatedAt: stamp
    });
    S.audit(
      db,
      tx,
      null,
      wanted.length ? 'volunteers.jobs_changed' : 'volunteers.dropped_out',
      signup.callId,
      {
        by: parent ? 'parent' : 'volunteer'
      }
    );
    return call.eventIds;
  });
  if (eventIds.length) await S.sync(db, [ref], eventIds);
  return mine(db, data(await ref.get()), parent);
}
/** Someone says they can still come, for exactly the details their page showed. */
async function answer(db, tx, signup, ask) {
  const found = await S.loadCall(db, signup.callId, { tx }),
    question = V.question(signup, found);
  if (signup.status !== 'in') throw V.fault(409, 'You are not on this list now.');
  if (found.call.status === 'cancelled')
    throw V.fault(410, 'This volunteer call has been cancelled.');
  if (!V.unsure(signup).length) return;
  if (question.key !== ask)
    throw V.fault(409, 'The details have changed again. Refresh the page before you answer.');
  tx.update(S.signupRef(db, signup.id), {
    unsure: V.unsure(signup).filter((key) => !question.jobs.includes(key)),
    revision: signup.revision + 1,
    updatedAt: iso()
  });
  S.audit(db, tx, null, 'volunteers.confirmed', signup.callId, { jobs: question.jobs.length });
}
async function confirm(db, signupId, input) {
  const ref = S.signupRef(db, signupId);
  await db.runTransaction(async (tx) => {
    const signup = data(await tx.get(ref));
    if (!signup) throw V.fault(404, 'You are not on this list now.');
    await answer(db, tx, signup, input.ask);
  });
  return mine(db, data(await ref.get()));
}
async function linkConfirm(db, input) {
  const link = await linkFor(db, input.token);
  if (link.who === 'parent') throw V.fault(403, 'This link can only be used to drop out.');
  await S.limit(db, 'link:' + link.id, 60, 60);
  return confirm(db, link.signupId, input);
}
async function linkView(db, input) {
  const link = await linkFor(db, input.token),
    signup = data(await S.signupRef(db, link.signupId).get()),
    parent = link.who === 'parent';
  if (!signup || (parent && !signup.minor))
    throw V.fault(404, 'This link no longer works. Please contact the Volunteer Lead.');
  return mine(db, signup, parent);
}
async function linkChange(db, input) {
  const link = await linkFor(db, input.token);
  await S.limit(db, 'link:' + link.id, 60, 60);
  return change(db, link.signupId, input, { parent: link.who === 'parent' });
}

const PUBLIC = {
  '/lookup': lookup,
  '/submit': submit,
  '/me': async (db, input, account) => ({
    name: account.name,
    mobile: account.mobile,
    adult:
      !!account.mobile &&
      (await S.isAdult(db, account.mobile, await A.peopleWith(db, account.mobile)))
  }),
  '/mine': linkView,
  '/mine-change': linkChange,
  '/mine-confirm': linkConfirm
};
async function coordinator(req, db, getAuth) {
  const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!bearer) throw V.fault(401, 'Sign in with your MWA admin account.');
  let token;
  try {
    token = await getAuth().verifyIdToken(bearer[1], true);
  } catch {
    throw V.fault(401, 'Sign in again.');
  }
  if (!(await resolveAdmin(db, token.uid, token, S.MODULE)))
    throw V.fault(403, 'Volunteer Administration access is not assigned.');
  return { uid: token.uid, email: Identity.email(token.email), all: true };
}
async function handle(req, res, { db, getAuth, origins, appCheck }) {
  res.set('Cache-Control', 'no-store');
  try {
    const path = req.path.replace(/^\/api\/volunteers/, '').replace(/\/$/, '') || '/',
      input = req.body || {},
      get = req.method === 'GET';
    if (
      !get &&
      (req.method !== 'POST' || !origins.has(req.get('Origin')) || !req.is('application/json'))
    )
      throw V.fault(403, 'Use the MWA website and JSON requests.');
    if (path.startsWith('/admin/')) {
      const viewer = await coordinator(req, db, getAuth),
        Run = require('./volunteers-run'),
        action = Run.route(path.slice(6), get, viewer);
      return res.json(await action(db, get ? req.query : input, viewer));
    }
    if (get) {
      if (path !== '/call') throw V.fault(404, 'Not found.');
      return res.json(await view(db, req.query.id));
    }
    const open = Object.hasOwn(PUBLIC, path) ? PUBLIC[path] : null;
    if (!open) throw V.fault(404, 'Not found.');
    await requireAppCheck(
      req,
      'VOLUNTEERS',
      'volunteers' + path.replace('/', '.'),
      V.fault,
      appCheck
    );
    const lookups = path === '/lookup';
    await S.limit(
      db,
      (lookups ? 'lookup:' : 'public:') + extractClientIp(req),
      lookups ? 30 : 60,
      15
    );
    // Only these two use a My MWA sign-in. Without one the form asks for a mobile number.
    const signed = path === '/me' || (path === '/submit' && !!req.get('Authorization')),
      account = signed ? await require('./reciters-own').signedIn(req, db, getAuth) : null;
    if (path === '/submit' && account && !account.mobile)
      throw V.fault(409, 'Your My MWA record has no mobile number. Enter one on the form.');
    return res.json(await open(db, input, account));
  } catch (error) {
    if (!error.status) console.error('Volunteers request failed.', error);
    return res
      .status(error.status || 503)
      .json({ error: error.status ? error.message : 'Volunteers is temporarily unavailable.' });
  }
}
module.exports = {
  ADULT_NUMBER,
  handle,
  lookup,
  view,
  submit,
  mine,
  change,
  confirm,
  linkView,
  linkChange,
  linkConfirm,
  blank
};
