'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  R = require('./membership-reinstatement');
function provider() {
  return require('./membership-stripe');
}
async function hold(db, key, checkout, reason, session, detail = null) {
  const sessionId = session?.id || checkout.sessionId || null;
  await db.runTransaction(async (tx) => {
    const ref = db.doc('_membershipStripeCheckouts/' + key),
      current = (await tx.get(ref)).data(),
      requestRef = db.doc('membershipReinstatements/' + key.slice(3)),
      request = (await tx.get(requestRef)).data(),
      member = request?.membershipId
        ? await tx.get(db.doc('memberships/' + request.membershipId))
        : null,
      period = member?.data()?.currentPeriodId
        ? await tx.get(db.doc('membershipPeriods/' + member.data().currentPeriodId))
        : null;
    tx.set(
      db.doc(
        '_membershipPaymentExceptions/' + E.hash(['reinstatement', sessionId || checkout.attemptId])
      ),
      {
        applicationId: key,
        requestId: key.slice(3),
        source: 'stripe',
        mode: checkout.mode || null,
        sessionId,
        totalCents: checkout.totalCents ?? null,
        reason,
        detail,
        status: 'needs-review',
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );
    if (
      current?.attemptId === checkout.attemptId &&
      (!current.sessionId || current.sessionId === sessionId)
    ) {
      tx.update(ref, {
        financialReviewRequired: true,
        status: current.status === 'settled' ? 'settled' : 'payment-review-required'
      });
      if (request) tx.update(requestRef, { paymentReviewRequired: true });
      if (request?.state === 'reinstated' && period?.exists)
        tx.update(period.ref, { financialReviewRequired: true });
    }
  });
  return { activated: false, status: 'payment-review-required' };
}
async function fulfill(
  db,
  key,
  session,
  checkout,
  {
    mode = 'test',
    allowTestActivation = false,
    prelaunchTestActivation = null,
    now = Date.now()
  } = {}
) {
  let proof;
  try {
    proof = provider().verifySession(session, checkout, { mode });
  } catch (e) {
    if (e.status === 409) return hold(db, key, checkout, 'provider-evidence-mismatch', session);
    throw e;
  }
  if (proof.reviewRequired) return hold(db, key, checkout, 'refunded-or-disputed', session);
  if (!proof.ready) {
    await db.runTransaction(async (tx) => {
      const ref = db.doc('_membershipStripeCheckouts/' + key),
        old = (await tx.get(ref)).data();
      if (
        old?.attemptId === checkout.attemptId &&
        !['settled', 'payment-review-required', 'closed-unpaid'].includes(old.status)
      )
        tx.update(ref, {
          status: proof.expired ? 'expired-unpaid' : proof.processing ? 'processing' : 'open'
        });
    });
    return {
      activated: false,
      status: proof.expired
        ? 'expired-unpaid'
        : proof.processing
          ? 'processing'
          : 'awaiting-payment'
    };
  }
  if (
    mode === 'test' &&
    !(await require('./membership-test-activation').permitted(db, checkout, {
      mode,
      allowTestActivation,
      prelaunchTestActivation,
      now
    }))
  ) {
    // A settled replay may still owe officer-approved reinstatement, which needs current
    // authority, so report that rather than turning the verified payment into an exception.
    if (await require('./membership-test-activation').settledReplay(db, key, checkout, proof))
      return { activated: false, status: 'test-authorisation-required', replayed: true };
    return hold(db, key, checkout, 'test-payment-cannot-verify-here', session);
  }
  try {
    return await db.runTransaction(async (tx) => {
      const testEvidence = await require('./membership-test-activation').check(db, tx, checkout, {
        mode,
        allowTestActivation,
        prelaunchTestActivation,
        now
      });
      const ref = db.doc('_membershipStripeCheckouts/' + key),
        old = (await tx.get(ref)).data();
      if (
        !old ||
        old.attemptId !== checkout.attemptId ||
        old.feeHash !== checkout.feeHash ||
        old.financialReviewRequired
      )
        M.fail(409, 'The payment needs review.');
      if (old.status === 'settled' && old.verifiedReference === proof.reference)
        return {
          paymentVerified: true,
          activated: false,
          status: 'awaiting-office-approval',
          replayed: true
        };
      const c = await R.paymentContext(db, tx, key, { now });
      if (
        (c.app.applicantUid && c.app.applicantUid !== checkout.uid) ||
        E.hash(c.snapshot) !== checkout.feeHash
      )
        M.fail(409, 'The dues statement changed.');
      const referenceId = E.hash(['stripe', mode, proof.reference]),
        sourceRef = db.doc('_membershipPaymentReferences/' + referenceId),
        exists = await tx.get(sourceRef);
      if (exists.exists) M.fail(409, 'Payment was already allocated.');
      const allocationId = E.hash([referenceId, key]),
        receivedDate = require('./membership-fees-model').sydneyDate(
          proof.paidAt ? Date.parse(proof.paidAt) : now
        );
      if ((c.statement.lateFeeCents > 0 && !proof.paidAt) || receivedDate < c.ceased.effectiveDate)
        M.fail(409, 'Review the actual reinstatement payment receipt date.');
      tx.create(sourceRef, {
        method: 'stripe',
        mode,
        ...(testEvidence ? { syntheticTestActivation: testEvidence } : {}),
        reference: proof.reference,
        sessionId: session.id,
        sourceTotalCents: proof.totalCents,
        allocatedCents: proof.totalCents,
        receivedDate,
        paymentReceivedAt: proof.paidAt || new Date(now).toISOString(),
        verifiedBy: 'stripe-server-verification',
        verifiedAt: new Date(now).toISOString()
      });
      tx.create(db.doc('_membershipPaymentAllocations/' + allocationId), {
        allocationId,
        referenceId,
        applicationId: key,
        membershipId: c.memberRef.id,
        personId: c.member.personId,
        amountCents: proof.totalCents,
        currency: 'AUD',
        method: 'stripe',
        mode,
        ...(testEvidence ? { syntheticTestActivation: testEvidence } : {}),
        verifiedBy: 'stripe-server-verification',
        verifiedAt: new Date(now).toISOString()
      });
      c.receiptPayment = {
        mode,
        payer: checkout.payer || null,
        cardLast4: proof.cardLast4 || null
      };
      require('./membership-payment-holds').recordBaseline(db, tx, {
        allocationId,
        applicationId: key,
        periods: c.periodsBefore,
        now
      });
      const result = R.settle(db, tx, c, [allocationId], 'stripe-server-verification', now, [
        { allocationId, amountCents: proof.totalCents, receivedDate }
      ]);
      require('./membership-test-activation').mark(db, tx, testEvidence, c.memberRef.id);
      tx.update(ref, {
        status: 'settled',
        verifiedReference: proof.reference,
        verifiedAt: new Date(now).toISOString()
      });
      return result;
    });
  } catch (e) {
    if (e.status === 409)
      return hold(db, key, checkout, 'dues-evidence-needs-review', session, e.message);
    throw e;
  }
}
async function ensure(db, stripe, checkout) {
  if (checkout.creationFailure && !checkout.sessionId)
    M.fail(409, 'No Stripe checkout was created for this attempt. Start a new payment.');
  if (checkout.sessionId)
    return stripe.checkout.sessions.retrieve(checkout.sessionId, {
      expand: ['payment_intent.latest_charge']
    });
  if (Date.now() - Date.parse(checkout.createdAt) > 23 * 3600000)
    M.fail(409, 'Reconcile the original checkout before starting another payment.');
  const metadata = {
      integration: provider().TAG,
      applicationId: checkout.applicationId,
      attemptId: checkout.attemptId,
      feeHash: checkout.feeHash
    },
    line_items = checkout.lines
      .filter((line) => line.amountCents > 0)
      .map((line) => ({
        price_data: {
          currency: 'aud',
          unit_amount: line.amountCents,
          product_data: { name: line.label }
        },
        quantity: 1
      }));
  if (!line_items.length)
    line_items.push({
      price_data: {
        currency: 'aud',
        unit_amount: 0,
        product_data: { name: 'MWA verified zero-dues reinstatement' }
      },
      quantity: 1
    });
  let session = await provider().createSession(
    db,
    stripe,
    checkout,
    {
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      client_reference_id: checkout.applicationId,
      ...(checkout.payer ? { customer_email: checkout.payer.email } : {}),
      metadata,
      payment_intent_data: { metadata },
      line_items,
      expires_at: checkout.expiresUnix,
      success_url: checkout.successUrl,
      cancel_url: checkout.cancelUrl
    },
    'mwa-reinstatement-' + checkout.attemptId
  );
  if (session.status === 'complete')
    session = await stripe.checkout.sessions.retrieve(session.id, {
      expand: ['payment_intent.latest_charge']
    });
  provider().verifySession(session, checkout, { mode: checkout.mode });
  await db.runTransaction(async (tx) => {
    const ref = db.doc('_membershipStripeCheckouts/' + checkout.applicationId),
      old = (await tx.get(ref)).data();
    if (old?.attemptId !== checkout.attemptId) M.fail(409, 'Checkout changed.');
    if (!['settled', 'payment-review-required'].includes(old.status))
      tx.update(ref, {
        sessionId: session.id,
        status: session.status === 'expired' ? 'expired-unpaid' : 'open'
      });
  });
  return session;
}
async function checkout(db, who, stripe, options = {}) {
  const {
    mode = 'test',
    allowTestActivation = false,
    prelaunchTestActivation = null,
    now = Date.now(),
    site = 'https://refreshed.muhammadiwelfare.org.au'
  } = options;
  if (process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED !== 'true')
    M.fail(503, 'Membership reinstatement is not enabled.');
  if (!options.enabled) M.fail(503, 'Membership Stripe payments are not enabled.');
  const own = await R.owned(db, who),
    key = own.applicationId,
    ref = db.doc('_membershipStripeCheckouts/' + key),
    previous = (await ref.get()).data();
  if (own.app.state === 'awaiting_payment')
    await db.runTransaction((tx) => R.paymentContext(db, tx, key, { now }));
  if (previous && !['expired-unpaid', 'closed-unpaid'].includes(previous.status)) {
    let session = await ensure(db, stripe, previous);
    // Never hand the member a page opened by someone else paying for them.
    const others = !!previous.payer;
    if (others && session.status === 'open') session = await provider().closeOther(stripe, session);
    const result = await fulfill(db, key, session, previous, {
      mode,
      allowTestActivation,
      prelaunchTestActivation,
      now
    });
    if (
      result.paymentVerified ||
      result.status === 'payment-review-required' ||
      (session.status !== 'open' && !(others && result.status === 'expired-unpaid'))
    )
      return result;
    if (others && session.status === 'open')
      M.fail(409, 'Another payment for this fee is open. Try again in a few minutes.');
    if (!others) return { status: 'checkout-ready', url: provider().checkoutUrl(session.url) };
  }
  const attempt = await db.runTransaction(async (tx) => {
    const c = await R.paymentContext(db, tx, key, { now });
    if (c.app.applicantUid ? c.app.applicantUid !== who.uid : c.uid !== who.uid)
      M.fail(403, 'Use your own account.');
    const old = (await tx.get(ref)).data();
    if (old && !['expired-unpaid', 'closed-unpaid'].includes(old.status)) return old;
    const limitRef = db.doc('_membershipPaymentState/checkout-limit-' + who.uid),
      p = (await tx.get(limitRef)).data(),
      limit = p && now - p.windowStart < 86400000 ? p : { windowStart: now, count: 0 };
    if (limit.count >= 5) M.fail(429, 'Please contact MWA before starting more checkouts.');
    const v = {
      target: 'reinstatement',
      applicationId: key,
      uid: who.uid,
      attemptId: randomUUID(),
      feeHash: E.hash(c.snapshot),
      totalCents: c.snapshot.totalCents,
      mode,
      createdAt: new Date(now).toISOString(),
      expiresUnix: Math.floor(now / 1000) + 3600,
      successUrl: site + '/my-mwa?membershipPayment=return',
      cancelUrl: site + '/my-mwa?membershipPayment=cancel',
      sessionId: null,
      status: 'creating',
      lines: [
        ...c.statement.lines.map((line) => ({
          label: 'MWA membership dues ' + line.feeSnapshot.period.label,
          amountCents: line.expectedCents - line.verifiedPaidCents
        })),
        ...(c.statement.lateFeeCents > c.statement.waivedLateFeeCents
          ? [
              {
                label: 'MWA accrued late fees after EC waiver',
                amountCents: c.statement.lateFeeCents - c.statement.waivedLateFeeCents
              }
            ]
          : [])
      ]
    };
    tx.set(ref, v);
    tx.set(limitRef, { windowStart: limit.windowStart, count: limit.count + 1 });
    return v;
  });
  const session = await ensure(db, stripe, attempt);
  if (session.status === 'complete')
    return fulfill(db, key, session, attempt, {
      mode,
      allowTestActivation,
      prelaunchTestActivation,
      now
    });
  return { status: 'checkout-ready', url: provider().checkoutUrl(session.url) };
}
async function reconcile(db, who, stripe, options = {}) {
  const own = await R.owned(db, who),
    checkout = (await db.doc('_membershipStripeCheckouts/' + own.applicationId).get()).data();
  if (!checkout?.sessionId) M.fail(409, 'No Stripe checkout to reconcile.');
  const session = await stripe.checkout.sessions.retrieve(checkout.sessionId, {
    expand: ['payment_intent.latest_charge']
  });
  return fulfill(db, own.applicationId, session, checkout, options);
}
module.exports = { fulfill, checkout, reconcile, ensure };
