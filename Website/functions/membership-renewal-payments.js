'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Model = require('./my-mwa-model'),
  Dates = require('./membership-eligibility-model'),
  Access = require('./community-store');
const flag = () => process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED === 'true',
  id = (v) => (M.validId(v) ? v : M.fail(409, 'Renewal payment evidence needs review.')),
  stamp = (now) => new Date(now).toISOString(),
  key = (periodId) => 'rn_' + periodId;
function paymentKey(value) {
  if (typeof value !== 'string' || !/^rn_[a-f0-9]{64}$/.test(value))
    M.fail(400, 'Choose a valid annual renewal bill.');
  return value.slice(3);
}
function audit(db, tx, uid, action, details, now) {
  const safe = { ...details };
  if (safe.membershipId && !M.validId(safe.membershipId)) {
    safe.membershipKey = E.hash(safe.membershipId);
    delete safe.membershipId;
  }
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: uid,
    ...safe,
    timestamp: stamp(now)
  });
}
async function origin(db, tx, record, decisionId, now = Date.now()) {
  const seen = new Set();
  let cursor = decisionId,
    rootId = null;
  for (let i = 0; i < 20 && M.validId(cursor) && !seen.has(cursor); i++) {
    seen.add(cursor);
    rootId = cursor;
    const d = (await tx.get(db.doc('_membershipDecisions/' + cursor))).data();
    if (
      !d ||
      d.membershipId !== record.id ||
      d.personId !== record.personId ||
      d.category !== 'ordinary' ||
      d.state !== 'approved'
    )
      return null;
    if (
      d.admissionType === 'ordinary-payment-activation' &&
      Dates.day(d.createdAt) === Dates.day(record.joinedAt)
    )
      return { decisionId: cursor, createdAt: d.createdAt };
    cursor = d.originalAdmissionDecisionId || d.previousAdmissionDecisionId;
  }
  if (M.validId(cursor)) return null;
  const head = (await tx.get(db.doc('_membershipEligibilityReviews/' + record.id))).data(),
    sealed = M.validId(head?.reviewId)
      ? (await tx.get(db.doc('_membershipEligibilityHistory/' + head.reviewId))).data()
      : null;
  if (
    head &&
    sealed &&
    E.hash(head) === E.hash(sealed) &&
    head.membershipId === record.id &&
    head.personId === record.personId &&
    seen.has(head.admissionDecisionId) &&
    M.validId(head.reviewedBy) &&
    Number.isFinite(Date.parse(head.reviewedAt)) &&
    Date.parse(head.reviewedAt) <= now &&
    head.ordinaryTenureVerified === true &&
    Dates.validDate(head.ordinaryMemberSince) &&
    head.ordinaryMemberSince <= Fee.sydneyDate(now) &&
    head.ordinaryMemberSince === Dates.day(record.joinedAt)
  )
    return { decisionId: rootId, createdAt: head.ordinaryMemberSince, reviewId: head.reviewId };
  return null;
}
async function readBase(
  db,
  tx,
  periodId,
  {
    now = Date.now(),
    allowPaid = false,
    activation = false,
    allowPartial = false,
    skipDailyGuard = false,
    principalPaidOn = null,
    deferPrincipalDate = false
  } = {}
) {
  const ref = db.doc('membershipPeriods/' + id(periodId)),
    period = (await tx.get(ref)).data();
  if (
    !period ||
    period.periodId !== periodId ||
    !M.validId(period.membershipId) ||
    !M.validId(period.personId) ||
    !M.validId(period.billingDecisionId)
  )
    M.fail(409, 'A source-bound issued renewal bill is required.');
  const snapshot = require('./membership-payment-store').due(period.feeSnapshot),
    year = snapshot.period.startYear;
  if (
    snapshot.category !== 'ordinary' ||
    snapshot.purpose !== 'renewal' ||
    snapshot.joiningFeeCents !== 0 ||
    snapshot.totalCents !== snapshot.annualFeeCents ||
    periodId !== E.hash([period.membershipId, year]) ||
    period.startDate !== snapshot.period.startDate ||
    period.endDate !== snapshot.period.endDate ||
    period.expectedCents !== snapshot.totalCents ||
    period.financialReviewRequired === true ||
    !Number.isSafeInteger(period.verifiedPaidCents) ||
    period.verifiedPaidCents < 0 ||
    period.verifiedPaidCents > period.expectedCents
  )
    M.fail(409, 'The frozen annual renewal fee needs financial review.');
  const paid =
    ['verified', 'verified-no-charge'].includes(period.paymentStatus) &&
    period.verifiedPaidCents === period.expectedCents;
  if (
    (paid && !allowPaid) ||
    (!paid &&
      (!['awaiting-payment', ...(allowPartial ? ['part-paid', 'late-fee-pending'] : [])].includes(
        period.paymentStatus
      ) ||
        (!allowPartial && period.verifiedPaidCents !== 0)))
  )
    M.fail(409, 'The renewal payment has already changed or needs reconciliation.');
  const memberRef = db.doc('memberships/' + period.membershipId),
    raw = (await tx.get(memberRef)).data(),
    member = raw ? { ...raw, id: memberRef.id } : null,
    billing = (await tx.get(db.doc('_membershipDecisions/' + period.billingDecisionId))).data();
  if (
    !member ||
    member.category !== 'ordinary' ||
    !['active', 'suspended'].includes(member.status) ||
    member.personId !== period.personId ||
    !billing ||
    billing.state !== 'fee-issued' ||
    billing.category !== 'ordinary' ||
    billing.periodId !== periodId ||
    billing.membershipId !== member.id ||
    billing.personId !== member.personId ||
    E.hash(billing.feeSnapshot) !== E.hash(snapshot) ||
    !M.validId(billing.admissionDecisionId) ||
    !M.validId(billing.previousCurrentPeriodId) ||
    !Number.isFinite(Date.parse(billing.createdAt))
  )
    M.fail(409, 'The original membership and renewal approval need review.');
  if (activation)
    await require('./membership-test-activation').recheck(db, tx, member, key(periodId), now);
  const previousAdmission = (
      await tx.get(db.doc('_membershipDecisions/' + billing.admissionDecisionId))
    ).data(),
    prior = (await tx.get(db.doc('membershipPeriods/' + billing.previousCurrentPeriodId))).data(),
    today = Fee.sydneyDate(now),
    alreadyActive = member.currentPeriodId === periodId;
  if (
    !Model.admissionVerified({ ...member, status: 'active' }, previousAdmission, member.personId) ||
    previousAdmission.membershipId !== member.id ||
    previousAdmission.paymentVerified !== true ||
    previousAdmission.periodId !== billing.previousCurrentPeriodId ||
    prior?.membershipId !== member.id ||
    prior.personId !== member.personId ||
    prior.endDate !== year + '-06-30' ||
    prior.financialReviewRequired === true ||
    !['verified', 'verified-no-charge'].includes(prior.paymentStatus) ||
    !Number.isSafeInteger(prior.expectedCents) ||
    prior.expectedCents < 0 ||
    prior.expectedCents !== prior.verifiedPaidCents
  )
    M.fail(409, 'Verified predecessor-year membership evidence is required.');
  if (
    !alreadyActive &&
    (member.admissionDecisionId !== billing.admissionDecisionId ||
      member.currentPeriodId !== billing.previousCurrentPeriodId)
  )
    M.fail(409, 'The membership changed after this renewal bill was issued.');
  const currentDecision = alreadyActive
    ? (await tx.get(db.doc('_membershipDecisions/' + id(member.admissionDecisionId)))).data()
    : null;
  if (
    alreadyActive &&
    (!paid ||
      currentDecision?.admissionType !== 'ordinary-renewal-payment' ||
      currentDecision.previousAdmissionDecisionId !== billing.admissionDecisionId ||
      currentDecision.periodId !== periodId ||
      currentDecision.paymentDecisionId !== period.paymentDecisionId ||
      !Model.admissionVerified(member, currentDecision, member.personId))
  )
    M.fail(409, 'The recorded renewal activation needs review.');
  let suspension = null;
  if (member.status === 'suspended') {
    if (!M.validId(member.suspensionDecisionId))
      M.fail(409, 'Only a verified annual-fee suspension can be lifted by renewal payment.');
    suspension = (
      await tx.get(db.doc('_membershipDecisions/' + member.suspensionDecisionId))
    ).data();
    if (
      suspension?.state !== 'suspended' ||
      suspension.reason !== 'annual-fee-nonpayment' ||
      suspension.membershipId !== member.id ||
      suspension.personId !== member.personId ||
      suspension.category !== 'ordinary' ||
      suspension.overduePeriodId !== periodId ||
      suspension.previousAdmissionDecisionId !== billing.admissionDecisionId ||
      (suspension.returnedPayment === true
        ? suspension.effectiveDate < year + '-08-01'
        : suspension.effectiveDate !== year + '-08-01') ||
      suspension.effectiveDate > today
    )
      M.fail(409, 'Disciplinary or unverified suspension requires separate review.');
  }
  if (
    today < Fee.sydneyDate(Date.parse(billing.createdAt)) ||
    (!paid &&
      ((period.expectedCents > 0 &&
        !deferPrincipalDate &&
        !require('./membership-payment-holds').extended(period) &&
        (principalPaidOn || period.principalPaidOn || today) > year + '-09-30') ||
        today > period.endDate)) ||
    (activation && (today < period.startDate || today > period.endDate))
  )
    M.fail(409, 'The renewal date requires financial or reinstatement review.');
  const version =
    snapshot.feeVersionId === Fee.Policy.baseline.versionId
      ? Fee.Policy.baseline
      : M.validId(snapshot.feeVersionId)
        ? (await tx.get(db.doc('_membershipFeeVersions/' + snapshot.feeVersionId))).data()
        : null;
  if (
    !version ||
    version.effectiveFromYear > year ||
    version.annualFeeCents !== snapshot.annualFeeCents
  )
    M.fail(409, 'Approved frozen fee evidence is required.');
  if (!skipDailyGuard && !paid && period.expectedCents > period.verifiedPaidCents)
    require('./membership-late-fees').guardUncollected(version.dailyLateFeeCents, year, now);
  const [personDoc, indexDoc, numberDoc, ownerDoc, state] = await Promise.all([
    tx.get(db.doc('communityPeople/' + member.personId)),
    tx.get(db.doc('_communityMembershipIndex/' + member.personId)),
    tx.get(db.doc('_membershipNumbers/' + E.hash(member.membershipNumber))),
    tx.get(db.doc('_communityPersonAccounts/' + member.personId)),
    tx.get(db.doc('_communityState/identity'))
  ]);
  const siblings = await tx.get(
    db.collection('memberships').where('personId', '==', member.personId).limit(2)
  );
  if (siblings.size !== 1 || siblings.docs[0].id !== member.id)
    M.fail(409, 'Resolve duplicate membership identities before payment.');
  const uid = ownerDoc.data()?.uid,
    account = M.validId(uid)
      ? (await tx.get(db.doc('_communityAccountLinks/' + uid))).data()
      : null;
  if (
    !personDoc.exists ||
    personDoc.data().mergedInto ||
    indexDoc.data()?.membershipId !== member.id ||
    numberDoc.data()?.membershipId !== member.id ||
    (ownerDoc.exists &&
      (!M.validId(uid) ||
        account?.status !== 'active' ||
        account.personId !== member.personId ||
        account.identityAssistancePending === true))
  )
    M.fail(409, 'Resolve the permanent membership/account identity before payment.');
  const history = await tx.get(
    db
      .collection('membershipPeriods')
      .where('membershipId', '==', member.id)
      .orderBy('__name__')
      .limit(201)
  );
  if (history.size > 200) M.fail(422, 'A paginated financial history review is required.');
  for (const doc of history.docs) {
    if (doc.id === periodId) continue;
    const p = doc.data();
    if (
      p.personId !== member.personId ||
      p.feeSnapshot?.currency !== 'AUD' ||
      !Dates.validDate(p.startDate) ||
      !Dates.validDate(p.endDate) ||
      p.startDate > today ||
      p.financialReviewRequired === true ||
      !['verified', 'verified-no-charge'].includes(p.paymentStatus) ||
      !Number.isSafeInteger(p.expectedCents) ||
      p.expectedCents < 0 ||
      p.expectedCents !== p.verifiedPaidCents
    )
      M.fail(409, 'Reconcile other recorded dues before paying this annual renewal.');
  }
  const tenure = await origin(db, tx, member, billing.admissionDecisionId, now),
    revision = period.paymentRevision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0)
    M.fail(409, 'Renewal payment revision needs review.');
  return {
    target: 'renewal',
    targetKey: key(periodId),
    ref,
    period,
    memberRef,
    member,
    billing,
    snapshot,
    previousAdmission,
    prior,
    currentDecision,
    alreadyActive,
    paid,
    suspension,
    uid,
    account,
    state,
    tenure,
    app: {
      applicantPersonId: member.personId,
      applicantUid: uid || null,
      revision,
      state: paid ? 'payment_verified' : 'awaiting_payment'
    },
    approval: { createdAt: billing.createdAt }
  };
}
async function read(db, tx, periodId, options = {}) {
  return require('./membership-daily-renewals').context(db, tx, periodId, options);
}
async function paymentContext(db, tx, value, options = {}) {
  if (!flag()) M.fail(503, 'Annual renewal payments have not been released.');
  return read(db, tx, paymentKey(value), options);
}
async function paidEvidence(db, tx, c) {
  return require('./membership-daily-renewals').paidEvidence(db, tx, c);
}
function activate(db, tx, c, paymentDecisionId, actorUid, now) {
  const decisionId = randomUUID(),
    createdAt = stamp(now);
  tx.create(db.doc('_membershipDecisions/' + decisionId), {
    state: 'approved',
    category: 'ordinary',
    admissionType: 'ordinary-renewal-payment',
    membershipId: c.member.id,
    personId: c.member.personId,
    periodId: c.period.periodId,
    billingDecisionId: c.period.billingDecisionId,
    paymentDecisionId,
    previousAdmissionDecisionId: c.billing.admissionDecisionId,
    paymentVerified: true,
    ...(c.tenure
      ? {
          originalAdmissionDecisionId: c.tenure.decisionId,
          ordinaryTenureStart: c.tenure.createdAt,
          ...(c.tenure.reviewId ? { tenureReviewId: c.tenure.reviewId } : {})
        }
      : {}),
    ...(c.suspension ? { liftedSuspensionDecisionId: c.member.suspensionDecisionId } : {}),
    actorUid,
    createdAt
  });
  tx.update(c.memberRef, {
    status: 'active',
    admissionDecisionId: decisionId,
    previousAdmissionDecisionId: c.billing.admissionDecisionId,
    currentPeriodId: c.period.periodId,
    paymentState: 'verified',
    renewedAt: createdAt
  });
  tx.update(c.ref, { activationDecisionId: decisionId, activatedAt: createdAt });
  tx.set(db.doc('_communityState/identity'), { generation: (c.state.data()?.generation || 0) + 1 });
  audit(
    db,
    tx,
    actorUid,
    'membership.renewal_period_activated',
    { membershipId: c.member.id, periodId: c.period.periodId, decisionId },
    now
  );
  return decisionId;
}
function settle(db, tx, c, allocationIds, actorUid, now = Date.now()) {
  return require('./membership-daily-renewals').settle(db, tx, c, allocationIds, actorUid, now);
}
async function owned(db, who, { now = Date.now() } = {}) {
  if (!flag()) M.fail(503, 'Annual renewal payments have not been released.');
  if (!require('./my-mwa-model').accountAuthenticated(who))
    M.fail(403, 'Complete secure sign-in before paying.');
  const account = (await db.doc('_communityAccountLinks/' + id(who.uid)).get()).data();
  if (
    account?.status !== 'active' ||
    !M.validId(account.personId) ||
    account.identityAssistancePending === true ||
    !(
      (who.email && who.email === account.verifiedContacts?.email) ||
      (who.mobile && who.mobile === account.verifiedContacts?.mobile)
    )
  )
    M.fail(403, 'Resolve your verified community account first.');
  const owner = (await db.doc('_communityPersonAccounts/' + account.personId).get()).data(),
    index = (await db.doc('_communityMembershipIndex/' + account.personId).get()).data();
  if (owner?.uid !== who.uid || !M.validId(index?.membershipId))
    M.fail(403, 'Your membership account needs assistance.');
  const record = (await db.doc('memberships/' + index.membershipId).get()).data();
  if (
    !record ||
    record.personId !== account.personId ||
    record.category !== 'ordinary' ||
    !['active', 'suspended'].includes(record.status)
  )
    M.fail(409, 'An existing admitted Ordinary membership is required.');
  const selected = await selectBill(db, index.membershipId, record, now);
  if (!selected) M.fail(404, 'No issued annual renewal bill is available.');
  return {
    applicationId: key(selected.periodId),
    periodId: selected.periodId,
    uid: who.uid,
    app: {
      state: ['verified', 'verified-no-charge'].includes(selected.p.paymentStatus)
        ? 'payment_verified'
        : 'awaiting_payment'
    }
  };
}
/** The oldest current or upcoming renewal bill still to be settled, else the latest one. */
async function selectBill(db, membershipId, record, now) {
  const currentYear = Fee.currentYear(now),
    years = [currentYear, currentYear + 1].filter(
      (y) => y >= Fee.Policy.baseline.effectiveFromYear
    ),
    candidates = [];
  for (const year of years) {
    const periodId = E.hash([membershipId, year]),
      p = (await db.doc('membershipPeriods/' + periodId).get()).data();
    if (p?.feeSnapshot?.purpose === 'renewal' && M.validId(p.billingDecisionId))
      candidates.push({ periodId, p });
  }
  return (
    candidates.find(
      (c) =>
        c.p.verifiedPaidCents !== c.p.expectedCents ||
        !['verified', 'verified-no-charge'].includes(c.p.paymentStatus) ||
        record.currentPeriodId !== c.periodId
    ) || candidates[candidates.length - 1]
  );
}
async function rollover(db, periodId, { now = Date.now() } = {}) {
  if (!flag()) return { disabled: true };
  return db.runTransaction(async (tx) => {
    const c = await read(db, tx, periodId, { now, allowPaid: true, activation: true });
    await paidEvidence(db, tx, c);
    if (c.alreadyActive) return { activated: true, replayed: true };
    activate(db, tx, c, c.period.paymentDecisionId, 'membership-renewal-rollover', now);
    return { activated: true, periodId };
  });
}
async function pending(db, actor, after, { now = Date.now() } = {}) {
  await Access.requireAccess(db, actor, ['membership-finance']);
  let query = db
    .collection('membershipPeriods')
    .where('feeSnapshot.purpose', '==', 'renewal')
    .where('paymentStatus', 'in', ['awaiting-payment', 'part-paid', 'late-fee-pending'])
    .orderBy('__name__');
  if (after) query = query.startAfter(id(after));
  const rows = await query.limit(51).get(),
    items = [];
  for (const doc of rows.docs.slice(0, 50)) {
    const p = doc.data();
    try {
      require('./membership-payment-store').due(p.feeSnapshot);
    } catch {
      continue;
    }
    if (!M.validId(p.membershipId) || !M.validId(p.personId)) continue;
    const person = (await db.doc('communityPeople/' + p.personId).get()).data(),
      checkout = (await db.doc('_membershipStripeCheckouts/' + key(doc.id)).get()).data();
    let feeSnapshot = p.feeSnapshot,
      paymentReviewRequired = !!p.financialReviewRequired,
      principalPaidCents = p.verifiedPaidCents;
    try {
      const c = await db.runTransaction((tx) => read(db, tx, doc.id, { now }));
      feeSnapshot = c.snapshot;
      principalPaidCents = c.dailyLedger.before.principalPaidCents;
    } catch (error) {
      if (![409, 422, 503].includes(error.status)) throw error;
      paymentReviewRequired = true;
    }
    items.push({
      applicationId: key(doc.id),
      renewal: true,
      membershipId: p.membershipId,
      revision: p.paymentRevision || 0,
      name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' '),
      feeSnapshot,
      originalAnnualFeeCents: p.feeSnapshot.annualFeeCents,
      principalPaidCents,
      stripeStatus: checkout?.status || null,
      paymentReviewRequired,
      dailyWorkflowEnabled: require('./membership-daily-settlement').enabled()
    });
  }
  await Access.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.renewal_payment_queue_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: stamp(now)
  });
  return {
    items,
    next: rows.size > 50 ? rows.docs[49].id : null,
    manualEnabled: flag() && process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true'
  };
}
async function status(db, who, record, { now = Date.now() } = {}) {
  if (!flag() || record.category !== 'ordinary' || !['active', 'suspended'].includes(record.status))
    return null;
  try {
    const own = await owned(db, who, { now });
    let c = await db.runTransaction(async (tx) => {
      const value = await read(db, tx, own.periodId, { now, allowPaid: true });
      if (value.member.id !== record.id || value.uid !== who.uid)
        M.fail(403, 'The verified account mapping changed.');
      if (value.paid) await paidEvidence(db, tx, value);
      return value;
    });
    const today = Fee.sydneyDate(now);
    let rolledOver = false;
    if (
      !c.paid &&
      c.dailyLedger.before.fullyPaid &&
      require('./membership-daily-settlement').enabled()
    ) {
      const cleared = await require('./membership-daily-renewals').finalize(db, c.period.periodId, {
        now,
        uid: who.uid
      });
      if (cleared.fullyPaid) {
        c = await db.runTransaction(async (tx) => {
          const fresh = await read(db, tx, own.periodId, { now, allowPaid: true });
          await paidEvidence(db, tx, fresh);
          return fresh;
        });
        rolledOver = cleared.activated === true;
      }
    }
    if (c.paid && !c.alreadyActive && today >= c.period.startDate && today <= c.period.endDate) {
      await rollover(db, c.period.periodId, { now });
      rolledOver = true;
      c = { ...c, alreadyActive: true };
    }
    if (c.alreadyActive && today >= c.period.startDate && today <= c.period.endDate)
      return { data: null, rolledOver };
    return {
      rolledOver,
      data: {
        status: c.paid ? 'paid-ahead' : 'awaiting-payment',
        period: {
          label: c.snapshot.period.label,
          startDate: c.period.startDate,
          endDate: c.period.endDate
        },
        annualFeeCents: c.billSnapshot.annualFeeCents,
        totalCents: c.snapshot.totalCents,
        ...(c.dailyLedger.before.totalReceivedCents > 0 || c.dailyLedger.dailyRateCents > 0
          ? {
              principalPaidCents: c.dailyLedger.before.principalPaidCents,
              principalDueCents: c.dailyLedger.before.principalDueCents,
              lateFeeDueCents: c.dailyLedger.before.lateFeeDueCents,
              waivedLateFeeCents: c.dailyLedger.before.waivedLateFeeCents,
              dailyRateCents: c.dailyLedger.dailyRateCents,
              quoteAsOf: Fee.sydneyDate(now),
              quoteValidUntil:
                c.dailyLedger.dailyRateCents > 0 &&
                c.dailyLedger.before.principalDueCents > 0 &&
                Fee.sydneyDate(now) < c.billSnapshot.period.startYear + '-10-01'
                  ? Dates.endOfSydneyDay(now)
                  : null
            }
          : {}),
        currency: 'AUD',
        startsOn: c.period.startDate,
        paymentAvailable: !c.paid,
        methods: {
          stripe: process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true',
          manual: process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true'
        }
      }
    };
  } catch (error) {
    if (error.status === 404) return null;
    if ([409, 422].includes(error.status) || error.code === 'daily-fees-disabled')
      return { data: { status: 'review-required', paymentAvailable: false } };
    throw error;
  }
}
async function rolloverRun(db, options = {}) {
  if (!(options.enabled ?? flag())) return { disabled: true };
  const clock = () => options.now ?? Date.now(),
    now = clock(),
    year = Fee.currentYear(now),
    current = Fee.period(year),
    jobRef = db.doc('_membershipPaymentState/renewal-rollover-' + year),
    lease = randomUUID();
  const claim = await db.runTransaction(async (tx) => {
    const old = (await tx.get(jobRef)).data() || {};
    if (old.leaseUntil > clock()) return null;
    tx.set(jobRef, { ...old, lease, leaseUntil: clock() + 240000, targetYear: year });
    return { cursor: old.cursor || null };
  });
  if (!claim) return { busy: true };
  let processed = 0,
    activated = 0,
    held = 0;
  try {
    let query = db
      .collection('membershipPeriods')
      .where('feeSnapshot.purpose', '==', 'renewal')
      .where('startDate', '==', current.startDate)
      .where('paymentStatus', 'in', ['verified', 'verified-no-charge'])
      .orderBy('__name__');
    if (claim.cursor) query = query.startAfter(claim.cursor);
    const rows = await query.limit(26).get(),
      page = rows.docs.slice(0, 25);
    for (const doc of page) {
      const p = doc.data();
      if (!M.validId(p.paymentDecisionId)) continue;
      const live = (await jobRef.get()).data();
      if (live?.lease !== lease || live.leaseUntil <= clock())
        return { leaseLost: true, processed, activated, held };
      if (Fee.currentYear(clock()) !== year) return { closed: true, processed, activated, held };
      processed++;
      try {
        const result = await rollover(db, doc.id, { now: clock() });
        if (result.activated && !result.replayed) activated++;
      } catch (error) {
        if (![409, 422].includes(error.status)) throw error;
        held++;
        const reviewRef = db.doc('_membershipRenewalReviews/' + E.hash([p.membershipId, year]));
        await db.runTransaction(async (tx) => {
          const before = (await tx.get(reviewRef)).data();
          tx.set(reviewRef, {
            membershipId: p.membershipId,
            targetYear: year,
            state: 'review-required',
            reasonCode: 'renewal-payment-review-required',
            firstDetectedAt: before?.firstDetectedAt || stamp(clock()),
            lastCheckedAt: stamp(clock()),
            checks: (before?.checks || 0) + 1
          });
          if (
            before?.reasonCode !== 'renewal-payment-review-required' ||
            before.state !== 'review-required'
          )
            audit(
              db,
              tx,
              'membership-renewal-rollover',
              'membership.renewal_activation_held',
              { membershipId: p.membershipId, periodId: doc.id },
              clock()
            );
        });
      }
    }
    const more = rows.size > 25;
    await db.runTransaction(async (tx) => {
      const live = (await tx.get(jobRef)).data();
      if (live?.lease === lease && live.leaseUntil > clock())
        tx.update(jobRef, {
          cursor: more ? page[page.length - 1].id : null,
          leaseUntil: 0,
          lastCompletedAt: stamp(clock()),
          lastCounts: { processed, activated, held },
          lastError: null
        });
    });
    return { processed, activated, held, hasMore: more };
  } catch (error) {
    await db.runTransaction(async (tx) => {
      const live = (await tx.get(jobRef)).data();
      if (live?.lease === lease) tx.update(jobRef, { leaseUntil: 0, lastError: 'retry-required' });
    });
    throw error;
  } finally {
    await db.runTransaction(async (tx) => {
      const live = (await tx.get(jobRef)).data();
      if (live?.lease === lease && live.leaseUntil > 0) tx.update(jobRef, { leaseUntil: 0 });
    });
  }
}

module.exports = {
  origin,
  flag,
  key,
  paymentKey,
  readBase,
  read,
  paymentContext,
  paidEvidence,
  settle,
  activate,
  owned,
  selectBill,
  rollover,
  pending,
  status,
  rolloverRun
};
