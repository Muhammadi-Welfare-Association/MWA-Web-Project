// Booking mail authenticates via Secret Manager Gmail OAuth credentials for the
// dedicated MWA service mailbox; short-lived access tokens stay in-memory only.
const { createHash } = require('node:crypto');
const { defineSecret } = require('firebase-functions/params');
const nodemailer = require('nodemailer');

const DEFAULT_MAILBOX = 'admin@muhammadiwelfare.org.au';
const GMAIL_OAUTH_CLIENT_ID = defineSecret('GMAIL_OAUTH_CLIENT_ID');
const GMAIL_OAUTH_CLIENT_SECRET = defineSecret('GMAIL_OAUTH_CLIENT_SECRET');
const GMAIL_OAUTH_REFRESH_TOKEN = defineSecret('GMAIL_OAUTH_REFRESH_TOKEN');
const gmailSecrets = [GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_OAUTH_REFRESH_TOKEN];

let tokenCache = { accessToken: '', expiresAt: 0, credentialKey: '' };
function resetTokenCache() {
  tokenCache = { accessToken: '', expiresAt: 0, credentialKey: '' };
}

function readSecret(secret) {
  try {
    return String(secret.value() || '').trim();
  } catch {
    return '';
  }
}

function mailboxAddress() {
  const configured = String(process.env.MWA_MAILBOX_ADDRESS || '')
    .trim()
    .toLowerCase();
  return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(configured) ? configured : DEFAULT_MAILBOX;
}

function credentials() {
  return {
    clientId: readSecret(GMAIL_OAUTH_CLIENT_ID),
    clientSecret: readSecret(GMAIL_OAUTH_CLIENT_SECRET),
    refreshToken: readSecret(GMAIL_OAUTH_REFRESH_TOKEN)
  };
}

async function sendBookingGmail(
  message,
  {
    fetcher = fetch,
    now = Date.now(),
    notAfter,
    creds = credentials(),
    sender = mailboxAddress()
  } = {}
) {
  const remaining = () => (notAfter === undefined ? 25000 : Math.min(25000, notAfter - Date.now()));
  if (!creds?.clientId || !creds?.clientSecret || !creds?.refreshToken) {
    return { sent: false, reason: 'not-configured' };
  }
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(String(sender || ''))) {
    return { sent: false, reason: 'invalid-configuration' };
  }
  if (remaining() <= 0) return { sent: false, reason: 'send-window-expired' };

  const key = createHash('sha256').update(`${creds.clientId}:${creds.refreshToken}`).digest('hex');
  let token =
    tokenCache.credentialKey === key && tokenCache.expiresAt > now + 60000
      ? tokenCache.accessToken
      : '';
  if (!token) {
    if (remaining() <= 0) return { sent: false, reason: 'send-window-expired' };
    const response = await fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token'
      }).toString(),
      signal: AbortSignal.timeout(Math.max(1, remaining()))
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      resetTokenCache();
      return { sent: false, reason: 'mailbox-auth-failed' };
    }
    token = data.access_token;
    tokenCache = {
      accessToken: token,
      expiresAt: now + (data.expires_in || 3600) * 1000,
      credentialKey: key
    };
  }

  const transport = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows'
  });
  const compiled = await transport.sendMail({ ...message, from: sender });
  // Never fall back to SMTP after a Gmail send attempt: delivery may be ambiguous.
  if (remaining() <= 0) return { sent: false, reason: 'send-window-expired' };
  const response = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: compiled.message.toString('base64url') }),
    signal: AbortSignal.timeout(Math.max(1, remaining()))
  });
  if (response.status === 401 || response.status === 403) resetTokenCache();
  return response.ok
    ? { sent: true }
    : {
        sent: false,
        reason:
          response.status === 401 || response.status === 403 ? 'mailbox-auth-failed' : 'send-error'
      };
}

module.exports = {
  DEFAULT_MAILBOX,
  mailboxAddress,
  gmailSecrets,
  credentials,
  resetTokenCache,
  sendBookingGmail
};
