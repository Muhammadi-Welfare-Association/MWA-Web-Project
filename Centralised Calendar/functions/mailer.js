// Booking mail uses Secret Manager Gmail OAuth credentials via gmailBookingMail.js.
// Legacy SMTP secret bindings and transporter code have been removed.
const logger = require('firebase-functions/logger');
const { gmailSecrets } = require('./gmailBookingMail');

const DEFAULT_REPLY_TO = 'Events@muhammadiwelfare.org.au';
const emailSecrets = gmailSecrets;

/** Send several messages (nulls skipped) without letting one failure stop the rest. */
async function sendAll(messages) {
  const out = [];
  for (const m of messages) if (m) out.push(await sendMail(m));
  return out;
}

const savedRecipients = (group) =>
  require('./notification-recipients').read(
    require('firebase-admin/firestore').getFirestore(),
    group
  );

/** Best-effort send. Resolves to {sent:boolean, reason?} — never throws. */
async function sendMail(
  {
    to,
    cc,
    replyTo = DEFAULT_REPLY_TO,
    subject,
    text,
    html,
    attachments,
    notificationType,
    recipientGroup
  },
  { notAfter, policyReader, readRecipients = savedRecipients } = {}
) {
  if (!to) return { sent: false, reason: 'no-recipient' };
  try {
    if (notificationType) {
      const policy = await (policyReader
        ? policyReader(notificationType)
        : require('./notification-runtime-policy').read(
            require('firebase-admin/firestore').getFirestore(),
            notificationType
          ));
      if (!policy.enabled)
        return { sent: false, suppressed: true, reason: 'notification-rule-disabled' };
    }
    // Team alerts follow the Send to list saved in Notification Settings (#384).
    if (recipientGroup) {
      let list;
      try {
        list = await readRecipients(recipientGroup);
      } catch {
        // Nothing has been sent yet, so the caller can safely try again.
        logger.error('[email] Send to list could not be read');
        return { sent: false, reason: 'not-configured' };
      }
      if (list.custom) {
        to = list.emails[0];
        cc = list.emails.slice(1).join(', ') || undefined;
      }
    }
    const result = await require('./gmailBookingMail').sendBookingGmail(
      { to, cc, replyTo, subject, text, html, attachments },
      { notAfter }
    );
    if (!result.sent)
      logger.warn('[email] Booking Gmail delivery unavailable', { reason: result.reason });
    return result;
  } catch {
    logger.error('[email] Booking Gmail delivery outcome requires review');
    return { sent: false, reason: 'send-error' };
  }
}

module.exports = { DEFAULT_REPLY_TO, sendMail, sendAll, emailSecrets };
