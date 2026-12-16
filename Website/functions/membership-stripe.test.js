const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./membership-stripe');
function fixture() {
  const checkout = {
      applicationId: 'app-1',
      attemptId: 'attempt-1',
      sessionId: 'cs_test_1',
      feeHash: 'hash-1',
      totalCents: 14000,
      annualFeeCents: 14000,
      joiningFeeCents: 0,
      periodLabel: '2026–2027',
      successUrl: 'https://example.invalid/my-mwa',
      cancelUrl: 'https://example.invalid/my-mwa',
      expiresUnix: 1900000000
    },
    metadata = {
      integration: S.TAG,
      applicationId: checkout.applicationId,
      attemptId: checkout.attemptId,
      feeHash: checkout.feeHash
    };
  return {
    checkout,
    session: {
      id: checkout.sessionId,
      livemode: false,
      mode: 'payment',
      metadata,
      client_reference_id: checkout.applicationId,
      currency: 'aud',
      amount_total: 14000,
      amount_subtotal: 14000,
      total_details: { amount_tax: 0, amount_discount: 0, amount_shipping: 0 },
      status: 'complete',
      payment_status: 'paid',
      payment_intent: {
        id: 'pi_1',
        livemode: false,
        status: 'succeeded',
        currency: 'aud',
        amount: 14000,
        amount_received: 14000,
        metadata,
        latest_charge: {
          id: 'ch_1',
          livemode: false,
          paid: true,
          captured: true,
          currency: 'aud',
          amount: 14000,
          payment_intent: 'pi_1',
          refunded: false,
          amount_refunded: 0,
          disputed: false
        }
      }
    }
  };
}
test('Stripe requires exact session, intent, captured charge, price, mode and immutable fee binding', () => {
  const { checkout, session } = fixture();
  assert.equal(S.verifySession(session, checkout).ready, true);
  for (const mutate of [
    (s) => s.amount_total--,
    (s) => s.amount_subtotal++,
    (s) => (s.currency = 'usd'),
    (s) => (s.livemode = true),
    (s) => (s.id = 'cs_other'),
    (s) => (s.metadata.attemptId = 'other'),
    (s) => (s.total_details.amount_discount = 1),
    (s) => (s.payment_intent = 'pi_1'),
    (s) => s.payment_intent.amount_received--,
    (s) => (s.payment_intent.latest_charge.captured = false),
    (s) => (s.payment_intent.latest_charge.payment_intent = 'pi_other'),
    (s) => (s.payment_intent.metadata.feeHash = 'changed')
  ]) {
    const changed = structuredClone(session);
    mutate(changed);
    assert.throws(() => S.verifySession(changed, checkout), { status: 409 });
  }
  const open = structuredClone(session);
  open.status = 'open';
  open.payment_status = 'unpaid';
  assert.equal(S.verifySession(open, checkout).ready, false);
  open.status = 'complete';
  assert.equal(S.verifySession(open, checkout).processing, true);
  for (const key of ['refunded', 'disputed']) {
    const reversed = structuredClone(session);
    reversed.payment_intent.latest_charge[key] = true;
    assert.equal(S.verifySession(reversed, checkout).reviewRequired, true);
  }
});
test('checkout pricing is derived solely from approved snapshot and zero fees stay explicit', () => {
  const { checkout } = fixture(),
    parameters = S.parameters(checkout);
  assert.equal(parameters.line_items[0].price_data.unit_amount, 14000);
  assert.deepEqual(parameters.allowed_payment_method_types, ['card']);
  assert.equal(parameters.payment_method_types, undefined);
  assert.equal(parameters.mode, 'payment');
  assert.equal(parameters.metadata.integration, S.TAG);
  assert.equal(parameters.metadata.uid, undefined);
  assert.throws(() => S.checkoutUrl('https://checkout.stripe.com.attacker.invalid/x'), {
    status: 503
  });
  assert.throws(() => S.checkoutUrl('javascript:alert(1)'), { status: 503 });
  assert.equal(
    S.checkoutUrl('https://checkout.stripe.com/c/pay/test'),
    'https://checkout.stripe.com/c/pay/test'
  );
  const { session } = fixture();
  session.amount_total = 0;
  session.amount_subtotal = 0;
  session.payment_status = 'no_payment_required';
  session.payment_intent = null;
  assert.equal(S.verifySession(session, { ...checkout, totalCents: 0 }).ready, true);
});
module.exports = { fixture };

