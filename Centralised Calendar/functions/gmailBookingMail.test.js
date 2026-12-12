const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_MAILBOX,
  mailboxAddress,
  gmailSecrets,
  resetTokenCache,
  sendBookingGmail
} = require('./gmailBookingMail');

const SYNTHETIC_CREDS = {
  clientId: 'synthetic.apps.googleusercontent.com',
  clientSecret: 'synthetic-client-secret',
  refreshToken: 'synthetic-refresh-token'
};

test('booking Gmail defines Secret Manager OAuth params and fails closed when unconfigured without network', async () => {
  assert.deepEqual(
    gmailSecrets.map((s) => s.name),
    ['GMAIL_OAUTH_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_SECRET', 'GMAIL_OAUTH_REFRESH_TOKEN']
  );
  resetTokenCache();
  for (const creds of [
    {},
    { clientId: 'id', clientSecret: 'secret' },
    { clientId: 'id', refreshToken: 'tok' }
  ]) {
    const result = await sendBookingGmail(
      { to: 'fixture@example.invalid' },
      {
        creds,
        fetcher: () => {
          throw Error('must not call');
        }
      }
    );
    assert.deepEqual(result, { sent: false, reason: 'not-configured' });
  }
});

test('booking Gmail sends from dedicated service mailbox, preserves reply-to/HTML/ICS and caches access token in memory', async () => {
  resetTokenCache();
  let tokenCalls = 0,
    sendCalls = 0;
  const fetcher = async (url, options) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      tokenCalls++;
      return {
        ok: true,
        json: async () => ({ access_token: 'synthetic-access', expires_in: 3600 })
      };
    }
    sendCalls++;
    assert.match(String(url), /messages\/send$/);
    const raw = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
    assert.ok(raw.includes(`From: ${DEFAULT_MAILBOX}`));
    assert.match(raw, /Reply-To: Events@muhammadiwelfare\.org\.au/);
    assert.match(raw, /event\.ics/);
    assert.match(raw, /text\/html/);
    return { ok: true };
  };
  const msg = {
    to: 'fixture@example.invalid',
    replyTo: 'Events@muhammadiwelfare.org.au',
    subject: 'Booking Confirmed',
    text: 'Fixture',
    html: '<p>Fixture</p>',
    attachments: [
      {
        filename: 'event.ics',
        content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
        contentType: 'text/calendar'
      }
    ]
  };
  const first = await sendBookingGmail(msg, { creds: SYNTHETIC_CREDS, fetcher, now: 1000 });
  const second = await sendBookingGmail(msg, { creds: SYNTHETIC_CREDS, fetcher, now: 2000 });
  assert.equal(first.sent, true);
  assert.equal(second.sent, true);
  assert.equal(tokenCalls, 1, 'second send reuses in-memory access token');
  assert.equal(sendCalls, 2);
  resetTokenCache();
});

test('booking Gmail honours MWA_MAILBOX_ADDRESS override with fallback to dedicated default', () => {
  const prev = process.env.MWA_MAILBOX_ADDRESS;
  try {
    delete process.env.MWA_MAILBOX_ADDRESS;
    assert.equal(mailboxAddress(), DEFAULT_MAILBOX);
    process.env.MWA_MAILBOX_ADDRESS = 'bookings-svc@muhammadiwelfare.org.au';
    assert.equal(mailboxAddress(), 'bookings-svc@muhammadiwelfare.org.au');
    process.env.MWA_MAILBOX_ADDRESS = 'not-an-email';
    assert.equal(mailboxAddress(), DEFAULT_MAILBOX);
  } finally {
    if (prev === undefined) delete process.env.MWA_MAILBOX_ADDRESS;
    else process.env.MWA_MAILBOX_ADDRESS = prev;
  }
});

test('booking Gmail refresh failure never sends or falls back to SMTP', async () => {
  resetTokenCache();
  let calls = 0;
  const result = await sendBookingGmail(
    { to: 'fixture@example.invalid' },
    {
      creds: SYNTHETIC_CREDS,
      fetcher: async () => {
        calls++;
        return { ok: false, json: async () => ({ error: 'invalid_grant' }) };
      }
    }
  );
  assert.equal(result.reason, 'mailbox-auth-failed');
  assert.equal(calls, 1);
  resetTokenCache();
});

test('expired send windows stop before OAuth or Gmail sends', async () => {
  resetTokenCache();
  let calls = 0;
  let result = await sendBookingGmail(
    { to: 'fixture@example.invalid' },
    {
      creds: SYNTHETIC_CREDS,
      notAfter: Date.now() - 1,
      fetcher: async () => {
        calls++;
        throw Error('must not call');
      }
    }
  );
  assert.equal(result.reason, 'send-window-expired');
  assert.equal(calls, 0);

  result = await sendBookingGmail(
    { to: 'fixture@example.invalid' },
    {
      creds: SYNTHETIC_CREDS,
      notAfter: Date.now() + 20,
      fetcher: async (url) => {
        calls++;
        assert.match(String(url), /oauth2\.googleapis\.com/);
        await new Promise((resolve) => setTimeout(resolve, 35));
        return { ok: true, json: async () => ({ access_token: 'synthetic', expires_in: 3600 }) };
      }
    }
  );
  assert.equal(result.reason, 'send-window-expired');
  assert.equal(calls, 1);
  resetTokenCache();
});
