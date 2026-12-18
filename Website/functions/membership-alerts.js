'use strict';
// One email a day to officers, only when something needs attention (#254, D31, D32).
// Counts and a link only: no names, amounts or contact details are read into an email.
const M = require('./community-identity'),
  { OWNER_EMAIL } = require('./adminAccess');
const COLLECTION = '_membershipAlerts',
  LINK = 'https://refreshed.muhammadiwelfare.org.au/admin-login?module=membership',
  HOUR = 3600000,
  SEND_HOUR = 7,
  // Every job runs at least twice an hour, also while its own switch is off.
  STOPPED_AFTER = 2 * HOUR,
  BACKUP_WITHIN = 36 * HOUR,
  EMAIL_DAYS = 7,
  LIMIT = 1000,
  // `payment` items also go to the Treasurer.
  JOBS = {
    'card-payments': { label: 'Card payment updates', payment: true },
    'renewal-bills': { label: 'Renewal bills', payment: true },
    'renewal-payments': { label: 'Renewal payments for the new year', payment: true },
    receipts: { label: 'Receipt emails', payment: true },
    'return-links': { label: 'Payment link emails', payment: true },
    standing: { label: 'Suspensions and endings' },
    'reminder-preparation': { label: 'Preparing fee reminders' },
    reminders: { label: 'Fee reminder emails' },
    invitations: { label: 'Invitation emails' },
    'drive-invitations': { label: 'Membership Drive invitation emails' },
    'applicant-emails': { label: 'Applicant emails' },
    'standing-emails': { label: 'Suspension and ending emails' },
    'import-cleanup': { label: 'Deleting old import files' },
    'application-cleanup': { label: 'Deleting old withdrawn applications' }
  },
  EMAILS = {
    _membershipReceipts: true,
    _membershipReturnLinks: true,
    _membershipNotificationOutbox: false,
    _membershipInvitationEmails: false,
    _membershipDriveSends: false,
    _membershipApplicantEmails: false,
    _membershipStandingEmails: false
  },
  enabled = () => process.env.MWA_MEMBERSHIP_ALERTS_ENABLED === 'true',
  iso = (now) => new Date(now).toISOString(),
  ref = (db, id) => db.doc(COLLECTION + '/' + id);
function sydney(now) {
  const part = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23'
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return { date: `${part.year}-${part.month}-${part.day}`, hour: Number(part.hour) };
}
const when = (value) =>
  new Intl.DateTimeFormat('en-AU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Australia/Sydney'
  }).format(new Date(value));
