const test = require('node:test'),
  assert = require('node:assert/strict');
process.env.DONATION_MANAGE_SECRET =
  process.env.DONATION_MANAGE_SECRET || 'test-donation-manage-secret-at-least-32-chars';
const { validate, startTimestamp, checkoutParams, today, apiHandler } = require('./donations');
const { complete } = require('./donations-worker');
const now = new Date('2026-11-02T01:00:00Z');
const input = {
  name: 'Test Donor',
  email: 'donor@example.com',
  fund: 'General Donation',
  amount: '100',
  recurringOptIn: false
};
test('one-off default does not save card or create schedule', () => {
  const d = validate(input, now),
    p = checkoutParams(d, 'id');
  assert.equal(d.amount, 10000);
  assert.equal(d.recurring, null);
  assert.equal(p.payment_intent_data.setup_future_usage, undefined);
  assert.equal(p.line_items[0].price_data.unit_amount, 10000);
});
test('explicit different recurring amount and first date', () => {
  const d = validate(
    {
      ...input,
      recurringOptIn: true,
      recurring: { amount: '20', frequency: 'monthly', firstDate: '2026-12-01' }
    },
    now
  );
  assert.equal(d.recurring.amount, 2000);
  assert.equal(checkoutParams(d, 'id').payment_intent_data.setup_future_usage, 'off_session');
});
test('invalid amounts rejected without rounding away fractions', () => {
  for (const amount of ['0', '-1', '1.001', 'NaN', '1e3', '100001'])
    assert.throws(() => validate({ ...input, amount }, now));
});
test('fund and consent must be explicit valid values', () => {
  assert.throws(() => validate({ ...input, fund: 'Other' }, now));
  assert.throws(() => validate({ ...input, recurringOptIn: 'false' }, now));
});
test('Event Niaz TEST name display is opt-in and preserved in the donation record', () => {
  const niaz = { scope: 'event', date: '2026-12-11', eventId: 'event1' };
  const base = { ...input, fund: 'Niaz Contribution', niaz };
  assert.equal(validate(base, now).niaz.publicConsent, false);
  assert.equal(
    validate({ ...base, niaz: { ...niaz, publicConsent: true } }, now).niaz.publicConsent,
    true
  );
  assert.throws(() => validate({ ...base, niaz: { ...niaz, publicConsent: 'true' } }, now));
});
test('recurring fields required and dates bounded', () => {
  for (const r of [
    null,
    { amount: 20, frequency: 'daily', firstDate: '2026-12-01' },
    { amount: 20, frequency: 'monthly', firstDate: '2026-02-30' },
    { amount: 20, frequency: 'monthly', firstDate: '2026-11-01' },
    { amount: 20, frequency: 'monthly', firstDate: '2030-01-01' }
  ])
    assert.throws(() => validate({ ...input, recurringOptIn: true, recurring: r }, now));
});
test('Sydney date and start instant honor DST', () => {
  assert.equal(today(new Date('2026-11-01T14:00:00Z')), '2026-11-02');
  assert.equal(
    new Date(startTimestamp('2026-12-01') * 1000).toISOString(),
    '2026-11-30T22:00:00.000Z'
  );
  assert.equal(
    new Date(startTimestamp('2027-06-01') * 1000).toISOString(),
    '2027-05-31T23:00:00.000Z'
  );
});
function fixture(recurring = null) {
  let data = {
    email: 'donor@example.com',
    amount: 10000,
    fund: 'General Donation',
    sessionId: 'cs_test',
    recurring
  };
  const messages = new Map();
  const ref = {
    id: 'ref',
    get: async () => ({ data: () => ({ ...data }) }),
    update: async (v) => Object.assign(data, v)
  };
  ref.firestore = {
    runTransaction: async (fn) => fn({ get: () => ref.get(), update: (_, v) => ref.update(v) })
  };
  const db = {
    doc: (id) => ({
      create: async (value) => {
        if (messages.has(id)) throw { code: 6 };
        messages.set(id, value);
      }
    })
  };
  let schedules = 0;
  const session = {
    id: 'cs_test',
    livemode: false,
    metadata: { mwaDonation: 'ref', integration: 'mwa-sandbox-v1' },
    amount_total: 10000,
    currency: 'aud',
    payment_status: 'paid',
    customer: 'cus_test',
    payment_intent: { payment_method: 'pm_test' }
  };
  const stripe = {
    checkout: { sessions: { retrieve: async () => session } },
    prices: { create: async () => ({ id: 'price_test' }) },
    subscriptionSchedules: {
      create: async () => {
        schedules++;
        return { id: 'sched_test' };
      }
    }
  };
  return {
    ref,
    db,
    stripe,
    session,
    messages,
    data,
    get schedules() {
      return schedules;
    }
  };
}
test('unpaid checkout creates no confirmation or schedule', async () => {
  const f = fixture();
  f.session.payment_status = 'unpaid';
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.messages.size, 0);
  assert.equal(f.schedules, 0);
});
test('foreign or changed session rejected', async () => {
  const f = fixture();
  f.session.amount_total = 1;
  await assert.rejects(() => complete(f.db, f.stripe, f.ref));
  assert.equal(f.messages.size, 0);
});
test('one-off success receipt deduplicated', async () => {
  const f = fixture();
  await complete(f.db, f.stripe, f.ref);
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.messages.size, 1);
  assert.equal(f.schedules, 0);
  assert.equal(f.data.status, 'paid');
});
test('recurring scheduled once after payment', async () => {
  const f = fixture({
    amount: 2000,
    frequency: 'monthly',
    firstDate: today(new Date(Date.now() + 10 * 86400000))
  });
  await complete(f.db, f.stripe, f.ref);
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.schedules, 1);
  assert.equal(f.data.recurringStatus, 'scheduled');
  assert.equal(f.messages.size, 1);
});
test('recurring failure preserves one-off success and warns', async () => {
  const f = fixture({ amount: 2000, frequency: 'monthly', firstDate: today() });
  f.stripe.prices.create = async () => {
    throw Error('Permission denied');
  };
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.data.status, 'paid');
  assert.equal(f.data.recurringStatus, 'needs_attention');
  assert.match([...f.messages.values()][0].text, /Do not pay/);
});
const { reminderCurrent } = require('./donations-worker');
test('cancelled schedule suppresses queued reminder', async () => {
  const db = { doc: () => ({ get: async () => ({ data: () => ({ scheduleId: 'sched' }) }) }) };
  assert.equal(
    await reminderCurrent(
      db,
      { subscriptionSchedules: { retrieve: async () => ({ status: 'canceled' }) } },
      { donationId: 'id' }
    ),
    false
  );
});
test('changed subscription date suppresses old reminder', async () => {
  const db = { doc: () => ({ get: async () => ({ data: () => ({ scheduleId: 'sched' }) }) }) };
  const stripe = {
    subscriptionSchedules: { retrieve: async () => ({ status: 'active', subscription: 'sub' }) },
    subscriptions: {
      retrieve: async () => ({
        status: 'active',
        items: { data: [{ current_period_end: 999, quantity: 1, price: { unit_amount: 2000 } }] }
      })
    }
  };
  assert.equal(
    await reminderCurrent(db, stripe, {
      donationId: 'id',
      next: 998,
      amount: 2000,
      due: today(new Date(Date.now() + 2 * 86400000))
    }),
    false
  );
});
test('changed future schedule amount suppresses queued first reminder', async () => {
  const due = today(new Date(Date.now() + 2 * 86400000)),
    next = startTimestamp(due);
  const db = { doc: () => ({ get: async () => ({ data: () => ({ scheduleId: 'sched' }) }) }) };
  const stripe = {
    subscriptionSchedules: {
      retrieve: async () => ({
        status: 'not_started',
        phases: [{ start_date: next, items: [{ price: 'price', quantity: 1 }] }]
      })
    },
    prices: { retrieve: async () => ({ unit_amount: 3000 }) }
  };
  assert.equal(
    await reminderCurrent(db, stripe, { donationId: 'id', next, amount: 2000, due }),
    false
  );
});

