'use strict';
const Evidence = require('./membership-payment-evidence');
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model'),
  { searchTokens } = require('./membership-application');
const valid = (v) =>
  M.validId(v) ? v : M.fail(400, 'Choose a valid payment or application reference.');
function due(snapshot) {
  if (
    !snapshot ||
    snapshot.currency !== 'AUD' ||
    !['annualFeeCents', 'joiningFeeCents', 'totalCents'].every(
      (k) => Number.isSafeInteger(snapshot[k]) && snapshot[k] >= 0
    ) ||
    snapshot.totalCents !== snapshot.annualFeeCents + snapshot.joiningFeeCents ||
    !snapshot.feeVersionId
  )
    M.fail(409, 'The approved fee snapshot needs review.');
  const period = Fees.period(snapshot.period?.startYear);
  if (snapshot.period.startDate !== period.startDate || snapshot.period.endDate !== period.endDate)
    M.fail(409, 'The approved fee period needs review.');
  return snapshot;
}
async function context(
  db,
  tx,
  applicationId,
  {
    now = Date.now(),
    allowExpiredPeriod = false,
    manualReceipts = null,
    principalPaidOn = null
  } = {}
) {
  if (applicationId?.startsWith('rn_'))
    return require('./membership-renewal-payments').paymentContext(db, tx, applicationId, {
      now,
      manualReceipts,
      principalPaidOn
    });
  if (applicationId?.startsWith('ri_'))
    return require('./membership-reinstatement').paymentContext(db, tx, applicationId, { now });
  const ref = db.doc('membershipApplications/' + valid(applicationId)),
    app = (await tx.get(ref)).data();
  if (!app || app.category !== 'ordinary' || app.state !== 'approved_pending_payment')
    M.fail(409, 'An approved Ordinary application awaiting payment is required.');
  const memberRef = db.doc('memberships/' + valid(app.membershipId)),
    member = (await tx.get(memberRef)).data();
  if (
    !member ||
    member.status !== 'approved_pending_payment' ||
    member.applicationId !== applicationId ||
    member.personId !== app.applicantPersonId
  )
    M.fail(409, 'The reserved membership needs review.');
  const approvalRef = db.doc('_membershipDecisions/' + valid(member.admissionDecisionId)),
    approval = (await tx.get(approvalRef)).data(),
    snapshot = due(app.feeSnapshot);
  if (
    !approval ||
    approval.state !== 'approved_pending_payment' ||
    approval.membershipId !== memberRef.id ||
    approval.personId !== app.applicantPersonId ||
    Evidence.hash(snapshot) !== Evidence.hash(member.feeSnapshot)
  )
    M.fail(409, 'The EC approval or frozen fees changed.');
  let feeReview = null;
  if (app.feeReviewId || member.feeReviewId) {
    if (!M.validId(app.feeReviewId) || app.feeReviewId !== member.feeReviewId)
      M.fail(409, 'The fee review binding changed.');
    feeReview = (await tx.get(db.doc('_membershipFeeReviews/' + app.feeReviewId))).data();
    const previousFee = feeReview ? due(feeReview.previousFeeSnapshot) : null;
    if (
      !feeReview ||
      !M.validId(feeReview.reviewedBy) ||
      !Number.isFinite(Date.parse(feeReview.reviewedAt)) ||
      !feeReview.notes?.trim() ||
      !previousFee ||
      snapshot.period.startYear <= previousFee.period.startYear ||
      feeReview.applicationId !== applicationId ||
      feeReview.membershipId !== memberRef.id ||
      feeReview.personId !== app.applicantPersonId ||
      feeReview.ecApprovalDecisionId !== approvalRef.id ||
      feeReview.originalFeeHash !== Evidence.hash(approval.feeSnapshot) ||
      Evidence.hash(snapshot) !== Evidence.hash(feeReview.feeSnapshot)
    )
      M.fail(409, 'The reviewed fee evidence needs assistance.');
  } else if (Evidence.hash(snapshot) !== Evidence.hash(approval.feeSnapshot))
    M.fail(409, 'The original fee evidence changed.');
  const Meeting = require('./membership-meeting');
  if (
    approval.category !== 'ordinary' ||
    approval.admissionType !== 'ordinary-ec-approval' ||
    approval.applicationId !== applicationId ||
    !Meeting.satisfied(app) ||
    Meeting.nextState(app.referrals || [], app.secretaryMeeting, Meeting.required(app)) !==
      'ready_for_approval' ||
    Evidence.hash(approval.secretaryMeeting ?? null) !==
      Evidence.hash(
        Meeting.complete(app.secretaryMeeting)
          ? Object.fromEntries(
              ['method', 'meetingDate', 'recordedBy', 'recordedAt', 'revision'].map((k) => [
                k,
                app.secretaryMeeting[k]
              ])
            )
          : null
      ) ||
    Evidence.hash(approval.referees) !==
      Evidence.hash(
        app.referrals.map((r) => ({
          membershipId: r.referrerMembershipId,
          personId: r.referrerPersonId,
          category: r.referrerCategorySnapshot,
          name: r.referrerNameSnapshot,
          verifiedBy: r.verifiedBy,
          verifiedAt: r.verifiedAt
        }))
      )
  )
    M.fail(409, 'The two referees or Secretary meeting evidence changed after approval.');
  const date = Fees.sydneyDate(now);
  if (!allowExpiredPeriod && (date < snapshot.period.startDate || date > snapshot.period.endDate))
    M.fail(409, 'The approved fee period needs financial review before activation.');
  const personRef = db.doc('communityPeople/' + valid(app.applicantPersonId)),
    accountRef = db.doc('_communityAccountLinks/' + valid(app.applicantUid)),
    ownerRef = db.doc('_communityPersonAccounts/' + app.applicantPersonId);
  const [person, account, owner, state, index, number, existingPeriod] = await Promise.all([
    tx.get(personRef),
    tx.get(accountRef),
    tx.get(ownerRef),
    tx.get(db.doc('_communityState/identity')),
    tx.get(db.doc('_communityMembershipIndex/' + app.applicantPersonId)),
    tx.get(db.doc('_membershipNumbers/' + Evidence.hash(member.membershipNumber))),
    tx.get(db.doc('membershipPeriods/' + Evidence.hash([memberRef.id, snapshot.period.startYear])))
  ]);
  if (
    !person.exists ||
    person.data().mergedInto ||
    account.data()?.status !== 'active' ||
    account.data()?.personId !== app.applicantPersonId ||
    account.data()?.identityAssistancePending === true ||
    owner.data()?.uid !== app.applicantUid ||
    index.data()?.membershipId !== memberRef.id ||
    number.data()?.membershipId !== memberRef.id ||
    existingPeriod.exists
  )
    M.fail(409, 'Resolve the person/account, membership or identity hold before activation.');
  return {
    ref,
    app,
    memberRef,
    member,
    approvalRef,
    approval,
    snapshot,
    feeReview,
    person: person.data(),
    state
  };
}
function activate(db, tx, c, allocationIds, actorUid, now = Date.now(), details = []) {
  if (c.target === 'renewal')
    return require('./membership-renewal-payments').settle(db, tx, c, allocationIds, actorUid, now);
  if (c.target === 'reinstatement')
    return require('./membership-reinstatement').settle(
      db,
      tx,
      c,
      allocationIds,
      actorUid,
      now,
      details
    );
  const timestamp = new Date(now).toISOString(),
    decisionId = randomUUID(),
    periodId = Evidence.hash([c.memberRef.id, c.snapshot.period.startYear]);
  tx.create(db.doc('membershipPeriods/' + periodId), {
    periodId,
    membershipId: c.memberRef.id,
    personId: c.app.applicantPersonId,
    startDate: c.snapshot.period.startDate,
    endDate: c.snapshot.period.endDate,
    feeSnapshot: c.snapshot,
    expectedCents: c.snapshot.totalCents,
    verifiedPaidCents: c.snapshot.totalCents,
    paymentStatus: c.snapshot.totalCents === 0 ? 'verified-no-charge' : 'verified',
    allocationIds,
    createdAt: timestamp
  });
  tx.create(db.doc('_membershipDecisions/' + decisionId), {
    state: 'approved',
    category: 'ordinary',
    admissionType: 'ordinary-payment-activation',
    applicationId: c.ref.id,
    personId: c.app.applicantPersonId,
    membershipId: c.memberRef.id,
    ecApprovalDecisionId: c.approvalRef.id,
    feeReviewId: c.app.feeReviewId || null,
    paymentVerified: true,
    paymentAllocationIds: allocationIds,
    periodId,
    createdAt: timestamp,
    actorUid
  });
  require('./membership-receipts').recordJoining(db, tx, c, {
    decisionId,
    periodId,
    allocationIds,
    details,
    now
  });
  tx.update(c.memberRef, {
    status: 'active',
    paymentState: 'verified',
    admissionDecisionId: decisionId,
    previousApprovalDecisionId: c.approvalRef.id,
    currentPeriodId: periodId,
    joinedAt: timestamp,
    activatedAt: timestamp
  });
  tx.update(c.ref, {
    state: 'approved',
    revision: c.app.revision + 1,
    activatedAt: timestamp,
    paymentVerifiedAt: timestamp
  });
  tx.set(db.doc('_membershipApplicantIndex/' + c.app.applicantPersonId), {
    applicationId: c.ref.id,
    state: 'approved',
    membershipId: c.memberRef.id,
    inPersonReviewRequired: false,
    updatedAt: timestamp
  });
  tx.create(db.doc('_membershipReferrerSearch/' + c.memberRef.id), {
    personId: c.app.applicantPersonId,
    tokens: searchTokens({ ...c.member, membershipId: c.memberRef.id }, c.person.profile || {})
  });
  tx.set(db.doc('_communityState/identity'), { generation: (c.state.data()?.generation || 0) + 1 });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.payment_verified_and_activated',
    userId: actorUid,
    applicationId: c.ref.id,
    membershipId: c.memberRef.id,
    periodId,
    allocationCount: allocationIds.length,
    timestamp
  });
  return {
    applicationId: c.ref.id,
    membershipId: c.memberRef.id,
    state: 'approved',
    activated: true
  };
}
function reference(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || M.hasControl(value))
    M.fail(400, 'Record the existing accounts/receipt reference, without card details.');
  return value.trim();
}
function manualInput(input, { now = Date.now() } = {}) {
  valid(input?.applicationId);
  valid(input?.requestId);
  if (
    !Number.isSafeInteger(input.revision) ||
    input.paymentVerified !== true ||
    !Array.isArray(input.receipts) ||
    input.receipts.length > 10
  )
    M.fail(400, 'Confirm verified payment and provide up to ten receipt allocations.');
  const receipts = input.receipts.map((r) => {
    if (
      !require('./membership-payment-methods').manual(r.method) ||
      !require('./membership-meeting').validDate(r.receivedDate, now)
    )
      M.fail(400, 'Choose cash, EFTPOS or bank transfer and a valid receipt date.');
    const raw = reference(r.reference),
      sourceTotalCents = Fees.amount(r.sourceTotal),
      allocationCents = Fees.amount(r.allocation);
    if (allocationCents <= 0 || allocationCents > sourceTotalCents)
      M.fail(400, 'Choose a positive allocation within the verified receipt total.');
    return {
      method: r.method,
      reference: raw,
      sourceTotalCents,
      allocationCents,
      receivedDate: r.receivedDate,
      referenceId: Evidence.hash([
        'manual',
        r.method,
        raw.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ')
      ])
    };
  });
  if (new Set(receipts.map((r) => r.referenceId)).size !== receipts.length)
    M.fail(400, 'Use each receipt reference only once.');
  return { applicationId: input.applicationId, receipts, paymentVerified: true };
}
async function prepareManual(db, tx, actor, value, input, now) {
  await Store.requireAccess(db, actor, ['membership-finance'], tx);
  const c = await context(db, tx, value.applicationId, { now, manualReceipts: value.receipts });
  if (input.revision !== c.app.revision)
    M.fail(409, 'The payment record changed. Reload before verifying receipts.');
  const checkout = await tx.get(db.doc('_membershipStripeCheckouts/' + value.applicationId));
  if (checkout.exists && !['closed-unpaid', 'expired-unpaid'].includes(checkout.data().status))
    M.fail(
      409,
      'Close or reconcile the existing Stripe checkout before recording another payment, to avoid duplicate payment.'
    );
  const total = value.receipts.reduce((n, r) => n + r.allocationCents, 0),
    partial = require('./membership-daily-settlement').enabled() && c.target === 'renewal';
  if (
    (!partial && total !== c.snapshot.totalCents) ||
    total > c.snapshot.totalCents ||
    (total === 0 && c.snapshot.totalCents > 0)
  )
    M.fail(400, 'Verified allocations must match the payable dues. No excess becomes a donation.');
  const approvalDate = Fees.sydneyDate(Date.parse(c.approval.createdAt));
  if (
    c.target === 'reinstatement' &&
    value.receipts.some((r) => r.receivedDate < c.ceased.effectiveDate)
  )
    M.fail(409, 'Review receipts received before cessation against the original standing history.');
  if (
    value.receipts.some(
      (r) =>
        r.receivedDate < approvalDate ||
        r.receivedDate < (c.target === 'renewal' ? approvalDate : c.snapshot.period.startDate)
    )
  )
    M.fail(409, 'Review payment recorded before approval or the issued financial-year period.');
  const rows = [];
  for (const r of value.receipts) {
    const ref = db.doc('_membershipPaymentReferences/' + r.referenceId),
      source = await tx.get(ref),
      allocationId = Evidence.hash([r.referenceId, value.applicationId]),
      existing = await tx.get(db.doc('_membershipPaymentAllocations/' + allocationId));
    if (existing.exists) M.fail(409, 'This receipt was already allocated to this payment record.');
    const previous = source.data();
    if (
      previous &&
      (previous.sourceTotalCents !== r.sourceTotalCents ||
        previous.receivedDate !== r.receivedDate ||
        previous.method !== r.method ||
        previous.financialReviewRequired ||
        previous.duplicateCertificationId ||
        previous.refunded)
    )
      M.fail(409, 'The receipt evidence differs or needs reconciliation.');
    if (
      (previous && !require('./membership-source-budget').valid(previous)) ||
      (previous?.allocatedCents || 0) + (previous?.returnedExcessCents || 0) + r.allocationCents >
        r.sourceTotalCents
    )
      M.fail(409, 'This receipt has insufficient unallocated funds.');
    rows.push({ r, ref, previous, allocationId });
  }
  const previewHash = Evidence.hash({
    applicationId: value.applicationId,
    revision: c.app.revision,
    feeSnapshot: c.snapshot,
    receipts: value.receipts
  });
  return { c, rows, previewHash };
}
async function previewManual(db, actor, input, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  const value = manualInput(
    { ...input, paymentVerified: true, requestId: input.requestId || 'manual-preview' },
    { now }
  );
  return db.runTransaction(async (tx) => {
    const { c, previewHash } = await prepareManual(db, tx, actor, value, input, now),
      l = c.dailyLedger?.proposed;
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.manual_payment_previewed',
      userId: actor.uid,
      applicationId: value.applicationId,
      receiptCount: value.receipts.length,
      timestamp: new Date(now).toISOString()
    });
    return {
      previewHash,
      applicationId: value.applicationId,
      revision: c.app.revision,
      payableCents: c.snapshot.totalCents,
      receiptCents: value.receipts.reduce((n, r) => n + r.allocationCents, 0),
      principalPaidOn: l?.principalPaidOn || null,
      lateFeeCents: l?.lateFeeCents || 0,
      waivedLateFeeCents: l?.waivedLateFeeCents || 0,
      fullyPaidAfter: l?.fullyPaid ?? true,
      remainingCents: l?.payableCents || 0
    };
  });
}
async function verifyManual(
  db,
  actor,
  input,
  { enabled = process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true', now = Date.now() } = {}
) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (!enabled) M.fail(503, 'Manual membership payment verification is not enabled.');
  const value = manualInput(input, { now }),
    fingerprint = Evidence.hash(value),
    requestRef = db.doc(
      '_membershipPaymentRequests/' + Evidence.hash([actor.uid, input.requestId])
    );
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const old = await tx.get(requestRef);
    if (old.exists) {
      if (old.data().fingerprint !== fingerprint)
        M.fail(409, 'This payment request was already used.');
      return { ...old.data().result, replayed: true };
    }
    const { c, rows, previewHash } = await prepareManual(db, tx, actor, value, input, now),
      required =
        c.target === 'renewal' &&
        require('./membership-daily-settlement').enabled() &&
        (c.dailyLedger.dailyRateCents > 0 || !c.dailyLedger.proposed.fullyPaid);
    if ((required || input.previewHash) && input.previewHash !== previewHash)
      M.fail(409, 'Preview the actual receipt dates and dues again before recording this payment.');
    const timestamp = new Date(now).toISOString();
    for (const { r, ref, previous, allocationId } of rows) {
      tx.set(ref, {
        ...(previous || {}),
        method: r.method,
        reference: r.reference,
        receivedDate: r.receivedDate,
        sourceTotalCents: r.sourceTotalCents,
        allocatedCents: (previous?.allocatedCents || 0) + r.allocationCents,
        verifiedBy: previous?.verifiedBy || actor.uid,
        verifiedAt: previous?.verifiedAt || timestamp
      });
      tx.create(db.doc('_membershipPaymentAllocations/' + allocationId), {
        allocationId,
        referenceId: r.referenceId,
        applicationId: value.applicationId,
        membershipId: c.memberRef.id,
        personId: c.app.applicantPersonId,
        ...(c.target === 'renewal' ? { periodId: c.period.periodId } : {}),
        amountCents: r.allocationCents,
        currency: 'AUD',
        method: r.method,
        verifiedBy: actor.uid,
        verifiedAt: timestamp
      });
    }
    const result = activate(
      db,
      tx,
      c,
      rows.map((r) => r.allocationId),
      actor.uid,
      now,
      rows.map(({ r, allocationId }) => ({
        allocationId,
        amountCents: r.allocationCents,
        receivedDate: r.receivedDate
      }))
    );
    tx.create(requestRef, { fingerprint, result, createdAt: timestamp, actorUid: actor.uid });
    return { ...result, replayed: false };
  });
}

