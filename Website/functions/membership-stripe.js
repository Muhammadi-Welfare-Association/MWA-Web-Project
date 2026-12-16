'use strict';
const Evidence = require('./membership-payment-evidence');
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Payments = require('./membership-payment-store'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model');
const TAG = 'mwa-membership-v1',
  idOf = (x) => (typeof x === 'string' ? x : x?.id);
function modeMatches(value, mode) {
  return typeof value === 'boolean' && value === (mode === 'live');
}
function verifySession(session, checkout, { mode = 'test' } = {}) {
  if (
    !['test', 'live'].includes(mode) ||
    !modeMatches(session?.livemode, mode) ||
    session.mode !== 'payment' ||
    session.metadata?.integration !== TAG ||
    session.metadata?.applicationId !== checkout.applicationId ||
    session.metadata?.attemptId !== checkout.attemptId ||
    session.metadata?.feeHash !== checkout.feeHash ||
    session.client_reference_id !== checkout.applicationId ||
    session.currency !== 'aud' ||
    session.amount_total !== checkout.totalCents ||
    session.amount_subtotal !== checkout.totalCents ||
    (checkout.sessionId && session.id !== checkout.sessionId)
  )
    M.fail(409, 'Stripe session evidence does not match the approved membership fee.');
  if (
    session.total_details &&
    ['amount_discount', 'amount_shipping', 'amount_tax'].some(
      (k) => (session.total_details[k] || 0) !== 0
    )
  )
    M.fail(409, 'Stripe totals need financial review.');
  if (session.status === 'expired' && session.payment_status !== 'unpaid')
    M.fail(409, 'Expired checkout has conflicting payment evidence.');
  if (
    session.status !== 'complete' ||
    !['paid', 'no_payment_required'].includes(session.payment_status)
  ) {
    const intent = session.payment_intent,
      charge = intent?.latest_charge,
      uncertain =
        (!!intent && (typeof intent === 'string' || intent.status !== 'canceled')) ||
        typeof charge === 'string' ||
        charge?.paid === true ||
        charge?.captured === true;
    return {
      ready: false,
      expired: session.status === 'expired' && !uncertain,
      processing: session.status === 'complete' || uncertain
    };
  }
  if (checkout.totalCents === 0 && session.payment_status === 'no_payment_required')
    return { ready: true, reference: session.id, totalCents: 0, mode, sessionId: session.id };
  const intent = session.payment_intent,
    charge = intent?.latest_charge;
  if (
    !intent ||
    typeof intent === 'string' ||
    !modeMatches(intent.livemode, mode) ||
    intent.status !== 'succeeded' ||
    intent.currency !== 'aud' ||
    intent.amount !== checkout.totalCents ||
    intent.amount_received !== checkout.totalCents ||
    intent.metadata?.integration !== TAG ||
    intent.metadata?.applicationId !== checkout.applicationId ||
    intent.metadata?.attemptId !== checkout.attemptId ||
    intent.metadata?.feeHash !== checkout.feeHash ||
    !charge ||
    typeof charge === 'string' ||
    !modeMatches(charge.livemode, mode) ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.currency !== 'aud' ||
    charge.amount !== checkout.totalCents ||
    idOf(charge.payment_intent) !== intent.id
  )
    M.fail(409, 'Stripe payment evidence needs financial review.');
  // Stripe keeps "disputed" set after MWA wins; two officers clear it (#242).
  if (
    charge.refunded ||
    charge.amount_refunded > 0 ||
    (charge.disputed && !checkout.clearedDisputes?.length)
  )
    return {
      ready: false,
      reviewRequired: true,
      reference: intent.id,
      totalCents: checkout.totalCents,
      mode,
      sessionId: session.id,
      reason: 'refunded-or-disputed'
    };
  return {
    ready: true,
    reference: intent.id,
    totalCents: checkout.totalCents,
    mode,
    sessionId: session.id,
    ...(Number.isSafeInteger(charge.created) && charge.created > 0 && charge.created < 253402300800
      ? { paidAt: new Date(charge.created * 1000).toISOString() }
      : {}),
    ...(/^\d{4}$/.test(charge.payment_method_details?.card?.last4 || '')
      ? { cardLast4: charge.payment_method_details.card.last4 }
      : {})
  };
}
function checkoutUrl(value) {
  try {
    const u = new URL(value);
    if (
      u.protocol === 'https:' &&
      u.hostname === 'checkout.stripe.com' &&
      !u.username &&
      !u.password
    )
      return value;
  } catch {}
  M.fail(503, 'Stripe checkout is temporarily unavailable.');
}
async function ownerApplication(db, who) {
  if (!require('./my-mwa-model').accountAuthenticated(who))
    M.fail(403, 'Complete secure sign-in before paying.');
  const link = await db.doc('_communityAccountLinks/' + who.uid).get(),
    account = link.data();
  if (
    account?.status !== 'active' ||
    !M.validId(account.personId) ||
    !(
      (who.email && who.email === account.verifiedContacts?.email) ||
      (who.mobile && who.mobile === account.verifiedContacts?.mobile)
    )
  )
    M.fail(403, 'Activate your community account first.');
  const [owner, index] = await Promise.all([
    db.doc('_communityPersonAccounts/' + account.personId).get(),
    db.doc('_membershipApplicantIndex/' + account.personId).get()
  ]);
  if (owner.data()?.uid !== who.uid || !M.validId(index.data()?.applicationId))
    M.fail(403, 'Your account needs assistance.');
  const applicationId = index.data().applicationId,
    app = (await db.doc('membershipApplications/' + applicationId).get()).data();
  if (app?.applicantUid !== who.uid || app.applicantPersonId !== account.personId)
    M.fail(403, 'Your account needs assistance.');
  return { applicationId, app };
}
async function hold(db, applicationId, proof, reason, detail = null) {
  const key = Evidence.hash(['stripe', proof.mode, proof.reference || proof.sessionId]);
  await db.runTransaction(async (tx) => {
    const ref = db.doc('_membershipStripeCheckouts/' + applicationId),
      snap = await tx.get(ref),
      current = snap.data();
    const member =
      current?.status === 'activated'
        ? await tx.get(db.doc('membershipApplications/' + applicationId))
        : null;
    const record = member?.data()?.membershipId
      ? await tx.get(db.doc('memberships/' + member.data().membershipId))
      : null;
    const period = record?.data()?.currentPeriodId
      ? await tx.get(db.doc('membershipPeriods/' + record.data().currentPeriodId))
      : null;
    tx.set(
      db.doc('_membershipPaymentExceptions/' + key),
      {
        applicationId,
        source: 'stripe',
        mode: proof.mode,
        reference: proof.reference || proof.sessionId,
        sessionId: proof.sessionId,
        totalCents: proof.totalCents,
        currency: 'AUD',
        reason,
        detail,
        status: 'needs-review',
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );
    if (current?.sessionId === proof.sessionId) {
      tx.update(ref, {
        financialReviewRequired: true,
        ...(current.status === 'activated' ? {} : { status: 'payment-review-required' })
      });
      if (period?.exists && current.verifiedReference === proof.reference)
        tx.update(period.ref, { financialReviewRequired: true });
    }
  });
  return { activated: false, status: 'payment-review-required' };
}
async function fulfill(
  db,
  applicationId,
  session,
  checkout,
  {
    mode = 'test',
    allowTestActivation = false,
    prelaunchTestActivation = null,
    now = Date.now()
  } = {}
) {
  if (await require('./membership-payment-holds').wasReturned(db, applicationId, session.id))
    return { activated: false, status: 'expired-unpaid', returned: true };
  if (checkout?.target === 'renewal')
    return require('./membership-renewal-stripe').fulfill(db, applicationId, session, checkout, {
      mode,
      allowTestActivation,
      prelaunchTestActivation,
      now
    });
  if (checkout?.target === 'reinstatement')
    return require('./membership-reinstatement-stripe').fulfill(
      db,
      applicationId,
      session,
      checkout,
      { mode, allowTestActivation, prelaunchTestActivation, now }
    );
  let proof;
  try {
    proof = verifySession(session, checkout, { mode });
  } catch (e) {
    if (e.status === 409)
      return hold(
        db,
        applicationId,
        { mode, sessionId: session.id, totalCents: checkout.totalCents },
        'provider-evidence-mismatch'
      );
    throw e;
  }
  if (!proof.ready) {
    if (proof.reviewRequired) return hold(db, applicationId, proof, proof.reason);
    const status = proof.expired ? 'expired-unpaid' : proof.processing ? 'processing' : 'open';
    const terminal = await db.runTransaction(async (tx) => {
      const ref = db.doc('_membershipStripeCheckouts/' + applicationId),
        current = await tx.get(ref),
        record = current.data();
      if (record?.financialReviewRequired) return 'payment-review-required';
      if (['activated', 'settled'].includes(record?.status))
        return 'payment-verification-refresh-required';
      if (
        record?.attemptId === checkout.attemptId &&
        !['payment-review-required', 'closed-unpaid'].includes(record.status)
      )
        tx.update(ref, { sessionId: session.id, status });
      return null;
    });
    return {
      activated: false,
      status:
        terminal ||
        (proof.expired ? 'expired-unpaid' : proof.processing ? 'processing' : 'awaiting-payment')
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
    const replay = await require('./membership-test-activation').settledReplay(
      db,
      applicationId,
      checkout,
      proof
    );
    if (replay)
      return replay.financialReviewRequired
        ? { activated: false, status: 'payment-review-required', replayed: true }
        : { activated: true, status: 'active', replayed: true };
    return hold(db, applicationId, proof, 'test-payment-cannot-activate-here');
  }
  try {
    return await db.runTransaction(async (tx) => {
      const testEvidence = await require('./membership-test-activation').check(db, tx, checkout, {
        mode,
        allowTestActivation,
        prelaunchTestActivation,
        now
      });
      const checkoutRef = db.doc('_membershipStripeCheckouts/' + applicationId),
        current = await tx.get(checkoutRef);
      if (
        !current.exists ||
        current.data().attemptId !== checkout.attemptId ||
        current.data().feeHash !== checkout.feeHash
      )
        M.fail(409, 'Checkout evidence changed.');
      if (current.data().financialReviewRequired) M.fail(409, 'Payment requires financial review.');
      if (
        current.data().status === 'activated' &&
        current.data().verifiedReference === proof.reference
      )
        return { activated: true, status: 'active', replayed: true };
      const c = await Payments.context(db, tx, applicationId, { now });
      if (
        c.app.applicantUid !== checkout.uid ||
        Evidence.hash(c.snapshot) !== checkout.feeHash ||
        c.snapshot.totalCents !== proof.totalCents
      )
        M.fail(409, 'Approved payment evidence changed.');
      const referenceId = Evidence.hash(['stripe', mode, proof.reference]),
        ref = db.doc('_membershipPaymentReferences/' + referenceId),
        old = await tx.get(ref),
        allocationId = Evidence.hash([referenceId, applicationId]);
      if (old.exists) M.fail(409, 'This Stripe payment has already been allocated.');
      const timestamp = new Date(now).toISOString();
      tx.create(ref, {
        method: 'stripe',
        mode,
        ...(testEvidence ? { syntheticTestActivation: testEvidence } : {}),
        reference: proof.reference,
        sessionId: session.id,
        sourceTotalCents: proof.totalCents,
        allocatedCents: proof.totalCents,
        verifiedAt: timestamp,
        verifiedBy: 'stripe-server-verification'
      });
      tx.create(db.doc('_membershipPaymentAllocations/' + allocationId), {
        allocationId,
        referenceId,
        applicationId,
        membershipId: c.memberRef.id,
        personId: c.app.applicantPersonId,
        amountCents: proof.totalCents,
        currency: 'AUD',
        method: 'stripe',
        mode,
        ...(testEvidence ? { syntheticTestActivation: testEvidence } : {}),
        verifiedBy: 'stripe-server-verification',
        verifiedAt: timestamp
      });
      c.receiptPayment = { mode, cardLast4: proof.cardLast4 || null };
      require('./membership-payment-holds').recordBaseline(db, tx, {
        allocationId,
        applicationId,
        periods: { [Evidence.hash([c.memberRef.id, c.snapshot.period.startYear])]: null },
        now
      });
      const result = Payments.activate(
        db,
        tx,
        c,
        [allocationId],
        'stripe-server-verification',
        now,
        [{ receivedDate: Fees.sydneyDate(proof.paidAt ? Date.parse(proof.paidAt) : now) }]
      );
      require('./membership-test-activation').mark(db, tx, testEvidence, c.memberRef.id);
      tx.update(checkoutRef, {
        status: 'activated',
        sessionId: session.id,
        verifiedReference: proof.reference,
        verifiedAt: timestamp
      });
      return { ...result, status: 'active' };
    });
  } catch (e) {
    if (e.status === 409)
      return hold(db, applicationId, proof, 'activation-evidence-needs-review', e.message);
    throw e;
  }
}
async function retrieveAndFulfill(db, stripe, applicationId, options = {}) {
  const doc = await db.doc('_membershipStripeCheckouts/' + applicationId).get(),
    checkout = doc.data();
  if (!checkout?.sessionId)
    M.fail(409, 'The existing Stripe checkout needs to be resumed or reconciled.');
  const session = await stripe.checkout.sessions.retrieve(checkout.sessionId, {
    expand: ['payment_intent.latest_charge']
  });
  return fulfill(db, applicationId, session, checkout, options);
}
function parameters(checkout) {
  const metadata = {
    integration: TAG,
    applicationId: checkout.applicationId,
    attemptId: checkout.attemptId,
    feeHash: checkout.feeHash
  };
  const line_items = [];
  // Someone paying for another person sees the total only, not how it is made up.
  for (const [name, amount] of checkout.payer
    ? [['membership fee', checkout.totalCents]]
    : [
        ['Annual Ordinary membership fee', checkout.annualFeeCents],
        ['Joining fee', checkout.joiningFeeCents],
        ['Accrued membership late fee', checkout.lateFeeCents || 0]
      ])
    if (amount > 0)
      line_items.push({
        price_data: {
          currency: 'aud',
          unit_amount: amount,
          product_data: { name: 'MWA ' + name + ' · ' + checkout.periodLabel }
        },
        quantity: 1
      });
  if (!line_items.length)
    line_items.push({
      price_data: {
        currency: 'aud',
        unit_amount: 0,
        product_data: { name: 'MWA approved zero-fee Ordinary membership' }
      },
      quantity: 1
    });
  return {
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    client_reference_id: checkout.applicationId,
    ...(checkout.payer ? { customer_email: checkout.payer.email } : {}),
    metadata,
    payment_intent_data: { metadata },
    line_items,
    success_url: checkout.successUrl,
    cancel_url: checkout.cancelUrl,
    expires_at: checkout.expiresUnix
  };
}
const payerKey = (payer) => (payer ? Evidence.hash(['guest', payer.name, payer.email]) : 'member');
// Only one checkout per bill may be open. When someone else starts paying, close the earlier page
// first; if it was completed meanwhile, its payment is verified instead of a second one starting.
async function closeOther(stripe, session) {
  try {
    await stripe.checkout.sessions.expire(session.id);
  } catch {
    // Already completed or expired; the retrieved state below decides.
  }
  return stripe.checkout.sessions.retrieve(session.id, {
    expand: ['payment_intent.latest_charge']
  });
}
// Stripe rejected the request itself (validation, idempotency, auth or permission), so no
// session can exist for this attempt. Network errors and 5xx stay uncertain and are rethrown
// without retiring the attempt.
function rejectedBeforeSession(error) {
  return (
    [400, 401, 403].includes(error?.statusCode) &&
    [
      'StripeInvalidRequestError',
      'StripeIdempotencyError',
      'StripeAuthenticationError',
      'StripePermissionError'
    ].includes(error?.type)
  );
}
// Create a Checkout Session for a persisted attempt. If Stripe rejects the request, retire the
// attempt as unpaid so the next checkout uses a new attempt and idempotency key instead of
// replaying the stored rejection.
async function createSession(db, stripe, checkout, values, idempotencyKey) {
  try {
    return await stripe.checkout.sessions.create(values, { idempotencyKey });
  } catch (error) {
    if (rejectedBeforeSession(error))
      await db.runTransaction(async (tx) => {
        const ref = db.doc('_membershipStripeCheckouts/' + checkout.applicationId),
          current = (await tx.get(ref)).data();
        if (
          current?.attemptId === checkout.attemptId &&
          current.status === 'creating' &&
          !current.sessionId
        )
          tx.update(ref, {
            status: 'expired-unpaid',
            creationFailure: 'stripe-request-rejected',
            creationFailedAt: new Date().toISOString()
          });
      });
    throw error;
  }
}
async function ensureSession(db, stripe, checkout) {
  if (checkout.creationFailure && !checkout.sessionId)
    M.fail(409, 'No Stripe checkout was created for this attempt. Start a new payment.');
  if (checkout.target === 'reinstatement')
    return require('./membership-reinstatement-stripe').ensure(db, stripe, checkout);
  if (checkout.sessionId)
    return stripe.checkout.sessions.retrieve(checkout.sessionId, {
      expand: ['payment_intent.latest_charge']
    });
  if (Date.now() - Date.parse(checkout.createdAt) > 23 * 3600000)
    M.fail(
      409,
      'This checkout requires financial reconciliation before another session can be created.'
    );
  let session = await createSession(
    db,
    stripe,
    checkout,
    parameters(checkout),
    'mwa-membership-' + checkout.attemptId
  );
  if (session.status === 'complete')
    session = await stripe.checkout.sessions.retrieve(session.id, {
      expand: ['payment_intent.latest_charge']
    });
  verifySession(session, checkout, { mode: checkout.mode });
  await db.runTransaction(async (tx) => {
    const ref = db.doc('_membershipStripeCheckouts/' + checkout.applicationId),
      current = await tx.get(ref);
    if (current.data()?.attemptId !== checkout.attemptId) M.fail(409, 'Checkout changed.');
    if (!['activated', 'settled', 'payment-review-required'].includes(current.data().status))
      tx.update(ref, {
        sessionId: session.id,
        sessionUrl: session.url || null,
        status: session.status === 'expired' ? 'expired-unpaid' : 'open'
      });
  });
  return session;
}
async function checkout(
  db,
  who,
  stripe,
  {
    enabled = process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true',
    mode = 'test',
    site = 'https://refreshed.muhammadiwelfare.org.au',
    allowTestActivation = false,
    prelaunchTestActivation = null,
    now = Date.now(),
    renewal = false,
    guest = null
  } = {}
) {
  if (!enabled) M.fail(503, 'Membership Stripe checkout is not enabled.');
  const own = guest
      ? { applicationId: guest.applicationId, app: { state: 'awaiting_payment' } }
      : renewal
        ? await require('./membership-renewal-payments').owned(db, who, { now })
        : await ownerApplication(db, who),
    payer = guest?.payer || null,
    ready = (url, attempt) => ({
      status: 'checkout-ready',
      url: checkoutUrl(url),
      ...(guest ? { attemptId: attempt.attemptId, statusToken: attempt.statusToken } : {})
    }),
    ref = db.doc('_membershipStripeCheckouts/' + own.applicationId);
  if (['approved_pending_payment', 'awaiting_payment'].includes(own.app.state))
    await db.runTransaction((tx) => Payments.context(db, tx, own.applicationId, { now }));
  let previous = (await ref.get()).data();
  if (previous && !['closed-unpaid', 'expired-unpaid'].includes(previous.status)) {
    let session = await ensureSession(db, stripe, previous);
    if (session.status === 'open' && payerKey(previous.payer) !== payerKey(payer))
      session = await closeOther(stripe, session);
    const result = await fulfill(db, own.applicationId, session, previous, {
      mode,
      allowTestActivation,
      prelaunchTestActivation,
      now
    });
    if (
      result.activated ||
      result.paymentVerified ||
      ['payment-review-required', 'payment-verification-refresh-required'].includes(result.status)
    )
      return result;
    if (session.status === 'open') {
      if (payerKey(previous.payer) !== payerKey(payer))
        M.fail(409, 'Another payment for this fee is open. Try again in a few minutes.');
      return ready(session.url, previous);
    }
    if (!['expired-unpaid', 'awaiting-payment'].includes(result.status)) return result;
    previous = { ...previous, status: 'expired-unpaid' };
  }
  const attempt = await db.runTransaction(async (tx) => {
    const c = await Payments.context(db, tx, own.applicationId, { now });
    if (guest ? !['renewal', 'reinstatement'].includes(c.target) : c.app.applicantUid !== who.uid)
      M.fail(403, 'Use your own application.');
    const old = await tx.get(ref);
    if (old.exists && !['closed-unpaid', 'expired-unpaid'].includes(old.data().status)) {
      if (payerKey(old.data().payer) !== payerKey(payer))
        M.fail(409, 'Another payment for this fee is open. Try again in a few minutes.');
      return old.data();
    }
    const limitRef = db.doc(
        '_membershipPaymentState/checkout-limit-' +
          (guest ? Evidence.hash(['guest', own.applicationId]) : who.uid)
      ),
      limit = await tx.get(limitRef),
      p =
        limit.exists && now - limit.data().windowStart < 86400000
          ? limit.data()
          : { windowStart: now, count: 0 };
    if (p.count >= (guest ? 10 : 5))
      M.fail(429, 'Please contact MWA before starting more checkout sessions.');
    const v = {
      ...(c.target === 'renewal' ? { target: 'renewal', periodId: c.period.periodId } : {}),
      // Someone paying for a return sees the total only, not how it is made up.
      ...(c.target === 'reinstatement'
        ? {
            target: 'reinstatement',
            lines: [{ label: 'MWA membership fee', amountCents: c.snapshot.totalCents }]
          }
        : {}),
      applicationId: own.applicationId,
      uid: guest ? c.app.applicantUid : who.uid,
      ...(guest ? { payer, payerKind: 'guest', statusToken: guest.statusToken } : {}),
      attemptId: randomUUID(),
      feeHash: Evidence.hash(c.snapshot),
      totalCents: c.snapshot.totalCents,
      annualFeeCents: c.snapshot.annualFeeCents,
      joiningFeeCents: c.snapshot.joiningFeeCents,
      lateFeeCents: c.snapshot.lateFeeCents || 0,
      dailyRateCents: c.dailyLedger?.dailyRateCents || 0,
      periodLabel: c.snapshot.period.label,
      mode,
      createdAt: new Date(now).toISOString(),
      expiresUnix: c.dailyLedger
        ? require('./membership-daily-settlement').expiry(
            c.dailyLedger,
            c.billSnapshot.period.startYear,
            now
          )
        : Math.floor(now / 1000) + 3600,
      successUrl: guest?.successUrl || site + '/my-mwa?membershipPayment=return',
      cancelUrl: guest?.cancelUrl || site + '/my-mwa?membershipPayment=cancel',
      sessionId: null,
      status: 'creating'
    };
    tx.set(ref, v);
    tx.set(limitRef, { windowStart: p.windowStart, count: p.count + 1 });
    return v;
  });
  const session = await ensureSession(db, stripe, attempt);
  if (session.status === 'complete') {
    const result = await fulfill(db, own.applicationId, session, attempt, {
      mode,
      allowTestActivation,
      prelaunchTestActivation,
      now
    });
    if (
      result.activated ||
      result.paymentVerified ||
      ['payment-review-required', 'payment-verification-refresh-required'].includes(result.status)
    )
      return result;
  }
  return ready(session.url, attempt);
}
async function reconcileOwner(db, who, stripe, options = {}) {
  const own = options.renewal
    ? await require('./membership-renewal-payments').owned(db, who, options)
    : await ownerApplication(db, who);
  return retrieveAndFulfill(db, stripe, own.applicationId, options);
}
async function closeUnpaid(db, actor, stripe, applicationId, options = {}) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (!M.validId(applicationId)) M.fail(400, 'Choose a valid application.');
  const ref = db.doc('_membershipStripeCheckouts/' + applicationId),
    doc = await ref.get();
  if (!doc.exists) return { status: 'closed-unpaid' };
  if (doc.data().creationFailure && !doc.data().sessionId) {
    // Stripe rejected the create request, so there is no session or payment to reconcile.
    await db.runTransaction(async (tx) => {
      await Store.requireAccess(db, actor, ['membership-finance'], tx);
      const current = (await tx.get(ref)).data();
      if (current?.attemptId !== doc.data().attemptId || current.sessionId)
        M.fail(409, 'Checkout changed.');
      tx.update(ref, {
        status: 'closed-unpaid',
        closedBy: actor.uid,
        closedAt: new Date().toISOString()
      });
    });
    return { status: 'closed-unpaid' };
  }
  let session = await ensureSession(db, stripe, doc.data());
  if (session.status === 'open') {
    try {
      await stripe.checkout.sessions.expire(session.id);
    } catch {}
    session = await stripe.checkout.sessions.retrieve(session.id, {
      expand: ['payment_intent.latest_charge']
    });
  }
  const result = await fulfill(db, applicationId, session, doc.data(), options);
  if (result.returned) return { status: 'closed-unpaid' };
  if (
    result.activated ||
    result.paymentVerified ||
    ['payment-review-required', 'payment-verification-refresh-required'].includes(result.status)
  )
    return result;
  if (
    result.status === 'processing' ||
    session.status !== 'expired' ||
    session.payment_status !== 'unpaid'
  )
    M.fail(409, 'The Stripe payment is processing. Reconcile it before entering another payment.');
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const current = await tx.get(ref);
    if (current.data()?.attemptId !== doc.data().attemptId) M.fail(409, 'Checkout changed.');
    if (['activated', 'settled', 'payment-review-required'].includes(current.data().status))
      M.fail(409, 'Payment evidence changed.');
    tx.update(ref, {
      status: 'closed-unpaid',
      closedBy: actor.uid,
      closedAt: new Date().toISOString()
    });
  });
  return { status: 'closed-unpaid' };
}
module.exports = {
  closeOther,
  TAG,
  verifySession,
  checkoutUrl,
  parameters,
  checkout,
  reconcileOwner,
  retrieveAndFulfill,
  fulfill,
  closeUnpaid,
  ensureSession,
  createSession,
  rejectedBeforeSession,
  modeMatches
};
