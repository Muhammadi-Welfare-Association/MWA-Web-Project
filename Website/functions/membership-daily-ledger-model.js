'use strict';
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model'),
  Late = require('./membership-late-fees-model');
const cents = (v) => {
  if (!Number.isSafeInteger(v) || v < 0) M.fail(409, 'Payment totals need financial review.');
  return v;
};
function project({
  year,
  principalCents,
  dailyRateCents,
  asOfDate,
  receipts = [],
  maximumWaivedCents = 0,
  principalDateForZero = null
}) {
  cents(principalCents);
  cents(dailyRateCents);
  cents(maximumWaivedCents);
  if (
    principalDateForZero !== null &&
    principalDateForZero !== undefined &&
    (!Dates.validDate(principalDateForZero) || principalDateForZero > asOfDate)
  )
    M.fail(409, 'The zero-fee verification date needs review.');
  if (!Dates.validDate(asOfDate) || !Array.isArray(receipts) || receipts.length > 100)
    M.fail(422, 'An extended receipt review is required.');
  const seen = new Set(),
    rows = [...receipts]
      .map((r) => {
        if (
          !M.validId(r.allocationId) ||
          seen.has(r.allocationId) ||
          !Dates.validDate(r.receivedDate) ||
          r.receivedDate > asOfDate
        )
          M.fail(409, 'The verified receipt history needs review.');
        seen.add(r.allocationId);
        cents(r.amountCents);
        return r;
      })
      .sort(
        (a, b) =>
          a.receivedDate.localeCompare(b.receivedDate) ||
          a.allocationId.localeCompare(b.allocationId)
      );
  let remaining = principalCents,
    principalPaidOn =
      principalCents === 0 ? principalDateForZero || rows[0]?.receivedDate || asOfDate : null,
    totalReceivedCents = 0;
  const parts = [];
  for (const r of rows) {
    totalReceivedCents = cents(totalReceivedCents + r.amountCents);
    const principalPart = Math.min(remaining, r.amountCents);
    remaining -= principalPart;
    if (!remaining && !principalPaidOn) principalPaidOn = r.receivedDate;
    parts.push({
      allocationId: r.allocationId,
      receivedDate: r.receivedDate,
      principalCents: principalPart,
      lateFeeCents: r.amountCents - principalPart
    });
  }
  const gross = Late.calculate({
      year,
      asOfDate: principalPaidOn || asOfDate,
      dailyRateCents,
      principalCents
    }),
    waivedLateFeeCents = Math.min(maximumWaivedCents, gross.grossLateFeeCents),
    quote = Late.calculate({
      year,
      asOfDate: principalPaidOn || asOfDate,
      dailyRateCents,
      principalCents,
      waivedLateFeeCents
    });
  if (totalReceivedCents > quote.totalDueCents)
    M.fail(
      409,
      'Receipts exceed the actual dues. Reconcile the excess; it cannot waive principal or become a donation.'
    );
  const principalPaidCents = principalCents - remaining,
    lateFeePaidCents = totalReceivedCents - principalPaidCents,
    lateFeeDueCents = quote.lateFeeCents - lateFeePaidCents;
  return {
    ...quote,
    asOfDate,
    principalPaidOn,
    principalPaidCents,
    principalDueCents: remaining,
    lateFeePaidCents,
    lateFeeDueCents,
    totalReceivedCents,
    payableCents: cents(remaining + lateFeeDueCents),
    fullyPaid: remaining === 0 && lateFeeDueCents === 0,
    parts
  };
}
module.exports = { project };
