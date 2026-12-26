// Reciters (#453): emails. Runs every few minutes; nothing is ever sent for a rejection.
'use strict';
const { randomBytes } = require('node:crypto');
const R = require('./reciters-model'),
  A = require('./reciters-api'),
  C = require('./enquiries-core'),
  { accessActive } = require('./moduleAccess'),
  { OWNER_EMAIL } = require('./adminAccess');
const SITE = 'https://refreshed.muhammadiwelfare.org.au';
// Decisions made close together go out as one email.
const COMBINE_MS = 15 * 60000;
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
function compose(kind, name, rows, link) {
  const list = rows
    .map(({ eoi, event }) =>
      line(event, R.label(kind === 'approved' ? eoi.approved : eoi.offered, eoi.other))
    )
    .join('\n');
  if (kind === 'approved')
    return {
      subject: 'MWA - You are approved to recite',
      body:
        `Salaam ${name},\n\nThank you. You are approved to recite at:\n\n${list}\n\n` +
        `Please tell us if you are going or not going:\n${link}\n\n` +
        'You can change your answer until the event starts. Please keep this link to yourself.\n\n' +
        'Muhammadi Welfare Association'
    };
  return {
    subject: 'MWA - We received your offer to recite',
    body:
      `Salaam ${name},\n\nThank you for offering to recite at:\n\n${list}\n\n` +
      "We'll contact you if you're selected. If you don't hear from us before the event, " +
      "you haven't been selected this time.\n\n" +
      "If this wasn't you, please tell the MWA reciter coordinator.\n\n" +
      'Muhammadi Welfare Association'
  };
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
async function deliver(db, group, { send, now }) {
  const kind = group[0].mail,
    events = await A.readAll(
      db,
      db,
      group.map((eoi) => 'events/' + eoi.eventId)
    ),
    rows = [];
  for (const eoi of group) {
    const event = events.get('events/' + eoi.eventId),
      valid = kind === 'received' || eoi.status === 'approved';
    if (valid && event && R.open(event, event.id, now)) rows.push({ eoi, event });
    else await settle(db, eoi, { mail: '' });
  }
  if (!rows.length) return 0;
  rows.sort((a, b) => a.event.startAt.localeCompare(b.event.startAt));
  const to = await contactFor(db, rows[0].eoi),
    done = (mailState) =>
      Promise.all(
        rows.map(({ eoi }) =>
          settle(db, eoi, { mail: '', ...(kind === 'approved' ? { mailState } : {}) })
        )
      );
  if (!to) {
    await done('no-email');
    return 0;
  }
  let link = '';
  if (kind === 'approved') {
    const token = randomBytes(32).toString('base64url');
    await db.doc('_reciterLinks/' + R.hash(token)).create({
      eoiIds: rows.map(({ eoi }) => eoi.id),
      createdAt: new Date(now).toISOString()
    });
    link = `${SITE}/reciters/#reply=${token}`;
  }
  try {
    await send(db, {
      to,
      ...compose(kind, rows[0].eoi.name, rows, link),
      key:
        `reciters:${kind}:` +
        rows
          .map(({ eoi }) => eoi.id + '@' + eoi.mailSince)
          .sort()
          .join(','),
      service: 'reciters'
    });
  } catch (error) {
    // It may have gone out, so it is never repeated: the coordinator is asked to call.
    if (!error.deliveryUncertain) throw error;
    await done('check');
    return 0;
  }
  await done('sent');
  return 1;
}
/** Coordinators given this module by name; the Super Admin if there are none. */
async function coordinators(db, now) {
  const found = await db
      .collection('adminAllowlist')
      .where('modules', 'array-contains', A.MODULE)
      .get(),
    emails = found.docs.filter((doc) => accessActive(doc.data(), now)).map((doc) => doc.id);
  return emails.length ? emails : [OWNER_EMAIL];
}
async function dropouts(db, { send, now }) {
  const found = await db.collection('reciterEOIs').where('dropout', '==', true).limit(50).get();
  let sent = 0;
  for (const doc of found.docs) {
    const eoi = { id: doc.id, ...doc.data() },
      event = (await db.doc('events/' + eoi.eventId).get()).data();
    if (eoi.status === 'not_going' && event && R.open(event, eoi.eventId, now))
      for (const to of await coordinators(db, now))
        try {
          await send(db, {
            to,
            subject: 'MWA Reciters - A reciter is not going',
            body:
              `${eoi.name} is not going to:\n\n${line(event, R.label(eoi.approved, eoi.other))}\n\n` +
              `Arrange a replacement and update the final list:\n${SITE}/admin-login?module=${A.MODULE}`,
            key: `reciters:dropout:${eoi.id}:${eoi.answeredAt}:${C.email(to)}`,
            service: 'reciters'
          });
          sent++;
        } catch (error) {
          if (!error.deliveryUncertain) throw error;
        }
    await settle(db, eoi, { dropout: false }, 'dropout');
  }
  return sent;
}
async function run(
  db,
  { send = require('./enquiries-gmail').sendServiceNotice, now = Date.now() } = {}
) {
  const found = await db
      .collection('reciterEOIs')
      .where('mail', 'in', ['received', 'approved'])
      .limit(500)
      .get(),
    groups = new Map();
  for (const doc of found.docs) {
    const eoi = { id: doc.id, ...doc.data() },
      key = eoi.mail + ':' + eoi.key;
    groups.set(key, [...(groups.get(key) || []), eoi]);
  }
  let sent = 0,
    failure = null;
  for (const group of groups.values()) {
    if (
      group[0].mail === 'approved' &&
      Math.min(...group.map((eoi) => eoi.mailSince)) > now - COMBINE_MS
    )
      continue;
    try {
      sent += await deliver(db, group, { send, now });
    } catch (error) {
      failure = failure || error; // Tried again on the next run.
    }
  }
  try {
    sent += await dropouts(db, { send, now });
  } catch (error) {
    failure = failure || error;
  }
  if (failure) throw failure;
  return { sent };
}
module.exports = { COMBINE_MS, compose, coordinators, run };
