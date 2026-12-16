'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  R = require('./membership-renewal-payments');
const provider = () => require('./membership-stripe');
async function hold(db, value, checkout, proof, reason, detail = null) {
  const exceptionId = E.hash(['stripe', proof.mode, proof.reference || proof.sessionId]);
  await db.runTransaction(async (tx) => {
    const ref = db.doc('_membershipStripeCheckouts/' + value),
      current = (await tx.get(ref)).data(),
      period = M.validId(checkout.periodId)
        ? await tx.get(db.doc('membershipPeriods/' + checkout.periodId))
        : null;
    tx.set(
      db.doc('_membershipPaymentExceptions/' + exceptionId),
      {
        applicationId: value,
        source: 'stripe',
        mode: proof.mode,
        reference: proof.reference || proof.sessionId,
        sessionId: proof.sessionId,
        totalCents: proof.totalCents,
        ...(proof.paidAt ? { paymentReceivedAt: proof.paidAt } : {}),
        currency: 'AUD',
        reason,
        detail,
        status: 'needs-review',
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );
    // A message about an earlier attempt never marks the payment now in progress.
    if (
      current?.attemptId === checkout.attemptId &&
      (!current.sessionId || current.sessionId === proof.sessionId)
    ) {
      tx.update(ref, {
        // A counted payment keeps its status, so clearing the hold knows to undo it.
        status: current.status === 'settled' ? 'settled' : 'payment-review-required',
        financialReviewRequired: true
      });
      if (period?.exists) tx.update(period.ref, { financialReviewRequired: true });
    }
  });
  return { activated: false, paymentVerified: false, status: 'payment-review-required' };
}
async function fulfill(
  db,
  value,
  session,
  checkout,
  {
    mode = 'test',
    allowTestActivation = false,
    prelaunchTestActivation = null,
    now = Date.now()
  } = {}
) {
  if (!R.flag()) M.fail(503, 'Annual renewal payments have not been released.');
  let proof;
  try {
    proof = provider().verifySession(session, checkout, { mode });
  } catch (error) {
    if (error.status === 409)
      return hold(
        db,
        value,
        checkout,
        { mode, sessionId: session.id, totalCents: checkout.totalCents },
        'provider-evidence-mismatch'
      );
    throw error;
  }
  if (proof.reviewRequired) return hold(db, value, checkout, proof, 'refunded-or-disputed');
  if (!proof.ready) {
    const status = proof.expired ? 'expired-unpaid' : proof.processing ? 'processing' : 'open';
    const terminal = await db.runTransaction(async (tx) => {
      const ref = db.doc('_membershipStripeCheckouts/' + value),
        current = (await tx.get(ref)).data();
      if (current?.financialReviewRequired) return 'payment-review-required';
      if (current?.status === 'settled') return 'payment-verification-refresh-required';
      if (
        current?.attemptId === checkout.attemptId &&
        !['payment-review-required', 'closed-unpaid'].includes(current.status)
      )
        tx.update(ref, { status, sessionId: session.id });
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
    // A settled replay may still owe a delayed rollover, which needs current authority,
    // so report that rather than turning the verified payment into an exception.
    if (await require('./membership-test-activation').settledReplay(db, value, checkout, proof))
      return { activated: false, status: 'test-authorisation-required', replayed: true };
    return hold(db, value, checkout, proof, 'test-payment-cannot-verify-here');
  }
  try {
    return await db.runTransaction(async (tx) => {
      const testEvidence = await require('./membership-test-activation').check(db, tx, checkout, {
        mode,
        allowTestActivation,
        prelaunchTestActivation,
        now
      });
      const ref = db.doc('_membershipStripeCheckouts/' + value),
        current = (await tx.get(ref)).data();
      if (
        !current ||
        current.target !== 'renewal' ||
        current.attemptId !== checkout.attemptId ||
        current.feeHash !== checkout.feeHash ||
        current.financialReviewRequired
      )
        M.fail(409, 'The renewal checkout requires financial review.');
      if (current.status === 'settled' && current.verifiedReference === proof.reference) {
        const paid = await R.paymentContext(db, tx, value, { now, allowPaid: true });
        await R.paidEvidence(db, tx, paid);
        const today = require('./membership-fees-model').sydneyDate(now),
          due = today >= paid.period.startDate && today <= paid.period.endDate;
        if (!paid.alreadyActive && due)
          R.activate(
            db,
            tx,
            paid,
            paid.period.paymentDecisionId,
            'stripe-server-reconciliation',
            now
          );
        return {
          ...current.result,
          activated: due && (paid.alreadyActive || today >= paid.period.startDate),
          status: due
            ? 'active'
            : today < paid.period.startDate
              ? 'renewal-paid-ahead'
              : 'previous-period-verified',
          replayed: true
        };
      }
      if ((checkout.dailyRateCents || 0) > 0 && !proof.paidAt)
        M.fail(409, 'Verify the actual Stripe receipt date before assessing daily fees.');
      const receivedDate = require('./membership-fees-model').sydneyDate(
          proof.paidAt ? Date.parse(proof.paidAt) : now
        ),
        referenceId = E.hash(['stripe', mode, proof.reference]),
        allocationId = E.hash([referenceId, value]);
      const c = await R.paymentContext(db, tx, value, {
        now,
        principalPaidOn: receivedDate,
        incomingReceipt: { allocationId, amountCents: proof.totalCents, receivedDate }
      });
      if (
        // A guest payment is bound to the bill and fee, not to the member's My MWA account.
        (!checkout.payer && c.app.applicantUid !== checkout.uid) ||
        c.period.periodId !== checkout.periodId ||
        E.hash(c.snapshot) !== checkout.feeHash ||
        c.snapshot.totalCents !== proof.totalCents
      )
        M.fail(409, 'The renewal bill or account evidence changed.');
      const sourceRef = db.doc('_membershipPaymentReferences/' + referenceId),
        old = await tx.get(sourceRef);
      if (old.exists) M.fail(409, 'This payment has already been allocated.');
      const createdAt = new Date(now).toISOString();
      tx.create(sourceRef, {
        method: 'stripe',
        mode,
        ...(testEvidence ? { syntheticTestActivation: testEvidence } : {}),
        reference: proof.reference,
        sessionId: session.id,
        sourceTotalCents: proof.totalCents,
        allocatedCents: proof.totalCents,
        receivedDate,
        paymentReceivedAt: proof.paidAt || createdAt,
        verifiedBy: 'stripe-server-verification',
        verifiedAt: createdAt
      });
      tx.create(db.doc('_membershipPaymentAllocations/' + allocationId), {
        allocationId,
        referenceId,
        applicationId: value,
        periodId: c.period.periodId,
        membershipId: c.member.id,
        personId: c.member.personId,
        amountCents: proof.totalCents,
        currency: 'AUD',
        method: 'stripe',
        mode,
        ...(testEvidence ? { syntheticTestActivation: testEvidence } : {}),
        verifiedBy: 'stripe-server-verification',
        verifiedAt: createdAt
      });
      c.receiptPayment = {
        mode,
        payer: checkout.payer || null,
        cardLast4: proof.cardLast4 || null
      };
      require('./membership-payment-holds').recordBaseline(db, tx, {
        allocationId,
        applicationId: value,
        periods: { [c.period.periodId]: c.period },
        now
      });
      const result = R.settle(db, tx, c, [allocationId], 'stripe-server-verification', now);
      require('./membership-test-activation').mark(db, tx, testEvidence, c.member.id);
      tx.update(ref, {
        status: 'settled',
        sessionId: session.id,
        verifiedReference: proof.reference,
        verifiedAt: createdAt,
        result
      });
      return result;
    });
  } catch (error) {
    if (error.status === 409)
      return hold(db, value, checkout, proof, 'renewal-evidence-needs-review', error.message);
    throw error;
  }
}
module.exports = { fulfill, hold };
