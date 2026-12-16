'use strict';
// Read-only provider evidence. Never requests a refund or changes fee/standing records.
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  S = require('./membership-stripe'),
  Returns = require('./membership-excess-returns');
const grants = ['membership-finance'];
function verify(session, checkout, page, { mode = 'test', now = Date.now() } = {}) {
  const status = S.verifySession(session, checkout, { mode }),
    charge = session.payment_intent?.latest_charge;
  if (
    !status.reviewRequired ||
    charge.disputed !== false ||
    charge.amount_captured !== checkout.totalCents ||
    session.payment_intent.transfer_data ||
    session.payment_intent.transfer_group ||
    session.payment_intent.on_behalf_of ||
    session.payment_intent.application ||
    (session.payment_intent.application_fee_amount ?? 0) !== 0 ||
    charge.transfer ||
    charge.source_transfer ||
    charge.on_behalf_of ||
    charge.application ||
    charge.application_fee ||
    (charge.application_fee_amount ?? 0) !== 0 ||
    !Number.isSafeInteger(charge.created) ||
    charge.created <= 0 ||
    charge.created * 1000 > now + 60000 ||
    !Number.isSafeInteger(charge.amount_refunded) ||
    charge.amount_refunded <= 0 ||
    charge.amount_refunded > charge.amount ||
    !Array.isArray(page?.data) ||
    page.has_more !== false ||
    !page.data.length ||
    page.data.length > 20
  )
    M.fail(409, 'Completed duplicate refund evidence needs provider reconciliation.');
  const ids = new Set(),
    refunds = [];
  let total = 0;
  for (const item of page.data) {
    if (
      !/^re_[A-Za-z0-9]+$/.test(item?.id || '') ||
      ids.has(item.id) ||
      item.status !== 'succeeded' ||
      item.currency !== 'aud' ||
      (typeof item.charge === 'string' ? item.charge : item.charge?.id) !== charge.id ||
      (typeof item.payment_intent === 'string' ? item.payment_intent : item.payment_intent?.id) !==
        session.payment_intent.id ||
      !Number.isSafeInteger(item.amount) ||
      item.amount <= 0 ||
      !Number.isSafeInteger(item.created) ||
      item.created < charge.created ||
      item.created * 1000 > now + 60000 ||
      (typeof item.livemode === 'boolean' && !S.modeMatches(item.livemode, mode))
    )
      M.fail(409, 'Every refund must be a verified completed return of the same original charge.');
    ids.add(item.id);
    total += item.amount;
    refunds.push({
      refundId: item.id,
      amountCents: item.amount,
      returnedAt: new Date(item.created * 1000).toISOString(),
      status: 'succeeded'
    });
  }
  if (
    !Number.isSafeInteger(total) ||
    total !== charge.amount_refunded ||
    total > checkout.totalCents ||
    charge.refunded !== (total === checkout.totalCents)
  )
    M.fail(409, 'Provider refund totals differ from their charge evidence.');
  return {
    sessionId: session.id,
    reference: session.payment_intent.id,
    chargeId: charge.id,
    sourceTotalCents: checkout.totalCents,
    receivedAt: new Date(charge.created * 1000).toISOString(),
    returnedCents: total,
    refunds: refunds.sort((a, b) => a.refundId.localeCompare(b.refundId))
  };
}
async function context(db, tx, actor, applicationId, mode, now) {
  await Store.requireAccess(db, actor, grants, tx);
  const checkout = (await tx.get(db.doc('_membershipStripeCheckouts/' + applicationId))).data(),
    app = (await tx.get(db.doc('membershipApplications/' + applicationId))).data();
  if (
    !checkout ||
    checkout.target ||
    checkout.mode !== mode ||
    !/^cs_(test_|live_)?[A-Za-z0-9_]+$/.test(checkout.sessionId || '') ||
    checkout.applicationId !== applicationId ||
    !M.validId(checkout.attemptId) ||
    !M.validId(checkout.uid) ||
    checkout.uid !== app?.applicantUid ||
    !app?.feeSnapshot ||
    !Number.isSafeInteger(checkout.totalCents) ||
    app.state !== 'approved' ||
    !M.validId(app.membershipId) ||
    !M.validId(app.applicantPersonId) ||
    checkout.feeHash !== E.hash(app.feeSnapshot) ||
    checkout.totalCents !== app.feeSnapshot.totalCents ||
    checkout.totalCents <= 0
  )
    M.fail(
      409,
      'A retained original checkout and independently paid approved application are required.'
    );
  const allocations = await tx.get(
    db
      .collection('_membershipPaymentAllocations')
      .where('applicationId', '==', applicationId)
      .limit(81)
  );
  if (!allocations.size || allocations.size > 80)
    M.fail(409, 'Original membership fee allocations need financial review.');
  let total = 0;
  const references = new Set();
  for (const doc of allocations.docs) {
    const a = doc.data();
    if (
      a.applicationId !== applicationId ||
      a.membershipId !== app.membershipId ||
      a.personId !== app.applicantPersonId ||
      !/^[a-f0-9]{64}$/.test(a.referenceId || '') ||
      !require('./membership-payment-methods').manual(a.method) ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents <= 0
    )
      M.fail(409, 'Only independently settled manual original fees are supported in this review.');
    total += a.amountCents;
    references.add(a.referenceId);
  }
  if (total !== checkout.totalCents || references.size !== 1)
    M.fail(409, 'The separate original fee must already be fully verified.');
  const primaryReferenceId = [...references][0],
    primary = await Returns.context(db, tx, primaryReferenceId, now, { allowStandalone: false });
  return {
    checkout,
    primaryReferenceId,
    token: E.hash([checkout, app, allocations.docs.map((d) => [d.id, d.data()]), primary.token])
  };
}
async function inspect(
  db,
  actor,
  stripe,
  v,
  {
    enabled = process.env.MWA_MEMBERSHIP_STRIPE_EXCESS_REVIEW_ENABLED === 'true',
    stripeEnabled = false,
    mode = 'test',
    now = Date.now()
  } = {}
) {
  await Store.requireAccess(db, actor, grants);
  if (!enabled || !stripeEnabled || !stripe || !['test', 'live'].includes(mode))
    M.fail(503, 'Stripe excess-return inspection is not enabled.');
  if (
    !M.validId(v?.applicationId) ||
    v.applicationId.startsWith('rn_') ||
    v.applicationId.startsWith('ri_')
  )
    M.fail(400, 'Choose an original paid Ordinary application.');
  const c = await db.runTransaction((tx) => context(db, tx, actor, v.applicationId, mode, now));
  let session, page;
  try {
    session = await stripe.checkout.sessions.retrieve(c.checkout.sessionId, {
      expand: ['payment_intent.latest_charge']
    });
    // Validate the retained checkout before using its native charge identifier in another read.
    S.verifySession(session, c.checkout, { mode });
    if (!session.payment_intent?.latest_charge?.id)
      M.fail(409, 'A completed original charge is required.');
    page = await stripe.refunds.list({
      charge: session.payment_intent.latest_charge.id,
      limit: 21
    });
  } catch (e) {
    if (e.status === 409) throw e;
    M.fail(503, 'Provider evidence could not be verified. Try again later.');
  }
  const proof = verify(session, c.checkout, page, { mode, now }),
    referenceId = E.hash(['stripe', mode, proof.reference]);
  return db.runTransaction(async (tx) => {
    const current = await context(db, tx, actor, v.applicationId, mode, now);
    if (current.token !== c.token)
      M.fail(
        409,
        'Financial authority, original fees or checkout evidence changed. Inspect again.'
      );
    const ref = await tx.get(db.doc('_membershipPaymentReferences/' + referenceId)),
      allocations = await tx.get(
        db
          .collection('_membershipPaymentAllocations')
          .where('referenceId', '==', referenceId)
          .limit(1)
      );
    if (!allocations.empty)
      M.fail(
        409,
        'This Stripe payment already has financial history; do not treat allocated principal as excess.'
      );
    let recorded = false,
      caseId = null;
    if (ref.exists) {
      const existing = await require('./membership-stripe-excess-records').stored(
        db,
        tx,
        referenceId,
        ref.data()
      );
      if (
        E.hash(existing.proof.providerProof) !== E.hash(proof) ||
        existing.proof.primaryReferenceId !== c.primaryReferenceId
      )
        M.fail(409, 'Recorded native evidence differs from the current provider return.');
      recorded = true;
      caseId = existing.result.caseId;
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.stripe_excess_inspected',
      userId: actor.uid,
      applicationId: v.applicationId,
      referenceId,
      timestamp: new Date(now).toISOString()
    });
    return {
      ...proof,
      referenceId,
      primaryReferenceId: c.primaryReferenceId,
      mode,
      checkedAt: new Date(now).toISOString(),
      inspectionOnly: true,
      recorded,
      caseId,
      reviewToken: E.hash([actor.uid, proof, current.token]),
      recordEnabled: require('./membership-stripe-excess-records').enabled(),
      requiresAccountsReconciliation: true
    };
  });
}
module.exports = { verify, inspect, context };
