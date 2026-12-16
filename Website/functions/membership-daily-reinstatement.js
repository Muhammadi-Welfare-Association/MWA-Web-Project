'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Dates = require('./membership-eligibility-model'),
  Daily = require('./membership-daily-settlement'),
  Model = require('./membership-daily-ledger-model');
async function newCurrentCharge(db, tx, c, p, periodId) {
  if (p.reinstatementAnnualFeeAtReadmission !== true) return false;
  const statement = M.validId(p.reinstatementStatementId)
      ? (await tx.get(db.doc('_membershipDuesStatements/' + p.reinstatementStatementId))).data()
      : null,
    line = statement?.lines?.find((v) => v.periodId === periodId),
    proof = M.validId(p.billingDecisionId)
      ? (await tx.get(db.doc('_membershipDecisions/' + p.billingDecisionId))).data()
      : null;
  if (
    !statement ||
    statement.membershipId !== c.memberRef.id ||
    statement.personId !== c.member.personId ||
    statement.currentPeriodId !== periodId ||
    !line ||
    line.existing !== false ||
    line.expectedCents !== p.expectedCents ||
    E.hash(line.feeSnapshot) !== E.hash(p.feeSnapshot) ||
    proof?.admissionType !== 'reinstatement-current-year-fee' ||
    proof.state !== 'fee-issued' ||
    E.hash(proof.feeSnapshot) !== E.hash(p.feeSnapshot) ||
    proof.statementId !== p.reinstatementStatementId ||
    proof.periodId !== periodId ||
    proof.membershipId !== c.memberRef.id ||
    proof.personId !== c.member.personId
  )
    M.fail(409, 'The new current-year reinstatement charge needs source review.');
  return true;
}
async function read(db, tx, c, p, periodId, now) {
  if (await newCurrentCharge(db, tx, c, p, periodId)) return null;
  const rate = await Daily.rate(db, tx, p.feeSnapshot, { historical: true, now });
  if (!rate && !p.dailyReinstatementAssessment) return null;
  if (rate && !Daily.enabled()) M.fail(409, 'Daily late-fee collection awaits validation.');
  const rows = [],
    ids = p.allocationIds || [],
    split = p.reinstatementAllocationIds || [];
  if (
    !Array.isArray(ids) ||
    !Array.isArray(split) ||
    ids.length + split.length > 80 ||
    new Set([...ids, ...split]).size !== ids.length + split.length
  )
    M.fail(409, 'Review the extended period receipt history.');
  async function source(allocationId) {
    const a = (await tx.get(db.doc('_membershipPaymentAllocations/' + allocationId))).data();
    if (
      !a ||
      a.membershipId !== c.memberRef.id ||
      a.personId !== c.member.personId ||
      a.currency !== 'AUD' ||
      a.financialReviewRequired ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents < 0 ||
      !M.validId(a.referenceId) ||
      !Number.isFinite(Date.parse(a.verifiedAt)) ||
      Date.parse(a.verifiedAt) > now + 60000
    )
      M.fail(409, 'The period payment source needs review.');
    const ref = (await tx.get(db.doc('_membershipPaymentReferences/' + a.referenceId))).data();
    if (
      !ref ||
      ref.financialReviewRequired ||
      ref.refunded ||
      ref.method !== a.method ||
      (a.method === 'stripe' && ref.mode !== a.mode) ||
      !Number.isSafeInteger(ref.sourceTotalCents) ||
      !Number.isSafeInteger(ref.allocatedCents) ||
      ref.allocatedCents < a.amountCents ||
      !require('./membership-source-budget').valid(ref) ||
      !Dates.validDate(ref.receivedDate) ||
      ref.receivedDate > Fee.sydneyDate(now)
    )
      M.fail(409, 'Verify the actual period receipt date and available funds.');
    return { a, ref };
  }
  for (const allocationId of ids) {
    if (!M.validId(allocationId)) M.fail(409, 'Review payment references.');
    const { a, ref } = await source(allocationId);
    if (a.applicationId !== 'rn_' + periodId || a.periodId !== periodId)
      M.fail(409, 'The original renewal receipt binding changed.');
    rows.push({ allocationId, amountCents: a.amountCents, receivedDate: ref.receivedDate });
  }
  for (const pieceId of split) {
    if (!M.validId(pieceId)) M.fail(409, 'Review period allocations.');
    const piece = (await tx.get(db.doc('_membershipPaymentPeriodAllocations/' + pieceId))).data();
    if (
      !piece ||
      piece.periodId !== periodId ||
      piece.membershipId !== c.memberRef.id ||
      !M.validId(piece.allocationId) ||
      !Number.isSafeInteger(piece.amountCents) ||
      piece.amountCents <= 0 ||
      !['principal', 'late-fee', undefined].includes(piece.component)
    )
      M.fail(409, 'Review the reinstatement period receipt.');
    const { a, ref } = await source(piece.allocationId);
    if (a.applicationId !== 'ri_' + piece.requestId)
      M.fail(409, 'Review the reinstatement source binding.');
    const all = await tx.get(
      db
        .collection('_membershipPaymentPeriodAllocations')
        .where('allocationId', '==', piece.allocationId)
        .limit(81)
    );
    if (
      all.size > 80 ||
      all.docs.some(
        (d) =>
          !Number.isSafeInteger(d.data().amountCents) ||
          d.data().amountCents <= 0 ||
          d.data().membershipId !== c.memberRef.id
      ) ||
      all.docs.reduce((n, d) => n + d.data().amountCents, 0) > a.amountCents
    )
      M.fail(409, 'Period receipts exceed their verified source.');
    rows.push({
      allocationId: pieceId,
      amountCents: piece.amountCents,
      receivedDate: ref.receivedDate
    });
  }
  const grant = await Daily.waiver(db, tx, {
      periodId,
      membershipId: c.memberRef.id,
      personId: c.member.personId,
      feeSnapshot: p.feeSnapshot
    }),
    q = Model.project({
      year: p.feeSnapshot.period.startYear,
      principalCents: p.expectedCents,
      dailyRateCents: rate,
      asOfDate: Fee.sydneyDate(now),
      receipts: rows,
      maximumWaivedCents: grant?.maximumWaivedCents || 0,
      principalDateForZero: p.principalPaidOn
    });
  if (
    q.principalPaidCents !== p.verifiedPaidCents ||
    q.lateFeePaidCents !== (p.verifiedLateFeePaidCents || 0)
  )
    M.fail(409, 'The principal or late-fee balance differs from its sources.');
  return { q, rows, waiverDecisionId: grant?.decisionId || null, receiptHash: E.hash(rows) };
}
async function decorate(db, tx, c, lines, now) {
  let lateFeeCents = 0,
    waivedLateFeeCents = 0;
  const result = [];
  for (const line of lines) {
    if (!line.existing) {
      result.push(line);
      continue;
    }
    const p = (await tx.get(db.doc('membershipPeriods/' + line.periodId))).data(),
      v = await read(db, tx, c, p, line.periodId, now);
    if (!v) {
      result.push(line);
      continue;
    }
    if (
      line.periodId === c.ceased.overduePeriodId &&
      v.q.principalPaidOn &&
      v.q.principalPaidOn < c.ceased.effectiveDate
    )
      M.fail(
        409,
        'Principal was received before cessation. Correct the standing history before requesting reinstatement.'
      );
    const q = v.q;
    lateFeeCents += q.grossLateFeeCents - q.lateFeePaidCents;
    waivedLateFeeCents += q.waivedLateFeeCents;
    result.push({
      ...line,
      previousReinstatementAllocationIds: p.reinstatementAllocationIds || [],
      dailyAssessment: {
        dailyRateCents: q.dailyRateCents,
        chargeableDays: q.chargeableDays,
        grossLateFeeCents: q.grossLateFeeCents,
        waivedLateFeeCents: q.waivedLateFeeCents,
        lateFeePaidCents: q.lateFeePaidCents,
        lateFeeDueCents: q.lateFeeDueCents,
        waiverDecisionId: v.waiverDecisionId,
        receiptHash: v.receiptHash,
        principalPaidOn: q.principalPaidOn
      }
    });
  }
  return { lines: result, lateFeeCents, waivedLateFeeCents };
}
function pieces(statement, details) {
  const remaining = details.map((d) => ({ ...d, remaining: d.amountCents })),
    out = [];
  let index = 0;
  function take(line, amount, component) {
    while (amount > 0) {
      const receipt = remaining[index];
      if (!receipt) M.fail(409, 'Receipt allocations do not cover the reviewed dues.');
      const part = Math.min(amount, receipt.remaining),
        pieceId =
          component === 'principal'
            ? E.hash([receipt.allocationId, line.periodId])
            : E.hash([receipt.allocationId, line.periodId, 'late-fee']);
      out.push({
        pieceId,
        allocationId: receipt.allocationId,
        periodId: line.periodId,
        amountCents: part,
        component,
        receivedDate: receipt.receivedDate
      });
      amount -= part;
      receipt.remaining -= part;
      if (receipt.remaining === 0) index++;
    }
  }
  for (const line of statement.lines)
    take(line, line.expectedCents - line.verifiedPaidCents, 'principal');
  for (const line of statement.lines)
    take(line, line.dailyAssessment?.lateFeeDueCents || 0, 'late-fee');
  if (remaining.some((r) => r.remaining !== 0))
    M.fail(409, 'Receipt allocations exceed the reviewed dues.');
  return out;
}
async function verify(db, tx, c, p, periodId, now) {
  const value = await read(db, tx, c, p, periodId, now);
  if (value && !value.q.fullyPaid)
    M.fail(409, 'The recorded daily dues remain unpaid or unwaived.');
  return value;
}
module.exports = { read, decorate, pieces, verify, newCurrentCharge };
