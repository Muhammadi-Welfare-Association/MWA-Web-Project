const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./membership-stripe-excess-review');
function fixture() {
  const now = Date.parse('2026-12-11T00:00:00Z'),
    created = Math.floor(now / 1000) - 3600,
    checkout = {
      applicationId: 'application',
      attemptId: 'attempt',
      feeHash: 'fee',
      totalCents: 14000,
      sessionId: 'cs_test_duplicate'
    },
    metadata = {
      integration: 'mwa-membership-v1',
      applicationId: 'application',
      attemptId: 'attempt',
      feeHash: 'fee'
    },
    charge = {
      id: 'ch_duplicate',
      amount_captured: 14000,
      created,
      livemode: false,
      paid: true,
      captured: true,
      currency: 'aud',
      amount: 14000,
      payment_intent: 'pi_duplicate',
      refunded: true,
      amount_refunded: 14000,
      disputed: false
    },
    intent = {
      id: 'pi_duplicate',
      livemode: false,
      status: 'succeeded',
      currency: 'aud',
      amount: 14000,
      amount_received: 14000,
      metadata,
      latest_charge: charge
    },
    session = {
      id: checkout.sessionId,
      livemode: false,
      mode: 'payment',
      metadata,
      client_reference_id: 'application',
      currency: 'aud',
      amount_total: 14000,
      amount_subtotal: 14000,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: intent
    },
    page = {
      has_more: false,
      data: [
        {
          id: 're_duplicate',
          status: 'succeeded',
          currency: 'aud',
          amount: 14000,
          charge: charge.id,
          payment_intent: intent.id,
          created: created + 60
        }
      ]
    };
  return { now, checkout, session, page };
}
test('native successful refund inspection requires exact checkout, charge and complete bounded provider refund totals', () => {
  const f = fixture();
  assert.equal(R.verify(f.session, f.checkout, f.page, { now: f.now }).returnedCents, 14000);
  f.session.payment_intent.latest_charge.amount_refunded = 7000;
  f.session.payment_intent.latest_charge.refunded = false;
  f.page.data[0].amount = 7000;
  assert.equal(R.verify(f.session, f.checkout, f.page, { now: f.now }).returnedCents, 7000);
});
test('native inspection refuses pending, disputed, unknown, cross-charge/mode and altered original-fee evidence', () => {
  for (const change of [
    (f) => (f.page.data[0].status = 'pending'),
    (f) => (f.page.data[0].status = 'failed'),
    (f) => (f.page.has_more = true),
    (f) => f.page.data.push({ ...f.page.data[0] }),
    (f) => (f.page.data[0].charge = 'ch_other'),
    (f) => (f.page.data[0].payment_intent = 'pi_other'),
    (f) => (f.page.data[0].currency = 'usd'),
    (f) => (f.page.data[0].amount = 13999),
    (f) => (f.page.data[0].created += 86400),
    (f) => (f.session.livemode = true),
    (f) => (f.session.metadata.feeHash = 'changed'),
    (f) => (f.session.payment_intent.latest_charge.disputed = true),
    (f) => (f.session.payment_intent.latest_charge.captured = false),
    (f) => (f.session.payment_intent.latest_charge.amount_captured = 7000),
    (f) => (f.session.payment_intent.transfer_data = { destination: 'acct_other' }),
    (f) => (f.session.payment_intent.on_behalf_of = 'acct_other'),
    (f) => (f.session.payment_intent.application_fee_amount = 100),
    (f) => (f.session.payment_intent.latest_charge.application_fee = 'fee_other'),
    (f) => (f.session.payment_intent.latest_charge.source_transfer = 'tr_other'),
    (f) => (f.session.payment_intent.latest_charge.refunded = false),
    (f) => (f.page.data = [])
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => R.verify(f.session, f.checkout, f.page, { now: f.now }), { status: 409 });
  }
});
