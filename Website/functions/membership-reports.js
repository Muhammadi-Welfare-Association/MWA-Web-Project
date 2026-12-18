'use strict';
const M = require('./community-identity'),
  Store = require('./community-store'),
  Fee = require('./membership-fees-model'),
  Member = require('./my-mwa-model');
function increment(counts, k) {
  counts[k || 'review-required'] = (counts[k || 'review-required'] || 0) + 1;
}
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
async function report(db, actor, scope = 'membership', { now = Date.now() } = {}) {
  const grant = { membership: 'membership-admin', finance: 'membership-finance' }[scope];
  if (!grant) M.fail(400, 'Choose a supported report.');
  await Store.requireAccess(db, actor, [grant]);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, [grant], tx);
    async function read(name) {
      const rows = await tx.get(db.collection(name).orderBy('__name__').limit(5001));
      if (rows.size > 5000)
        M.fail(422, 'A paginated reporting job is required; no partial totals were returned.');
      return rows.docs.map((d) => ({ ...d.data(), id: d.id }));
    }
    let result;
    if (scope === 'membership') {
      const recorded = await read('memberships'),
        members = recorded.filter((m) => m.status !== 'duplicate'),
        people = await read('communityPeople'),
        apps = await read('membershipApplications'),
        byPerson = new Map(),
        statuses = Object.create(null),
        categories = Object.create(null),
        applications = Object.create(null);
      for (const m of members) {
        increment(statuses, m.status);
        increment(categories, m.category);
        byPerson.set(m.personId, (byPerson.get(m.personId) || 0) + 1);
      }
      for (const a of apps) increment(applications, a.state);
      const canonical = new Set(people.filter((p) => !p.mergedInto).map((p) => p.id));
      let verifiedAdmissions = 0,
        admissionReviewCount = 0;
      for (const m of members) {
        if (!['active', 'approved', 'suspended'].includes(m.status)) continue;
        const decision = M.validId(m.admissionDecisionId)
          ? (await tx.get(db.doc('_membershipDecisions/' + m.admissionDecisionId))).data()
          : null;
        if (
          canonical.has(m.personId) &&
          byPerson.get(m.personId) === 1 &&
          Member.admissionVerified({ ...m, status: 'active' }, decision, m.personId)
        )
          verifiedAdmissions++;
        else admissionReviewCount++;
      }
      result = {
        membershipRecordCount: members.length,
        canonicalCommunityPeople: canonical.size,
        uniqueLinkedPeople: [...byPerson.keys()].filter((p) => canonical.has(p)).length,
        duplicateMembershipIdentityCount: [...byPerson.values()].filter((n) => n > 1).length,
        verifiedAdmissions,
        admissionReviewCount,
        statuses,
        categories,
        applications,
        denominator:
          'Membership records for status/category counts; unique canonical people reported separately. Recorded status alone does not certify financial or election eligibility.'
      };
    } else
      result = {
        currency: 'AUD',
        ...money(
          await read('membershipPeriods'),
          await read('_membershipPaymentAllocations'),
          await read('_membershipPaymentReferences'),
          Fee.sydneyDate(now)
        ),
        denominator:
          'Recorded due membership periods and source-reconciled receipt allocations. Outstanding ledger balances require source review before billing; unused receipt funds and donations are excluded.'
      };
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.report_viewed',
      userId: actor.uid,
      scope,
      timestamp: new Date(now).toISOString()
    });
    return { scope, asOf: new Date(now).toISOString(), ...result };
  });
}
module.exports = { money, report };
