// Volunteers (#473): emails about sign-ups, and the worker that finishes event lists. Runs every few
// minutes. Mobile numbers are never put in an email: Leads and Coordinators see them on the screen.
'use strict';
const { randomBytes } = require('node:crypto');
const V = require('./volunteers-model'),
  S = require('./volunteers-store'),
  A = require('./reciters-api'),
  { coordinators } = require('./reciters-notifications');
const SITE = 'https://refreshed.muhammadiwelfare.org.au';
const SIGN = 'Muhammadi Welfare Association';
const when = (value, options) =>
  new Date(value).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', ...options });
const day = (value) =>
    when(value, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }),
  clock = (value) => when(value, { hour: 'numeric', minute: '2-digit' });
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
function compose(kind, { name, young, list, bring, link }) {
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
/** Sends one message to a volunteer (`mail`) or to a young volunteer's parent (`parentMail`). */
async function deliver(db, signup, field, { send, now }) {
  const parent = field === 'parentMail',
    kind = parent ? 'parent' : signup.mail,
    state = parent ? 'parentState' : 'mailState',
    chosen = kind === 'removed' ? signup.lastJobs || [] : signup.jobs,
    found = await S.loadCall(db, signup.callId, { now }),
    last = Math.max(
      0,
      ...(found?.places || []).map((p) => Date.parse(p.endAt) || Date.parse(p.startAt) || 0)
    ),
    current =
      found &&
      found.call.status !== 'cancelled' &&
      last > now &&
      signup.status === (kind === 'removed' ? 'removed' : 'in') &&
      (!parent || signup.minor);
  if (!current) {
    await settle(db, signup, field, { [field]: '' });
    return 0;
  }
  const to = parent ? await parentAddress(db, signup.guardian) : await addressFor(db, signup);
  if (!to) {
    await settle(db, signup, field, { [field]: '', [state]: 'no-email' });
    return 0;
  }
  const young = signup.name.split(' ')[0],
    link = kind === 'removed' ? '' : await newLink(db, signup.id, parent ? 'parent' : 'self', now);
  try {
    await send(db, {
      to,
      ...compose(kind, {
        name: parent ? signup.guardian.name : young,
        young,
        list: schedule(found.call, found.places, found.jobs, chosen),
        bring: found.call.activity?.bring,
        link
      }),
      key: `volunteers:${kind}:${signup.id}@${signup.mailSince}`,
      service: 'volunteers'
    });
  } catch (error) {
    // It may have gone out, so it is never repeated: the Lead is asked to call.
    if (!error.deliveryUncertain) throw error;
    await settle(db, signup, field, { [field]: '', [state]: 'check' });
    return 0;
  }
  await settle(db, signup, field, { [field]: '', [state]: 'sent' });
  return 1;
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
    leads = (await Promise.all(call.leads.map((id) => S.personFor(db, id))))
      .map((person) => V.email(person?.profile?.email))
      .filter(Boolean),
    emails = leads.length ? leads : await coordinators(db, now, S.MODULE),
    first = places.find((place) => place.startAt);
  let sent = 0;
  for (const to of new Set(emails))
    try {
      await send(db, {
        to,
        subject: alert.out
          ? 'MWA Volunteers - Someone can’t make it'
          : 'MWA Volunteers - Someone gave up a job',
        body:
          `${signup.name} ${alert.out ? 'can’t make it' : 'is no longer doing one or more jobs'}` +
          `${alert.parent ? ' (their parent or guardian told us)' : ''}: ${alert.jobs.join(', ')}.\n\n` +
          `${V.GROUPS[call.group]}’ call: ${call.title}` +
          `${first ? ', ' + day(first.startAt) : ''}\n\n` +
          `See who is still needed:\n${SITE}${leads.length ? '/my-mwa/' : '/admin-login?module=volunteers'}`,
        key: `volunteers:dropout:${signup.id}@${alert.at}:${to}`,
        service: 'volunteers'
      });
      sent++;
    } catch (error) {
      if (!error.deliveryUncertain) throw error;
    }
  await done();
  return sent;
}
async function run(
  db,
  { send = require('./enquiries-gmail').sendServiceNotice, now = Date.now() } = {}
) {
  let sent = 0,
    failure = null;
  const attempt = async (work) => {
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
  for (const signup of await rows(signups.where('mail', 'in', ['signed', 'changed', 'removed'])))
    await attempt(() => deliver(db, signup, 'mail', { send, now }));
  for (const signup of await rows(signups.where('parentMail', '==', 'signed')))
    await attempt(() => deliver(db, signup, 'parentMail', { send, now }));
  for (const signup of await rows(signups.where('alerting', '==', true)))
    await attempt(() => tellLeads(db, signup, { send, now }));
  if (failure) throw failure;
  return { sent };
}
module.exports = { compose, run };
