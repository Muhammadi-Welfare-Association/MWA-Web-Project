'use strict';
const M = require('./community-identity'),
  Evidence = require('./membership-payment-evidence'),
  Fees = require('./membership-fees-model'),
  Store = require('./membership-fees'),
  Model = require('./my-mwa-model'),
  Renewal = require('./membership-renewal-model');
async function own(db, record, { who, now = Date.now() } = {}) {
  if (!M.validId(record?.id) || !M.validId(record.personId))
    M.fail(409, 'The membership identity needs review.');
  return db.runTransaction(async (tx) => {
    const member = (await tx.get(db.doc('memberships/' + record.id))).data(),
      owner = (await tx.get(db.doc('_communityPersonAccounts/' + record.personId))).data(),
      person = (await tx.get(db.doc('communityPeople/' + record.personId))).data();
    if (!member || Evidence.hash({ ...member, id: record.id }) !== Evidence.hash(record))
      M.fail(409, 'Membership changed. Refresh your status.');
    if (!who || owner?.uid !== who.uid)
      M.fail(403, 'The verified account mapping changed. Sign in again.');
    const account = (await tx.get(db.doc('_communityAccountLinks/' + who.uid))).data();
    if (
      !person ||
      person.mergedInto ||
      account?.status !== 'active' ||
      account.personId !== record.personId ||
      account.identityAssistancePending === true ||
      !(
        (who.email && who.email === account.verifiedContacts?.email) ||
        (who.mobile && who.mobile === account.verifiedContacts?.mobile)
      )
    )
      M.fail(403, 'Resolve the account identity before reviewing renewal.');
    const decision = M.validId(member.admissionDecisionId)
      ? (await tx.get(db.doc('_membershipDecisions/' + member.admissionDecisionId))).data()
      : null;
    if (!Model.admissionVerified(record, decision, record.personId))
      M.fail(409, 'An admitted membership is required.');
    if (member.category === 'honorary')
      return { status: 'fee-exempt', paymentAvailable: false, financialEligibilityGranted: false };
    const current = M.validId(member.currentPeriodId)
        ? (await tx.get(db.doc('membershipPeriods/' + member.currentPeriodId))).data()
        : null,
      year = Fees.currentYear(now) + 1,
      nextDoc = await tx.get(db.doc('membershipPeriods/' + Evidence.hash([record.id, year]))),
      next = nextDoc.exists,
      quote = await Store.renewalQuote(db, tx, { year, now });
    const projection = Renewal.projection(quote, {
      now,
      financialCurrent:
        Model.membershipProjection(record, decision, record.personId, current, now)
          .financialStatus === 'paid-current-period',
      existingNextPeriod: next
    });
    if (next) {
      const period = nextDoc.data(),
        billing = M.validId(period.billingDecisionId)
          ? (await tx.get(db.doc('_membershipDecisions/' + period.billingDecisionId))).data()
          : null,
        valid = require('./membership-notification-plan').eligibility(
          { ...record, membershipId: record.id },
          period,
          billing,
          { now }
        );
      if (
        valid.eligible &&
        period.periodId === nextDoc.id &&
        billing.admissionDecisionId === record.admissionDecisionId &&
        period.verifiedPaidCents === 0
      )
        return {
          ...projection,
          status: 'issued-awaiting-payment',
          annualFeeCents: period.feeSnapshot.annualFeeCents,
          feeVersionId: period.feeSnapshot.feeVersionId,
          issued: true,
          paymentAvailable: false
        };
    }
    return projection;
  });
}
module.exports = { own };
