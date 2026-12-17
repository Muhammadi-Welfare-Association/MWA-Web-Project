'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Evidence = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Payments = require('./membership-payment-store'),
  Fees = require('./membership-fees');
function input(value) {
  if (!M.validId(value?.applicationId) || !Number.isSafeInteger(value.revision))
    M.fail(400, 'Reload the approved application before reviewing its fee.');
}
function quoteHash(snapshot) {
  const { preparedAt, ...price } = snapshot;
  return Evidence.hash(price);
}
async function prepare(db, tx, actor, value, now) {
  await Store.requireAccess(db, actor, ['membership-finance'], tx);
  const c = await Payments.context(db, tx, value.applicationId, { now, allowExpiredPeriod: true });
  if (c.target === 'reinstatement') M.fail(400, 'Use the reinstatement dues review.');
  if (c.app.revision !== value.revision)
    M.fail(409, 'The application changed. Reload before reviewing its fee.');
  const today = require('./membership-fees-model').sydneyDate(now);
  if (c.snapshot.period.endDate >= today)
    M.fail(409, 'Only a past financial-year fee can be replaced by this review.');
  const checkout = await tx.get(db.doc('_membershipStripeCheckouts/' + value.applicationId));
  if (
    checkout.exists &&
    (!['closed-unpaid', 'expired-unpaid'].includes(checkout.data().status) ||
      checkout.data().financialReviewRequired)
  )
    M.fail(
      409,
      'Reconcile and close the old Stripe checkout unpaid before reviewing the new-year fee.'
    );
  const exceptions = await tx.get(
    db.collection('_membershipPaymentExceptions').where('applicationId', '==', value.applicationId)
  );
  if (exceptions.docs.some((d) => d.data().status !== 'resolved'))
    M.fail(409, 'Resolve existing payment evidence before issuing another fee.');
  const snapshot = await Fees.approvalQuote(db, tx, { now });
  return { c, snapshot, proposalHash: quoteHash(snapshot) };
}
async function preview(db, actor, value, { now = Date.now() } = {}) {
  input(value);
  return db.runTransaction(async (tx) => {
    const { c, snapshot, proposalHash } = await prepare(db, tx, actor, value, now);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.new_year_fee_previewed',
      userId: actor.uid,
      applicationId: c.ref.id,
      timestamp: new Date(now).toISOString()
    });
    return {
      applicationId: c.ref.id,
      revision: c.app.revision,
      previousFeeSnapshot: c.snapshot,
      feeSnapshot: snapshot,
      proposalHash,
      ecApprovalRetained: true
    };
  });
}
async function issue(
  db,
  actor,
  value,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_FEE_ROLLOVER_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (!enabled) M.fail(503, 'New-year fee review is not enabled.');
  input(value);
  if (
    !M.validId(value.requestId) ||
    typeof value.proposalHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.proposalHash) ||
    value.reviewed !== true ||
    typeof value.notes !== 'string' ||
    !value.notes.trim() ||
    value.notes.length > 1200
  )
    M.fail(400, 'Preview the new fee, attest your review and record a short reason.');
  const fingerprint = Evidence.hash({
      applicationId: value.applicationId,
      proposalHash: value.proposalHash,
      reviewed: true,
      notes: value.notes.trim()
    }),
    requestRef = db.doc(
      '_membershipPaymentRequests/' + Evidence.hash(['fee-rollover', actor.uid, value.requestId])
    );
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const previous = await tx.get(requestRef);
    if (previous.exists) {
      if (previous.data().fingerprint !== fingerprint)
        M.fail(409, 'This review request was already used.');
      return { ...previous.data().result, replayed: true };
    }
    const { c, snapshot, proposalHash } = await prepare(db, tx, actor, value, now);
    if (proposalHash !== value.proposalHash)
      M.fail(409, 'The approved fee schedule changed. Preview and review the new amount again.');
    const reviewId = randomUUID(),
      timestamp = new Date(now).toISOString(),
      revision = c.app.revision + 1,
      result = { applicationId: c.ref.id, revision, reviewId, ecApprovalRetained: true };
    tx.create(db.doc('_membershipFeeReviews/' + reviewId), {
      reviewId,
      applicationId: c.ref.id,
      membershipId: c.memberRef.id,
      personId: c.app.applicantPersonId,
      ecApprovalDecisionId: c.approvalRef.id,
      originalFeeHash: Evidence.hash(c.approval.feeSnapshot),
      previousReviewId: c.app.feeReviewId || null,
      previousFeeSnapshot: c.snapshot,
      feeSnapshot: snapshot,
      reviewedBy: actor.uid,
      reviewedAt: timestamp,
      notes: value.notes.trim()
    });
    tx.update(c.ref, {
      feeSnapshot: snapshot,
      feeReviewId: reviewId,
      revision,
      updatedAt: timestamp
    });
    tx.update(c.memberRef, { feeSnapshot: snapshot, feeReviewId: reviewId });
    tx.set(db.doc('_membershipApplicantIndex/' + c.app.applicantPersonId), {
      applicationId: c.ref.id,
      state: 'approved_pending_payment',
      membershipId: c.memberRef.id,
      inPersonReviewRequired: false,
      paymentDue: {
        currency: snapshot.currency,
        totalCents: snapshot.totalCents,
        annualFeeCents: snapshot.annualFeeCents,
        joiningFeeCents: snapshot.joiningFeeCents,
        periodStartDate: snapshot.period.startDate,
        periodEndDate: snapshot.period.endDate
      },
      updatedAt: timestamp
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.new_year_fee_reviewed',
      userId: actor.uid,
      applicationId: c.ref.id,
      reviewId,
      periodStartYear: snapshot.period.startYear,
      timestamp
    });
    tx.create(requestRef, { fingerprint, result, actorUid: actor.uid, createdAt: timestamp });
    return { ...result, replayed: false };
  });
}
module.exports = { preview, issue, quoteHash };
