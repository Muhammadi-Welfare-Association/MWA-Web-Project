'use strict';
// Notes when a membership email could not be delivered, so the Secretary can phone instead.
const C = require('./enquiries-core'),
  M = require('./community-identity'),
  FollowUp = require('./membership-fee-follow-up');
/** Returned-mail notices come from Gmail itself and name the address that failed. */
function failure(mail) {
  if (!/^mailer-daemon@(googlemail|gmail|google)\.com$/i.test(C.sender(C.header(mail, 'From'))))
    return null;
  // "Delay" notices mean Gmail is still trying.
  if (/\(delay\)/i.test(C.header(mail, 'Subject'))) return null;
  const email = M.email(C.header(mail, 'X-Failed-Recipients').split(',')[0]),
    ids =
      (C.header(mail, 'In-Reply-To') + ' ' + C.header(mail, 'References')).match(
        /<[^<>\s]{1,250}>/g
      ) || [];
  return email && ids.length ? { email, ids: [...new Set(ids)].slice(-5) } : null;
}
async function record(db, gmail, now = Date.now()) {
  const found = failure(gmail.payload || {});
  if (!found) return false;
  // It only counts as a reply to a membership email we really sent to that address.
  const notices = await db
      .collection('_membershipServiceNotices')
      .where('messageId', 'in', found.ids)
      .limit(1)
      .get(),
    notice = notices.docs[0];
  if (notice?.data().recipientHash !== M.hash(['email', found.email])) return false;
  const at = new Date(now).toISOString();
  await db.runTransaction(async (tx) => {
    const n = (await tx.get(notice.ref)).data(),
      receipt = n.receipt ? db.doc('_membershipReceipts/' + n.receipt.id) : null,
      r = receipt ? (await tx.get(receipt)).data() : null,
      applicant = n.applicantEmail
        ? db.doc('_membershipApplicantEmails/' + n.applicantEmail)
        : null,
      a = applicant ? (await tx.get(applicant)).data() : null,
      standing = n.standingEmail ? db.doc('_membershipStandingEmails/' + n.standingEmail) : null,
      s = standing ? (await tx.get(standing)).data() : null;
    if (n.undeliverableAt) return;
    tx.update(notice.ref, { undeliverableAt: at });
    tx.set(FollowUp.problemRef(db, found.email), { at });
    if (a) tx.update(applicant, { state: 'not-sent', reason: 'undeliverable' });
    if (s) tx.update(standing, { state: 'not-sent', reason: 'undeliverable', phone: 'waiting' });
    if (r)
      tx.update(receipt, {
        ['copies.' + n.receipt.copy]: { state: 'not-sent', reason: 'undeliverable' },
        needsOfficer: true
      });
  });
  return true;
}
module.exports = { failure, record };
