'use strict';
const M = require('./community-identity'),
  Service = require('./membership-stripe');
const TYPES = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.closed'
]);
async function webhook(req, res, { db, stripe, secret, enabled = false, mode = 'test' }) {
  res.set('Cache-Control', 'no-store');
  if (!enabled) return res.status(503).json({ error: 'Membership payments are not enabled.' });
  if (req.method !== 'POST') return res.status(405).end();
  if (!Buffer.isBuffer(req.rawBody) || req.rawBody.length > 800000) return res.status(400).end();
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, req.get('Stripe-Signature'), secret);
  } catch {
    return res.status(400).json({ error: 'Invalid signature.' });
  }
  if (!Service.modeMatches(event.livemode, mode))
    return res.status(400).json({ error: 'Wrong payment mode.' });
  if (!TYPES.has(event.type)) return res.status(200).json({ received: true });
  const object = event.data?.object;
  if (!M.validId(event.id) || !M.validId(object?.id)) return res.status(400).end();
  // Store only provider identifiers. Retrieve fresh provider evidence in the worker.
  try {
    await db.runTransaction(async (tx) => {
      const ref = db.doc('_membershipStripeEvents/' + event.id),
        old = await tx.get(ref);
      if (!old.exists)
        tx.create(ref, {
          type: event.type,
          objectId: object.id,
          mode,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: 0,
          receivedAt: new Date().toISOString()
        });
    });
    return res.json({ received: true });
  } catch {
    return res.status(503).json({ error: 'Retry delivery.' });
  }
}
async function resolveSession(stripe, event) {
  if (event.type.startsWith('checkout.session.'))
    return stripe.checkout.sessions.retrieve(event.objectId, {
      expand: ['payment_intent.latest_charge']
    });
  const chargeId = event.type.startsWith('charge.dispute.')
    ? (await stripe.disputes.retrieve(event.objectId)).charge
    : event.objectId;
  const charge = await stripe.charges.retrieve(
      typeof chargeId === 'string' ? chargeId : chargeId.id
    ),
    intent =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!intent) return null;
  const sessions = await stripe.checkout.sessions.list({ payment_intent: intent, limit: 2 });
  if (sessions.data.length !== 1) return null;
  return stripe.checkout.sessions.retrieve(sessions.data[0].id, {
    expand: ['payment_intent.latest_charge']
  });
}
async function processEvent(db, stripe, ref, options = {}) {
  const event = (await ref.get()).data();
  if (!event || event.status === 'complete') return;
  const session = await resolveSession(stripe, event);
  if (session?.metadata?.integration === Service.TAG) {
    const applicationId = session.metadata.applicationId;
    if (!M.validId(applicationId)) throw Error('Invalid application binding');
    const checkout = (await db.doc('_membershipStripeCheckouts/' + applicationId).get()).data();
    if (!checkout) throw Error('Membership checkout is not available');
    // Retain old-attempt evidence for review; never apply it to a later checkout.
    // A dispute two officers have not cleared puts the payment on hold again.
    const known =
      !event.type.startsWith('charge.dispute.') ||
      checkout.clearedDisputes?.includes(event.objectId);
    await Service.fulfill(
      db,
      applicationId,
      session,
      known ? checkout : { ...checkout, clearedDisputes: [] },
      options
    );
  }
  await ref.update({ status: 'complete', completedAt: new Date().toISOString() });
}
async function run(db, stripe, options = {}) {
  const now = options.now ?? Date.now(),
    rows = await db
      .collection('_membershipStripeEvents')
      .where('status', '==', 'pending')
      .where('nextAttemptAt', '<=', now)
      .orderBy('nextAttemptAt')
      .limit(25)
      .get();
  let complete = 0,
    failed = 0;
  for (const doc of rows.docs) {
    try {
      await processEvent(db, stripe, doc.ref, options);
      complete++;
    } catch {
      failed++;
      await doc.ref.update({
        attempts: (doc.data().attempts || 0) + 1,
        nextAttemptAt: now + Math.min(3600000, 60000 * 2 ** Math.min(doc.data().attempts || 0, 6)),
        lastAttemptAt: new Date(now).toISOString()
      });
    }
  }
  return { complete, failed };
}
module.exports = { webhook, run, processEvent, resolveSession, TYPES };
