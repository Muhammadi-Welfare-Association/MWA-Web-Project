'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Late = require('./membership-late-fees-model'),
  Store = require('./community-store');
const enabled = () => process.env.MWA_MEMBERSHIP_DAILY_FEES_ENABLED === 'true';
const id = (v) => (M.validId(v) ? v : M.fail(409, 'Daily-fee evidence needs financial review.'));
async function rate(db, tx, snapshot, { historical = false, now = Date.now() } = {}) {
  const v =
    snapshot.feeVersionId === Fee.Policy.baseline.versionId
      ? Fee.Policy.baseline
      : M.validId(snapshot.feeVersionId)
        ? (await tx.get(db.doc('_membershipFeeVersions/' + snapshot.feeVersionId))).data()
        : null;
  if (!v && (!historical || snapshot.feeVersionId !== 'reviewed-historical-fee'))
    M.fail(409, 'The original approved daily-rate evidence is missing.');
  const n = v?.dailyLateFeeCents ?? 0;
  if (
    !Number.isSafeInteger(n) ||
    n < 0 ||
    (v &&
      (v.effectiveFromYear > snapshot.period.startYear ||
        v.annualFeeCents !== snapshot.annualFeeCents))
  )
    M.fail(409, 'The original approved daily-rate evidence changed.');
  require('./membership-late-notice').validate(v?.lateFeeNotice, {
    dailyRateCents: n,
    year: snapshot.period.startYear,
    now
  });
  return n;
}
function principalDate(receipts, required, { now = Date.now() } = {}) {
  if (!Number.isSafeInteger(required) || required < 0) M.fail(409, 'Review the annual principal.');
  if (required === 0) return Fee.sydneyDate(now);
  let received = 0;
  for (const r of [...receipts].sort(
    (a, b) =>
      a.receivedDate.localeCompare(b.receivedDate) || a.referenceId.localeCompare(b.referenceId)
  )) {
    received += r.allocationCents;
    if (!Number.isSafeInteger(received)) M.fail(409, 'Review receipt allocation totals.');
    if (received >= required) return r.receivedDate;
  }
  M.fail(400, 'Verified receipts must cover the full membership principal.');
}
async function waiver(db, tx, { periodId, membershipId, personId, feeSnapshot, waiverId }) {
  const selected =
    waiverId ||
    (await tx.get(db.doc('_membershipPaymentState/late-waiver-' + id(periodId)))).data()
      ?.decisionId;
  if (!selected) return null;
  const d = (await tx.get(db.doc('_membershipDecisions/' + id(selected)))).data();
  if (
    d?.state !== 'late-fee-waiver-approved' ||
    d.periodId !== periodId ||
    d.membershipId !== membershipId ||
    d.personId !== personId ||
    d.feeHash !== E.hash(feeSnapshot) ||
    !Number.isSafeInteger(d.maximumWaivedCents) ||
    d.maximumWaivedCents < 0 ||
    typeof d.ecApprovalReference !== 'string' ||
    !d.ecApprovalReference.trim() ||
    !M.validId(d.recordedBy) ||
    !Number.isFinite(Date.parse(d.recordedAt))
  )
    M.fail(409, 'The EC late-fee waiver evidence needs review.');
  return { ...d, decisionId: selected };
}
async function assess(
  db,
  tx,
  {
    periodId,
    membershipId,
    personId,
    feeSnapshot,
    principalCents,
    paidOn,
    waiverId,
    historical = false,
    now = Date.now(),
    allowDisabled = false
  }
) {
  const dailyRateCents = await rate(db, tx, feeSnapshot, { historical, now }),
    asOfDate = paidOn || Fee.sydneyDate(now);
  if (
    !require('./membership-eligibility-model').validDate(asOfDate) ||
    asOfDate > Fee.sydneyDate(now)
  )
    M.fail(409, 'The verified principal receipt date needs review.');
  const granted = await waiver(db, tx, { periodId, membershipId, personId, feeSnapshot, waiverId }),
    gross = Late.calculate({
      year: feeSnapshot.period.startYear,
      asOfDate,
      dailyRateCents,
      principalCents
    }),
    applied = Math.min(gross.grossLateFeeCents, granted?.maximumWaivedCents || 0),
    quote = Late.calculate({
      year: feeSnapshot.period.startYear,
      asOfDate,
      dailyRateCents,
      principalCents,
      waivedLateFeeCents: applied
    });
  if (quote.grossLateFeeCents > 0 && !enabled() && !allowDisabled)
    M.fail(
      409,
      'Daily late-fee collection is not enabled. Contact MWA before paying principal alone.'
    );
  return {
    ...quote,
    waiverDecisionId: granted?.decisionId || null,
    feeVersionId: feeSnapshot.feeVersionId,
    principalPaidOn: asOfDate
  };
}
function financial(base, q) {
  if (q.dailyRateCents === 0 && !q.waiverDecisionId) return base;
  return {
    ...base,
    lateFeeCents: q.lateFeeCents,
    totalCents: base.totalCents + q.lateFeeCents,
    lateFeeAssessment: {
      calculation: q.calculation,
      firstChargeDate: q.firstChargeDate,
      assessedThrough: q.chargeableDays ? q.assessedThrough : null,
      chargeableDays: q.chargeableDays,
      dailyRateCents: q.dailyRateCents,
      grossLateFeeCents: q.grossLateFeeCents,
      waivedLateFeeCents: q.waivedLateFeeCents,
      waiverDecisionId: q.waiverDecisionId,
      feeVersionId: q.feeVersionId
    }
  };
}
async function waiverState(db, tx, actor, value, now) {
  await Store.requireAccess(db, actor, ['membership-finance'], tx);
  const periodId = id(value.periodId),
    p = (await tx.get(db.doc('membershipPeriods/' + periodId))).data(),
    m =
      p && M.validId(p.membershipId)
        ? (await tx.get(db.doc('memberships/' + p.membershipId))).data()
        : null;
  if (!m || p.personId !== m.personId) M.fail(409, 'Review the permanent membership identity.');
  const record = { ...m, id: p.membershipId };
  await require('./membership-late-fees').source(db, tx, record, { ...p, periodId }, { now });
  const ledger = await require('./membership-daily-ledger').load(db, tx, {
      periodId,
      period: p,
      member: record,
      billSnapshot: p.feeSnapshot,
      now,
      allowDisabled: true
    }),
    q = ledger.before,
    basis = {
      periodId,
      membershipId: p.membershipId,
      personId: p.personId,
      feeHash: E.hash(p.feeSnapshot),
      revision: p.paymentRevision || 0,
      receiptEvidenceHash: ledger.receiptHash,
      rate: q.dailyRateCents,
      days: q.chargeableDays,
      gross: q.grossLateFeeCents,
      previousWaiverDecisionId: ledger.waiverDecisionId
    };
  return { periodId, p, record, ledger, basis, sourceHash: E.hash(basis) };
}
async function waiverPreview(db, actor, value, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  return db.runTransaction(async (tx) => {
    const c = await waiverState(db, tx, actor, value, now);
    return {
      periodId: c.periodId,
      quote: {
        ...c.ledger.before,
        maximumECWaiverCents: c.ledger.before.grossLateFeeCents - c.ledger.before.lateFeePaidCents
      },
      sourceHash: c.sourceHash,
      enabled: enabled()
    };
  });
}
async function recordWaiver(db, actor, value, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (!enabled()) M.fail(503, 'Daily late-fee waiver recording is not enabled.');
  if (
    value.ecApproved !== true ||
    typeof value.ecApprovalReference !== 'string' ||
    !value.ecApprovalReference.trim() ||
    value.ecApprovalReference.length > 500 ||
    typeof value.notes !== 'string' ||
    !value.notes.trim() ||
    value.notes.length > 1200 ||
    value.membershipWaiverCents ||
    value.principalWaiverCents ||
    value.annualFeeWaiverCents
  )
    M.fail(
      400,
      'Record EC approval, its reference and reason. Membership principal cannot be waived.'
    );
  const amount = Fee.amount(value.waivedLateFee),
    operationId = id(value.operationId),
    fingerprint = E.hash({
      periodId: value.periodId,
      sourceHash: value.sourceHash,
      amount,
      ecApprovalReference: value.ecApprovalReference.trim(),
      notes: value.notes.trim()
    }),
    requestRef = db.doc(
      '_membershipPaymentRequests/' + E.hash(['ec-late-waiver', actor.uid, operationId])
    );
  const result = await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const previous = (await tx.get(requestRef)).data();
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        M.fail(409, 'This waiver operation was already used.');
      return { ...previous.result, replayed: true };
    }
    const c = await waiverState(db, tx, actor, value, now);
    if (c.sourceHash !== value.sourceHash)
      M.fail(409, 'Dues, receipts or waiver evidence changed. Preview again.');
    if (amount > c.ledger.before.grossLateFeeCents - c.ledger.before.lateFeePaidCents)
      M.fail(400, 'Only unpaid assessed late fees may be waived; refunds require separate review.');
    const projection = require('./membership-daily-ledger-model').project({
      year: c.p.feeSnapshot.period.startYear,
      principalCents: c.p.expectedCents,
      dailyRateCents: c.ledger.dailyRateCents,
      asOfDate: Fee.sydneyDate(now),
      receipts: c.ledger.existing,
      maximumWaivedCents: amount
    });
    const checkout = (await tx.get(db.doc('_membershipStripeCheckouts/rn_' + c.periodId))).data(),
      ri = (await tx.get(db.doc('_membershipReinstatementIndex/' + c.record.id))).data(),
      riCheckout = M.validId(ri?.requestId)
        ? (await tx.get(db.doc('_membershipStripeCheckouts/ri_' + ri.requestId))).data()
        : null;
    if (
      [checkout, riCheckout].some(
        (v) => v && !['closed-unpaid', 'expired-unpaid'].includes(v.status)
      )
    )
      M.fail(409, 'Reconcile the existing card checkout before changing a waiver.');
    const decisionId = randomUUID(),
      recordedAt = new Date(now).toISOString();
    tx.create(db.doc('_membershipDecisions/' + decisionId), {
      state: 'late-fee-waiver-approved',
      category: 'ordinary',
      periodId: c.periodId,
      membershipId: c.record.id,
      personId: c.record.personId,
      feeHash: c.basis.feeHash,
      maximumWaivedCents: amount,
      previousWaiverDecisionId: c.ledger.waiverDecisionId,
      ecApprovalReference: value.ecApprovalReference.trim(),
      notes: value.notes.trim(),
      recordedBy: actor.uid,
      recordedAt
    });
    tx.set(db.doc('_membershipPaymentState/late-waiver-' + c.periodId), { decisionId });
    const saved = {
      periodId: c.periodId,
      decisionId,
      principalDueCents: projection.principalDueCents,
      lateFeeDueCents: projection.lateFeeDueCents
    };
    tx.create(requestRef, {
      fingerprint,
      result: saved,
      actorUid: actor.uid,
      createdAt: recordedAt
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.ec_late_fee_waiver_recorded',
      userId: actor.uid,
      membershipId: c.record.id,
      periodId: c.periodId,
      decisionId,
      timestamp: recordedAt
    });
    return saved;
  });
  try {
    const clearance = await require('./membership-daily-renewals').finalize(db, result.periodId, {
      now
    });
    return { ...result, clearance };
  } catch (error) {
    if (![409, 422, 503].includes(error.status)) throw error;
    return { ...result, clearance: { reviewRequired: true } };
  }
}

function expiry(ledger, year, now = Date.now()) {
  let end = Math.floor(now / 1000) + 3600;
  if (
    ledger.dailyRateCents > 0 &&
    ledger.before.principalDueCents > 0 &&
    Fee.sydneyDate(now) < year + '-10-01'
  ) {
    end = Math.min(
      end,
      Math.floor(Date.parse(require('./membership-eligibility-model').endOfSydneyDay(now)) / 1000)
    );
    if (end - Math.floor(now / 1000) < 1800)
      M.fail(
        409,
        'This daily quote closes at Sydney midnight. Start a fresh checkout after midnight.'
      );
  }
  return end;
}
module.exports = {
  expiry,
  enabled,
  rate,
  principalDate,
  waiver,
  assess,
  financial,
  waiverPreview,
  recordWaiver
};
