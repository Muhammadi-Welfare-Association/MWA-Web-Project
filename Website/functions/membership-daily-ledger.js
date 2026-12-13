'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Dates = require('./membership-eligibility-model'),
  Model = require('./membership-daily-ledger-model');
const Daily = () => require('./membership-daily-settlement');
async function load(
  db,
  tx,
  {
    periodId,
    period,
    member,
    billSnapshot,
    now = Date.now(),
    asOfDate = Fee.sydneyDate(now),
    incoming = [],
    waiverOverride = null,
    allowDisabled = false
  }
) {
  const ids = period.allocationIds || [];
  if (
    !Array.isArray(ids) ||
    ids.length > 100 ||
    new Set(ids).size !== ids.length ||
    ids.some((v) => !M.validId(v))
  )
    M.fail(422, 'An extended receipt review is required.');
  const dailyRateCents = await Daily().rate(db, tx, billSnapshot, { now }),
    grant =
      waiverOverride ||
      (await Daily().waiver(db, tx, {
        periodId,
        membershipId: member.id,
        personId: member.personId,
        feeSnapshot: billSnapshot
      }));
  const existing = await Promise.all(
    ids.map(async (allocationId) => {
      const a = (await tx.get(db.doc('_membershipPaymentAllocations/' + allocationId))).data();
      if (
        !a ||
        a.allocationId !== allocationId ||
        a.applicationId !== 'rn_' + periodId ||
        a.membershipId !== member.id ||
        a.personId !== member.personId ||
        a.periodId !== periodId ||
        a.currency !== 'AUD' ||
        a.financialReviewRequired ||
        !Number.isSafeInteger(a.amountCents) ||
        a.amountCents < 0 ||
        !M.validId(a.referenceId) ||
        !Number.isFinite(Date.parse(a.verifiedAt)) ||
        Date.parse(a.verifiedAt) > now + 60000
      )
        M.fail(409, 'The verified receipt allocation needs review.');
      const r = (await tx.get(db.doc('_membershipPaymentReferences/' + a.referenceId))).data();
      if (
        !r ||
        r.financialReviewRequired ||
        r.refunded ||
        !Number.isSafeInteger(r.sourceTotalCents) ||
        !Number.isSafeInteger(r.allocatedCents) ||
        r.allocatedCents < a.amountCents ||
        !require('./membership-source-budget').valid(r) ||
        r.method !== a.method ||
        (a.method === 'stripe' && r.mode !== a.mode)
      )
        M.fail(409, 'The payment reference needs reconciliation.');
      const receivedDate = r.receivedDate || (!dailyRateCents ? Dates.day(r.verifiedAt) : null);
      if (!Dates.validDate(receivedDate))
        M.fail(409, 'Verify the actual principal receipt date before assessing daily fees.');
      return { allocationId, amountCents: a.amountCents, receivedDate };
    })
  );
  const parameters = {
      year: billSnapshot.period.startYear,
      principalCents: period.expectedCents,
      dailyRateCents,
      asOfDate,
      maximumWaivedCents: grant?.maximumWaivedCents || 0,
      principalDateForZero: period.principalPaidOn || Dates.day(period.paymentVerifiedAt)
    },
    before = Model.project({ ...parameters, receipts: existing });
  if (
    period.verifiedPaidCents !== before.principalPaidCents ||
    (period.verifiedLateFeePaidCents || 0) !== before.lateFeePaidCents ||
    (period.principalPaidOn && period.principalPaidOn !== before.principalPaidOn)
  )
    M.fail(409, 'The recorded principal or late-fee balance differs from its receipts.');
  const proposed = Model.project({ ...parameters, receipts: [...existing, ...incoming] });
  if (proposed.grossLateFeeCents > 0 && !Daily().enabled() && !allowDisabled) {
    const error = Error(
      'Daily late-fee collection is not enabled. Contact MWA before paying principal alone.'
    );
    error.status = 503;
    error.code = 'daily-fees-disabled';
    throw error;
  }
  return {
    before,
    proposed,
    existing,
    incoming,
    dailyRateCents,
    waiverDecisionId: grant?.decisionId || null,
    maximumWaivedCents: grant?.maximumWaivedCents || 0,
    receiptHash: E.hash(existing),
    allIds: [...ids, ...incoming.map((r) => r.allocationId)]
  };
}
function finalSnapshot(base, ledger) {
  const q = {
    ...ledger.proposed,
    waiverDecisionId: ledger.waiverDecisionId,
    feeVersionId: base.feeVersionId
  };
  return Daily().financial(base, q);
}
function chargeSnapshot(base, ledger) {
  const q = ledger.proposed,
    old = ledger.before,
    net = Math.max(0, q.lateFeeCents - old.lateFeePaidCents);
  if (!old.totalReceivedCents && ledger.dailyRateCents === 0 && !ledger.waiverDecisionId)
    return base;
  const source = finalSnapshot(base, ledger);
  return {
    ...source,
    annualFeeCents: old.principalDueCents,
    lateFeeCents: net,
    totalCents: old.principalDueCents + net,
    originalAnnualFeeCents: base.annualFeeCents,
    principalAlreadyPaidCents: old.principalPaidCents,
    receiptEvidenceHash: ledger.receiptHash
  };
}
module.exports = { load, finalSnapshot, chargeSnapshot };