test('payment evidence hashes ignore database map order while preserving array order and amounts', () => {
  const { hash } = require('./membership-payment-evidence');
  assert.equal(
    hash({ total: 14000, period: { end: '2027-06-30', start: '2026-07-01' } }),
    hash({ period: { start: '2026-07-01', end: '2027-06-30' }, total: 14000 })
  );
  assert.notEqual(hash([1, 2]), hash([2, 1]));
  assert.notEqual(hash({ total: 14000 }), hash({ total: 14001 }));
});

test('expired unpaid checkout with a captured or processing intent cannot be classified safely unpaid', () => {
  for (const state of ['processing', 'succeeded']) {
    const { checkout, session } = fixture();
    session.status = 'expired';
    session.payment_status = 'unpaid';
    session.payment_intent.status = state;
    const result = S.verifySession(session, checkout);
    assert.equal(result.ready, false);
    assert.equal(result.expired, false);
    assert.equal(result.processing, true);
  }
  const { checkout, session } = fixture();
  session.status = 'expired';
  session.payment_status = 'unpaid';
  session.payment_intent.status = 'canceled';
  session.payment_intent.latest_charge = null;
  assert.equal(S.verifySession(session, checkout).expired, true);
});

function fakeCheckoutDb(record) {
  const store = { record: record ? { ...record } : undefined };
  return {
    store,
    doc: (path) => ({ path }),
    runTransaction: async (fn) =>
      fn({
        get: async () => ({ data: () => store.record }),
        update: (ref, values) => {
          store.record = { ...store.record, ...values };
        }
      })
  };
}
function stripeError(type, statusCode) {
  return Object.assign(Error(type), { type, statusCode });
}

test('only Stripe request rejections prove that no checkout session exists', () => {
  assert.equal(S.rejectedBeforeSession(stripeError('StripeInvalidRequestError', 400)), true);
  assert.equal(S.rejectedBeforeSession(stripeError('StripeIdempotencyError', 400)), true);
  assert.equal(S.rejectedBeforeSession(stripeError('StripeAuthenticationError', 401)), true);
  assert.equal(S.rejectedBeforeSession(stripeError('StripePermissionError', 403)), true);
  assert.equal(S.rejectedBeforeSession(stripeError('StripeConnectionError', undefined)), false);
  assert.equal(S.rejectedBeforeSession(stripeError('StripeAPIError', 500)), false);
  assert.equal(S.rejectedBeforeSession(stripeError('StripeRateLimitError', 429)), false);
  assert.equal(S.rejectedBeforeSession(Error('boom')), false);
});

test('a rejected session create retires the attempt so a new attempt can start', async () => {
  const creating = { applicationId: 'app-1', attemptId: 'attempt-1', status: 'creating' },
    db = fakeCheckoutDb(creating),
    rejected = stripeError('StripeInvalidRequestError', 400),
    stripe = { checkout: { sessions: { create: async () => Promise.reject(rejected) } } };
  await assert.rejects(S.createSession(db, stripe, creating, {}, 'key-1'), rejected);
  assert.equal(db.store.record.status, 'expired-unpaid');
  assert.equal(db.store.record.creationFailure, 'stripe-request-rejected');
  assert.ok(Number.isFinite(Date.parse(db.store.record.creationFailedAt)));
  await assert.rejects(S.ensureSession(db, stripe, db.store.record), { status: 409 });
});

test('uncertain or superseded session create failures do not retire the attempt', async () => {
  const creating = { applicationId: 'app-1', attemptId: 'attempt-1', status: 'creating' };
  for (const [record, error] of [
    [creating, stripeError('StripeConnectionError', undefined)],
    [creating, stripeError('StripeAPIError', 500)],
    [{ ...creating, attemptId: 'attempt-2' }, stripeError('StripeInvalidRequestError', 400)],
    [{ ...creating, sessionId: 'cs_test_1' }, stripeError('StripeInvalidRequestError', 400)],
    [{ ...creating, status: 'open' }, stripeError('StripeInvalidRequestError', 400)]
  ]) {
    const db = fakeCheckoutDb(record),
      stripe = { checkout: { sessions: { create: async () => Promise.reject(error) } } };
    await assert.rejects(S.createSession(db, stripe, creating, {}, 'key-1'), error);
    assert.deepEqual(db.store.record, record);
  }
});