test('donor email is validated, retained and passed to Stripe', () => {
  const d = validate(input, now);
  assert.equal(d.email, 'donor@example.com');
  assert.equal(checkoutParams(d, 'id').customer_email, 'donor@example.com');
  for (const email of ['', undefined, 'bad', 'x@example.com\r\nBcc: x@y.com'])
    assert.throws(() => validate({ ...input, email }, now));
});
test('verified checkout email is saved and confirmation goes to that donor', async () => {
  const f = fixture();
  f.session.customer_details = { email: 'checkout@example.com' };
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.data.email, 'checkout@example.com');
  assert.equal([...f.messages.values()][0].to, 'checkout@example.com');
});
test('branded email contains plain and HTML alternatives and embedded logo', () => {
  const { buildRaw, renderHtml } = require('./donation-email');
  const raw = Buffer.from(
    buildRaw({
      to: 'donor@example.com',
      subject: 'MWA sandbox donation confirmation',
      text: 'Thank you <script>alert(1)</script>',
      messageId: 'confirmation_test@sandbox.muhammadiwelfare.org.au'
    }),
    'base64url'
  ).toString();
  assert.match(raw, /To: donor@example.com/);
  assert.match(raw, /multipart\/alternative/);
  assert.match(raw, /Content-ID: <mwa-logo>/);
  const html = renderHtml({ subject: 'Confirmation', text: '<script>alert(1)</script>' });
  assert.match(html, /MUHAMMADI WELFARE ASSOCIATION/);
  assert.equal(html.toLowerCase().includes('<script>'), false);
  assert.match(html, /&lt;script&gt;/);
});
const { paymentStatus, reconcilePayment } = require('./donations');
function statusFixture() {
  let record = {
    amount: 10000,
    sessionId: 'cs_test',
    status: 'awaiting_payment',
    recurring: { amount: 2000 },
    recurringStatus: 'not_started'
  };
  let reads = 0;
  let writes = 0;
  const ref = {
    id: 'reference',
    get: async () => ({ data: () => ({ ...record }) }),
    update: async (value) => {
      writes++;
      Object.assign(record, value);
    }
  };
  const db = {
    doc: () => ref,
    runTransaction: async (fn) =>
      fn({
        get: () => ref.get(),
        update: (_, value) => {
          writes++;
          Object.assign(record, value);
        }
      })
  };
  const session = {
    livemode: false,
    metadata: { mwaDonation: 'reference', integration: 'mwa-sandbox-v1' },
    amount_total: 10000,
    currency: 'aud',
    payment_status: 'paid'
  };
  return {
    record,
    session,
    db,
    stripe: {
      checkout: {
        sessions: {
          retrieve: async () => {
            reads++;
            return session;
          }
        }
      }
    },
    reads: () => reads,
    writes: () => writes
  };
}
test('GET paymentStatus is strictly read-only with zero Stripe or Firestore writes', async () => {
  const f = statusFixture();
  const result = await paymentStatus(f.db, 'reference');
  assert.equal(result.status, 'awaiting_payment');
  assert.equal(result.fulfillmentPending, true);
  assert.equal(f.reads(), 0);
  assert.equal(f.writes(), 0);
});
test('POST reconcile verifies paid under transactional lease and releases lease', async () => {
  const f = statusFixture();
  const result = await reconcilePayment(f.db, f.stripe, 'reference');
  assert.equal(result.status, 'paid');
  assert.equal(result.fulfillmentPending, true);
  assert.equal(f.record.status, 'paid');
  assert.equal(f.record.fulfillmentPending, true);
  assert.ok(f.record.paymentVerifiedAt);
  assert.equal(f.record.fulfillmentLeaseUntil, 0);
  assert.equal(f.record.fulfillmentLeaseId, null);
  await reconcilePayment(f.db, f.stripe, 'reference');
  assert.equal(f.reads(), 1);
});
test('active fulfilment lease prevents concurrent Stripe reconciliation races', async () => {
  const f = statusFixture();
  f.record.fulfillmentLeaseUntil = Date.now() + 60000;
  f.record.fulfillmentLeaseId = 'other-worker';
  const result = await reconcilePayment(f.db, f.stripe, 'reference');
  assert.equal(result.status, 'awaiting_payment');
  assert.equal(f.reads(), 0);
  assert.equal(f.record.fulfillmentLeaseId, 'other-worker');
});
test('POST /api/donations/reconcile enforces Origin and JSON content-type', async () => {
  const f = statusFixture();
  const handler = apiHandler({ db: f.db, stripe: f.stripe });
  const id = '12345678-1234-4123-8123-123456789abc';
  const call = async (origin, isJson = true) => {
    let status = 200,
      body;
    const res = {
      set: () => {},
      status: (s) => {
        status = s;
        return res;
      },
      json: (v) => {
        body = v;
        return res;
      }
    };
    await handler(
      {
        method: 'POST',
        path: '/api/donations/reconcile',
        body: { id },
        get: (h) => (h === 'Origin' ? origin : ''),
        is: () => isJson
      },
      res
    );
    return { status, body };
  };
  assert.equal((await call('https://evil.example')).status, 403);
  assert.equal((await call('https://refreshed.muhammadiwelfare.org.au', false)).status, 415);
  f.session.metadata.mwaDonation = id;
  const ok = await call('https://refreshed.muhammadiwelfare.org.au', true);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'paid');
});
test('unpaid return stays pending', async () => {
  const f = statusFixture();
  f.session.payment_status = 'unpaid';
  const result = await reconcilePayment(f.db, f.stripe, 'reference');
  assert.equal(result.status, 'awaiting_payment');
  assert.equal(f.record.paymentVerifiedAt, undefined);
});
test('return rejects wrong amount, account integration or live event', async () => {
  for (const patch of [{ amount_total: 1 }, { livemode: true }, { metadata: {} }]) {
    const f = statusFixture();
    Object.assign(f.session, patch);
    await assert.rejects(() => reconcilePayment(f.db, f.stripe, 'reference'));
    assert.equal(f.record.paymentVerifiedAt, undefined);
    assert.equal(f.record.fulfillmentLeaseUntil, 0);
  }
});
test('Stripe failure cannot produce a success response and releases lease', async () => {
  const f = statusFixture();
  f.stripe.checkout.sessions.retrieve = async () => {
    throw Error('offline');
  };
  await assert.rejects(() => reconcilePayment(f.db, f.stripe, 'reference'));
  assert.equal(f.record.paymentVerifiedAt, undefined);
  assert.equal(f.record.fulfillmentLeaseUntil, 0);
});

