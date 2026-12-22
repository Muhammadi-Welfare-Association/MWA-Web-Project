const test = require('node:test');
const assert = require('node:assert/strict');
const mailer = require('./mailer');
const gmail = require('./gmailBookingMail');

test('emailSecrets binds only Gmail OAuth Secret Manager params and removes all legacy SMTP secrets', () => {
  const names = mailer.emailSecrets.map((secret) => secret.name);
  assert.deepEqual(names, [
    'GMAIL_OAUTH_CLIENT_ID',
    'GMAIL_OAUTH_CLIENT_SECRET',
    'GMAIL_OAUTH_REFRESH_TOKEN'
  ]);
  for (const legacy of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM']) {
    assert.ok(!names.includes(legacy), `legacy secret ${legacy} must not be bound`);
  }
  assert.equal(mailer.smtpTransportOptions, undefined);
  assert.equal(mailer.sendWithTransport, undefined);
  assert.equal(mailer.transportOptions, undefined);
});

test('sendMail validates recipient, applies default Reply-To, and never throws on transport errors', async () => {
  assert.deepEqual(await mailer.sendMail({ subject: 'Missing recipient' }), {
    sent: false,
    reason: 'no-recipient'
  });

  const original = gmail.sendBookingGmail;
  const captured = [];
  try {
    gmail.sendBookingGmail = async (message, options) => {
      captured.push({ message, options });
      return { sent: true };
    };
    const res = await mailer.sendMail(
      { to: 'user@example.invalid', subject: 'Hello', text: 'Body' },
      { notAfter: 999999 }
    );
    assert.deepEqual(res, { sent: true });
    assert.equal(captured.length, 1);
    assert.equal(captured[0].message.replyTo, mailer.DEFAULT_REPLY_TO);
    assert.equal(captured[0].options.notAfter, 999999);

    gmail.sendBookingGmail = async () => {
      throw new Error('unexpected provider failure');
    };
    assert.deepEqual(await mailer.sendMail({ to: 'user@example.invalid', subject: 'Fail' }), {
      sent: false,
      reason: 'send-error'
    });
  } finally {
    gmail.sendBookingGmail = original;
  }
});

test('team alerts follow the saved Send to list and keep the built-in addresses without one', async () => {
  const notify = require('./notifications'),
    original = gmail.sendBookingGmail,
    seen = [];
  gmail.sendBookingGmail = async (message) => (seen.push(message), { sent: true });
  try {
    const alert = notify.pendingDigestAdmin([{ title: 'T', startAt: '2027-01-01T00:00:00Z' }]);
    assert.equal(alert.recipientGroup, 'bookings');
    const send = (list) =>
      mailer.sendMail(
        { ...alert, notificationType: undefined },
        {
          readRecipients: async (group) => {
            assert.equal(group, 'bookings');
            if (!list) throw Error('offline');
            return list;
          }
        }
      );
    await send({ custom: false, emails: [] });
    assert.deepEqual([seen[0].to, seen[0].cc], [notify.ADMIN_TO, notify.ADMIN_CC]);
    await send({ custom: true, emails: ['a@example.org', 'b@example.org'] });
    assert.deepEqual([seen[1].to, seen[1].cc], ['a@example.org', 'b@example.org']);
    await send({ custom: true, emails: ['a@example.org'] });
    assert.equal(seen[2].cc, undefined);
    assert.deepEqual(await send(null), { sent: false, reason: 'not-configured' });
    assert.equal(seen.length, 3);
  } finally {
    gmail.sendBookingGmail = original;
  }
});

test('sendAll skips null entries and processes remaining messages independently', async () => {
  const original = gmail.sendBookingGmail;
  let calls = 0;
  try {
    gmail.sendBookingGmail = async (message) => {
      calls++;
      return message.to === 'fail@example.invalid'
        ? { sent: false, reason: 'send-error' }
        : { sent: true };
    };
    const results = await mailer.sendAll([
      null,
      { to: 'fail@example.invalid', subject: 'First' },
      undefined,
      { to: 'ok@example.invalid', subject: 'Second' }
    ]);
    assert.equal(calls, 2);
    assert.deepEqual(results, [{ sent: false, reason: 'send-error' }, { sent: true }]);
  } finally {
    gmail.sendBookingGmail = original;
  }
});

test('central disabled rule prevents provider invocation while security mail without a rule stays on its existing path', async () => {
  let checked = 0;
  const r = await mailer.sendMail(
    { to: 'synthetic@example.invalid', subject: 'Synthetic', notificationType: 'booking.decision' },
    {
      policyReader: async (id) => {
        checked++;
        assert.equal(id, 'booking.decision');
        return { enabled: false };
      }
    }
  );
  assert.equal(checked, 1);
  assert.equal(r.sent, false);
  assert.equal(r.suppressed, true);
});
