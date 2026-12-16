'use strict';
// Emails the private payment link once the Treasurer has confirmed what a returning member owes
// (#220). The link is for that one confirmed amount; a reassessment closes it and sends a new one.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Guest = require('./membership-guest-payments');
const SITE = 'https://refreshed.muhammadiwelfare.org.au',
  ref = (db, statementId) => db.doc('_membershipReturnLinks/' + statementId),
  iso = (now) => new Date(now).toISOString();
/** Called inside the transaction that issues the dues: writes only. */
function queue(db, tx, { statementId, requestId, totalCents, now }) {
  if (!Guest.flag() || !(totalCents > 0)) return;
  tx.create(ref(db, statementId), {
    statementId,
    requestId,
    state: 'pending',
    attempts: 0,
    nextAttempt: now,
    createdAt: iso(now)
  });
}
async function deliver(
  db,
  id,
  { now = Date.now(), send = require('./enquiries-gmail').sendServiceNotice } = {}
) {
  const job = await db.runTransaction(async (tx) => {
    const v = (await tx.get(ref(db, id))).data();
    if (!v || !['pending', 'retry', 'sending'].includes(v.state) || !(v.nextAttempt <= now))
      return null;
    const change = {
      state: 'sending',
      lease: randomUUID(),
      nextAttempt: now + 180000,
      attempts: v.attempts + 1
    };
    tx.update(ref(db, id), change);
    return { ...v, ...change };
  });
  if (!job) return { ignored: true };
  const finish = (change) =>
    db.runTransaction(async (tx) => {
      if ((await tx.get(ref(db, id))).data()?.lease !== job.lease) return;
      tx.update(ref(db, id), {
        lease: FieldValue.delete(),
        nextAttempt: FieldValue.delete(),
        ...change
      });
    });
  try {
    const app = (await db.doc('membershipReinstatements/' + job.requestId).get()).data();
    if (app?.statementId !== id || app.state !== 'awaiting_payment') {
      await finish({ state: 'not-sent', reason: 'no-longer-due' });
      return { sent: false };
    }
    const person = (await db.doc('communityPeople/' + app.applicantPersonId).get()).data(),
      contact = person
        ? await require('./membership-receipts').memberEmail(
            db,
            (doc) => doc.get(),
            app.applicantPersonId,
            person
          )
        : { reason: 'identity-review-required' };
    if (!contact.email) {
      await finish({ state: 'not-sent', reason: contact.reason });
      return { sent: false };
    }
    const { token, view } = await Guest.createReturnLink(db, job.requestId, id, { now }),
      first = person.profile?.preferredName || person.profile?.firstName || 'member';
    await send(db, {
      to: contact.email,
      subject: 'Your return to MWA membership: payment',
      body:
        `Dear ${first},\n\nThank you for asking to return to MWA membership. The amount to pay is ` +
        new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(
          view.totalCents / 100
        ) +
        '.\n\nPay online, with no sign-in needed:\n' +
        `${SITE}/#membership-fee=${token}` +
        '\n\nThis private link opens only this payment and stops working once it is paid. You can share it with someone who is paying for you. To pay another way, please contact the Membership Secretary.\n\nAfter payment, an MWA office-bearer reviews your return. Your membership starts again only once they approve it.\n\nMuhammadi Welfare Association',
      key: 'membership-return-link:' + id,
      service: 'membership'
    });
    await finish({
      state: 'sent',
      sentAt: iso(now),
      emailKey: require('./membership-fee-follow-up').problemRef(db, contact.email).id
    });
    return { sent: true };
  } catch (error) {
    if (error.status === 409 && !error.deliveryUncertain) {
      await finish({ state: 'not-sent', reason: 'not-payable-online' });
      return { sent: false };
    }
    // An uncertain send is never repeated blindly; the Secretary checks the sent mail.
    const stop = error.deliveryUncertain || job.attempts >= 5;
    await finish(
      stop
        ? {
            state: 'attention',
            reason: error.deliveryUncertain ? 'delivery-uncertain' : 'could-not-send'
          }
        : { state: 'retry', nextAttempt: now + 60000 * 2 ** job.attempts }
    );
    return { delayed: true };
  }
}
async function run(db, options = {}) {
  if (
    process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED !== 'true' ||
    process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED !== 'true' ||
    !Guest.flag()
  )
    return { disabled: true };
  const now = options.now ?? Date.now(),
    rows = await db
      .collection('_membershipReturnLinks')
      .where('nextAttempt', '<=', now)
      .orderBy('nextAttempt')
      .limit(20)
      .get();
  for (const doc of rows.docs) await deliver(db, doc.id, { ...options, now });
  return { processed: rows.size };
}
module.exports = { queue, deliver, run };