async function pending(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-finance']);
  let query = db
    .collection('membershipApplications')
    .where('state', '==', 'approved_pending_payment')
    .orderBy('__name__');
  if (after) query = query.startAfter(valid(after));
  const snap = await query.limit(51).get(),
    items = [];
  for (const doc of snap.docs.slice(0, 50)) {
    const a = doc.data(),
      checkout = await db.doc('_membershipStripeCheckouts/' + doc.id).get();
    items.push({
      applicationId: doc.id,
      membershipId: a.membershipId,
      revision: a.revision,
      name: [a.profileSnapshot?.firstName, a.profileSnapshot?.lastName].filter(Boolean).join(' '),
      feeSnapshot: a.feeSnapshot,
      stripeStatus: checkout.data()?.status || null,
      feeReviewRequired: a.feeSnapshot?.period?.endDate < Fees.sydneyDate()
    });
  }
  await Store.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.payment_queue_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return {
    items,
    next: snap.size > 50 ? snap.docs[49].id : null,
    manualEnabled: process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true',
    feeReviewEnabled: process.env.MWA_MEMBERSHIP_FEE_ROLLOVER_ENABLED === 'true'
  };
}
module.exports = {
  context,
  activate,
  due,
  manualInput,
  previewManual,
  verifyManual,
  pending,
  reference
};
