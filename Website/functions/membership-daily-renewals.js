'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Dates = require('./membership-eligibility-model'),
  Ledger = require('./membership-daily-ledger'),
  Daily = require('./membership-daily-settlement');
const R = () => require('./membership-renewal-payments');
async function context(db, tx, periodId, options = {}) {
  const now = options.now ?? Date.now(),
    c = await R().readBase(db, tx, periodId, {
      ...options,
      allowPartial: true,
      skipDailyGuard: true,
      deferPrincipalDate: !!(options.manualReceipts || options.incomingReceipt)
    }),
    asOfDate = options.principalPaidOn || Fee.sydneyDate(now),
    incoming = (options.manualReceipts || []).map((r) => ({
      // Set only when a merged duplicate's own payment record is kept (#292).
      allocationId: r.allocationId || E.hash([r.referenceId, 'rn_' + periodId]),
      amountCents: r.allocationCents,
      receivedDate: r.receivedDate
    }));
  if (options.incomingReceipt) incoming.push(options.incomingReceipt);
  const ledger = await Ledger.load(db, tx, {
    periodId,
    period: c.period,
    member: c.member,
    billSnapshot: c.snapshot,
    now,
    asOfDate,
    incoming,
    waiverOverride: options.waiverOverride || null,
    allowDisabled: c.paid
  });
  if (
    !c.paid &&
    !require('./membership-payment-holds').extended(c.period) &&
    c.period.expectedCents > 0 &&
    Fee.sydneyDate(now) > c.snapshot.period.startYear + '-09-30' &&
    (!ledger.proposed.principalPaidOn ||
      ledger.proposed.principalPaidOn > c.snapshot.period.startYear + '-09-30')
  )
    M.fail(
      409,
      'The annual principal was not received before cessation; use the reviewed reinstatement process.'
    );
  if (c.paid && !ledger.before.fullyPaid)
    M.fail(409, 'The recorded renewal no longer has full verified dues.');
  return {
    ...c,
    now,
    billSnapshot: c.snapshot,
    dailyLedger: ledger,
    snapshot: c.paid
      ? Ledger.finalSnapshot(c.snapshot, { ...ledger, proposed: ledger.before })
      : Ledger.chargeSnapshot(c.snapshot, ledger)
  };
}
async function paidEvidence(db, tx, c) {
  const p = c.period,
    d = M.validId(p.paymentDecisionId)
      ? (await tx.get(db.doc('_membershipDecisions/' + p.paymentDecisionId))).data()
      : null;
  if (
    !c.paid ||
    !c.dailyLedger.before.fullyPaid ||
    !d ||
    d.state !== 'renewal-payment-verified' ||
    d.membershipId !== c.member.id ||
    d.personId !== c.member.personId ||
    d.periodId !== p.periodId ||
    d.billingDecisionId !== p.billingDecisionId ||
    d.previousAdmissionDecisionId !== c.billing.admissionDecisionId ||
    E.hash(d.feeSnapshot) !== E.hash(c.snapshot) ||
    E.hash(d.allocationIds) !== E.hash(p.allocationIds) ||
    !Number.isFinite(Date.parse(d.createdAt))
  )
    M.fail(409, 'The original renewal payment verification needs review.');
  const received = c.dailyLedger.before.principalPaidOn;
  if (
    !Dates.validDate(received) ||
    // A payment moved from a merged duplicate (#292) may be older than this bill.
    (!p.mergedPaymentId && received < Fee.sydneyDate(Date.parse(c.billing.createdAt))) ||
    (c.period.expectedCents > 0 &&
      !require('./membership-payment-holds').extended(c.period) &&
      received > c.billSnapshot.period.startYear + '-09-30') ||
    Date.parse(d.createdAt) > (c.now ?? Date.now()) + 60000
  )
    M.fail(409, 'Review the recorded principal receipt date.');
  if (d.principalPaidOn && d.principalPaidOn !== received)
    M.fail(409, 'The principal receipt date differs from its verified sources.');
  return d;
}
function settle(db, tx, c, allocationIds, actorUid, now = Date.now()) {
  const l = c.dailyLedger,
    q = l.proposed;
  if (E.hash(allocationIds) !== E.hash(l.incoming.map((r) => r.allocationId)))
    M.fail(409, 'The new receipt allocations differ from the assessed payment.');
  if (!q.fullyPaid && !Daily.enabled())
    M.fail(503, 'Partial renewal payment recording is not enabled.');
  if (!q.fullyPaid && !allocationIds.length) M.fail(400, 'A verified partial receipt is required.');
  const decisionId = randomUUID(),
    createdAt = new Date(now).toISOString(),
    revision = c.app.revision + 1,
    allIds = l.allIds,
    feeSnapshot = Ledger.finalSnapshot(c.billSnapshot, l);
  tx.create(db.doc('_membershipDecisions/' + decisionId), {
    state: q.fullyPaid ? 'renewal-payment-verified' : 'renewal-payment-partial',
    category: 'ordinary',
    membershipId: c.member.id,
    personId: c.member.personId,
    periodId: c.period.periodId,
    billingDecisionId: c.period.billingDecisionId,
    previousAdmissionDecisionId: c.billing.admissionDecisionId,
    previousPartialDecisionId: c.period.partialPaymentDecisionId || null,
    feeSnapshot,
    lastPaymentSnapshot: c.snapshot,
    allocationIds: allIds,
    newAllocationIds: allocationIds,
    principalPaidOn: q.principalPaidOn,
    principalPaidCents: q.principalPaidCents,
    verifiedLateFeePaidCents: q.lateFeePaidCents,
    grossLateFeeCents: q.grossLateFeeCents,
    waivedLateFeeCents: q.waivedLateFeeCents,
    waiverDecisionId: l.waiverDecisionId,
    receiptEvidenceHash: E.hash([...l.existing, ...l.incoming]),
    revision,
    verifiedBy: actorUid,
    createdAt
  });
  tx.update(c.ref, {
    verifiedPaidCents: q.principalPaidCents,
    verifiedLateFeePaidCents: q.lateFeePaidCents,
    assessedLateFeeCents: q.grossLateFeeCents,
    waivedLateFeeCents: q.waivedLateFeeCents,
    principalPaidOn: q.principalPaidOn,
    paymentStatus: q.fullyPaid
      ? c.period.expectedCents === 0
        ? 'verified-no-charge'
        : 'verified'
      : q.principalDueCents === 0
        ? 'late-fee-pending'
        : 'part-paid',
    allocationIds: allIds,
    ...(q.fullyPaid
      ? { paymentDecisionId: decisionId, paymentVerifiedAt: createdAt }
      : { partialPaymentDecisionId: decisionId }),
    paymentRevision: revision
  });
  if (!c.originalReceiptKept)
    require('./membership-receipts').recordRenewal(db, tx, c, { decisionId, allocationIds, now });
  const due = Fee.sydneyDate(now) >= c.period.startDate;
  if (q.fullyPaid && due) R().activate(db, tx, c, decisionId, actorUid, now);
  else if (!q.fullyPaid && q.principalDueCents === 0 && c.suspension) {
    const lifted = randomUUID();
    tx.create(db.doc('_membershipDecisions/' + lifted), {
      state: 'approved',
      category: 'ordinary',
      admissionType: 'annual-fee-principal-clearance',
      membershipId: c.member.id,
      personId: c.member.personId,
      periodId: c.period.periodId,
      liftedSuspensionDecisionId: c.member.suspensionDecisionId,
      principalPaidOn: q.principalPaidOn,
      paymentDecisionId: decisionId,
      actorUid,
      createdAt
    });
    tx.update(c.memberRef, {
      status: 'active',
      paymentState: 'late-fee-outstanding',
      principalClearanceDecisionId: lifted
    });
    tx.set(db.doc('_communityState/identity'), {
      generation: (c.state.data()?.generation || 0) + 1
    });
  }
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: q.fullyPaid
      ? 'membership.renewal_payment_verified'
      : 'membership.renewal_partial_receipt_verified',
    userId: actorUid,
    membershipId: c.member.id,
    periodId: c.period.periodId,
    decisionId,
    allocationCount: allocationIds.length,
    timestamp: createdAt
  });
  return {
    applicationId: 'rn_' + c.period.periodId,
    membershipId: c.member.id,
    periodId: c.period.periodId,
    paymentVerified: true,
    fullyPaid: q.fullyPaid,
    activated: q.fullyPaid && due,
    status: q.fullyPaid
      ? due
        ? 'active'
        : 'renewal-paid-ahead'
      : q.principalDueCents === 0
        ? 'late-fee-balance-required'
        : 'partial-payment-recorded',
    principalDueCents: q.principalDueCents,
    lateFeeDueCents: q.lateFeeDueCents,
    remainingCents: q.payableCents
  };
}
async function finalize(db, periodId, { now = Date.now(), uid } = {}) {
  if (!Daily.enabled() || !R().flag()) return { disabled: true };
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, periodId, { now, allowPaid: true });
    if (uid && c.uid !== uid) M.fail(403, 'The account mapping changed.');
    if (c.paid) {
      await paidEvidence(db, tx, c);
      return { paymentVerified: true, fullyPaid: true, replayed: true };
    }
    if (!c.dailyLedger.before.fullyPaid) return { paymentVerified: false, fullyPaid: false };
    return settle(db, tx, c, [], 'membership-ec-waiver-clearance', now);
  });
}
module.exports = { context, paidEvidence, settle, finalize };
