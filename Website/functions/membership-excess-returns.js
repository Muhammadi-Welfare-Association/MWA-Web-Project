// Records independently verified manual returns; never initiates a payment or waives dues.
'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model'),
  Dates = require('./membership-eligibility-model'),
  Budget = require('./membership-source-budget');
const enabled = () => process.env.MWA_MEMBERSHIP_EXCESS_RETURNS_ENABLED === 'true';
const grants = ['membership-finance'];
function text(v, label, max = 500) {
  if (typeof v !== 'string' || !v.trim() || v.length > max || M.hasControl(v))
    M.fail(400, 'Record ' + label + ' without sensitive bank/card details.');
  return v.trim();
}
function input(v, { now = Date.now() } = {}) {
  if (!/^[a-f0-9]{64}$/.test(v?.referenceId || ''))
    M.fail(400, 'Choose an original receipt reference.');
  const amountCents = Fees.amount(v.amount);
  if (
    amountCents <= 0 ||
    !['duplicate', 'overpayment'].includes(v.reason) ||
    !Dates.validDate(v.returnedOn) ||
    v.returnedOn > Fees.sydneyDate(now)
  )
    M.fail(400, 'Choose a positive verified excess amount, reason and actual return date.');
  return {
    referenceId: v.referenceId,
    amountCents,
    reason: v.reason,
    returnedOn: v.returnedOn,
    returnReference: text(
      v.returnReference,
      'the actual return transaction/receipt reference',
      160
    ),
    sourceReference: text(v.sourceReference, 'independent accounts evidence'),
    authorityReference: text(v.authorityReference, 'the payment authority/delegation reference'),
    notes: text(v.notes, 'a short reconciliation explanation', 1000)
  };
}
const returnKey = (v) =>
  E.hash([
    'manual-excess-return',
    v.returnReference.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ')
  ]);
