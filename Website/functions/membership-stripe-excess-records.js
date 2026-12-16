'use strict';
// Records completed provider returns only. No provider mutation or membership fee adjustment.
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model'),
  Budget = require('./membership-source-budget');
const grants = ['membership-finance'];
const enabled = () =>
  process.env.MWA_MEMBERSHIP_STRIPE_EXCESS_RECORDS_ENABLED === 'true' &&
  process.env.MWA_MEMBERSHIP_EXCESS_RETURNS_ENABLED === 'true' &&
  process.env.MWA_MEMBERSHIP_STRIPE_EXCESS_REVIEW_ENABLED === 'true';
const nativeProof = (v) =>
  Object.fromEntries(
    [
      'sessionId',
      'reference',
      'chargeId',
      'sourceTotalCents',
      'returnedCents',
      'receivedAt',
      'refunds'
    ].map((k) => [k, v[k]])
  );
const returnId = (mode, id) => E.hash(['stripe-excess-return', mode, id]);
function text(v, label) {
  if (typeof v !== 'string' || !v.trim() || v.length > 500 || M.hasControl(v))
    M.fail(400, 'Record ' + label + ' without bank/card or identity-document details.');
  return v.trim();
}
function input(v) {
  if (
    !M.validId(v?.applicationId) ||
    !M.validId(v.operationId) ||
    !/^[a-f0-9]{64}$/.test(v.reviewToken || '') ||
    v.confirmed !== true ||
    v.originalPayerVerified !== true ||
    v.unallocatedFundsVerified !== true ||
    v.paymentAuthorityVerified !== true
  )
    M.fail(
      400,
      'Confirm the completed original-payer return, unused duplicate funds and existing payment authority.'
    );
  return {
    applicationId: v.applicationId,
    operationId: v.operationId,
    reviewToken: v.reviewToken,
    sourceReference: text(v.sourceReference, 'independent accounts evidence'),
    authorityReference: text(v.authorityReference, 'existing payment authority'),
    notes: text(v.notes, 'a short duplicate reconciliation explanation')
  };
}
async function stored(db, tx, referenceId, source) {
  const v = source ?? (await tx.get(db.doc('_membershipPaymentReferences/' + referenceId))).data();
  if (
    !v ||
    v.method !== 'stripe' ||
    !['test', 'live'].includes(v.mode) ||
    !Budget.valid(v) ||
    v.allocatedCents !== 0 ||
    v.returnedExcessCents !== v.sourceTotalCents ||
    !M.validId(v.providerExcessRecordId) ||
    referenceId !== E.hash(['stripe', v.mode, v.reference])
  )
    M.fail(409, 'Native return receipt needs financial reconciliation.');
  const proof = (
      await tx.get(db.doc('_membershipPaymentRequests/' + v.providerExcessRecordId))
    ).data(),
    allocations = await tx.get(
      db
        .collection('_membershipPaymentAllocations')
        .where('referenceId', '==', referenceId)
        .limit(1)
    ),
    rows = await tx.get(
      db.collection('_membershipExcessReturns').where('referenceId', '==', referenceId).limit(21)
    );
  if (
    proof?.kind !== 'stripe-duplicate-returns-recorded' ||
    !allocations.empty ||
    !proof.afterSource ||
    !proof.input ||
    E.hash(proof.input) !== proof.fingerprint ||
    proof.actorUid !== v.verifiedBy ||
    proof.unallocatedFundsVerified !== true ||
    proof.originalPayerVerified !== true ||
    proof.paymentAuthorityVerified !== true ||
    E.hash(proof.afterSource) !== E.hash(v) ||
    proof.providerProof?.returnedCents !== v.sourceTotalCents ||
    !Array.isArray(proof.afterRecords) ||
    rows.size !== proof.afterRecords.length ||
    rows.size < 1 ||
    rows.size > 20 ||
    !Array.isArray(proof.providerProof.refunds) ||
    proof.providerProof.refunds.length !== rows.size ||
    v.excessReturnRevision !== rows.size ||
    proof.providerProof.sourceTotalCents !== v.sourceTotalCents ||
    proof.providerProof.reference !== v.reference ||
    proof.providerProof.sessionId !== v.sessionId
  )
    M.fail(409, 'Immutable provider return evidence needs financial reconciliation.');
  let total = 0;
  for (const doc of rows.docs) {
    const a = doc.data(),
      expected = proof.afterRecords.find((item) => item?.returnId === doc.id),
      native = proof.providerProof.refunds.find((item) => item?.refundId === a.providerRefundId),
      binding = (await tx.get(db.doc('_membershipReturnReferences/' + doc.id))).data();
    if (
      !expected ||
      !native ||
      a.recordedBy !== proof.actorUid ||
      a.recordedAt !== v.verifiedAt ||
      a.sourceReference !== proof.input.sourceReference ||
      a.authorityReference !== proof.input.authorityReference ||
      a.notes !== proof.input.notes ||
      doc.id !== returnId(v.mode, a.providerRefundId) ||
      E.hash(a) !== E.hash(expected) ||
      a.referenceId !== referenceId ||
      a.providerCaseId !== v.providerExcessRecordId ||
      a.status !== 'provider-verified-return-recorded' ||
      a.currency !== 'AUD' ||
      a.method !== 'stripe' ||
      a.mode !== v.mode ||
      a.unallocatedFundsVerified !== true ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents <= 0 ||
      native?.amountCents !== a.amountCents ||
      native.status !== 'succeeded' ||
      binding?.returnId !== doc.id ||
      binding.referenceId !== referenceId ||
      binding.amountCents !== a.amountCents ||
      binding.providerCaseId !== v.providerExcessRecordId
    )
      M.fail(409, 'Provider refund or unique return binding differs from its immutable evidence.');
    total += a.amountCents;
  }
  if (total !== v.sourceTotalCents)
    M.fail(409, 'Recorded provider returns differ from the duplicate receipt.');
  return {
    value: v,
    proof,
    result: {
      caseId: v.providerExcessRecordId,
      referenceId,
      amountCents: total,
      returnCount: rows.size,
      recordsOnly: true,
      mode: v.mode
    }
  };
}
async function record(db, actor, stripe, v, options = {}) {
  await Store.requireAccess(db, actor, grants);
  const allow = options.enabled ?? enabled();
  if (!allow || !options.stripeEnabled || !stripe)
    M.fail(503, 'Completed Stripe duplicate-return recording is not enabled.');
  const value = input(v),
    mode = options.mode ?? 'test',
    now = options.now ?? Date.now(),
    key = E.hash(['stripe-completed-excess-record', actor.uid, value.operationId]),
    op = db.doc('_membershipPaymentRequests/' + key),
    fingerprint = E.hash(value);
  async function replay(tx, previous) {
    if (
      previous.kind !== 'stripe-duplicate-returns-recorded' ||
      previous.fingerprint !== fingerprint ||
      previous.actorUid !== actor.uid ||
      previous.afterSource?.mode !== mode
    )
      M.fail(409, 'Use a new operation for changed provider reconciliation evidence.');
    const c = await stored(db, tx, previous.referenceId);
    if (c.value.providerExcessRecordId !== key)
      M.fail(409, 'Provider return operation needs financial review.');
    return { ...c.result, replayed: true };
  }
  const existing = await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const previous = (await tx.get(op)).data();
    return previous ? replay(tx, previous) : null;
  });
  if (existing) return existing;
  const Review = require('./membership-stripe-excess-review'),
    fresh = await Review.inspect(
      db,
      actor,
      stripe,
      { applicationId: value.applicationId },
      { ...options, enabled: true }
    );
  if (fresh.returnedCents !== fresh.sourceTotalCents || fresh.reviewToken !== value.reviewToken)
    M.fail(
      409,
      'All duplicate funds must be successfully returned and the current provider preview confirmed.'
    );
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const previous = (await tx.get(op)).data();
    if (previous) return replay(tx, previous);
    const c = await Review.context(db, tx, actor, value.applicationId, mode, now),
      proof = nativeProof(fresh),
      referenceId = fresh.referenceId,
      sourceRef = db.doc('_membershipPaymentReferences/' + referenceId),
      source = await tx.get(sourceRef),
      allocations = await tx.get(
        db
          .collection('_membershipPaymentAllocations')
          .where('referenceId', '==', referenceId)
          .limit(1)
      ),
      oldReturns = await tx.get(
        db.collection('_membershipExcessReturns').where('referenceId', '==', referenceId).limit(1)
      );
    if (
      fresh.recorded ||
      source.exists ||
      !allocations.empty ||
      !oldReturns.empty ||
      value.reviewToken !== E.hash([actor.uid, proof, c.token])
    )
      M.fail(
        409,
        'Source, original paid dues or provider evidence changed or was already recorded. Inspect again.'
      );
    const refs = proof.refunds.map((item) => ({ item, id: returnId(mode, item.refundId) }));
    for (const { id } of refs) {
      const existingReturn = await tx.get(db.doc('_membershipExcessReturns/' + id)),
        existingBinding = await tx.get(db.doc('_membershipReturnReferences/' + id));
      if (existingReturn.exists || existingBinding.exists)
        M.fail(409, 'A native refund is already recorded; reconcile existing evidence.');
    }
    const at = new Date(now).toISOString(),
      afterSource = {
        method: 'stripe',
        mode,
        reference: proof.reference,
        sessionId: proof.sessionId,
        receivedDate: Fees.sydneyDate(Date.parse(proof.receivedAt)),
        sourceTotalCents: proof.sourceTotalCents,
        allocatedCents: 0,
        returnedExcessCents: proof.returnedCents,
        excessReturnRevision: refs.length,
        verifiedBy: actor.uid,
        verifiedAt: at,
        providerExcessRecordId: key,
        duplicateOfReferenceId: c.primaryReferenceId
      },
      afterRecords = refs.map(({ item, id }) => ({
        returnId: id,
        referenceId,
        method: 'stripe',
        mode,
        currency: 'AUD',
        amountCents: item.amountCents,
        reason: 'duplicate',
        returnedOn: Fees.sydneyDate(Date.parse(item.returnedAt)),
        returnReference: item.refundId,
        providerRefundId: item.refundId,
        providerCaseId: key,
        status: 'provider-verified-return-recorded',
        unallocatedFundsVerified: true,
        sourceReference: value.sourceReference,
        authorityReference: value.authorityReference,
        notes: value.notes,
        recordedBy: actor.uid,
        recordedAt: at
      }));
    tx.create(sourceRef, afterSource);
    for (const row of afterRecords) {
      tx.create(db.doc('_membershipExcessReturns/' + row.returnId), row);
      tx.create(db.doc('_membershipReturnReferences/' + row.returnId), {
        returnId: row.returnId,
        referenceId,
        amountCents: row.amountCents,
        providerCaseId: key
      });
    }
    tx.create(op, {
      kind: 'stripe-duplicate-returns-recorded',
      actorUid: actor.uid,
      referenceId,
      fingerprint,
      input: value,
      providerProof: proof,
      primaryReferenceId: c.primaryReferenceId,
      primaryReviewSeal: c.token,
      originalPayerVerified: true,
      unallocatedFundsVerified: true,
      paymentAuthorityVerified: true,
      beforeSource: null,
      afterSource,
      afterRecords,
      createdAt: at
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.stripe_duplicate_returns_recorded',
      userId: actor.uid,
      referenceId,
      caseId: key,
      timestamp: at
    });
    return {
      caseId: key,
      referenceId,
      amountCents: proof.returnedCents,
      returnCount: refs.length,
      recordsOnly: true,
      mode,
      replayed: false
    };
  });
}
module.exports = { record, stored, nativeProof, enabled };
