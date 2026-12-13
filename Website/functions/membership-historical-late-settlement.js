'use strict';
// Historical financial reconciliation only: never activates a membership or rewrites standing.
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model'),
  P = require('./membership-payment-store'),
  Ledger = require('./membership-daily-ledger'),
  Budget = require('./membership-source-budget');
const grants = ['membership-finance'];
const enabled = () =>
  process.env.MWA_MEMBERSHIP_HISTORICAL_LATE_SETTLEMENT_ENABLED === 'true' &&
  process.env.MWA_MEMBERSHIP_DAILY_FEES_ENABLED === 'true' &&
  process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true';
function evidence(v, label) {
  if (typeof v !== 'string' || !v.trim() || v.length > 500 || M.hasControl(v))
    M.fail(400, 'Record ' + label + ' without bank/card or identity-document details.');
  return v.trim();
}
function input(v, now) {
  if (v?.principalWaiverCents || v?.annualFeeWaiverCents || v?.membershipWaiverCents)
    M.fail(400, 'Membership principal cannot be waived.');
  if (!/^[a-f0-9]{64}$/.test(v?.periodId || '') || !M.validId(v.operationId))
    M.fail(400, 'Choose an original fee period and stable reconciliation operation.');
  const parsed = P.manualInput(
    {
      applicationId: 'rn_' + v.periodId,
      requestId: v.operationId,
      revision: 0,
      paymentVerified: true,
      receipts: v.receipts ?? []
    },
    { now }
  );
  return {
    periodId: v.periodId,
    operationId: v.operationId,
    receipts: parsed.receipts,
    sourceReference: evidence(v.sourceReference, 'independent accounts evidence'),
    authorityReference: evidence(v.authorityReference, 'existing reconciliation authority'),
    notes: evidence(v.notes, 'a short financial reconciliation explanation')
  };
}
async function context(db, tx, actor, value, now) {
  await Store.requireAccess(db, actor, grants, tx);
  const ref = db.doc('membershipPeriods/' + value.periodId),
    period = (await tx.get(ref)).data(),
    member = M.validId(period?.membershipId)
      ? (await tx.get(db.doc('memberships/' + period.membershipId))).data()
      : null,
    today = Fees.sydneyDate(now);
  if (
    !period ||
    !member ||
    member.category !== 'ordinary' ||
    !['active', 'suspended', 'ceased'].includes(member.status) ||
    period.personId !== member.personId ||
    !M.validId(member.personId) ||
    !(period.endDate < today) ||
    period.paymentStatus !== 'late-fee-pending' ||
    period.expectedCents !== period.verifiedPaidCents ||
    period.expectedCents <= 0
  )
    M.fail(
      409,
      'Only an expired issued renewal with fully received principal and recorded late-only dues may use this financial review.'
    );
  const record = { ...member, id: period.membershipId };
  await require('./membership-late-fees').source(
    db,
    tx,
    record,
    { ...period, periodId: value.periodId },
    { now }
  );
  const billing = (await tx.get(db.doc('_membershipDecisions/' + period.billingDecisionId))).data(),
    origin = M.validId(billing?.admissionDecisionId)
      ? await require('./membership-renewal-payments').origin(
          db,
          tx,
          record,
          billing.admissionDecisionId,
          now
        )
      : null;
  if (!origin)
    M.fail(409, 'Original admitted membership evidence needs separate historical review.');
  const person = (await tx.get(db.doc('communityPeople/' + record.personId))).data(),
    index = (await tx.get(db.doc('_communityMembershipIndex/' + record.personId))).data(),
    number = (
      await tx.get(db.doc('_membershipNumbers/' + E.hash(record.membershipNumber || '')))
    ).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + record.personId))).data(),
    siblings = await tx.get(
      db.collection('memberships').where('personId', '==', record.personId).limit(2)
    );
  const account = M.validId(owner?.uid)
    ? (await tx.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
    : null;
  if (
    !person ||
    person.mergedInto ||
    index?.membershipId !== record.id ||
    number?.membershipId !== record.id ||
    siblings.size !== 1 ||
    siblings.docs[0].id !== record.id ||
    (owner &&
      (!M.validId(owner.uid) ||
        account?.status !== 'active' ||
        account.personId !== record.personId ||
        account.identityAssistancePending))
  )
    M.fail(
      409,
      'Resolve the permanent person, account and membership identity before historical reconciliation.'
    );
  const checkout = (await tx.get(db.doc('_membershipStripeCheckouts/rn_' + value.periodId))).data(),
    ri = (await tx.get(db.doc('_membershipReinstatementIndex/' + record.id))).data(),
    riCheckout = M.validId(ri?.requestId)
      ? (await tx.get(db.doc('_membershipStripeCheckouts/ri_' + ri.requestId))).data()
      : null;
  if (
    [checkout, riCheckout].some((v) => v && !['closed-unpaid', 'expired-unpaid'].includes(v.status))
  )
    M.fail(
      409,
      'Reconcile existing card checkout evidence before recording historical funds or clearance.'
    );
  const before = await Ledger.load(db, tx, {
    periodId: value.periodId,
    period,
    member: record,
    billSnapshot: period.feeSnapshot,
    now,
    allowDisabled: true
  });
  if (
    before.before.principalDueCents !== 0 ||
    !before.before.principalPaidOn ||
    before.before.principalPaidOn > period.feeSnapshot.period.startYear + '-09-30'
  )
    M.fail(
      409,
      'Principal was not independently received before cessation; use reviewed reinstatement.'
    );
  if (
    value.receipts.some(
      (r) =>
        r.receivedDate < before.before.principalPaidOn ||
        r.receivedDate < Fees.sydneyDate(Date.parse(billing.createdAt))
    )
  )
    M.fail(409, 'Historical late-fee receipts cannot rewrite the original principal receipt date.');
  const rows = [];
  for (const receipt of value.receipts) {
    const sourceRef = db.doc('_membershipPaymentReferences/' + receipt.referenceId),
      snap = await tx.get(sourceRef),
      source = snap.data(),
      allocationId = E.hash([
        'historical-late',
        receipt.referenceId,
        value.periodId,
        actor.uid,
        value.operationId
      ]);
    if ((await tx.get(db.doc('_membershipPaymentAllocations/' + allocationId))).exists)
      M.fail(409, 'That historical allocation already exists.');
    if (
      source &&
      (!Budget.valid(source) ||
        source.sourceTotalCents !== receipt.sourceTotalCents ||
        source.method !== receipt.method ||
        source.receivedDate !== receipt.receivedDate ||
        source.financialReviewRequired ||
        source.refunded ||
        source.duplicateCertificationId ||
        source.providerExcessRecordId ||
        (source.returnedExcessCents ?? 0) > 0 ||
        !M.validId(source.verifiedBy) ||
        !Number.isFinite(Date.parse(source.verifiedAt)) ||
        Date.parse(source.verifiedAt) > now + 60000)
    )
      M.fail(409, 'Existing receipt funds need separate source/return reconciliation.');
    const returned = await tx.get(
      db
        .collection('_membershipExcessReturns')
        .where('referenceId', '==', receipt.referenceId)
        .limit(1)
    );
    if (!returned.empty)
      M.fail(409, 'Existing return history needs separate financial reconciliation.');
    const allocations = await tx.get(
      db
        .collection('_membershipPaymentAllocations')
        .where('referenceId', '==', receipt.referenceId)
        .limit(81)
    );
    if (allocations.size > 80)
      M.fail(422, 'Extended shared receipt history needs separate reconciliation.');
    let allocated = 0;
    for (const d of allocations.docs) {
      const a = d.data();
      if (
        a.allocationId !== d.id ||
        a.referenceId !== receipt.referenceId ||
        a.method !== receipt.method ||
        a.currency !== 'AUD' ||
        a.financialReviewRequired ||
        !Number.isSafeInteger(a.amountCents) ||
        a.amountCents <= 0
      )
        M.fail(409, 'Original shared receipt allocations need reconciliation.');
      allocated += a.amountCents;
    }
    if (
      !Number.isSafeInteger(allocated) ||
      allocated !== (source?.allocatedCents ?? 0) ||
      allocated + receipt.allocationCents > receipt.sourceTotalCents
    )
      M.fail(409, 'The receipt has insufficient independently unallocated funds.');
    rows.push({ receipt, sourceRef, source, allocationId });
  }
  const incoming = rows.map(({ receipt, allocationId }) => ({
      allocationId,
      amountCents: receipt.allocationCents,
      receivedDate: receipt.receivedDate
    })),
    ledger = await Ledger.load(db, tx, {
      periodId: value.periodId,
      period,
      member: record,
      billSnapshot: period.feeSnapshot,
      now,
      incoming,
      allowDisabled: true
    }),
    amountCents = incoming.reduce((n, r) => n + r.amountCents, 0);
  if (
    amountCents > before.before.lateFeeDueCents ||
    ledger.proposed.principalPaidOn !== before.before.principalPaidOn ||
    ledger.proposed.principalPaidCents !== period.expectedCents
  )
    M.fail(
      409,
      'Only the verified remaining late fee may be settled; principal and its date are preserved.'
    );
  return {
    ref,
    period,
    record,
    billing,
    ledger,
    rows,
    amountCents,
    token: E.hash([
      value,
      period,
      member,
      billing,
      origin,
      person,
      index,
      number,
      owner,
      account,
      ledger,
      rows.map((r) => [r.receipt, r.source ?? null, r.allocationId])
    ])
  };
}
async function preview(db, actor, v, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  const value = input(v, now);
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, actor, value, now);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.historical_late_previewed',
      userId: actor.uid,
      membershipId: c.record.id,
      periodId: value.periodId,
      timestamp: new Date(now).toISOString()
    });
    return {
      periodId: value.periodId,
      periodLabel: c.period.feeSnapshot.period.label,
      principalPaidCents: c.period.expectedCents,
      principalPaidOn: c.ledger.before.principalPaidOn,
      lateFeeDueCents: c.ledger.before.lateFeeDueCents,
      amountCents: c.amountCents,
      remainingCents: c.ledger.proposed.lateFeeDueCents,
      waivedLateFeeCents: c.ledger.proposed.waivedLateFeeCents,
      reviewToken: E.hash([actor.uid, c.token]),
      enabled: enabled(),
      financialOnly: true,
      requiresCurrentYearReview: true
    };
  });
}
async function record(db, actor, v, { now = Date.now(), enabled: allow = enabled() } = {}) {
  await Store.requireAccess(db, actor, grants);
  if (!allow) M.fail(503, 'Historical late-only reconciliation is not enabled.');
  const value = input(v, now);
  if (
    v.confirmed !== true ||
    v.fundsVerified !== true ||
    v.unallocatedFundsVerified !== true ||
    v.paymentAuthorityVerified !== true ||
    !/^[a-f0-9]{64}$/.test(v.reviewToken || '')
  )
    M.fail(
      400,
      'Confirm actual received/unallocated funds or existing EC waiver, reconciliation authority and financial-only review.'
    );
  const key = E.hash(['historical-late-reconciliation', actor.uid, value.operationId]),
    op = db.doc('_membershipPaymentRequests/' + key),
    fingerprint = E.hash([value, v.reviewToken]);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, grants, tx);
    const previous = (await tx.get(op)).data();
    if (previous) {
      if (
        previous.kind !== 'historical-late-fee-reconciliation' ||
        previous.actorUid !== actor.uid ||
        previous.fingerprint !== fingerprint ||
        previous.fundsVerified !== true ||
        previous.unallocatedFundsVerified !== true ||
        previous.paymentAuthorityVerified !== true ||
        !previous.input ||
        E.hash([previous.input, previous.reviewToken]) !== previous.fingerprint ||
        !Array.isArray(previous.afterAllocations) ||
        !previous.result
      )
        M.fail(409, 'Historical operation evidence changed. Use a new reviewed operation.');
      for (const a of previous.afterAllocations) {
        const row = (
            await tx.get(db.doc('_membershipPaymentAllocations/' + a.allocationId))
          ).data(),
          source = (await tx.get(db.doc('_membershipPaymentReferences/' + a.referenceId))).data();
        if (
          !row ||
          E.hash(row) !== E.hash(a) ||
          !Budget.valid(source) ||
          source.refunded ||
          source.financialReviewRequired ||
          source.allocatedCents < a.amountCents
        )
          M.fail(409, 'Recorded historical receipt proof needs financial review.');
      }
      return {
        periodId: previous.result.periodId,
        decisionId: previous.result.decisionId,
        amountCents: previous.result.amountCents,
        fullySettled: previous.result.fullySettled,
        financialOnly: true,
        requiresCurrentYearReview: true,
        replayed: true
      };
    }
    const c = await context(db, tx, actor, value, now);
    if (v.reviewToken !== E.hash([actor.uid, c.token]))
      M.fail(409, 'Original fees, receipts, identity or EC waiver changed. Preview again.');
    if (!c.rows.length && !c.ledger.before.fullyPaid)
      M.fail(
        400,
        'Record actual late-fee payment or an existing EC-approved waiver before clearance.'
      );
    const at = new Date(now).toISOString(),
      q = c.ledger.proposed,
      revision = (c.period.paymentRevision ?? 0) + 1;
    if (!Number.isSafeInteger(revision) || revision < 1)
      M.fail(409, 'Historical financial revision needs review.');
    const afterPeriod = {
        ...c.period,
        principalPaidOn: q.principalPaidOn,
        verifiedLateFeePaidCents: q.lateFeePaidCents,
        assessedLateFeeCents: q.grossLateFeeCents,
        waivedLateFeeCents: q.waivedLateFeeCents,
        paymentStatus: q.fullyPaid ? 'verified' : 'late-fee-pending',
        allocationIds: c.ledger.allIds,
        paymentRevision: revision,
        historicalLateFeeDecisionId: key,
        ...(q.fullyPaid
          ? { paymentDecisionId: key, paymentVerifiedAt: at }
          : { partialPaymentDecisionId: key })
      },
      afterAllocations = c.rows.map(({ receipt, allocationId }) => ({
        allocationId,
        referenceId: receipt.referenceId,
        applicationId: 'rn_' + value.periodId,
        periodId: value.periodId,
        membershipId: c.record.id,
        personId: c.record.personId,
        amountCents: receipt.allocationCents,
        currency: 'AUD',
        method: receipt.method,
        verifiedBy: actor.uid,
        verifiedAt: at,
        historicalLateFeeDecisionId: key
      }));
    for (const { receipt, sourceRef, source } of c.rows)
      tx.set(sourceRef, {
        ...(source ?? {
          method: receipt.method,
          reference: receipt.reference,
          receivedDate: receipt.receivedDate,
          sourceTotalCents: receipt.sourceTotalCents,
          verifiedBy: actor.uid,
          verifiedAt: at
        }),
        allocatedCents: (source?.allocatedCents ?? 0) + receipt.allocationCents
      });
    for (const a of afterAllocations)
      tx.create(db.doc('_membershipPaymentAllocations/' + a.allocationId), a);
    tx.set(c.ref, afterPeriod);
    tx.create(db.doc('_membershipDecisions/' + key), {
      state: q.fullyPaid
        ? 'historical-renewal-dues-cleared'
        : 'historical-renewal-late-fee-partial',
      category: 'ordinary',
      membershipId: c.record.id,
      personId: c.record.personId,
      periodId: value.periodId,
      billingDecisionId: c.period.billingDecisionId,
      feeSnapshot: Ledger.finalSnapshot(c.period.feeSnapshot, c.ledger),
      principalPaidOn: q.principalPaidOn,
      waiverDecisionId: c.ledger.waiverDecisionId,
      allocationIds: c.ledger.allIds,
      newAllocationIds: afterAllocations.map((a) => a.allocationId),
      financialOnly: true,
      verifiedBy: actor.uid,
      createdAt: at
    });
    const result = {
      periodId: value.periodId,
      decisionId: key,
      amountCents: c.amountCents,
      fullySettled: q.fullyPaid,
      financialOnly: true,
      requiresCurrentYearReview: true
    };
    tx.create(op, {
      kind: 'historical-late-fee-reconciliation',
      actorUid: actor.uid,
      fingerprint,
      input: value,
      reviewToken: v.reviewToken,
      beforePeriod: c.period,
      afterPeriod,
      afterAllocations,
      result,
      fundsVerified: true,
      unallocatedFundsVerified: true,
      paymentAuthorityVerified: true,
      createdAt: at
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.historical_late_recorded',
      userId: actor.uid,
      membershipId: c.record.id,
      periodId: value.periodId,
      decisionId: key,
      timestamp: at
    });
    return { ...result, replayed: false };
  });
}
module.exports = { preview, record, enabled };
