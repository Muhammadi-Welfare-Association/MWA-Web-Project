// Reciters (#453, #456, #454): emails, SMS, reminders and event changes. Runs every few minutes.
// Nothing is ever sent for a rejection, and no message says approved, selected or rejected: people are
// asked to confirm, or told their offer was submitted.
'use strict';
const { randomBytes } = require('node:crypto');
const R = require('./reciters-model'),
  A = require('./reciters-api'),
  T = require('./reciters-timeline'),
  C = require('./enquiries-core'),
  S = require('./sms-service'),
  { accessActive } = require('./moduleAccess'),
  { OWNER_EMAIL } = require('./adminAccess');
const SITE = 'https://refreshed.muhammadiwelfare.org.au';
// Decisions made close together go out as one email.
const COMBINE_MS = 15 * 60000,
  DAY = 86400000;
const when = (startAt) =>
  new Date(startAt).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
const line = (event, recited) =>
  `- ${event.title || 'MWA programme'}, ${when(event.startAt)}` +
  (event.venueName ? `, ${event.venueName}` : '') +
  (recited ? ` (${recited})` : '');
const SIGN = 'Muhammadi Welfare Association',
  ASK =
    'You can change your answer until the event starts. Please keep this link to yourself.\n\n' +
    SIGN;
/** Which EOIs each message is for, checked again just before sending. */
const KINDS = {
  received: T.WAITING,
  approved: ['approved'],
  moved: ['approved'],
  moved_pending: ['pending'],
  venue: T.WAITING,
  cancelled: ['cancelled'],
  reply: ['approved'],
  soon: ['going']
};
const LINKED = ['approved', 'moved', 'reply'];
// The coordinator is asked to call when one of these could not be emailed.
const FLAGGED = ['approved', 'moved', 'moved_pending', 'venue', 'cancelled', 'reply'];
// Sent by SMS as well once SMS is on. A receipt is only ever an email.
const TEXTED = [...FLAGGED, 'soon'];
// Reminders go by SMS alone, with an email only when the SMS could not be sent.
const REMINDERS = ['reply', 'soon'];
function compose(kind, name, rows, link) {
  const list = rows
      .map(({ eoi, event }) => {
        const recited = R.label(
            R.SELECTED.includes(eoi.status) ? eoi.approved : eoi.offered,
            eoi.other
          ),
          was =
            kind.startsWith('moved') && eoi.was
              ? `\n  It was ${when(eoi.was.startAt)}.`
              : kind === 'venue' && eoi.was?.venueName
                ? `\n  It was at ${eoi.was.venueName}.`
                : '';
        return line(event, recited) + was;
      })
      .join('\n'),
    many = rows.length > 1,
    hello = `Salaam ${name},\n\n`;
  switch (kind) {
    case 'approved':
      return {
        subject: 'MWA - Please confirm if you can recite',
        body:
          `${hello}Thank you for offering to recite. Please confirm if you can recite at:\n\n${list}\n\n` +
          `Tell us if you are going or not going:\n${link}\n\n${ASK}`
      };
    case 'moved':
      return {
        subject: 'MWA - New date or time: please confirm again',
        body:
          `${hello}The date or time has changed for:\n\n${list}\n\n` +
          `Please tell us again if you are going or not going:\n${link}\n\n${ASK}`
      };
    case 'reply':
      return {
        subject: 'MWA - Are you going tomorrow?',
        body:
          `${hello}Are you able to recite tomorrow at:\n\n${list}\n\n` +
          `We have not heard from you yet. Please choose going or not going:\n${link}\n\n${ASK}`
      };
    case 'soon':
      return {
        subject: 'MWA - Reminder: you are reciting tomorrow',
        body:
          `${hello}Thank you for confirming. You are reciting tomorrow at:\n\n${list}\n\n` +
          'If you can no longer come, please use the link in your earlier email or tell the MWA ' +
          `reciter coordinator.\n\n${SIGN}`
      };
    case 'moved_pending':
      return {
        subject: 'MWA - New date or time for a programme you offered to recite at',
        body:
          `${hello}The date or time has changed for:\n\n${list}\n\n` +
          "Your offer still stands, and we'll send you a message if a place is available. If the new " +
          `time does not suit you, please tell the MWA reciter coordinator.\n\n${SIGN}`
      };
    case 'venue':
      return {
        subject: 'MWA - New venue',
        body:
          `${hello}The venue has changed for:\n\n${list}\n\n` +
          `You do not need to do anything.\n\n${SIGN}`
      };
    case 'cancelled':
      return {
        subject: many ? 'MWA - Programmes cancelled' : 'MWA - Programme cancelled',
        body:
          `${hello}${many ? 'These programmes' : 'This programme'} will not go ahead:\n\n${list}\n\n` +
          `Thank you for offering to recite.\n\n${SIGN}`
      };
    default:
      return {
        subject: 'MWA - Your offer to recite was submitted',
        body:
          `${hello}Thank you. Your offer to recite has been submitted for:\n\n${list}\n\n` +
          "We'll send you a message if a place is available. If you don't hear from us before the " +
          'event, places were not available this time.\n\n' +
          `If this wasn't you, please tell the MWA reciter coordinator.\n\n${SIGN}`
      };
  }
}
const shortWhen = (startAt) =>
    new Date(startAt)
      .toLocaleString('en-AU', {
        timeZone: 'Australia/Sydney',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit'
      })
      .replace(/,/g, '')
      .replace(/:00/, '')
      .replace(/\s([ap]m)$/i, '$1'),
  clock = (startAt) => shortWhen(startAt).split(' ').pop();
