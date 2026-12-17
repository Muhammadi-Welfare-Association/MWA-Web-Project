'use strict';
const { onRequest } = require('firebase-functions/v2/https'),
  { onSchedule } = require('firebase-functions/v2/scheduler'),
  { defineSecret } = require('firebase-functions/params'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth');
const key = defineSecret('MWA_MEMBERSHIP_STRIPE_SECRET_KEY'),
  signing = defineSecret('MWA_MEMBERSHIP_STRIPE_WEBHOOK_SECRET');
const { configuration } = require('./membership-payment-config');
function client(options) {
  const value = key.value();
  if (!new RegExp('^(rk|sk)_' + options.mode + '_').test(value))
    throw Error('Membership Stripe key mode mismatch');
  return new (require('stripe'))(value, { apiVersion: '2026-10-28.endive', maxNetworkRetries: 2 });
}
const origins = new Set([
  'https://refreshed.muhammadiwelfare.org.au',
  'https://mwa-community-web.web.app',
  'https://mwa-community-web.firebaseapp.com',
  'http://localhost:5174',
  'http://127.0.0.1:5174'
]);
exports.membershipPaymentApi = onRequest(
  {
    region: 'australia-southeast1',
    maxInstances: 2,
    concurrency: 10,
    timeoutSeconds: 60,
    secrets: [key]
  },
  async (req, res) => {
    const origin = req.get('Origin');
    res.set('Cache-Control', 'no-store');
    if (origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Firebase-AppCheck');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.status(origins.has(origin) ? 204 : 403).end();
    const own =
        /^\/api\/my-mwa\/(?:(?:reinstatement|renewal)\/)?payment\/(checkout|reconcile)$/.test(
          req.path
        ),
      admin =
        /^\/api\/membership\/(?:payments(?:\/(historical-late-preview|historical-late-record|stripe-excess-record|stripe-excess-inspect|duplicate-receipt-preview|duplicate-receipt-certify|excess-returns|excess-return-preview|excess-return-record|verify-manual|close-stripe|fee-review-preview|fee-review|renewals|renewal-preview|renewal-issue|renewal-reviews|renewal-dues|daily-dues-members|daily-dues-preview|manual-preview|holds|hold-propose|hold-decide|hold-note|hold-phoned|hold-end|late-fee-waiver-preview|late-fee-waiver))?|reinstatements(?:\/(preview|issue|verify-manual|close-stripe|approve))?)$/.test(
          req.path
        );
    const guest = /^\/api\/membership-fee\/(find|open|checkout|status)$/.test(req.path);
    if (guest && process.env.MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED !== 'true')
      return res.status(503).json({ error: 'Online membership fee payment is not available yet.' });
    if (!own && !admin && !guest)
      return res.status(404).json({ error: 'Payment action not found.' });
    try {
      const needsStripe =
          own ||
          (guest && /\/(checkout|status)$/.test(req.path)) ||
          req.path.endsWith('/close-stripe') ||
          /\/hold-(propose|decide)$/.test(req.path) ||
          req.path.endsWith('/stripe-excess-inspect') ||
          req.path.endsWith('/stripe-excess-record'),
        stripeEnabled = needsStripe && process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true',
        options = stripeEnabled ? configuration() : {},
        stripe = stripeEnabled ? client(options) : null;
      const args = {
        db: getFirestore(),
        getAuth,
        origins,
        allowPayments: true,
        paymentOptions: {
          ...options,
          enabled: stripeEnabled,
          ...(own && origins.has(origin) ? { site: origin } : {})
        },
        stripe
      };
      if (guest) return require('./membership-guest-payments').handle(req, res, args);
      return require(own ? './my-mwa-api' : './membership-api').handle(req, res, args);
    } catch {
      return res.status(503).json({ error: 'Membership payment service is not configured.' });
    }
  }
);
exports.membershipStripeWebhook = onRequest(
  { region: 'australia-southeast1', maxInstances: 2, timeoutSeconds: 30, secrets: [key, signing] },
  async (req, res) => {
    if (process.env.MWA_MEMBERSHIP_STRIPE_ENABLED !== 'true') return res.status(503).end();
    try {
      const options = configuration();
      return require('./membership-payment-events').webhook(req, res, {
        db: getFirestore(),
        stripe: client(options),
        secret: signing.value(),
        enabled: true,
        ...options
      });
    } catch {
      return res.status(503).end();
    }
  }
);
exports.membershipPaymentWorker = onSchedule(
  {
    region: 'australia-southeast1',
    schedule: 'every 2 minutes',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    secrets: [key]
  },
  () =>
    require('./membership-alerts').track(getFirestore(), 'card-payments', async () => {
      if (process.env.MWA_MEMBERSHIP_STRIPE_ENABLED !== 'true') return { disabled: true };
      const options = configuration();
      if (require('./membership-guest-payments').flag())
        await require('./membership-guest-payments')
          .cleanup(getFirestore())
          .catch(() => {});
      return require('./membership-payment-events').run(getFirestore(), client(options), options);
    })
);
