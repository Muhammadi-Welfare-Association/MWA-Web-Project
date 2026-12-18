'use strict';
const M = require('./community-identity');
function money(rows, allocations, references, today) {
  const byRef = new Map(),
    out = {
      recordedAnnualOutstandingCents: 0,
      recordedLateOutstandingCents: 0,
      verifiedReceivedCents: 0,
      heldReceiptCount: 0,
      periodReviewCount: 0
    };
  for (const p of rows) {
    // An unpaid bill on a merged duplicate membership was closed and is not owed.
    if (p.paymentStatus === 'closed-duplicate') continue;
    const ints =
      ['expectedCents', 'verifiedPaidCents'].every(
        (k) => Number.isSafeInteger(p[k]) && p[k] >= 0
      ) &&
      ['assessedLateFeeCents', 'waivedLateFeeCents', 'verifiedLateFeePaidCents'].every(
        (k) => p[k] === undefined || (Number.isSafeInteger(p[k]) && p[k] >= 0)
      );
    if (
      !ints ||
      p.financialReviewRequired ||
      p.verifiedPaidCents > p.expectedCents ||
      (p.waivedLateFeeCents || 0) > (p.assessedLateFeeCents || 0)
    ) {
      out.periodReviewCount++;
      continue;
    }
    const due = p.dueDate || p.startDate;
    if (!require('./membership-eligibility-model').validDate(due)) {
      out.periodReviewCount++;
      continue;
    }
    if (due <= today) {
      out.recordedAnnualOutstandingCents += p.expectedCents - p.verifiedPaidCents;
      out.recordedLateOutstandingCents += Math.max(
        0,
        (p.assessedLateFeeCents || 0) -
          (p.waivedLateFeeCents || 0) -
          (p.verifiedLateFeePaidCents || 0)
      );
    }
  }
  for (const a of allocations) {
    // Money that went back is neither received nor waiting for review.
    if (a.reversedAt) continue;
    if (
      !M.validId(a.referenceId) ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents <= 0 ||
      a.currency !== 'AUD' ||
      a.financialReviewRequired
    ) {
      out.heldReceiptCount++;
      continue;
    }
    const existing = byRef.get(a.referenceId) || { sum: 0, methods: new Set(), modes: new Set() };
    existing.sum += a.amountCents;
    existing.methods.add(a.method);
    existing.modes.add(a.mode || '');
    byRef.set(a.referenceId, existing);
  }
  for (const ref of references) {
    const a = byRef.get(ref.id);
    if (!a) continue;
    byRef.delete(ref.id);
    if (
      ref.refunded ||
      ref.financialReviewRequired ||
      !Number.isSafeInteger(ref.sourceTotalCents) ||
      !require('./membership-source-budget').valid(ref) ||
      ref.sourceTotalCents < a.sum ||
      ref.allocatedCents !== a.sum ||
      a.methods.size !== 1 ||
      !a.methods.has(ref.method) ||
      (ref.method === 'stripe' && (a.modes.size !== 1 || !a.modes.has(ref.mode))) ||
      !require('./membership-eligibility-model').validDate(ref.receivedDate) ||
      ref.receivedDate > today
    ) {
      out.heldReceiptCount++;
      continue;
    }
    out.verifiedReceivedCents += a.sum;
  }
  out.heldReceiptCount += byRef.size;
  if (Object.values(out).some((n) => !Number.isSafeInteger(n) || n < 0))
    M.fail(422, 'Financial totals need source review.');
  if (Object.values(out).some((n) => !Number.isSafeInteger(n) || n < 0))
    M.fail(422, 'Financial totals need source review.');
  return out;
}
module.exports = { money };
