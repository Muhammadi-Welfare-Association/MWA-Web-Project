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

/** Best-effort send. Resolves to {sent:boolean, reason?} — never throws. */
async function sendMail(
  { to, cc, replyTo = DEFAULT_REPLY_TO, subject, text, html, attachments },
  { notAfter } = {}
) {
  if (!to) return { sent: false, reason: 'no-recipient' };
  try {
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