async function duesProof(db, tx, allocations, now) {
  if (!allocations.size)
    M.fail(
      409,
      'An unallocated standalone duplicate needs separate source certification before any return.'
    );
  const members = new Map(),
    targets = new Set(),
    proof = [];
  for (const doc of allocations.docs) {
    const a = doc.data();
    if (!members.has(a.membershipId)) {
      const c = await require('./membership-eligibility').context(db, tx, a.membershipId, { now });
      if (
        c.record.personId !== a.personId ||
        c.identityHold ||
        c.knownMoneyDue ||
        c.ledgerUnverified ||
        !(await require('./membership-benefits').principal(db, tx, c, now))
      )
        M.fail(
          409,
          'Reconcile actual membership dues and identity before treating unused funds as excess.'
        );
      members.set(a.membershipId, c);
      proof.push([a.membershipId, c.sourceDigest]);
    }
    if (
      !members
        .get(a.membershipId)
        .periods.some((p) => Array.isArray(p.allocationIds) && p.allocationIds.includes(doc.id))
    )
      M.fail(409, 'The receipt allocation is not attached to its verified fee period.');
    if (!M.validId(a.applicationId))
      M.fail(409, 'Original payment approval needs financial review.');
    if (targets.has(a.applicationId)) continue;
    targets.add(a.applicationId);
    if (a.applicationId.startsWith('rn_')) {
      const R = require('./membership-renewal-payments'),
        c = await R.read(db, tx, a.applicationId.slice(3), { now, allowPaid: true });
      await R.paidEvidence(db, tx, c);
      proof.push([a.applicationId, c.period, c.billing]);
    } else if (a.applicationId.startsWith('ri_'))
      M.fail(
        409,
        'Reinstatement receipts need separate financial exception review before a return.'
      );
    else {
      const app = (await tx.get(db.doc('membershipApplications/' + a.applicationId))).data(),
        c = members.get(a.membershipId);
      if (
        app?.state !== 'approved' ||
        app.membershipId !== a.membershipId ||
        app.applicantPersonId !== a.personId ||
        !Number.isFinite(Date.parse(app.paymentVerifiedAt))
      )
        M.fail(409, 'The original application payment is not fully verified.');
      const approval = M.validId(c.record.previousApprovalDecisionId)
        ? (
            await tx.get(db.doc('_membershipDecisions/' + c.record.previousApprovalDecisionId))
          ).data()
        : null;
      if (
        approval?.admissionType !== 'ordinary-ec-approval' ||
        approval.state !== 'approved_pending_payment' ||
        approval.applicationId !== a.applicationId ||
        approval.membershipId !== a.membershipId ||
        approval.personId !== a.personId
      )
        M.fail(409, 'Original EC approval evidence needs financial review.');
      proof.push([a.applicationId, app, approval]);
    }
  }
  return E.hash(proof);
}
async function context(db, tx, referenceId, now, { allowStandalone = true } = {}) {
  const ref = db.doc('_membershipPaymentReferences/' + referenceId),
    snap = await tx.get(ref),
    v = snap.data();
  if (!v) M.fail(404, 'Original receipt not found.');
  if (!require('./membership-payment-methods').manual(v.method))
    M.fail(
      409,
      'Stripe returns require independent provider verification; manual recording cannot certify them.'
    );
  if (
    !Budget.valid(v) ||
    v.refunded ||
    v.financialReviewRequired ||
    !M.validId(v.verifiedBy) ||
    !Number.isFinite(Date.parse(v.verifiedAt)) ||
    Date.parse(v.verifiedAt) > now + 60000 ||
    !Dates.validDate(v.receivedDate) ||
    v.receivedDate > Fees.sydneyDate(now) ||
    typeof v.reference !== 'string' ||
    !v.reference.trim() ||
    E.hash([
      'manual',
      v.method,
      v.reference.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ')
    ]) !== referenceId
  )
    M.fail(409, 'Original receipt evidence or available funds need financial review.');
  const allocations = await tx.get(
      db
        .collection('_membershipPaymentAllocations')
        .where('referenceId', '==', referenceId)
        .orderBy('__name__')
        .limit(81)
    ),
    returns = await tx.get(
      db
        .collection('_membershipExcessReturns')
        .where('referenceId', '==', referenceId)
        .orderBy('__name__')
        .limit(81)
    );
  if (allocations.size > 80 || returns.size >= 80)
    M.fail(422, 'Extended receipt/return history needs a paginated financial review.');
  let allocated = 0,
    returned = 0;
  for (const d of allocations.docs) {
    const a = d.data();
    if (
      a.allocationId !== d.id ||
      a.referenceId !== referenceId ||
      a.method !== v.method ||
      a.currency !== 'AUD' ||
      a.financialReviewRequired ||
      !M.validId(a.membershipId) ||
      !M.validId(a.personId) ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents <= 0 ||
      !M.validId(a.verifiedBy) ||
      !Number.isFinite(Date.parse(a.verifiedAt)) ||
      Date.parse(a.verifiedAt) > now + 60000
    )
      M.fail(409, 'Allocated membership funds require source reconciliation.');
    allocated += a.amountCents;
  }
  for (const d of returns.docs) {
    const a = d.data();
    if (
      a.returnId !== d.id ||
      a.unallocatedFundsVerified !== true ||
      a.referenceId !== referenceId ||
      a.status !== 'verified-return-recorded' ||
      a.method !== v.method ||
      a.currency !== 'AUD' ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents <= 0 ||
      !M.validId(a.recordedBy) ||
      !Dates.validDate(a.returnedOn) ||
      a.returnedOn > Fees.sydneyDate(now) ||
      !Number.isFinite(Date.parse(a.recordedAt)) ||
      Date.parse(a.recordedAt) > now + 60000
    )
      M.fail(409, 'Earlier return evidence requires financial review.');
    const proof = (await tx.get(db.doc('_membershipPaymentRequests/' + d.id))).data(),
      paymentKey = typeof a.returnReference === 'string' ? returnKey(a) : '';
    const binding = paymentKey
      ? (await tx.get(db.doc('_membershipReturnReferences/' + paymentKey))).data()
      : null;
    if (
      proof?.kind !== 'verified-excess-return' ||
      proof.before?.referenceId !== referenceId ||
      !Budget.valid(proof.before) ||
      proof.before.sourceTotalCents !== v.sourceTotalCents ||
      a.amountCents >
        proof.before.sourceTotalCents -
          proof.before.allocatedCents -
          (proof.before.returnedExcessCents ?? 0) ||
      E.hash(proof.after) !== E.hash(a) ||
      binding?.returnId !== d.id ||
      binding.referenceId !== referenceId ||
      binding.amountCents !== a.amountCents
    )
      M.fail(409, 'Earlier return audit proof requires financial review.');
    returned += a.amountCents;
  }
  if (
    !Number.isSafeInteger(allocated) ||
    !Number.isSafeInteger(returned) ||
    allocated !== v.allocatedCents ||
    returned !== (v.returnedExcessCents ?? 0) ||
    !Number.isSafeInteger(v.excessReturnRevision ?? 0) ||
    (v.excessReturnRevision ?? 0) !== returns.size
  )
    M.fail(409, 'Receipt allocation/return counters differ from their original evidence.');
  let dues;
  if (v.duplicateCertificationId) {
    if (
      !allowStandalone ||
      allocations.size ||
      !M.validId(v.duplicateCertificationId) ||
      !/^[a-f0-9]{64}$/.test(v.duplicateOfReferenceId || '') ||
      v.duplicateOfReferenceId === referenceId
    )
      M.fail(
        409,
        'Certified duplicate funds cannot be allocated to fees or chained to another duplicate.'
      );
    const proof = (
        await tx.get(db.doc('_membershipPaymentRequests/' + v.duplicateCertificationId))
      ).data(),
      fields = [
        'method',
        'reference',
        'receivedDate',
        'sourceTotalCents',
        'allocatedCents',
        'verifiedBy',
        'verifiedAt',
        'duplicateCertificationId',
        'duplicateOfReferenceId'
      ],
      sealed = Object.fromEntries(fields.map((k) => [k, v[k]]));
    if (
      proof?.kind !== 'duplicate-receipt-certified' ||
      proof.fundsReceivedVerified !== true ||
      proof.originalPayerVerified !== true ||
      proof.duplicatePurposeVerified !== true ||
      proof.createdAt !== v.verifiedAt ||
      proof.input?.referenceId !== referenceId ||
      proof.input.primaryReferenceId !== v.duplicateOfReferenceId ||
      proof.input.totalCents !== v.sourceTotalCents ||
      proof.input.sourceReference !== proof.sourceReference ||
      proof.input.authorityReference !== proof.authorityReference ||
      proof.input.notes !== proof.notes ||
      E.hash([proof.input, proof.reviewToken]) !== proof.fingerprint ||
      proof.actorUid !== v.verifiedBy ||
      proof.primaryReferenceId !== v.duplicateOfReferenceId ||
      E.hash(proof.afterSource) !== E.hash(sealed)
    )
      M.fail(409, 'The unallocated duplicate receipt needs independent certification review.');
    const original = await context(db, tx, v.duplicateOfReferenceId, now, {
      allowStandalone: false
    });
    dues = E.hash([proof.afterSource, original.token]);
  } else dues = await duesProof(db, tx, allocations, now);

  const availableCents = v.sourceTotalCents - allocated - returned;
  return {
    ref,
    value: v,
    availableCents,
    token: E.hash([
      referenceId,
      snap.updateTime.toDate().toISOString(),
      v,
      allocations.docs.map((d) => [d.id, d.data()]),
      returns.docs.map((d) => [d.id, d.data()]),
      dues
    ])
  };
}
function dto(referenceId, c) {
  return {
    referenceId,
    method: c.value.method,
    reference: c.value.reference,
    sourceTotalCents: c.value.sourceTotalCents,
    allocatedCents: c.value.allocatedCents,
    returnedExcessCents: c.value.returnedExcessCents ?? 0,
    availableCents: c.availableCents
  };
}
function check(v, c) {
  if (v.amountCents > c.availableCents)
    M.fail(
      409,
      'Only verified unallocated excess can be returned. Required membership fees cannot be reduced.'
    );
  if (v.returnedOn < c.value.receivedDate)
    M.fail(400, 'The return date cannot precede the original receipt.');
}
async function preview(db, actor, v, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  const value = input(v, { now });
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const c = await context(db, tx, value.referenceId, now);
    check(value, c);
    const key = returnKey({ ...value, method: c.value.method });
    if ((await tx.get(db.doc('_membershipReturnReferences/' + key))).exists)
      M.fail(409, 'That return transaction reference is already recorded.');
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.excess_return_previewed',
      userId: actor.uid,
      referenceId: value.referenceId,
      timestamp: new Date(now).toISOString()
    });
    return {
      ...dto(value.referenceId, c),
      amountCents: value.amountCents,
      remainingExcessCents: c.availableCents - value.amountCents,
      reviewToken: E.hash([actor.uid, value, c.token]),
      enabled: enabled(),
      recordsOnly: true
    };
  });
}
async function record(db, actor, v, { now = Date.now(), enabled: allow = enabled() } = {}) {
  await Store.requireAccess(db, actor, grants);
  if (!allow) M.fail(503, 'Verified excess return recording is not enabled.');
  const value = input(v, { now });
  if (
    !M.validId(v.operationId) ||
    v.confirmed !== true ||
    v.originalPayerVerified !== true ||
    v.unallocatedFundsVerified !== true ||
    v.paymentReturned !== true ||
    !/^[a-f0-9]{64}$/.test(v.reviewToken || '')
  )
    M.fail(
      400,
      'Review the excess and attest the actual return to the original payer and payment authority.'
    );
  const id = E.hash(['membership-excess-return', actor.uid, v.operationId]),
    fingerprint = E.hash([value, v.reviewToken]),
    requestRef = db.doc('_membershipPaymentRequests/' + id);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const previous = (await tx.get(requestRef)).data();
    if (previous) {
      if (previous.kind !== 'verified-excess-return' || previous.fingerprint !== fingerprint)
        M.fail(409, 'Use a new operation for changed return evidence.');
      const result = previous.result;
      if (
        result?.returnId !== id ||
        result.referenceId !== value.referenceId ||
        result.amountCents !== value.amountCents ||
        !Number.isSafeInteger(result.remainingExcessCents) ||
        result.remainingExcessCents < 0
      )
        M.fail(409, 'Return receipt needs audit review.');
      return {
        returnId: id,
        referenceId: result.referenceId,
        amountCents: result.amountCents,
        remainingExcessCents: result.remainingExcessCents,
        recordsOnly: true,
        replayed: true
      };
    }
    const c = await context(db, tx, value.referenceId, now);
    check(value, c);
    if (v.reviewToken !== E.hash([actor.uid, value, c.token]))
      M.fail(409, 'Receipt funds or return evidence changed. Preview again.');
    const key = returnKey({ ...value, method: c.value.method }),
      keyRef = db.doc('_membershipReturnReferences/' + key);
    if ((await tx.get(keyRef)).exists)
      M.fail(409, 'That actual return reference is already recorded.');
    const after = {
        ...value,
        returnId: id,
        method: c.value.method,
        currency: 'AUD',
        status: 'verified-return-recorded',
        unallocatedFundsVerified: true,
        recordedBy: actor.uid,
        recordedAt: new Date(now).toISOString()
      },
      result = {
        returnId: id,
        referenceId: value.referenceId,
        amountCents: value.amountCents,
        remainingExcessCents: c.availableCents - value.amountCents,
        recordsOnly: true
      };
    tx.create(db.doc('_membershipExcessReturns/' + id), after);
    tx.create(keyRef, {
      returnId: id,
      referenceId: value.referenceId,
      amountCents: value.amountCents
    });
    tx.create(requestRef, {
      kind: 'verified-excess-return',
      before: dto(value.referenceId, c),
      sourceReviewSeal: c.token,
      fingerprint,
      after,
      result,
      actorUid: actor.uid,
      createdAt: after.recordedAt
    });
    tx.update(c.ref, {
      returnedExcessCents: (c.value.returnedExcessCents ?? 0) + value.amountCents,
      excessReturnRevision: (c.value.excessReturnRevision ?? 0) + 1
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.excess_return_recorded',
      userId: actor.uid,
      referenceId: value.referenceId,
      returnId: id,
      timestamp: after.recordedAt
    });
    return { ...result, replayed: false };
  });
}
async function list(db, actor, after = '', { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  if (after && !/^[a-f0-9]{64}$/.test(after)) M.fail(400, 'Reload receipt review.');
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    let q = db.collection('_membershipPaymentReferences').orderBy('__name__');
    if (after) q = q.startAfter(after);
    const page = await tx.get(q.limit(26)),
      items = [];
    for (const d of page.docs.slice(0, 25)) {
      const v = d.data();
      if (
        Budget.valid(v) &&
        v.sourceTotalCents - v.allocatedCents - (v.returnedExcessCents ?? 0) <= 0 &&
        !(v.returnedExcessCents > 0)
      )
        continue;
      try {
        if (v.method === 'stripe' && v.providerExcessRecordId) {
          const native = await require('./membership-stripe-excess-records').stored(
            db,
            tx,
            d.id,
            v
          );
          items.push({
            referenceId: d.id,
            method: 'stripe',
            mode: v.mode,
            reference: v.reference,
            sourceTotalCents: v.sourceTotalCents,
            allocatedCents: 0,
            returnedExcessCents: v.returnedExcessCents,
            availableCents: 0,
            reviewRequired: false,
            providerOnly: true,
            caseId: native.result.caseId
          });
          continue;
        }
        const c = await context(db, tx, d.id, now);
        items.push({ ...dto(d.id, c), reviewRequired: false });
      } catch (e) {
        if (![404, 409, 422].includes(e.status)) throw e;
        items.push({ referenceId: d.id, reviewRequired: true, reason: e.message });
      }
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.excess_receipts_viewed',
      userId: actor.uid,
      count: items.length,
      timestamp: new Date(now).toISOString()
    });
    return {
      items,
      next: page.size > 25 ? page.docs[24].id : null,
      enabled: enabled(),
      recordsOnly: true,
      stripeReviewEnabled:
        process.env.MWA_MEMBERSHIP_STRIPE_EXCESS_REVIEW_ENABLED === 'true' &&
        process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true',
      certificationEnabled:
        enabled() && process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true'
    };
  });
}
// Internal receipt context is reused only by protected server-side certification.
module.exports = { input, preview, record, list, context };