/** Runs a background job and records how it went. Recording never changes the job's own outcome. */
async function track(db, name, job, { now = Date.now() } = {}) {
  if (!enabled()) return job();
  const note = async (ok) => {
    try {
      const old = (await ref(db, 'job-' + name).get()).data();
      if (ok && old && !old.failing && now - old.lastOkAt < HOUR / 4) return;
      await ref(db, 'job-' + name).set(
        ok ? { failing: false, lastOkAt: now } : { failing: true, lastFailedAt: now },
        { merge: true }
      );
    } catch {
      console.error('Membership alerts: a job result could not be recorded', { name });
    }
  };
  let result;
  try {
    result = await job();
  } catch (error) {
    await note(false);
    throw error;
  }
  // A run that only found another one busy is not a success. A stuck job then shows as stopped.
  if (!result?.busy && !result?.leaseLost) await note(result?.failed !== true);
  return result;
}
/** Reads the list of managed Firestore backups with the function's own identity. */
async function listBackups({ fetch = global.fetch, token } = {}) {
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) throw Error('No project');
  const access =
      token ||
      (await require('firebase-admin/app').applicationDefault().getAccessToken()).access_token,
    response = await fetch(
      `https://firestore.googleapis.com/v1/projects/${project}/locations/australia-southeast1/backups`,
      { headers: { Authorization: 'Bearer ' + access }, signal: AbortSignal.timeout(20000) }
    );
  if (!response.ok) throw Error('Backups could not be read');
  const body = await response.json();
  if (body.unreachable?.length) throw Error('Backups could not be read');
  return (body.backups || []).filter((b) => b.database?.endsWith('/databases/(default)'));
}
async function some(query) {
  const rows = await query.limit(LIMIT + 1).get();
  if (rows.size > LIMIT) throw Error('Too many records to count');
  return rows.docs.map((d) => d.data());
}
const CHECKS = {
  holds: {
    label: 'payments on hold',
    payment: true,
    async run(db) {
      const rows = await some(
          db.collection('_membershipPaymentExceptions').where('status', '==', 'needs-review')
        ),
        // Two records about one payment are one payment on hold, as on the admin page.
        count = new Set(rows.map((r) => M.hash([r.applicationId, r.sessionId || null]))).size;
      return count ? ['Payments on hold: ' + count] : [];
    }
  },
  events: {
    label: 'card payment updates',
    payment: true,
    async run(db) {
      const count = (
        await some(db.collection('_membershipStripeEvents').where('status', '==', 'pending'))
      ).filter((e) => e.attempts >= 3).length;
      return count ? ['Card payment updates that keep failing: ' + count] : [];
    }
  },
  ...Object.fromEntries(
    [true, false].map((payment) => [
      payment ? 'paymentEmails' : 'emails',
      {
        label: payment ? 'receipt and payment link emails' : 'other membership emails',
        payment,
        async run(db, { now }) {
          let count = 0;
          for (const [name] of Object.entries(EMAILS).filter(([, p]) => p === payment))
            count += (await some(db.collection(name).where('state', '==', 'attention'))).filter(
              (e) => {
                const at = new Date(
                  e.completedAt || e.updatedAt || e.issuedAt || e.createdAt || e.nextAttempt || now
                ).getTime();
                return !(now - at > EMAIL_DAYS * 24 * HOUR);
              }
            ).length;
          return count
            ? [
                `${payment ? 'Receipt or payment link emails' : 'Other membership emails'} that may not have been sent (last ${EMAIL_DAYS} days): ${count}`
              ]
            : [];
        }
      }
    ])
  ),
  ...Object.fromEntries(
    Object.entries(JOBS).map(([name, { label, payment = false }]) => [
      'job-' + name,
      {
        label: 'the background job “' + label + '”',
        payment,
        async run(db, { now, since }) {
          const job = (await ref(db, 'job-' + name).get()).data(),
            last = job?.lastOkAt ? `last finished ${when(job.lastOkAt)}` : 'never finished';
          if (job?.failing) return [`Background job failed: ${label} (${last})`];
          // Nothing is expected yet just after alerts are first switched on.
          return now - (job?.lastOkAt || since) > STOPPED_AFTER
            ? [`Background job stopped: ${label} (${last})`]
            : [];
        }
      }
    ])
  ),
  backups: {
    label: 'the database backups',
    async run(_db, { now, backups }) {
      const times = (await backups())
          .filter((b) => b.state === 'READY')
          .map((b) => Date.parse(b.snapshotTime))
          .filter(Number.isFinite),
        last = times.length ? Math.max(...times) : null;
      return last !== null && now - last <= BACKUP_WITHIN
        ? []
        : [
            'Daily database backup missed: ' +
              (last === null ? 'no good backup was found' : `the last good one was ${when(last)}`)
          ];
    }
  }
};
async function inspect(db, options) {
  const items = [];
  for (const { label, payment = false, run: check } of Object.values(CHECKS)) {
    let lines;
    try {
      lines = await check(db, options);
    } catch {
      // Never treated as "all well".
      lines = ['Could not check ' + label];
    }
    items.push(...lines.map((text) => ({ text, payment })));
  }
  return items;
}
function compose(items, { treasurer = false, noTreasurer = false } = {}) {
  const what = treasurer ? 'MWA membership payments' : 'MWA membership';
  return {
    subject: `${what}: ${items.length} ${items.length === 1 ? 'thing needs' : 'things need'} attention`,
    body: [
      'Assalamu Alaikum,',
      'This morning’s check found:\n' + items.map((i) => '- ' + i.text).join('\n'),
      ...(noTreasurer
        ? [
            'No Treasurer with Membership finance access is set up, so the payment items came only to you.'
          ]
        : []),
      'Open the admin console:\n' + LINK,
      'This email is sent each morning while something needs attention. It stops by itself once nothing does.',
      'Muhammadi Welfare Association'
    ].join('\n\n')
  };
}
async function treasurers(db) {
  const rows = await db
    .collection('adminAllowlist')
    .where('membershipOffice', '==', 'treasurer')
    .get();
  return rows.docs
    .filter((d) => d.data().uid && d.data().modules?.includes('membership-finance'))
    .map((d) => M.email(d.id))
    .filter((email) => email && email !== OWNER_EMAIL);
}
/**
 * Runs hourly so that a missed morning is caught up and a stopped check is noticed quickly, but
 * checks and sends once a day. It throws on failure, which Google's own alert reports.
 */
async function run(
  db,
  {
    now = Date.now(),
    send = require('./enquiries-gmail').sendServiceNotice,
    backups = listBackups
  } = {}
) {
  if (!enabled()) return { disabled: true };
  const settings = ref(db, 'settings'),
    since = await db.runTransaction(async (tx) => {
      const old = (await tx.get(settings)).data();
      if (old?.since) return old.since;
      tx.set(settings, { since: now });
      return now;
    }),
    { date, hour } = sydney(now),
    day = ref(db, 'day-' + date),
    done = (await day.get()).data() || {};
  if (hour < SEND_HOUR || done.finished) return { waiting: true };
  const items = await inspect(db, { now, since, backups }),
    payments = items.filter((i) => i.payment),
    finance = payments.length ? await treasurers(db) : [],
    letters = [
      ...(items.length
        ? [[OWNER_EMAIL, compose(items, { noTreasurer: payments.length > 0 && !finance.length })]]
        : []),
      ...finance.map((email) => [email, compose(payments, { treasurer: true })])
    ];
  let sent = 0,
    failed = 0,
    retry = false;
  for (const [to, letter] of letters) {
    const key = M.hash(['membership-alert', date, to]);
    if (done.letters?.[key]) continue;
    let state = 'sent';
    try {
      await send(db, { to, ...letter, key: 'membership-alert:' + key, service: 'membership' });
      sent++;
    } catch (error) {
      failed++;
      // An uncertain send is not repeated; a clear failure is tried again in an hour.
      if (error.deliveryUncertain) state = 'uncertain';
      else {
        state = null;
        retry = true;
      }
    }
    if (state) await day.set({ letters: { [key]: state } }, { merge: true });
  }
  await day.set({ checkedAt: iso(now), items: items.length, finished: !retry }, { merge: true });
  if (failed) throw Error('Membership alert email could not be confirmed as sent');
  return { items: items.length, sent };
}
module.exports = { JOBS, enabled, sydney, track, listBackups, inspect, compose, run };
