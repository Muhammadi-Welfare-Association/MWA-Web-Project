const test = require('node:test'),
  assert = require('node:assert/strict');
const { deliver } = require('./bookingOutbox');
function fixture(v) {
  const ref = { get: async () => ({ data: () => v }), update: async (p) => Object.assign(v, p) };
  return {
    doc: () => ref,
    runTransaction: async (f) => f({ get: (r) => r.get(), update: (r, p) => r.update(p) })
  };
}
test('sent jobs cannot resend on retry; uncertain SMTP outcome is held for review', async () => {
  let v = { state: 'pending', nextAttempt: 0, delivery: {} },
    sent = 0;
  const db = fixture(v);
  await deliver(
    db,
    'id',
    async () => [{}],
    async () => {
      sent++;
      return { sent: true };
    }
  );
  await deliver(
    db,
    'id',
    async () => [{}],
    async () => {
      sent++;
      return { sent: true };
    }
  );
  assert.equal(sent, 1);
  assert.equal(v.state, 'sent');
  v = { state: 'pending', nextAttempt: 0, delivery: { 0: 'sending' } };
  await deliver(
    fixture(v),
    'id',
    async () => [{}],
    async () => {
      throw Error('must not resend');
    }
  );
  assert.equal(v.state, 'review');
});
test('unconfigured mail retries without marking delivery successful', async () => {
  const v = { state: 'pending', nextAttempt: 0, delivery: {} };
  await deliver(
    fixture(v),
    'id',
    async () => [{}],
    async () => ({ sent: false, reason: 'not-configured' })
  );
  assert.equal(v.state, 'pending');
  assert.equal(v.delivery[0], 'pending');
  assert.ok(v.nextAttempt > Date.now());
});

test('disabled notification policy is terminal suppression, never a successful send or retry', async () => {
  const v = { state: 'pending', nextAttempt: 0, delivery: {} };
  let calls = 0;
  await deliver(
    fixture(v),
    'id',
    async () => [{}],
    async () => {
      calls++;
      return { sent: false, suppressed: true };
    }
  );
  assert.equal(v.state, 'suppressed');
  assert.equal(v.delivery[0], 'suppressed');
  await deliver(
    fixture(v),
    'id',
    async () => [{}],
    async () => {
      calls++;
      return { sent: true };
    }
  );
  assert.equal(calls, 1);
});
