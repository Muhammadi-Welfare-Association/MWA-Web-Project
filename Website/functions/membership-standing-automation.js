'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  R = require('./membership-renewal-payments'),
  Ledger = require('./membership-daily-ledger'),
  Holds = require('./membership-payment-holds'),
  Emails = require('./membership-standing-emails');
const flag = () => process.env.MWA_MEMBERSHIP_STANDING_AUTOMATION_ENABLED === 'true';
function boundary(year) {
  Fee.period(year);
  return { suspendOn: year + '-08-01', ceaseOn: year + '-10-01' };
}
async function member(db, membershipId, { now = Date.now() } = {}) {
  return db.runTransaction(async (tx) => {
    const ref = db.doc('memberships/' + membershipId),
      m = (await tx.get(ref)).data();
    if (!m || m.category !== 'ordinary' || !['active', 'suspended'].includes(m.status))
      return { skipped: true };
    const year = Fee.currentYear(now),
      today = Fee.sydneyDate(now),
      dates = boundary(year);
    if (today < dates.suspendOn) return { closed: true };
    const periodId = E.hash([membershipId, year]),
      reviewRef = db.doc(
        '_membershipRenewalReviews/' + E.hash(['standing-review', membershipId, year])
      );
    let c, l;
    try {
      c = await R.readBase(db, tx, periodId, {
        now,
        allowPaid: true,
        allowPartial: true,
        skipDailyGuard: true,
        deferPrincipalDate: true
      });
      l = await Ledger.load(db, tx, {
        periodId,
        period: c.period,
        member: c.member,
        billSnapshot: c.snapshot,
        now,
        allowDisabled: true
      });
      const card = (await tx.get(db.doc('_membershipStripeCheckouts/rn_' + periodId))).data();
      if (
        card &&
        (card.financialReviewRequired ||
          !['closed-unpaid', 'expired-unpaid', 'settled'].includes(card.status))
      )
        M.fail(409, 'Review the pending provider receipt before changing standing.');
      const exceptions = await tx.get(
        db
          .collection('_membershipPaymentExceptions')
          .where('applicationId', '==', 'rn_' + periodId)
          .limit(51)
      );
      if (exceptions.size > 50 || exceptions.docs.some((d) => d.data().status !== 'resolved'))
        M.fail(409, 'Review existing payment exceptions before changing standing.');
      if (
        c.period.expectedCents > 0 &&
        !Holds.extended(c.period) &&
        l.before.principalPaidOn &&
        l.before.principalPaidOn >= dates.ceaseOn
      )
        M.fail(409, 'Review principal received after the cessation boundary.');
    } catch (error) {
      if (![409, 422, 503].includes(error.status)) throw error;
      tx.set(
        reviewRef,
        {
          membershipId,
          targetYear: year,
          state: 'review-required',
          reasonCode: 'standing-transition-review-required',
          lastCheckedAt: new Date(now).toISOString()
        },
        { merge: true }
      );
      return { review: true };
    }
    const at = new Date(now).toISOString(),
      event = (id, data) =>
        tx.create(db.doc('_membershipDecisions/' + id), {
          category: 'ordinary',
          membershipId,
          personId: m.personId,
          ...data,
          actorUid: 'membership-standing-automation',
          createdAt: at
        });
    if (l.before.principalDueCents === 0) {
      if (c.suspension) {
        const lifted = E.hash(['annual-principal-clearance', membershipId, periodId]);
        event(lifted, {
          state: 'approved',
          admissionType: 'annual-fee-principal-clearance',
          periodId,
          liftedSuspensionDecisionId: m.suspensionDecisionId,
          principalPaidOn: l.before.principalPaidOn
        });
        tx.update(ref, {
          status: 'active',
          paymentState: l.before.fullyPaid ? 'verified' : 'late-fee-outstanding',
          principalClearanceDecisionId: lifted
        });
        tx.set(db.doc('_communityState/identity'), {
          generation: (c.state.data()?.generation || 0) + 1
        });
        return { lifted: true };
      }
      return { paid: true };
    }
    const suspensionId = c.suspension
      ? m.suspensionDecisionId
      : E.hash(['annual-fee-suspension', membershipId, periodId]);
    if (!c.suspension)
      event(suspensionId, {
        state: 'suspended',
        reason: 'annual-fee-nonpayment',
        overduePeriodId: periodId,
        previousAdmissionDecisionId: c.billing.admissionDecisionId,
        effectiveDate: dates.suspendOn
      });
    // After a returned payment only the Secretary or President can let a membership end.
    const ceased = today >= dates.ceaseOn && !Holds.extended(c.period),
      cessationId = E.hash(['annual-fee-cessation', membershipId, periodId]);
    if (ceased)
      event(cessationId, {
        state: 'ceased',
        reason: 'annual-fee-nonpayment',
        overduePeriodId: periodId,
        previousAdmissionDecisionId: c.billing.admissionDecisionId,
        suspensionDecisionId: suspensionId,
        effectiveDate: dates.ceaseOn
      });
    if (ceased || !c.suspension) {
      tx.update(ref, {
        status: ceased ? 'ceased' : 'suspended',
        suspensionDecisionId: suspensionId,
        ...(ceased ? { admissionDecisionId: cessationId, ceasedAt: dates.ceaseOn } : {}),
        standingUpdatedAt: at
      });
      tx.set(db.doc('_communityState/identity'), {
        generation: (c.state.data()?.generation || 0) + 1
      });
      tx.create(db.collection('auditLog').doc(), {
        module: 'membership',
        action: ceased
          ? 'membership.nonpayment_cessation_recorded'
          : 'membership.nonpayment_suspension_recorded',
        userId: 'membership-standing-automation',
        membershipId,
        periodId,
        decisionId: ceased ? cessationId : suspensionId,
        timestamp: at
      });
      // One email for this change. A membership that ends in the same run gets only the ending one.
      Emails.queue(db, tx, {
        kind: ceased ? 'ended' : 'suspended',
        decisionId: ceased ? cessationId : suspensionId,
        membershipId,
        member: m,
        period: { ...c.period, periodId },
        yearLabel: Fee.period(year).label,
        ledger: l.before,
        effectiveDate: ceased ? dates.ceaseOn : dates.suspendOn,
        now
      });
    }
    return ceased ? { ceased: true } : c.suspension ? { existing: true } : { suspended: true };
  });
}
async function run(db, { enabled = flag(), now = Date.now(), batchSize = 25 } = {}) {
  if (!enabled) return { disabled: true };
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 50)
    M.fail(400, 'Choose a standing batch size from 1 to 50.');
  const today = Fee.sydneyDate(now),
    year = Fee.currentYear(now);
  if (today < boundary(year).suspendOn) return { closed: true };
  const ref = db.doc('_membershipPaymentState/standing-automation'),
    lease = randomUUID();
  const claim = await db.runTransaction(async (tx) => {
    const old = (await tx.get(ref)).data() || {};
    if (old.leaseUntil > now) return null;
    tx.set(
      ref,
      {
        cursor: old.year === year ? old.cursor || null : null,
        year,
        lease,
        leaseUntil: now + 240000
      },
      { merge: true }
    );
    return { cursor: old.year === year ? old.cursor : null };
  });
  if (!claim) return { busy: true };
  const counts = {
    processed: 0,
    suspended: 0,
    ceased: 0,
    lifted: 0,
    review: 0,
    paid: 0,
    skipped: 0,
    existing: 0
  };
  try {
    let q = db.collection('memberships').orderBy('__name__');
    if (claim.cursor) q = q.startAfter(claim.cursor);
    const page = await q.limit(batchSize + 1).get(),
      docs = page.docs.slice(0, batchSize);
    for (const doc of docs) {
      const state = (await ref.get()).data();
      if (state.lease !== lease) return { leaseLost: true, ...counts };
      const result = await member(db, doc.id, { now });
      counts.processed++;
      for (const key of Object.keys(result)) if (result[key] && key in counts) counts[key]++;
    }
    const more = page.size > batchSize;
    await db.runTransaction(async (tx) => {
      const state = (await tx.get(ref)).data();
      if (state.lease === lease)
        tx.update(ref, {
          leaseUntil: 0,
          cursor: more ? docs.at(-1).id : null,
          lastCompletedAt: new Date(now).toISOString(),
          lastCounts: counts
        });
    });
    return { ...counts, hasMore: more };
  } finally {
    await db.runTransaction(async (tx) => {
      const state = (await tx.get(ref)).data();
      if (state?.lease === lease && state.leaseUntil > 0) tx.update(ref, { leaseUntil: 0 });
    });
  }
}
module.exports = { run, boundary };
