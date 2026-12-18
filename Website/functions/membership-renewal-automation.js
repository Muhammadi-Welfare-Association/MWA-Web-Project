'use strict';
const { randomUUID } = require('node:crypto');
const B = require('./membership-renewal-billing'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Fees = require('./membership-fees'),
  Access = require('./community-store');
const SERVICE = 'membership-renewal-automation';
const enabled = () =>
  process.env.MWA_MEMBERSHIP_RENEWALS_ENABLED === 'true' &&
  process.env.MWA_MEMBERSHIP_RENEWAL_AUTOMATION_ENABLED === 'true';
const reasons = {
  'standing-transition-review-required':
    'Review the issued annual bill, original admission, identity, suspension and actual receipt or pending-provider evidence before a standing change.',
  'renewal-payment-review-required':
    'Review renewal payment evidence and financial-year activation with an authorised financial officer.',
  'admission-review-required': 'Review the original admission, category and membership status.',
  'identity-review-required': 'Resolve the person, membership number or identity binding.',
  'account-review-required': 'Resolve the linked account identity hold.',
  'current-payment-review-required': 'Reconcile current-year payment evidence.',
  'existing-period-review-required':
    'Review the existing next-year record; another bill was not created.',
  'history-review-required': 'Review the extended financial history before renewal.',
  'dues-review-required': 'Reconcile recorded outstanding dues or financial exceptions.'
};
function audit(db, tx, action, details, now) {
  const safe = { ...details };
  if (safe.membershipId && !M.validId(safe.membershipId)) {
    safe.membershipKey = E.hash(safe.membershipId);
    delete safe.membershipId;
  }
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: SERVICE,
    ...safe,
    timestamp: new Date(now).toISOString()
  });
}
async function existingBill(db, tx, membershipId, year, now = Date.now()) {
  const member = (await tx.get(db.doc('memberships/' + membershipId))).data(),
    periodId = E.hash([membershipId, year]),
    p = (await tx.get(db.doc('membershipPeriods/' + periodId))).data();
  if (!member || !p || !M.validId(p.billingDecisionId)) return null;
  const b = (await tx.get(db.doc('_membershipDecisions/' + p.billingDecisionId))).data(),
    f = p.feeSnapshot,
    period = Fee.period(year);
  if (
    !b ||
    !f ||
    !b.feeSnapshot ||
    b.state !== 'fee-issued' ||
    b.category !== 'ordinary' ||
    b.admissionDecisionId !== member.admissionDecisionId ||
    b.periodId !== periodId ||
    b.membershipId !== membershipId ||
    b.personId !== member.personId ||
    E.hash(b.feeSnapshot) !== E.hash(f) ||
    p.periodId !== periodId ||
    p.membershipId !== membershipId ||
    p.personId !== member.personId ||
    p.startDate !== period.startDate ||
    p.endDate !== period.endDate ||
    f?.category !== 'ordinary' ||
    f.purpose !== 'renewal' ||
    f.currency !== 'AUD' ||
    f.period?.startYear !== year ||
    f.period.startDate !== period.startDate ||
    f.period.endDate !== period.endDate ||
    f.joiningFeeCents !== 0 ||
    !Number.isSafeInteger(f.annualFeeCents) ||
    f.annualFeeCents < 0 ||
    f.totalCents !== f.annualFeeCents ||
    p.expectedCents !== f.totalCents ||
    !Number.isSafeInteger(p.verifiedPaidCents) ||
    p.verifiedPaidCents < 0 ||
    p.verifiedPaidCents > p.expectedCents ||
    p.financialReviewRequired === true ||
    !['awaiting-payment', 'verified', 'verified-no-charge', 'part-paid'].includes(p.paymentStatus)
  )
    return null;
  if (
    (p.paymentStatus === 'awaiting-payment' && p.verifiedPaidCents !== 0) ||
    (p.paymentStatus === 'verified' && p.verifiedPaidCents !== p.expectedCents) ||
    (p.paymentStatus === 'verified-no-charge' &&
      (p.expectedCents !== 0 || p.verifiedPaidCents !== 0))
  )
    return null;
  const version =
    f.feeVersionId === Fee.Policy.baseline.versionId
      ? Fee.Policy.baseline
      : M.validId(f.feeVersionId)
        ? (await tx.get(db.doc('_membershipFeeVersions/' + f.feeVersionId))).data()
        : null;
  if (!version || version.effectiveFromYear > year || version.annualFeeCents !== f.annualFeeCents)
    return null;
  if (p.paymentStatus === 'part-paid') {
    try {
      const partial = await require('./membership-renewal-payments').read(db, tx, periodId, {
        now
      });
      if (partial.dailyLedger.before.totalReceivedCents <= 0 || partial.paid) return null;
    } catch (error) {
      if (![409, 422, 503].includes(error.status)) throw error;
      return null;
    }
  }
  return { periodId, billingDecisionId: p.billingDecisionId };
}
async function member(
  db,
  membershipId,
  { now = Date.now(), targetYear = Fee.currentYear(now) + 1, clock = () => now } = {}
) {
  return db.runTransaction(async (tx) => {
    if (Fee.currentYear(now) + 1 !== targetYear) return { closed: true };
    const raw = (await tx.get(db.doc('memberships/' + membershipId))).data();
    if (!raw) return { skipped: true };
    if (
      raw.category === 'honorary' ||
      [
        'approved_pending_payment',
        'draft',
        'pending_approval',
        'rejected',
        'withdrawn',
        'duplicate'
      ].includes(raw.status)
    )
      return { skipped: true };
    const reviewRef = B.reviewRef(db, membershipId, targetYear),
      previous = (await tx.get(reviewRef)).data();
    let context,
      reason = null;
    if (!M.validId(membershipId)) reason = 'identity-review-required';
    else
      try {
        context = await B.source(db, tx, { membershipId }, now);
      } catch (error) {
        if (error.renewalReason === 'renewal-window-closed') return { closed: true };
        if (!reasons[error.renewalReason]) throw error;
        reason = error.renewalReason;
      }
    if (Fee.sydneyDate(clock()) !== Fee.sydneyDate(now)) return { closed: true };
    if (context) {
      const result = await B.writeBill(
        db,
        tx,
        context,
        { actorUid: SERVICE, automatic: true },
        now
      );
      return { issued: true, ...result };
    }
    if (reason === 'existing-period-review-required') {
      const bill = await existingBill(db, tx, membershipId, targetYear, now);
      if (bill) {
        if (previous?.state === 'review-required') {
          tx.update(reviewRef, {
            state: 'resolved-bill-issued',
            ...bill,
            lastCheckedAt: new Date(now).toISOString(),
            resolvedAt: new Date(now).toISOString(),
            resolvedBy: SERVICE
          });
          audit(
            db,
            tx,
            'membership.renewal_exception_resolved',
            { membershipId, targetYear, periodId: bill.periodId },
            now
          );
        }
        return { existing: true };
      }
    }
    const at = new Date(now).toISOString();
    tx.set(reviewRef, {
      membershipId,
      targetYear,
      state: 'review-required',
      reasonCode: reason,
      firstDetectedAt: previous?.firstDetectedAt || at,
      lastCheckedAt: at,
      checks: (previous?.checks || 0) + 1,
      ...(previous?.resolvedAt ? { previousResolutionAt: previous.resolvedAt } : {})
    });
    if (previous?.state !== 'review-required' || previous.reasonCode !== reason)
      audit(
        db,
        tx,
        'membership.renewal_exception_recorded',
        { membershipId, targetYear, reasonCode: reason },
        now
      );
    return { review: true };
  });
}
async function run(db, options = {}) {
  if (!(options.enabled ?? enabled())) return { disabled: true };
  const clock = () => options.now ?? Date.now(),
    batchSize = options.batchSize ?? 25;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 50)
    M.fail(400, 'Choose 1 to 50 renewal records per batch.');
  const now = clock(),
    year = Fee.currentYear(now) + 1,
    quote = await db.runTransaction((tx) => Fees.renewalQuote(db, tx, { year, now })),
    today = Fee.sydneyDate(now);
  if (today < quote.window.opensOn || today > quote.window.renewalDueOn) return { closed: true };
  const ref = db.doc('_membershipRenewalAutomation/' + year),
    lease = randomUUID(),
    claim = await db.runTransaction(async (tx) => {
      const old = (await tx.get(ref)).data() || {};
      if (old.leaseUntil > clock()) return null;
      tx.set(ref, {
        ...old,
        targetYear: year,
        lease,
        leaseUntil: clock() + 240000,
        startedAt: new Date(clock()).toISOString()
      });
      return { cursor: old.cursor || null, cycles: old.cycles || 0 };
    });
  if (!claim) return { busy: true };
  const counts = { processed: 0, issued: 0, review: 0, existing: 0, skipped: 0 };
  try {
    let query = db.collection('memberships').orderBy('__name__');
    if (claim.cursor) query = query.startAfter(claim.cursor);
    const rows = await query.limit(batchSize + 1).get(),
      page = rows.docs.slice(0, batchSize);
    for (const doc of page) {
      const current = (await ref.get()).data();
      if (current?.lease !== lease || current.leaseUntil <= clock())
        return { leaseLost: true, ...counts };
      const result = await member(db, doc.id, { now: clock(), targetYear: year, clock });
      if (result.closed) return { closed: true, ...counts };
      counts.processed++;
      for (const key of ['issued', 'review', 'existing', 'skipped']) if (result[key]) counts[key]++;
    }
    const more = rows.size > batchSize;
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.lease !== lease || current.leaseUntil <= clock()) return;
      tx.update(ref, {
        cursor: more ? page[page.length - 1].id : null,
        cycles: claim.cycles + (more ? 0 : 1),
        lastCounts: counts,
        lastCompletedAt: new Date(clock()).toISOString(),
        leaseUntil: 0,
        lastError: null
      });
    });
    return { ...counts, hasMore: more };
  } catch (error) {
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.lease === lease)
        tx.update(ref, {
          leaseUntil: 0,
          lastError: 'retry-required',
          lastFailedAt: new Date(clock()).toISOString()
        });
    });
    throw error;
  } finally {
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.lease === lease && current.leaseUntil > 0) tx.update(ref, { leaseUntil: 0 });
    });
  }
}
async function reviews(db, actor, after) {
  await Access.requireAccess(db, actor, ['membership-finance']);
  let query = db
    .collection('_membershipRenewalReviews')
    .where('state', '==', 'review-required')
    .orderBy('__name__');
  if (after) {
    if (!M.validId(after)) M.fail(400, 'Reload renewal exceptions.');
    query = query.startAfter(after);
  }
  const rows = await query.limit(51).get(),
    items = [];
  for (const doc of rows.docs.slice(0, 50)) {
    const entry = doc.data();
    if (!Number.isInteger(entry.targetYear) || !reasons[entry.reasonCode]) continue;
    const valid = M.validId(entry.membershipId),
      m = valid ? (await db.doc('memberships/' + entry.membershipId).get()).data() : null,
      p = M.validId(m?.personId)
        ? (await db.doc('communityPeople/' + m.personId).get()).data()
        : null;
    items.push({
      reviewId: doc.id,
      membershipId: valid ? entry.membershipId : null,
      membershipNumber: m?.membershipNumber || '',
      name: [p?.profile?.firstName, p?.profile?.lastName].filter(Boolean).join(' '),
      targetYear: entry.targetYear,
      reasonCode: entry.reasonCode,
      reason: reasons[entry.reasonCode],
      lastCheckedAt: entry.lastCheckedAt,
      canPreview:
        valid &&
        entry.targetYear === Fee.currentYear() + 1 &&
        m?.status === 'active' &&
        m.category === 'ordinary'
    });
  }
  await Access.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.renewal_exceptions_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return { items, next: rows.size > 50 ? rows.docs[49].id : null, automationEnabled: enabled() };
}
module.exports = { run, reviews, member };
