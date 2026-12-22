'use strict';
// Tells the officers on the Membership "Send to" list that an application has arrived (#384).
// It follows the Membership email switch, so nothing is queued or sent before launch. Like the
// other officer emails it carries a link only: no name, contact or fee is put in an email.
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Applicant = require('./membership-applicant-emails'),
  Recipients = require('./notification-recipients'),
  Runtime = require('./notification-runtime-policy');
const COLLECTION = '_membershipStaffAlerts',
  RULE = 'membership.application-staff-alert',
  LINK = 'https://refreshed.muhammadiwelfare.org.au/admin-login?module=membership',
  ATTEMPTS = 5;
/** Writes only, so it is safe after a transaction's reads. */
function queue(db, tx, applicationId, now = Date.now()) {
  if (!Applicant.enabled()) return;
  tx.create(db.doc(COLLECTION + '/' + applicationId), {
    applicationId,
    state: 'pending',
    attempts: 0,
    nextAttempt: now,
    createdAt: new Date(now).toISOString()
  });
}
async function deliver(db, ref, send, now) {
  const lease = randomUUID(),
    job = await db.runTransaction(async (tx) => {
      const value = (await tx.get(ref)).data();
      if (!value || value.state !== 'pending' || value.nextAttempt > now) return null;
      // The lease is the next attempt time: a stopped run is picked up again after it.
      tx.update(ref, { lease, nextAttempt: now + 300000, attempts: value.attempts + 1 });
      return { ...value, attempts: value.attempts + 1 };
    });
  if (!job) return;
  const finish = (patch) =>
    db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.lease === lease) tx.update(ref, { ...patch, lease: null });
    });
  const done = (state, reason = null) =>
    finish({ state, reason, nextAttempt: null, completedAt: new Date(now).toISOString() });
  try {
    if (!(await Runtime.read(db, RULE)).enabled) return await done('suppressed', 'rule-off');
    const app = (await db.doc('membershipApplications/' + job.applicationId).get()).data();
    if (!app || !Applicant.UNDECIDED.includes(app.state))
      return await done('suppressed', 'application-moved-on');
    const { emails } = await Recipients.read(db, 'membership');
    // Each address has its own key, so a retry never sends to the same person twice.
    for (const to of emails)
      await send(db, {
        to,
        service: 'membership',
        key: 'staff-application:' + job.applicationId + ':' + M.hash(['email', to]),
        subject: 'MWA Membership - New application received',
        body:
          'A new membership application has been received and is waiting for review.\n\n' +
          'Open Membership in the Admin Console (approved sign-in required):\n' +
          LINK +
          '\n\nYou receive this because the Super Admin added this address to the Membership list in Notification Settings.'
      });
    await done('sent');
  } catch (error) {
    if (error.deliveryUncertain || job.attempts >= ATTEMPTS)
      await finish({ state: 'attention', nextAttempt: null });
    else await finish({ nextAttempt: now + 2 ** job.attempts * 60000 });
    console.error('Membership staff alert delayed', { status: error.status || 503 });
  }
}
async function run(
  db,
  { send = require('./enquiries-gmail').sendServiceNotice, now = Date.now() } = {}
) {
  if (!Applicant.enabled()) return { disabled: true };
  const jobs = await db
    .collection(COLLECTION)
    .where('nextAttempt', '<=', now)
    .orderBy('nextAttempt')
    .limit(20)
    .get();
  for (const job of jobs.docs) await deliver(db, job.ref, send, now);
  return { processed: jobs.size };
}
module.exports = { COLLECTION, RULE, queue, run };
