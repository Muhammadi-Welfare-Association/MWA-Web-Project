// Independent manual receipt verification only; never allocates fees or transfers money.
'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model'),
  Dates = require('./membership-eligibility-model'),
  Returns = require('./membership-excess-returns');
const grants = ['membership-finance'],
  enabled = () =>
    process.env.MWA_MEMBERSHIP_EXCESS_RETURNS_ENABLED === 'true' &&
    process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true';
function text(v, label, max = 500) {
  if (typeof v !== 'string' || !v.trim() || v.length > max || M.hasControl(v))
    M.fail(400, 'Record ' + label + ' without bank/card or identity-document details.');
  return v.trim();
}
const id = (method, reference) =>
  E.hash(['manual', method, reference.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ')]);
function input(v, { now = Date.now() } = {}) {
  if (
    !require('./membership-payment-methods').manual(v?.method) ||
    !require('./membership-payment-methods').manual(v?.primaryMethod) ||
    !Dates.validDate(v.receivedDate) ||
    v.receivedDate > Fees.sydneyDate(now)
  )
    M.fail(400, 'Choose the actual payment methods and a valid receipt date.');
  const reference = text(v.reference, 'the separately received duplicate receipt reference', 160),
    primaryReference = text(v.primaryReference, 'the original paid receipt reference', 160),
    totalCents = Fees.amount(v.sourceTotal),
    referenceId = id(v.method, reference),
    primaryReferenceId = id(v.primaryMethod, primaryReference);
  if (totalCents <= 0 || referenceId === primaryReferenceId)
    M.fail(
      400,
      'A separate positive duplicate receipt is required; do not re-enter the original payment.'
    );
  return {
    method: v.method,
    reference,
    referenceId,
    primaryMethod: v.primaryMethod,
    primaryReference,
    primaryReferenceId,
    totalCents,
    receivedDate: v.receivedDate,
    sourceReference: text(v.sourceReference, 'independent received-funds evidence'),
    authorityReference: text(v.authorityReference, 'the verification authority reference'),
    notes: text(v.notes, 'the duplicate reconciliation explanation', 1000)
  };
}
async function context(db, tx, value, now) {
  const primary = await Returns.context(db, tx, value.primaryReferenceId, now, {
      allowStandalone: false
    }),
    sourceRef = db.doc('_membershipPaymentReferences/' + value.referenceId),
    existing = await tx.get(sourceRef);
  if (existing.exists)
    M.fail(
      409,
      'That receipt already exists. Review its existing funds/returns; no duplicate source was created.'
    );
  const allocations = await tx.get(
      db
        .collection('_membershipPaymentAllocations')
        .where('referenceId', '==', value.referenceId)
        .limit(1)
    ),
    returned = await tx.get(
      db
        .collection('_membershipExcessReturns')
        .where('referenceId', '==', value.referenceId)
        .limit(1)
    );
  if (!allocations.empty || !returned.empty)
    M.fail(409, 'Existing receipt history needs financial reconciliation.');
  return { primary, sourceRef, token: E.hash([value, primary.token]) };
}
function receipt(value) {
  return {
    referenceId: value.referenceId,
    method: value.method,
    reference: value.reference,
    sourceTotalCents: value.sourceTotalCents,
    allocatedCents: 0,
    returnedExcessCents: value.returnedExcessCents ?? 0,
    availableCents: value.sourceTotalCents - (value.returnedExcessCents ?? 0),
    reviewRequired: false,
    recordsOnly: true
  };
}
async function preview(db, actor, v, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  const value = input(v, { now });
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const c = await context(db, tx, value, now);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.duplicate_receipt_previewed',
      userId: actor.uid,
      referenceId: value.referenceId,
      primaryReferenceId: value.primaryReferenceId,
      timestamp: new Date(now).toISOString()
    });
    return {
      referenceId: value.referenceId,
      primaryReferenceId: value.primaryReferenceId,
      primaryReference: c.primary.value.reference,
      primaryAllocatedCents: c.primary.value.allocatedCents,
      totalCents: value.totalCents,
      feeAllocationCents: 0,
      reviewToken: E.hash([actor.uid, c.token]),
      enabled: enabled(),
      recordsOnly: true
    };
  });
}
async function certify(db, actor, v, { now = Date.now(), enabled: allow = enabled() } = {}) {
  await Store.requireAccess(db, actor, grants);
  if (!allow) M.fail(503, 'Duplicate receipt certification is not enabled.');
  const value = input(v, { now });
  if (
    !M.validId(v.operationId) ||
    v.confirmed !== true ||
    v.fundsReceivedVerified !== true ||
    v.originalPayerVerified !== true ||
    v.duplicatePurposeVerified !== true ||
    typeof v.reviewToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.reviewToken)
  )
    M.fail(
      400,
      'Independently verify actual received duplicate funds, the original payer and the displayed paid receipt.'
    );
  const key = E.hash(['duplicate-receipt-certification', actor.uid, v.operationId]),
    operation = db.doc('_membershipPaymentRequests/' + key),
    fingerprint = E.hash([value, v.reviewToken]);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const previous = (await tx.get(operation)).data();
    if (previous) {
      if (
        previous.kind !== 'duplicate-receipt-certified' ||
        previous.fingerprint !== fingerprint ||
        previous.afterSource?.duplicateCertificationId !== key
      )
        M.fail(409, 'Use a new operation for changed receipt evidence.');
      const current = await Returns.context(db, tx, value.referenceId, now);
      return { ...receipt({ ...current.value, referenceId: value.referenceId }), replayed: true };
    }
    const c = await context(db, tx, value, now);
    if (v.reviewToken !== E.hash([actor.uid, c.token]))
      M.fail(409, 'Original funds, actual dues or receipt evidence changed. Preview again.');
    const at = new Date(now).toISOString(),
      afterSource = {
        method: value.method,
        reference: value.reference,
        receivedDate: value.receivedDate,
        sourceTotalCents: value.totalCents,
        allocatedCents: 0,
        verifiedBy: actor.uid,
        verifiedAt: at,
        duplicateCertificationId: key,
        duplicateOfReferenceId: value.primaryReferenceId
      };
    tx.create(c.sourceRef, afterSource);
    tx.create(operation, {
      kind: 'duplicate-receipt-certified',
      fingerprint,
      actorUid: actor.uid,
      primaryReferenceId: value.primaryReferenceId,
      primaryReviewSeal: c.primary.token,
      input: value,
      reviewToken: v.reviewToken,
      fundsReceivedVerified: true,
      originalPayerVerified: true,
      duplicatePurposeVerified: true,
      sourceReference: value.sourceReference,
      authorityReference: value.authorityReference,
      notes: value.notes,
      afterSource,
      createdAt: at
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.duplicate_receipt_certified',
      userId: actor.uid,
      referenceId: value.referenceId,
      primaryReferenceId: value.primaryReferenceId,
      certificationId: key,
      timestamp: at
    });
    return { ...receipt({ ...afterSource, referenceId: value.referenceId }), replayed: false };
  });
}
module.exports = { input, preview, certify };