test('recurring-only has zero one-off amount and setup-only Checkout parameters', () => {
  const d = validate(
      {
        ...input,
        donationMode: 'recurring_only',
        recurringOptIn: true,
        recurring: { amount: '25', frequency: 'monthly', firstDate: '2026-12-01' }
      },
      now
    ),
    p = checkoutParams(d, 'id');
  assert.equal(d.amount, 0);
  assert.equal(p.mode, 'setup');
  assert.equal(p.line_items, undefined);
  assert.equal(p.payment_intent_data, undefined);
  assert.equal(p.setup_intent_data.metadata.mwaDonation, 'id');
  assert.match(p.custom_text.submit.message, /no one-off payment/);
});
test('donation mode and explicit recurring choice cannot conflict', () => {
  for (const donationMode of ['unknown', 'recurring_only', 'both'])
    assert.throws(() => validate({ ...input, donationMode }, now));
  assert.throws(() => validate({ ...input, donationMode: 'one_off', recurringOptIn: true }, now));
});
function setupFixture() {
  const f = fixture({
    amount: 2000,
    frequency: 'monthly',
    firstDate: today(new Date(Date.now() + 10 * 86400000))
  });
  Object.assign(f.data, { amount: 0, donationMode: 'recurring_only', status: 'awaiting_setup' });
  Object.assign(f.session, {
    mode: 'setup',
    status: 'complete',
    amount_total: null,
    payment_status: 'no_payment_required',
    payment_intent: null,
    setup_intent: {
      livemode: false,
      status: 'succeeded',
      usage: 'off_session',
      customer: 'cus_test',
      payment_method: 'pm_setup',
      metadata: { mwaDonation: 'ref', integration: 'mwa-sandbox-v1' }
    }
  });
  return f;
}
test('verified setup creates schedule without claiming any one-off payment', async () => {
  const f = setupFixture();
  await complete(f.db, f.stripe, f.ref);
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.schedules, 1);
  assert.equal(f.data.status, 'setup_complete');
  assert.equal(f.data.fulfillmentPending, false);
  const mail = [...f.messages.values()][0];
  assert.match(mail.text, /No one-off payment was requested/);
  assert.doesNotMatch(mail.text, /One-off donation successful/);
  assert.match(mail.subject, /setup/);
});
test('setup failure is not reported as a payment or completed schedule', async () => {
  const f = setupFixture();
  f.stripe.prices.create = async () => {
    throw Error('permission');
  };
  await complete(f.db, f.stripe, f.ref);
  assert.equal(f.data.status, 'setup_needs_attention');
  assert.equal(f.data.recurringStatus, 'needs_attention');
  assert.match([...f.messages.values()][0].text, /No one-off payment was requested/);
});
test('setup intent must be successful, off-session, matching customer/metadata and sandbox', async () => {
  for (const patch of [
    { status: 'requires_action' },
    { usage: 'on_session' },
    { customer: 'foreign' },
    { metadata: {} },
    { livemode: true }
  ]) {
    const f = setupFixture();
    Object.assign(f.session.setup_intent, patch);
    try {
      await complete(f.db, f.stripe, f.ref);
    } catch {}
    assert.equal(f.schedules, 0);
    assert.equal(f.messages.size, 0);
  }
});
