'use strict';
const M = require('./community-identity'),
  Model = require('./my-mwa-model'),
  Store = require('./my-mwa-store');
async function handle(
  req,
  res,
  {
    db,
    getAuth,
    origins,
    getAppCheck = () => require('firebase-admin/app-check').getAppCheck(),
    gatewayConfig,
    allowPasswordLogin = false,
    allowPayments = false,
    allowEmailCode = false,
    emailCode = {},
    stripe,
    paymentOptions
  }
) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) M.fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      M.fail(403, 'Use the MWA website and JSON requests.');
    if (req.method === 'POST' && Buffer.byteLength(JSON.stringify(req.body || {})) > 12000)
      M.fail(413, 'Profile submission is too large.');
    const appToken = req.get('X-Firebase-AppCheck');
    if (!appToken) M.fail(401, 'Website verification is required.');
    try {
      await getAppCheck().verifyToken(appToken);
    } catch {
      M.fail(401, 'Website verification failed. Refresh and try again.');
    }
    const path = req.path.replace(/^\/api\/my-mwa/, '').replace(/\/$/, '') || '/';
    if (
      (path.startsWith('/payment/') ||
        path.startsWith('/reinstatement/payment/') ||
        path.startsWith('/renewal/payment/')) &&
      !allowPayments
    )
      M.fail(404, 'Use the dedicated membership payment service.');
    if (path === '/mobile-password' && !allowPasswordLogin)
      M.fail(404, 'Use the dedicated community credential service.');
    if (path.startsWith('/email-code/') && !allowEmailCode)
      M.fail(404, 'Use the dedicated email code service.');
    if (path === '/password-login' && req.method === 'POST') {
      if (!allowPasswordLogin) M.fail(404, 'My MWA action not found.');
      return res.json(
        await require('./community-password').login(db, getAuth(), req.body || {}, {
          apiKey: gatewayConfig?.apiKey,
          enabled: gatewayConfig?.enabled,
          fetchImpl: gatewayConfig?.fetchImpl,
          network: require('./clientIp').extractClientIp(req, { fallback: '' })
        })
      );
    }
    // Signed out by design: the in-person code and the new mailbox are the proof.
    if (path.startsWith('/recovery/')) {
      if (!allowEmailCode) M.fail(404, 'Use the dedicated email code service.');
      if (req.method !== 'POST') M.fail(405, 'Use POST.');
      const Approval = require('./community-contact-approval'),
        options = {
          ...emailCode,
          network: require('./clientIp').extractClientIp(req, { fallback: '' })
        };
      if (path === '/recovery/start')
        return res.json(await Approval.start(db, req.body || {}, options));
      if (path === '/recovery/confirm')
        return res.json(await Approval.finish(db, getAuth(), req.body || {}, options));
      M.fail(404, 'My MWA action not found.');
    }
    if (path === '/card/verify' && req.method === 'POST')
      return res.json(
        await require('./membership-card').verify(db, req.body || {}, {
          network: require('./clientIp').extractClientIp(req, { fallback: '' })
        })
      );
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!bearer) M.fail(401, 'Sign in to My MWA.');
    let token, user;
    try {
      token = await getAuth().verifyIdToken(bearer[1], true);
      user = await getAuth().getUser(token.uid);
    } catch {
      M.fail(401, 'Sign in again to continue.');
    }
    if (path.startsWith('/email-code/')) {
      if (req.method !== 'POST') M.fail(405, 'Use POST.');
      const account = Model.emailCodeIdentity(token, user),
        Code = require('./community-email-code');
      await Store.limit(db, account.uid);
      if (path === '/email-code/send')
        return res.json(
          await Code.send(db, account, req.body || {}, {
            ...emailCode,
            network: require('./clientIp').extractClientIp(req, { fallback: '' })
          })
        );
      if (path === '/email-code/confirm')
        return res.json(await Code.confirm(db, getAuth(), account, req.body || {}, emailCode));
      M.fail(404, 'My MWA action not found.');
    }
    const who = Model.identity(token, user, {
      recent: [
        '/activate',
        '/link-mobile',
        '/credential-ready',
        '/contact-assistance',
        '/email-contact/prepare',
        '/email-contact/complete',
        '/mobile-password',
        '/mobile-change/prepare',
        '/mobile-change/complete'
      ].includes(path)
    });
    await Store.limit(db, who.uid);
    if (path === '/mobile-password' && req.method === 'POST')
      return res.json(
        await require('./community-mobile-password').change(
          db,
          getAuth(),
          { ...who, provider: token.firebase?.sign_in_provider, authTime: token.auth_time },
          req.body || {},
          { network: require('./clientIp').extractClientIp(req, { fallback: '' }) }
        )
      );
    if (
      path.startsWith('/payment/') ||
      path.startsWith('/reinstatement/payment/') ||
      path.startsWith('/renewal/payment/')
    ) {
      if (!allowPayments) M.fail(404, 'Use the dedicated membership payment service.');
      if (req.method !== 'POST') M.fail(405, 'Use POST.');
      if (!stripe) M.fail(503, 'Membership Stripe payments are not enabled.');
      if (path === '/renewal/payment/checkout')
        return res.json(
          await require('./membership-stripe').checkout(db, who, stripe, {
            ...paymentOptions,
            renewal: true
          })
        );
      if (path === '/renewal/payment/reconcile')
        return res.json(
          await require('./membership-stripe').reconcileOwner(db, who, stripe, {
            ...paymentOptions,
            renewal: true
          })
        );
      if (path === '/reinstatement/payment/checkout')
        return res.json(
          await require('./membership-reinstatement-stripe').checkout(
            db,
            who,
            stripe,
            paymentOptions
          )
        );
      if (path === '/reinstatement/payment/reconcile')
        return res.json(
          await require('./membership-reinstatement-stripe').reconcile(
            db,
            who,
            stripe,
            paymentOptions
          )
        );
      if (path === '/payment/checkout')
        return res.json(
          await require('./membership-stripe').checkout(db, who, stripe, paymentOptions)
        );
      if (path === '/payment/reconcile')
        return res.json(
          await require('./membership-stripe').reconcileOwner(db, who, stripe, paymentOptions)
        );
      M.fail(404, 'Payment action not found.');
    }
    if (path.startsWith('/email-contact/') && req.body?.accountUid !== who.uid)
      M.fail(409, 'Your session changed. Sign in again before changing contacts.');
    if (path === '/email-contact/prepare' && req.method === 'POST')
      return res.json(
        await require('./community-email-contact').prepare(db, getAuth(), who, req.body || {})
      );
    if (path === '/email-contact/complete' && req.method === 'POST')
      return res.json(
        await require('./community-email-contact').complete(db, getAuth(), who, req.body || {})
      );
    if (path === '/card' && req.method === 'POST')
      return res.json(await require('./membership-card').issue(db, who, req.body || {}));
    if (path === '/activity' && req.method === 'GET')
      return res.json(await require('./my-mwa-activity').list(db, who, req.query || {}));
    if (path === '/reciting' && req.method === 'GET')
      return res.json(await require('./reciters-own').list(db, who, req.query || {}));
    if (path === '/reciting' && req.method === 'POST')
      return res.json(await require('./reciters-own').answer(db, who, req.body || {}));
    if (path === '/volunteering' && req.method === 'GET')
      return res.json(await require('./volunteers-own').list(db, who, req.query || {}));
    if (path === '/volunteering' && req.method === 'POST')
      return res.json(await require('./volunteers-own').change(db, who, req.body || {}));
    if (path.startsWith('/volunteer-calls/')) {
      const get = req.method === 'GET';
      return res.json(
        await require('./volunteers-own').run(
          db,
          who,
          path.slice('/volunteer-calls'.length),
          get,
          (get ? req.query : req.body) || {}
        )
      );
    }
    if (path === '/history' && req.method === 'GET')
      return res.json(await require('./my-mwa-history').list(db, who, req.query || {}));
    if (path === '/receipts' && req.method === 'GET')
      return res.json(await require('./membership-receipts').own(db, who));
    if (path === '/receipt-pdf' && req.method === 'POST')
      return res.json(await require('./membership-receipts').ownPdf(db, who, req.body || {}));
    if (path === '/session' && req.method === 'GET') return res.json(await Store.session(db, who));
    if (path === '/activate' && req.method === 'POST')
      return res.json(await Store.activate(db, who, req.body || {}));
    if (path === '/contact-assistance' && req.method === 'POST')
      return res.json(await Store.requestAssistance(db, who, req.body || {}));
    if (path === '/link-mobile' && req.method === 'POST')
      return res.json(await Store.linkMobile(db, who));
    if (path === '/mobile-change/prepare' && req.method === 'POST')
      return res.json(await require('./community-contact-change').prepareMobile(db, who));
    if (path === '/mobile-change/complete' && req.method === 'POST')
      return res.json(
        await require('./community-contact-change').completeMobile(db, getAuth(), who)
      );
    if (path === '/membership-claim' && req.method === 'POST')
      return res.json(await require('./community-identity-link').claim(db, who, req.body || {}));
    if (path === '/membership-reclaim' && req.method === 'POST')
      return res.json(await require('./community-identity-link').reclaim(db, who, req.body || {}));
    if (path === '/credential-ready' && req.method === 'POST')
      return res.json(await Store.credentialReady(db, who));
    if (path === '/referrer-search' && req.method === 'POST')
      return res.json(await require('./membership-application').search(db, who, req.body?.query));
    if (path === '/reinstatement' && req.method === 'POST')
      return res.json(await require('./membership-reinstatement').submit(db, who, req.body || {}));
    if (path === '/privacy-notice' && req.method === 'GET')
      return res.json(await require('./membership-privacy-notice').current(db));
    if (path === '/application-draft' && req.method === 'GET')
      return res.json(await require('./membership-application-lifecycle').getDraft(db, who));
    if (path === '/application-draft' && req.method === 'POST')
      return res.json(
        await require('./membership-application-lifecycle').saveDraft(db, who, req.body || {})
      );
    if (path === '/application/withdraw' && req.method === 'POST')
      return res.json(
        await require('./membership-application-lifecycle').withdraw(db, who, req.body || {})
      );
    if (path === '/application' && req.method === 'POST')
      return res.json(await require('./membership-application').submit(db, who, req.body || {}));
    M.fail(404, 'My MWA action not found.');
  } catch (error) {
    return res
      .status(error.status || 503)
      .json({ error: error.status ? error.message : 'My MWA is temporarily unavailable.' });
  }
}
module.exports = { handle };
