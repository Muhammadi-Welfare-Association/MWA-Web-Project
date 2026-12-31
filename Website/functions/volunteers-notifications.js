// Volunteers (#473, #482): emails about sign-ups, changes and reminders, and the worker that finishes event lists. Runs every few
// minutes. Mobile numbers are never put in an email: Leads and Coordinators see them on the screen.
'use strict';
const { randomBytes } = require('node:crypto');
const V = require('./volunteers-model'),
  S = require('./volunteers-store'),
  A = require('./reciters-api'),
  T = require('./volunteers-timeline'),
  { coordinators } = require('./reciters-notifications');
const { dateKey } = require('./donation-records'),
  { iso } = S;
const SITE = 'https://refreshed.muhammadiwelfare.org.au';
const SIGN = 'Muhammadi Welfare Association';
const { day, clock } = V;
/** The chosen jobs, listed under the event or activity they belong to. */
function schedule(call, places, jobs, chosen) {
  return places
    .map((place) => {
      const own = jobs.filter((job) => job.at === place.id && chosen.includes(job.id));
      if (!own.length) return '';
      const rows = own.map(
        (job) =>
          `  - ${job.name}` +
          (job.startAt
            ? `, ${job.endAt ? `${clock(job.startAt)} to ${clock(job.endAt)}` : `from ${clock(job.startAt)}`}`
            : '') +
          (job.note ? ` (${job.note})` : '')
      );
      return [
        [place.title, place.startAt && day(place.startAt), place.venueName]
          .filter(Boolean)
          .join(', '),
        ...rows
      ].join('\n');
    })
    .filter(Boolean)
    .join('\n\n');
}
/** Jobs as someone was last told about them, for things that have been cancelled or moved. */
function earlier(jobs, news, ids) {
  const groups = new Map();
  for (const id of ids) {
    const was = news[id].was,
      head = [was.title, was.at && day(was.at), was.venue].filter(Boolean).join(', ');
    groups.set(head, [...(groups.get(head) || []), jobs.find((job) => job.id === id)?.name]);
  }
  return [...groups]
    .map(([head, names]) =>
      [head, ...names.filter(Boolean).map((name) => '  - ' + name)].join('\n')
    )
    .join('\n\n');
}
const NEWS = {
  cancelled: 'MWA - Volunteering cancelled',
  moved: 'MWA - New date or time: can you still come?',
  back: 'MWA - Going ahead after all: can you still come?',
  details: 'MWA - Volunteering details have changed'
};
/** One email with everything that has changed for this person. */
function composeNews(signup, { call, places, jobs }, name, link) {
  const { news } = signup,
    ids = signup.jobs.filter((id) => news[id]),
    of = (kind) => ids.filter((id) => news[id].kind === kind),
    list = (chosen) => schedule(call, places, jobs, chosen),
    kinds = Object.keys(NEWS).filter((kind) => of(kind).length),
    ask = of('moved').length + of('back').length > 0,
    // Jobs told as cancelled earlier are not mentioned again.
    rest = signup.jobs.filter((id) => !news[id] && !signup.seen?.[id]?.off),
    part = (title, text) => (text ? `${title}\n\n${text}` : '');
  return {
    subject:
      kinds.length === 1
        ? NEWS[kinds[0]]
        : ask
          ? 'MWA - Volunteering changes: can you still come?'
          : NEWS.details,
    body: [
      `Salaam ${name},`,
      part(
        'This is not going ahead, so you do not need to come:',
        earlier(jobs, news, of('cancelled'))
      ),
      part('The date or time has changed. It is now:', list(of('moved'))),
      part('Before, it was:', earlier(jobs, news, of('moved'))),
      part('This was cancelled, but it is going ahead after all:', list(of('back'))),
      part('The place or finish time has changed. It is now:', list(of('details'))),
      part('Your other jobs have not changed:', list(rest)),
      ask
        ? `Please tell us if you can still come:\n${link}\n\n` +
          'We are keeping your place, marked as not confirmed, until you answer.'
        : of('details').length || rest.length
          ? `To change your jobs or tell us you can’t make it:\n${link}`
          : 'Thank you for offering to help.',
      SIGN
    ]
      .filter(Boolean)
      .join('\n\n')
  };
}
function compose(kind, { name, young, list, bring, link, ask }) {
  const hello = `Salaam ${name},\n\n`,
    pack = bring ? `Please bring: ${bring}\n\n` : '',
    manage =
      `To change your jobs or tell us you can’t make it:\n${link}\n\n` +
      'You can do this until the job starts. Please keep this link to yourself.\n\n';
  switch (kind) {
    case 'parent':
      return {
        subject: 'MWA - A young person has signed up to volunteer',
        body:
          `${hello}${young} has signed up to volunteer with MWA and gave you as their parent or ` +
          `guardian:\n\n${list}\n\n${pack}` +
          `If they can’t take part, or you do not agree, use this link to take them off the list:\n${link}\n\n` +
          `You can do this until the job starts. Later messages go to ${young}.\n\n${SIGN}`
      };
    case 'changed':
      return {
        subject: 'MWA - Your volunteer jobs have changed',
        body: `${hello}The Volunteer Lead has changed your jobs. You are now helping with:\n\n${list}\n\n${pack}${manage}${SIGN}`
      };
    case 'removed':
      return {
        subject: 'MWA - You have been taken off a volunteer list',
        body:
          `${hello}The Volunteer Lead has taken you off the list for:\n\n${list}\n\n` +
          `You do not need to come for this. If you think this is a mistake, please contact the Volunteer Lead.\n\n${SIGN}`
      };
    case 'reminder':
      return {
        subject: ask
          ? 'MWA - Tomorrow: can you still come?'
          : 'MWA - Reminder: you are volunteering tomorrow',
        body:
          `${hello}Tomorrow you are helping with:\n\n${list}\n\n${pack}` +
          (ask
            ? 'The details changed after you signed up and you have not told us if you can still come. ' +
              `Please answer here:\n${link}\n\n`
            : `If you can’t make it, please tell us now:\n${link}\n\nThank you for your help.\n\n`) +
          SIGN
      };
    default:
      return {
        subject: 'MWA - You are signed up to volunteer',
        body:
          `${hello}Thank you for volunteering. You are signed up for:\n\n${list}\n\n${pack}${manage}` +
          `If this wasn’t you, use the link to come off the list.\n\n${SIGN}`
      };
  }
}
/** Saves the outcome only if nothing about this message has changed since it was read. */
async function settle(db, signup, field, change) {
  const ref = S.signupRef(db, signup.id);
  await db.runTransaction(async (tx) => {
    const now = (await tx.get(ref)).data();
    if (now?.[field] === signup[field] && now.mailSince === signup.mailSince)
      tx.update(ref, change);
  });
}
async function addressFor(db, signup) {
  if (signup.email) return signup.email;
  const person = await S.personFor(db, signup.personId);
  if (person?.profile?.email) return V.email(person.profile.email);
  const profile = await db.doc('volunteerProfiles/' + V.hash('mobile:' + signup.mobile)).get();
  // A family can share a mobile, so a remembered email is used only for the same name.
  return profile.data()?.name === signup.name ? profile.data().email || '' : '';
}
/** The parent's own email, or the one on record when their mobile belongs to one person. */
async function parentAddress(db, guardian) {
  if (guardian.email) return guardian.email;
  const people = await A.peopleWith(db, guardian.mobile);
  return people.length === 1 ? V.email(people[0].profile.email) : '';
}
async function newLink(db, signupId, who, now) {
  // 128 random bits. Only a hash is stored, so the link cannot be read back from the database.
  const token = randomBytes(16).toString('base64url');
  await db
    .doc('_volunteerLinks/' + V.hash(token))
    .create({ signupId, who, createdAt: new Date(now).toISOString() });
  return `${SITE}/volunteers/#v=${token}`;
}
/** What one waiting message is about now, or null when it is no longer true. */
function relevant(signup, kind, found, now) {
  if (!found) return null;
  const { call, places, jobs } = found,
    on = (job) => places.find((place) => place.id === job.at),
    ahead = (ids) =>
      jobs.filter((job) => {
        const place = on(job);
        return ids.includes(job.id) && Math.max(Date.parse(place.startAt), 0) > now;
      });
  if (kind === 'news') {
    const ids = signup.jobs.filter((id) => signup.news?.[id]);
    if (signup.status !== 'in' || !ids.some((id) => Date.parse(signup.news[id].was.at) > now))
      return null;
    // A cancelled call has no other news. A place that has just gone waits for its own message.
    return { chosen: ids };
  }
  if (call.status === 'cancelled') return null;
  if (kind === 'reminder') {
    if (signup.status !== 'in' || dateKey(iso(now)) >= signup.remindDay) return null;
    const chosen = ahead(signup.jobs).filter(
      (job) => on(job).live && dateKey(on(job).startAt) === signup.remindDay
    );
    return chosen.length ? { chosen: chosen.map((job) => job.id) } : null;
  }
  const last = Math.max(0, ...places.map((p) => Date.parse(p.endAt) || Date.parse(p.startAt) || 0)),
    removed = kind === 'removed';
  if (last <= now || signup.status !== (removed ? 'removed' : 'in')) return null;
  if (kind === 'parent' && !signup.minor) return null;
  return { chosen: removed ? signup.lastJobs || [] : signup.jobs };
}
/** Sends one message to a volunteer (`mail`) or to a young volunteer's parent (`parentMail`). */
async function deliver(db, signup, field, { send, now }) {
  const parent = field === 'parentMail',
    kind = parent ? 'parent' : signup.mail,
    state = parent ? 'parentState' : 'mailState',
    found = await S.loadCall(db, signup.callId, { now }),
    current = relevant(signup, kind, found, now),
    news = kind === 'news' ? { news: {} } : {},
    // What the Lead should call about when no email could be sent.
    about = parent
      ? {}
      : {
          about:
            kind === 'news'
              ? ['moved', 'back', 'cancelled', 'details'].find((name) =>
                  Object.values(signup.news || {}).some((item) => item.kind === name)
                ) || ''
              : kind
        };
  if (!current) {
    await settle(db, signup, field, { [field]: '', ...news });
    return 0;
  }
  const to = parent ? await parentAddress(db, signup.guardian) : await addressFor(db, signup);
  if (!to) {
    await settle(db, signup, field, { [field]: '', [state]: 'no-email', ...news, ...about });
    return 0;
  }
  const young = signup.name.split(' ')[0],
    link = kind === 'removed' ? '' : await newLink(db, signup.id, parent ? 'parent' : 'self', now),
    { call, places, jobs } = found;
  try {
    await send(db, {
      to,
      ...(kind === 'news'
        ? composeNews(signup, found, young, link)
        : compose(kind, {
            name: parent ? signup.guardian.name : young,
            young,
            list: schedule(call, places, jobs, current.chosen),
            bring: call.activity?.bring,
            link,
            ask: V.unsure(signup).some((id) => current.chosen.includes(id))
          })),
      key: `volunteers:${kind}:${signup.id}@${signup.mailSince}`,
      service: 'volunteers'
    });
  } catch (error) {
    // It may have gone out, so it is never repeated: the Lead is asked to call.
    if (!error.deliveryUncertain) throw error;
    await settle(db, signup, field, { [field]: '', [state]: 'check', ...news, ...about });
    return 0;
  }
  await settle(db, signup, field, { [field]: '', [state]: 'sent', ...news, about: '' });
  return 1;
}
/** Emails a call's Leads, or the Coordinators when no Lead has an email. */
async function tellCall(db, call, { send, now, subject, body, key }) {
  const leads = (await Promise.all(call.leads.map((id) => S.personFor(db, id))))
      .map((person) => V.email(person?.profile?.email))
      .filter(Boolean),
    emails = leads.length ? leads : await coordinators(db, now, S.MODULE);
  let sent = 0;
  for (const to of new Set(emails))
    try {
      await send(db, {
        to,
        subject,
        body:
          `${V.GROUPS[call.group]}’ call: ${call.title}\n\n${body}\n\n` +
          `Open the call:\n${SITE}${leads.length ? '/my-mwa/' : '/admin-login?module=volunteers'}`,
        key: `volunteers:${key}:${to}`,
        service: 'volunteers'
      });
      sent++;
    } catch (error) {
      if (!error.deliveryUncertain) throw error;
    }
  return sent;
}
/** Tells a call's Leads that someone dropped out; Coordinators when no Lead has an email. */
async function tellLeads(db, signup, { send, now }) {
  const { alert } = signup,
    ref = S.signupRef(db, signup.id),
    done = () =>
      db.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data();
        if (current?.alert?.at === alert.at) tx.update(ref, { alerting: false, alert: null });
      }),
    found = await S.loadCall(db, signup.callId, { now });
  if (!found || found.call.status === 'cancelled') {
    await done();
    return 0;
  }
  const { call, places } = found,
    first = places.find((place) => place.startAt),
    sent = await tellCall(db, call, {
      send,
      now,
      subject: alert.out
        ? 'MWA Volunteers - Someone can’t make it'
        : 'MWA Volunteers - Someone gave up a job',
      body:
        `${signup.name} ${alert.out ? 'can’t make it' : 'is no longer doing one or more jobs'}` +
        `${alert.parent ? ' (their parent or guardian told us)' : ''}: ${alert.jobs.join(', ')}.` +
        (first ? `\n\nFirst date: ${day(first.startAt)}` : ''),
      key: `dropout:${signup.id}@${alert.at}`
    });
  await done();
  return sent;
}
async function run(
  db,
  {
    send = require('./enquiries-gmail').sendServiceNotice,
    now = Date.now(),
    // Stops starting new work well before the worker's own time limit. The next run carries on.
    limitMs = 180000
  } = {}
) {
  const started = Date.now();
  let sent = 0,
    failure = null;
  const attempt = async (work) => {
    if (Date.now() - started > limitMs) return;
    try {
      sent += (await work()) || 0;
    } catch (error) {
      failure = failure || error; // Tried again on the next run.
    }
  };
  const signups = db.collection('volunteerSignups'),
    rows = async (query) => (await query.limit(300).get()).docs.map(S.data);
  // Event lists that could not be refreshed when the change was saved, once for each call.
  const waiting = new Map();
  for (const collection of [signups, db.collection('volunteerCalls')])
    for (const row of await rows(collection.where('listed', '==', false))) {
      const callId = row.callId || row.id;
      waiting.set(callId, [...(waiting.get(callId) || []), collection.doc(row.id)]);
    }
  for (const [callId, refs] of waiting)
    await attempt(async () => {
      const call = S.data(await S.callRef(db, callId).get());
      await S.sync(db, refs, call?.eventIds || []);
    });
  // Changes and reminders are worked out first, so every email below has the latest details.
  const calls = await db.collection('volunteerCalls').where('watch', '==', true).get(),
    leads = async (_, call, note) => {
      sent += await tellCall(db, call, { ...note, send });
    };
  for (const doc of calls.docs)
    await attempt(async () => {
      const current = await T.follow(db, doc.id, { now, tellCall: leads });
      if (current) await T.remind(db, current, { now, tellCall: leads });
    });
  for (const kind of ['news', 'reminder', 'removed', 'changed', 'signed'])
    for (const signup of await rows(signups.where('mail', '==', kind)))
      await attempt(() => deliver(db, signup, 'mail', { send, now }));
  for (const signup of await rows(signups.where('parentMail', '==', 'signed')))
    await attempt(() => deliver(db, signup, 'parentMail', { send, now }));
  for (const signup of await rows(signups.where('alerting', '==', true)))
    await attempt(() => tellLeads(db, signup, { send, now }));
  if (failure) throw failure;
  return { sent };
}
module.exports = { compose, run };
