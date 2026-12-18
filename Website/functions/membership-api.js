'use strict';
const { resolveAdmin } = require('./moduleAccess');
const Store = require('./community-store');
const { fail } = require('./community-identity');
async function handle(
  req,
  res,
  {
    db,
    getAuth,
    origins,
    allowImportUpload = false,
    allowPayments = false,
    allowExport = false,
    recoveryKey,
    stripe,
    paymentOptions
  }
) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      fail(403, 'Use the MWA website and JSON requests.');
    if (
      req.method === 'POST' &&
      Buffer.byteLength(JSON.stringify(req.body || {})) > (allowImportUpload ? 3000000 : 500000)
    )
      fail(413, 'Preview upload is too large.');
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!bearer) fail(401, 'Admin sign-in required.');
    let token;
    try {
      token = await getAuth().verifyIdToken(bearer[1], true);
    } catch {
      fail(401, 'Your session expired. Sign in again.');
    }
    const current = await resolveAdmin(db, token.uid, token);
    if (!current) fail(403, 'Explicit membership access is required.');
    const actor = { ...current, token },
      path = req.path.replace(/^\/api\/membership/, '').replace(/\/$/, '') || '/';
    if (
      /^\/import-staging\/(row-preview|row-commit|batch-preview|batch-commit|error-workbook|corrections-preview|corrections-commit|people-decide|people-correct|people-keep|people-confirm)$/.test(
        path
      ) &&
      !allowImportUpload
    )
      fail(404, 'Use the dedicated membership import service.');
    if ((path.startsWith('/payments') || path.startsWith('/reinstatements')) && !allowPayments)
      fail(404, 'Use the dedicated membership payment service.');
    if (path === '/exports' && !allowExport)
      fail(404, 'Use the dedicated membership export service.');
    if (path === '/exports' && req.method === 'POST')
      return res.json(await require('./membership-export').generate(db, actor, req.body || {}));
    if (path === '/profiles/preview' && req.method === 'POST')
      return res.json(await require('./community-profile').preview(db, actor, req.body || {}));
    if (path === '/profiles/commit' && req.method === 'POST')
      return res.json(await require('./community-profile').commit(db, actor, req.body || {}));
    if (path === '/privacy-notice' && req.method === 'GET')
      return res.json(await require('./membership-privacy-notice').list(db, actor));
    if (path === '/privacy-notice' && req.method === 'POST')
      return res.json(
        await require('./membership-privacy-notice').publish(db, actor, req.body || {})
      );
    if (path === '/benefits' && req.method === 'GET')
      return res.json(await require('./membership-benefits').list(db, actor));
    if (path === '/benefits' && req.method === 'POST')
      return res.json(await require('./membership-benefits').save(db, actor, req.body || {}));
    if (path === '/reports/view' && req.method === 'POST')
      return res.json(await require('./membership-report-lists').view(db, actor, req.body || {}));
    if (path === '/reports/download' && req.method === 'POST')
      return res.json(
        await require('./membership-report-lists').download(db, actor, req.body || {})
      );
    if (path === '/dashboard' && req.method === 'GET')
      return res.json(await require('./membership-dashboard').view(db, actor));
    if (path === '/reports' && req.method === 'GET') {
      if (req.query?.scope !== 'drive')
        throw Object.assign(Error('Choose a supported report.'), { status: 400 });
      return res.json(await require('./membership-campaigns').report(db, actor));
    }
    if (path === '/drive/campaigns' && req.method === 'GET')
      return res.json(await require('./membership-campaigns').list(db, actor));
    const campaign = /^\/drive\/campaigns\/(preview|prepare|reminder|confirm|cancel)$/.exec(path);
    if (campaign && req.method === 'POST')
      return res.json(
        await require('./membership-campaigns')[campaign[1]](db, actor, req.body || {})
      );
    if (path === '/drive/history' && req.method === 'GET')
      return res.json(await require('./membership-drive').history(db, actor, req.query || {}));
    if (path === '/drive' && req.method === 'GET')
      return res.json(await require('./membership-drive').list(db, actor, req.query?.after));
    if (path === '/drive/record' && req.method === 'POST')
      return res.json(await require('./membership-drive').save(db, actor, req.body || {}));
    if (path === '/reinstatements' && req.method === 'GET')
      return res.json(
        await require('./membership-reinstatement').list(db, actor, req.query?.after)
      );
    if (path === '/reinstatements/preview' && req.method === 'POST')
      return res.json(
        await require('./membership-reinstatement').preview(db, actor, req.body || {})
      );
    if (path === '/reinstatements/issue' && req.method === 'POST')
      return res.json(await require('./membership-reinstatement').issue(db, actor, req.body || {}));
    if (path === '/reinstatements/approve' && req.method === 'POST')
      return res.json(
        await require('./membership-reinstatement').approve(db, actor, req.body || {})
      );
    if (path === '/reinstatements/verify-manual' && req.method === 'POST') {
      if (!req.body?.applicationId?.startsWith('ri_')) fail(400, 'Choose a reinstatement request.');
      return res.json(
        await require('./membership-payment-store').verifyManual(db, actor, req.body)
      );
    }
    if (path === '/reinstatements/close-stripe' && req.method === 'POST') {
      if (!stripe || !req.body?.applicationId?.startsWith('ri_'))
        fail(409, 'Choose a configured reinstatement checkout.');
      return res.json(
        await require('./membership-stripe').closeUnpaid(
          db,
          actor,
          stripe,
          req.body.applicationId,
          paymentOptions
        )
      );
    }
    if (path === '/payments/historical-late-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-historical-late-settlement').preview(db, actor, req.body || {})
      );
    if (path === '/payments/historical-late-record' && req.method === 'POST')
      return res.json(
        await require('./membership-historical-late-settlement').record(db, actor, req.body || {})
      );
    if (path === '/payments/stripe-excess-record' && req.method === 'POST') {
      const Native = require('./membership-stripe-excess-records');
      return res.json(
        await Native.record(db, actor, stripe, req.body || {}, {
          ...paymentOptions,
          stripeEnabled: paymentOptions?.enabled === true,
          enabled: Native.enabled()
        })
      );
    }
    if (path === '/payments/stripe-excess-inspect' && req.method === 'POST')
      return res.json(
        await require('./membership-stripe-excess-review').inspect(
          db,
          actor,
          stripe,
          req.body || {},
          {
            ...paymentOptions,
            stripeEnabled: paymentOptions?.enabled === true,
            enabled: process.env.MWA_MEMBERSHIP_STRIPE_EXCESS_REVIEW_ENABLED === 'true'
          }
        )
      );
    if (path === '/payments/duplicate-receipt-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-duplicate-receipts').preview(db, actor, req.body || {})
      );
    if (path === '/payments/duplicate-receipt-certify' && req.method === 'POST')
      return res.json(
        await require('./membership-duplicate-receipts').certify(db, actor, req.body || {})
      );
    if (path === '/payments/excess-returns' && req.method === 'GET')
      return res.json(
        await require('./membership-excess-returns').list(db, actor, req.query?.after)
      );
    if (path === '/payments/excess-return-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-excess-returns').preview(db, actor, req.body || {})
      );
    if (path === '/payments/excess-return-record' && req.method === 'POST')
      return res.json(
        await require('./membership-excess-returns').record(db, actor, req.body || {})
      );
    if (path === '/payments/manual-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-payment-store').previewManual(db, actor, req.body || {})
      );
    if (path === '/payments/late-fee-waiver-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-daily-settlement').waiverPreview(db, actor, req.body || {})
      );
    if (path === '/payments/late-fee-waiver' && req.method === 'POST')
      return res.json(
        await require('./membership-daily-settlement').recordWaiver(db, actor, req.body || {})
      );
    if (path === '/payments/daily-dues-members' && req.method === 'GET')
      return res.json(await require('./membership-late-fees').members(db, actor, req.query?.after));
    if (path === '/payments/daily-dues-preview' && req.method === 'GET')
      return res.json(
        await require('./membership-late-fees').preview(db, actor, {
          membershipId: req.query?.membershipId
        })
      );
    if (path === '/payments/renewal-dues' && req.method === 'GET')
      return res.json(
        await require('./membership-renewal-payments').pending(db, actor, req.query?.after)
      );
    if (path === '/payments/renewal-reviews' && req.method === 'GET')
      return res.json(
        await require('./membership-renewal-automation').reviews(db, actor, req.query?.after)
      );
    if (path === '/payments/renewals' && req.method === 'GET')
      return res.json(
        await require('./membership-renewal-billing').list(db, actor, req.query?.after)
      );
    if (path === '/payments/renewal-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-renewal-billing').preview(db, actor, req.body || {})
      );
    if (path === '/payments/renewal-issue' && req.method === 'POST')
      return res.json(
        await require('./membership-renewal-billing').issue(db, actor, req.body || {})
      );
    if (path === '/payments/fee-review-preview' && req.method === 'POST')
      return res.json(
        await require('./membership-fee-rollover').preview(db, actor, req.body || {})
      );
    if (path === '/payments/fee-review' && req.method === 'POST')
      return res.json(await require('./membership-fee-rollover').issue(db, actor, req.body || {}));
    if (path === '/payments/close-stripe' && req.method === 'POST') {
      if (!stripe) fail(503, 'Stripe reconciliation is not configured.');
      return res.json(
        await require('./membership-stripe').closeUnpaid(
          db,
          actor,
          stripe,
          req.body?.applicationId,
          paymentOptions
        )
      );
    }
    const holds = {
      'GET /payments/holds': (H) => H.list(db, actor),
      'POST /payments/hold-propose': (H) =>
        H.propose(db, actor, stripe, req.body || {}, paymentOptions),
      'POST /payments/hold-decide': (H) =>
        H.decide(db, actor, stripe, req.body || {}, paymentOptions),
      'POST /payments/hold-note': (H) => H.addNote(db, actor, req.body || {}),
      'POST /payments/hold-phoned': (H) => H.phoned(db, actor, req.body || {}),
      'POST /payments/hold-end': (H) => H.allowEnd(db, actor, req.body || {})
    }[req.method + ' ' + path];
    if (holds) return res.json(await holds(require('./membership-payment-holds')));
    if (path === '/payments' && req.method === 'GET')
      return res.json(
        await require('./membership-payment-store').pending(db, actor, req.query?.after)
      );
    if (path === '/payments/verify-manual' && req.method === 'POST')
      return res.json(
        await require('./membership-payment-store').verifyManual(db, actor, req.body || {})
      );
    if (path === '/election-members' && req.method === 'GET')
      return res.json(await require('./membership-history').list(db, actor, req.query?.after));
    if (path === '/election-history' && req.method === 'POST')
      return res.json(await require('./membership-history').view(db, actor, req.body || {}));
    if (path === '/eligibility' && req.method === 'GET')
      return res.json(await require('./membership-eligibility').list(db, actor, req.query?.after));
    if (path === '/eligibility/preview' && req.method === 'POST')
      return res.json(await require('./membership-eligibility').preview(db, actor, req.body || {}));
    if (path === '/eligibility/review' && req.method === 'POST')
      return res.json(await require('./membership-eligibility').save(db, actor, req.body || {}));
    if (path === '/fee-settings' && req.method === 'GET')
      return res.json(await require('./membership-fees').read(db, actor));
    if (path === '/fee-settings' && req.method === 'POST')
      return res.json(await require('./membership-fees').save(db, actor, req.body || {}));
    if (path === '/import-staging/corrections-preview' && req.method === 'POST')
      return res.json(
        await require('./bulk-profile-corrections').preview(db, actor, req.body || {})
      );
    if (path === '/import-staging/corrections-commit' && req.method === 'POST')
      return res.json(
        await require('./bulk-profile-corrections').commit(db, actor, req.body || {})
      );
    const people = {
      '/import-staging/people-decide': 'decide',
      '/import-staging/people-correct': 'correct',
      '/import-staging/people-keep': 'keep',
      '/import-staging/people-confirm': 'finalise'
    }[path];
    if (people && req.method === 'POST')
      return res.json(await require('./import-people')[people](db, actor, req.body || {}));
    if (path === '/import-staging/error-workbook' && req.method === 'POST')
      return res.json(await require('./import-review-export').generate(db, actor, req.body || {}));
    if (path === '/import-staging/upload' && req.method === 'POST') {
      if (!allowImportUpload) fail(404, 'Use the dedicated workbook upload route.');
      return res
        .status(201)
        .json(await require('./import-staging').stage(db, actor, req.body || {}));
    }
    if (path === '/import-staging' && req.method === 'GET')
      return res.json(await require('./import-staging').list(db, actor, req.query?.after));
    if (path === '/import-staging/preview' && req.method === 'POST')
      return res.json(await require('./import-staging').get(db, actor, req.body?.jobId));
    if (path === '/import-staging/batch-preview' && req.method === 'POST')
      return res.json(
        await require('./import-historical-batch').preview(db, actor, req.body || {})
      );
    if (path === '/import-staging/batch-commit' && req.method === 'POST')
      return res.json(await require('./import-historical-batch').commit(db, actor, req.body || {}));
    if (path === '/import-staging/row-preview' && req.method === 'POST')
      return res.json(await require('./import-historical').preview(db, actor, req.body || {}));
    if (path === '/import-staging/row-commit' && req.method === 'POST')
      return res.json(await require('./import-historical').commit(db, actor, req.body || {}));
    if (path === '/historical-admissions' && req.method === 'GET')
      return res.json(await require('./import-admission').list(db, actor, req.query?.after));
    if (path === '/historical-admissions/preview' && req.method === 'POST')
      return res.json(await require('./import-admission').preview(db, actor, req.body || {}));
    if (path === '/historical-admissions/certify' && req.method === 'POST')
      return res.json(await require('./import-admission').certify(db, actor, req.body || {}));
    if (path === '/import-staging/discard' && req.method === 'POST')
      return res.json(await require('./import-staging').discard(db, actor, req.body || {}));
    if (path === '/claim-review/preview' && req.method === 'POST')
      return res.json(await require('./claim-review').preview(db, actor, req.body || {}));
    if (path === '/claim-review/decision' && req.method === 'POST')
      return res.json(
        await require('./claim-review').resolve(db, actor, req.body || {}, getAuth())
      );
    if (path === '/contact-approval/request' && req.method === 'POST')
      return res.json(
        await require('./community-contact-approval').request(db, actor, req.body || {})
      );
    if (path === '/contact-approval/decision' && req.method === 'POST')
      return res.json(
        await require('./community-contact-approval').decide(db, actor, req.body || {})
      );
    if (path === '/contact-approval/code' && req.method === 'POST') {
      if (recoveryKey === undefined) fail(404, 'Use the dedicated recovery code service.');
      return res.json(
        await require('./community-contact-approval').issue(db, actor, req.body || {}, {
          key: recoveryKey
        })
      );
    }
    if (path === '/claim-reviews' && req.method === 'GET')
      return res.json(await require('./membership-review').claims(db, actor, req.query?.after));
    if (path === '/applications' && req.method === 'GET')
      return res.json(
        await require('./membership-review').list(db, actor, req.query?.after, req.query?.show)
      );
    if (path === '/application/contact-email' && req.method === 'POST')
      return res.json(
        await require('./membership-applicant-emails').requestContact(db, actor, req.body || {})
      );
    if (path === '/application/referrer-search' && req.method === 'POST')
      return res.json(await require('./membership-review').findReferees(db, actor, req.body || {}));
    if (path === '/application/meeting' && req.method === 'POST')
      return res.json(await require('./membership-review').meeting(db, actor, req.body || {}));
    if (path === '/application/referral' && req.method === 'POST')
      return res.json(await require('./membership-review').referral(db, actor, req.body || {}));
    if (path === '/application/decision' && req.method === 'POST')
      return res.json(await require('./membership-review').decide(db, actor, req.body || {}));
    if (path === '/duplicates/preview' && req.method === 'POST')
      return res.json(await require('./community-merge').preview(db, actor, req.body || {}));
    if (path === '/duplicates/commit' && req.method === 'POST')
      return res.json(await require('./community-merge').commit(db, actor, req.body || {}));
    if (path === '/duplicates/recovery-preview' && req.method === 'POST')
      return res.json(
        await require('./community-merge').recoveryPreview(db, actor, req.body || {})
      );
    if (path === '/duplicates/recover' && req.method === 'POST')
      return res.json(await require('./community-merge').recover(db, actor, req.body || {}));
    const accountMerge = {
      'GET /duplicates/accounts': (A) => A.list(db, actor),
      'POST /duplicates/accounts/preview': (A) => A.preview(db, getAuth(), actor, req.body || {}),
      'POST /duplicates/accounts/request': (A) => A.request(db, getAuth(), actor, req.body || {}),
      'POST /duplicates/accounts/withdraw': (A) => A.withdraw(db, actor, req.body || {}),
      'POST /duplicates/accounts/decide': (A) => A.decide(db, getAuth(), actor, req.body || {}),
      'POST /duplicates/accounts/finish': (A) => A.finish(db, getAuth(), actor, req.body || {}),
      'POST /duplicates/accounts/undo-preview': (A) =>
        A.undoPreview(db, getAuth(), actor, req.body || {}),
      'POST /duplicates/accounts/undo-request': (A) =>
        A.undoRequest(db, getAuth(), actor, req.body || {}),
      'POST /duplicates/accounts/undo-decide': (A) =>
        A.undoDecide(db, getAuth(), actor, req.body || {})
    }[req.method + ' ' + path];
    if (accountMerge) return res.json(await accountMerge(require('./community-account-merge')));
    const mergeFees = {
      'GET /duplicates/fees': (F) => F.list(db, actor),
      'POST /duplicates/fees/decide': (F) => F.decide(db, actor, req.body || {}),
      'POST /duplicates/fees/returned': (F) => F.returned(db, actor, req.body || {})
    }[req.method + ' ' + path];
    if (mergeFees) return res.json(await mergeFees(require('./community-membership-merge-fees')));
    const followUp = {
      'GET /fee-follow-up': (F) => F.list(db, actor),
      'POST /fee-follow-up/call': (F) => F.recordCall(db, actor, req.body || {}),
      'POST /fee-follow-up/return-find': (F) => F.findReturn(db, actor, req.body || {}),
      'POST /fee-follow-up/return-start': (F) => F.startReturn(db, actor, req.body || {}),
      'POST /fee-follow-up/receipt': (F) => F.receipt(db, actor, req.body || {}),
      'POST /fee-follow-up/receipt-pdf': (F) => F.receiptPdf(db, actor, req.body || {}),
      'POST /fee-follow-up/receipt-handled': (F) => F.receiptHandled(db, actor, req.body || {}),
      'POST /fee-follow-up/standing-handled': (F) => F.standingHandled(db, actor, req.body || {})
    }[req.method + ' ' + path];
    if (followUp) return res.json(await followUp(require('./membership-fee-follow-up')));
    const invitations = {
      'GET /invitations': (I) => I.list(db, actor),
      'POST /invitations/send': (I) => I.confirm(db, actor, req.body || {}),
      'POST /invitations/call': (I) => I.recordCall(db, actor, req.body || {})
    }[req.method + ' ' + path];
    if (invitations) return res.json(await invitations(require('./membership-invitations')));
    const review = {
      'GET /people/review': () =>
        require('./community-review-queue').list(db, actor, { status: req.query.status }),
      'POST /people/review/action': () =>
        require('./community-review-queue').act(db, actor, req.body || {}),
      'POST /people/recording/catch-up-preview': () =>
        require('./community-recording').catchUpPreview(db, actor, req.body || {}),
      'POST /people/recording/catch-up': () =>
        require('./community-recording').catchUp(db, actor, req.body || {})
    }[req.method + ' ' + path];
    if (review) return res.json(await review());
    // Filters and searches are sent in the body so names never reach request logs.
    if (path === '/people/directory' && req.method === 'POST')
      return res.json(await require('./community-directory').list(db, actor, req.body || {}));
    if (path === '/people' && req.method === 'GET')
      return res.json(await Store.list(db, actor, req.query));
    // Searches are sent in the body so names never reach request logs.
    if (path === '/memberships/search' && req.method === 'POST')
      return res.json(await require('./membership-register').search(db, actor, req.body || {}));
    if (path === '/memberships/detail' && req.method === 'POST')
      return res.json(await require('./membership-register').detail(db, actor, req.body || {}));
    if (path === '/memberships/notes' && req.method === 'POST')
      return res.json(await require('./membership-profile').addNote(db, actor, req.body || {}));
    if (path === '/memberships/receipt-pdf' && req.method === 'POST')
      return res.json(await require('./membership-profile').receiptPdf(db, actor, req.body || {}));
    if (path === '/people' && req.method === 'POST')
      return res.status(201).json(await Store.createPerson(db, actor, req.body || {}));
    if (path === '/migration-preview' && req.method === 'POST')
      return res.json(await Store.migrationPreview(db, actor, req.body?.rows));
    if (path === '/source-review/list' && req.method === 'POST')
      return res.json(
        await require('./community-source-inventory').list(db, actor, req.body || {})
      );
    if (path === '/source-review/preview' && req.method === 'POST')
      return res.json(
        await require('./community-source-review').preview(db, actor, req.body || {})
      );
    if (path === '/source-review/save' && req.method === 'POST')
      return res.json(await require('./community-source-review').save(db, actor, req.body || {}));
    if (path === '/respondent-preview' && req.method === 'POST')
      return res.json(await Store.respondentPreview(db, actor, req.body?.respondentId));
    if (path === '/respondent-link' && req.method === 'POST')
      return res.json(await Store.bridgeRespondent(db, actor, req.body || {}));
    fail(404, 'Membership action not found.');
  } catch (error) {
    return res.status(error.status || 503).json({
      error: error.status ? error.message : 'Membership data is temporarily unavailable.'
    });
  }
}
module.exports = { handle };