/** Fits `title` into what is left of one SMS, but never shorter than is useful. */
function fit(title, build) {
  const name = S.plain(title) || 'MWA programme',
    room = Math.max(14, 160 - build('').length);
  return build(name.length <= room ? name : name.slice(0, room - 1).trim() + '.');
}
/** The SMS for one person. A first name helps when a family shares a mobile. */
function composeSms(kind, name, rows, link) {
  const first = S.plain(name).split(' ')[0].slice(0, 12),
    to = 'MWA: ' + (first ? first + ', ' : ''),
    [{ event }] = rows,
    many = rows.length > 1,
    at = shortWhen(event.startAt),
    venue = S.plain(event.venueName).slice(0, 40);
  // Several programmes: the link lists them all, or each is named when there is no link.
  const all = () =>
    rows
      .map(
        (row) =>
          (S.plain(row.event.title) || 'MWA programme').slice(0, 30) +
          ' ' +
          shortWhen(row.event.startAt)
      )
      .join('; ');
  switch (kind) {
    case 'approved':
      return many
        ? `${to}please confirm if you can recite at ${rows.length} programmes, from ${at}: ${link}`
        : fit(event.title, (title) => `${to}please confirm reciting at ${title}, ${at}: ${link}`);
    case 'moved':
      return many
        ? `${to}new times for ${rows.length} programmes. Please confirm again: ${link}`
        : fit(event.title, (title) => `${to}new time for ${title}: ${at}. Confirm again: ${link}`);
    case 'reply':
      return many
        ? `${to}are you going tomorrow? ${rows.length} programmes: ${link}`
        : fit(
            event.title,
            (title) => `${to}are you going tomorrow? ${title}, ${clock(event.startAt)}: ${link}`
          );
    case 'soon':
      return many
        ? `${to}reminder, you are reciting tomorrow: ${all()}`
        : fit(
            event.title,
            (title) =>
              `${to}reminder, you are reciting tomorrow at ${title}, ${clock(event.startAt)}` +
              (venue ? ', ' + venue : '')
          );
    case 'moved_pending':
      return many
        ? `${to}new times: ${all()}. Your offers still stand.`
        : fit(
            event.title,
            (title) => `${to}new time for ${title}: ${at}. Your offer still stands.`
          );
    case 'venue':
      return many
        ? `${to}new venues: ` +
            rows
              .map(
                (row) =>
                  shortWhen(row.event.startAt) + ', ' + S.plain(row.event.venueName).slice(0, 40)
              )
              .join('; ')
        : fit(
            event.title,
            (title) => `${to}new venue for ${title}, ${at}: ${venue || 'see the MWA calendar'}`
          );
    case 'cancelled':
      return many
        ? `${to}these programmes are cancelled: ${all()}`
        : fit(
            event.title,
            (title) => `${to}cancelled: ${title}, ${at}. Thank you for offering to recite.`
          );
    default:
      throw Error('No SMS for ' + kind);
  }
}
/** Nobody is texted between 9 pm and 8 am, unless the event is within a day. */
function resting(now, startAt) {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Australia/Sydney',
      hour: '2-digit',
      hourCycle: 'h23'
    }).format(new Date(now))
  );
  return (hour < 8 || hour >= 21) && Date.parse(startAt) - now > DAY;
}
async function contactFor(db, eoi) {
  if (eoi.email) return eoi.email;
  if (!eoi.personId) return '';
  const read = async (id) => (await db.doc('communityPeople/' + R.id(id)).get()).data();
  let person = await read(eoi.personId);
  if (person?.mergedInto) person = await read(person.mergedInto);
  return person && !person.mergedInto ? R.email(person.profile?.email) : '';
}
/** Saves the outcome only if the EOI is still the one that was emailed about. */
async function settle(db, eoi, change, field = 'mail') {
  const ref = db.doc('reciterEOIs/' + eoi.id);
  await db.runTransaction(async (tx) => {
    const now = (await tx.get(ref)).data();
    if (!now || now[field] !== eoi[field] || now.mailSince !== eoi.mailSince) return;
    tx.update(ref, change);
  });
}
async function deliver(db, group, { send, now, sms }) {
  const kind = group[0].mail,
    events = await A.readAll(
      db,
      db,
      group.map((eoi) => 'events/' + eoi.eventId)
    ),
    rows = [];
  for (const eoi of group) {
    // A cancelled event may be gone from the calendar, so its last known details are used.
    const event = kind === 'cancelled' ? eoi.was : events.get('events/' + eoi.eventId),
      current =
        event && (kind === 'cancelled' ? R.upcoming(event, now) : R.open(event, event.id, now));
    if (KINDS[kind].includes(eoi.status) && current) rows.push({ eoi, event });
    else await settle(db, eoi, { mail: '' });
  }
  if (!rows.length) return 0;
  rows.sort((a, b) => a.event.startAt.localeCompare(b.event.startAt));
  const texting = sms.on && TEXTED.includes(kind);
  // The email waits too, so both arrive together.
  if (texting && !REMINDERS.includes(kind) && resting(now, rows[0].event.startAt)) return 0;
  const to = await contactFor(db, rows[0].eoi),
    text = { id: '', state: '' },
    done = (mailState) =>
      Promise.all(
        rows.map(({ eoi }) =>
          settle(db, eoi, {
            mail: '',
            ...(FLAGGED.includes(kind)
              ? { mailState, mailAbout: kind, smsState: text.state, smsId: text.id }
              : {})
          })
        )
      );
  if (!to && !texting) {
    await done('no-email');
    return 0;
  }
  const key =
    `reciters:${kind}:` +
    rows
      .map(({ eoi }) => eoi.id + '@' + eoi.mailSince)
      .sort()
      .join(',');
  let token = '',
    count = 0;
  if (LINKED.includes(kind)) {
    // 128 random bits: safe to share by SMS, and short enough to fit in one.
    token = randomBytes(16).toString('base64url');
    await db.doc('_reciterLinks/' + R.hash(token)).create({
      eoiIds: rows.map(({ eoi }) => eoi.id),
      createdAt: new Date(now).toISOString()
    });
  }
  if (texting) {
    // Sent first: if the email then fails and is tried again, the same key stops a second SMS.
    const link = token && `${SITE}/reciters/#r=${token}`;
    Object.assign(
      text,
      await sms.send({
        to: rows[0].eoi.mobile,
        text: composeSms(kind, rows[0].eoi.name, rows, link),
        key
      })
    );
    if (text.state === 'sent') count = 1;
    if (REMINDERS.includes(kind) && count) {
      await done('');
      return count;
    }
  }
  if (!to) {
    await done('no-email');
    return count;
  }
  try {
    await send(db, {
      to,
      ...compose(kind, rows[0].eoi.name, rows, token && `${SITE}/reciters/#r=${token}`),
      key,
      service: 'reciters'
    });
  } catch (error) {
    // It may have gone out, so it is never repeated: the coordinator is asked to call.
    if (!error.deliveryUncertain) throw error;
    await done('check');
    return count;
  }
  await done('sent');
  return count + 1;
}
/** Coordinators given this module by name; the Super Admin if there are none. */
async function coordinators(db, now, module = A.MODULE) {
  const found = await db
      .collection('adminAllowlist')
      .where('modules', 'array-contains', module)
      .get(),
    emails = found.docs.filter((doc) => accessActive(doc.data(), now)).map((doc) => doc.id);
  return emails.length ? emails : [OWNER_EMAIL];
}
async function tellCoordinators(db, { send, now, subject, body, key }) {
  let sent = 0;
  for (const to of await coordinators(db, now))
    try {
      await send(db, {
        to,
        subject,
        body: `${body}\n${SITE}/admin-login?module=${A.MODULE}`,
        key: `reciters:${key}:${C.email(to)}`,
        service: 'reciters'
      });
      sent++;
    } catch (error) {
      if (!error.deliveryUncertain) throw error;
    }
  return sent;
}
/** A short SMS to the coordinators' mobiles saved in the SMS settings, for urgent matters only. */
async function textCoordinators(sms, text, key) {
  if (!sms.on) return;
  for (const to of sms.coordinators) await sms.send({ to, text, key: `${key}:${to}` });
}
async function dropouts(db, { send, now, sms }) {
  const found = await db.collection('reciterEOIs').where('dropout', '==', true).limit(50).get();
  let sent = 0;
  for (const doc of found.docs) {
    const eoi = { id: doc.id, ...doc.data() },
      event = (await db.doc('events/' + eoi.eventId).get()).data();
    if (eoi.status === 'not_going' && event && R.open(event, eoi.eventId, now)) {
      const key = `dropout:${eoi.id}:${eoi.answeredAt}`;
      if (Date.parse(event.startAt) - now < 2 * DAY)
        await textCoordinators(
          sms,
          fit(
            event.title,
            (title) =>
              `MWA Reciters: ${S.plain(eoi.name).slice(0, 30)} is not going: ${title}, ${shortWhen(event.startAt)}. Please find someone else.`
          ),
          key
        );
      sent += await tellCoordinators(db, {
        send,
        now,
        subject: 'MWA Reciters - A reciter is not going',
        body:
          `${eoi.name} is not going to:\n\n${line(event, R.label(eoi.approved, eoi.other))}\n\n` +
          'Arrange a replacement and update the final list:',
        key
      });
    }
    await settle(db, eoi, { dropout: false }, 'dropout');
  }
  return sent;
}
/** Numbers and names for the coordinator. Mobile numbers stay on the screen, not in email. */
function coordinatorNote(kind, event, state, eois) {
  const named = (status) => eois.filter((eoi) => eoi.status === status),
    names = (list) => list.map((eoi) => eoi.name).join(', ') || 'nobody',
    short = T.shortage(state.needed, eois),
    going = named('going'),
    waiting = named('approved'),
    pending = named('pending');
  return {
    subject:
      kind === 'finalise'
        ? 'MWA Reciters - Finalise the reciters'
        : 'MWA Reciters - Check the final list for tomorrow',
    body: [
      kind === 'finalise'
        ? 'EOIs have closed. Please decide the pending ones and finalise the reciters for:'
        : 'Please check the final list for tomorrow. Anyone missing can be added by hand:',
      '',
      line(event, ''),
      '',
      `Going (${going.length}): ${names(going)}`,
      `Approved, no reply yet (${waiting.length}): ${names(waiting)}`,
      `EOIs still to decide (${pending.length}): ${names(pending)}`,
      `Still needed: ${short.join(', ') || (state.needed?.total || Object.keys(state.needed?.byType || {}).length ? 'nothing, you have enough' : 'no numbers were set')}`,
      `Final list: ${!state.finalisedAt ? 'not finalised yet' : state.stale ? 'finalised, but something has changed since' : 'finalised'}`,
      '',
      'Open Reciters:'
    ].join('\n')
  };
}
/** Applies calendar changes for one event, then sends or queues any reminder that is due. */
async function timeline(db, eventId, { send, now, sms }) {
  if (!(await T.reconcile(db, eventId, now))) return 0;
  const ref = db.doc('reciterEvents/' + eventId),
    state = (await ref.get()).data(),
    event = (await db.doc('events/' + eventId).get()).data();
  if (!state?.active || !event) return 0;
  let sent = 0;
  for (const item of T.due(event.startAt, state, now)) {
    if (['reply', 'soon'].includes(item.kind)) {
      await T.queueReminder(db, eventId, item, now);
      continue;
    }
    const eois = (
        await db.collection('reciterEOIs').where('eventId', '==', eventId).get()
      ).docs.map((doc) => doc.data()),
      at = new Date(item.at).toISOString(),
      short = T.shortage(state.needed, eois);
    if (short.length)
      await textCoordinators(
        sms,
        fit(
          event.title,
          (title) =>
            `MWA Reciters: ${title}, ${shortWhen(event.startAt)} still needs ${S.plain(short.join(', '))}.`
        ),
        `${item.kind}:${eventId}:${at}`
      );
    sent += await tellCoordinators(db, {
      send,
      now,
      ...coordinatorNote(item.kind, event, state, eois),
      key: `${item.kind}:${eventId}:${at}`
    });
    await ref.update({ ['sent.' + item.kind]: at });
  }
  return sent;
}
/** Shows the latest delivery result beside each reciter. */
async function delivery(db, options) {
  for (const { id, state } of await S.refresh(db, 'reciters', options)) {
    const found = await db.collection('reciterEOIs').where('smsId', '==', id).get();
    for (const doc of found.docs)
      await db.runTransaction(async (tx) => {
        if ((await tx.get(doc.ref)).data()?.smsId === id) tx.update(doc.ref, { smsState: state });
      });
  }
}
async function run(
  db,
  {
    send = require('./enquiries-gmail').sendServiceNotice,
    now = Date.now(),
    // Tests replace these; normally the key comes from the worker's own secret.
    smsOptions = {}
  } = {}
) {
  let sent = 0,
    failure = null;
  const saved = await S.settings(db),
    options = { ...smsOptions, now },
    sms = {
      on: S.isOn(saved, 'reciters'),
      coordinators: saved.coordinatorMobiles,
      send: (message) => S.send(db, { ...message, service: 'reciters' }, options)
    };
  const active = await db.collection('reciterEvents').where('active', '==', true).get();
  for (const doc of active.docs)
    try {
      sent += await timeline(db, doc.id, { send, now, sms });
    } catch (error) {
      failure = failure || error; // Tried again on the next run.
    }
  const found = await db
      .collection('reciterEOIs')
      .where('mail', 'in', Object.keys(KINDS))
      .limit(500)
      .get(),
    groups = new Map();
  for (const doc of found.docs) {
    const eoi = { id: doc.id, ...doc.data() },
      key = eoi.mail + ':' + eoi.key;
    groups.set(key, [...(groups.get(key) || []), eoi]);
  }
  for (const group of groups.values()) {
    if (
      group[0].mail === 'approved' &&
      Math.min(...group.map((eoi) => eoi.mailSince)) > now - COMBINE_MS
    )
      continue;
    try {
      sent += await deliver(db, group, { send, now, sms });
    } catch (error) {
      failure = failure || error;
    }
  }
  for (const step of [
    async () => (sent += await dropouts(db, { send, now, sms })),
    () => S.runTest(db, options),
    () => delivery(db, options),
    () => S.alertOwner(db, { send, now })
  ])
    try {
      await step();
    } catch (error) {
      failure = failure || error;
    }
  if (failure) throw failure;
  return { sent };
}
module.exports = { COMBINE_MS, compose, composeSms, resting, coordinators, run };
