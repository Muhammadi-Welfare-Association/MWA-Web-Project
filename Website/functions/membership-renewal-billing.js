'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Access = require('./community-store'),
  Fee = require('./membership-fees-model'),
  Fees = require('./membership-fees'),
  Portal = require('./my-mwa-model');
const valid = (v) => (M.validId(v) ? v : M.fail(400, 'Choose a membership record.'));
const audit = (db, tx, uid, action, details, now) =>
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: uid,
    ...details,
    timestamp: new Date(now).toISOString()
  });
const hold = (code, message, status = 409) => {
  throw Object.assign(Error(message), { status, renewalReason: code });
};
async function source(db, tx, input, now, { syntheticTest = false } = {}) {
  const membershipId = valid(input.membershipId),
    ref = db.doc('memberships/' + membershipId),
    raw = (await tx.get(ref)).data(),
    member = raw ? { ...raw, id: membershipId } : null;
  if (
    !member ||
    member.category !== 'ordinary' ||
    member.status !== 'active' ||
    !M.validId(member.personId) ||
    !M.validId(member.admissionDecisionId) ||
    !M.validId(member.currentPeriodId)
  )
    hold(
      'admission-review-required',
      'An active, admitted Ordinary membership with verified current-year payment is required.'
    );
  const [decisionDoc, currentDoc, personDoc, indexDoc, ownerDoc, numberDoc] = await Promise.all([
    tx.get(db.doc('_membershipDecisions/' + member.admissionDecisionId)),
    tx.get(db.doc('membershipPeriods/' + member.currentPeriodId)),
    tx.get(db.doc('communityPeople/' + member.personId)),
    tx.get(db.doc('_communityMembershipIndex/' + member.personId)),
    tx.get(db.doc('_communityPersonAccounts/' + member.personId)),
    tx.get(db.doc('_membershipNumbers/' + E.hash(member.membershipNumber || '')))
  ]);
  const decision = decisionDoc.data(),
    current = currentDoc.data(),
    person = personDoc.data();
  const siblings = await tx.get(
    db.collection('memberships').where('personId', '==', member.personId).limit(2)
  );
  if (siblings.size !== 1 || siblings.docs[0].id !== membershipId)
    hold('identity-review-required', 'Resolve duplicate membership identities before renewal.');
  if (
    !person ||
    person.mergedInto ||
    indexDoc.data()?.membershipId !== membershipId ||
    numberDoc.data()?.membershipId !== membershipId
  )
    hold(
      'identity-review-required',
      'Resolve the permanent person and membership identity before renewal.'
    );
  if (ownerDoc.exists) {
    const uid = ownerDoc.data().uid;
    if (!M.validId(uid))
      hold('account-review-required', 'Resolve the linked account identity before renewal.');
    const account = (await tx.get(db.doc('_communityAccountLinks/' + uid))).data();
    if (
      account?.status !== 'active' ||
      account.personId !== member.personId ||
      account.identityAssistancePending === true
    )
      hold('account-review-required', 'Resolve the linked account identity before renewal.');
  }
  const financialStatus = Portal.membershipProjection(
    member,
    decision,
    member.personId,
    current,
    now
  ).financialStatus;
  // Officer-reviewed pre-launch exception: a synthetic test member whose underlying current
  // period is verified may be billed, and the bill stays permanently classified as a test.
  const syntheticTestBilling =
    syntheticTest &&
    financialStatus === 'test-payment-only' &&
    Portal.paidCurrentPeriod(member, decision, member.personId, current, now) &&
    ownerDoc.exists
      ? await require('./membership-test-activation').renewalBillable(
          db,
          tx,
          member,
          ownerDoc.data().uid,
          now
        )
      : null;
  if (financialStatus !== 'paid-current-period' && !syntheticTestBilling)
    hold(
      'current-payment-review-required',
      'Review current-year financial evidence before issuing next-year renewal.'
    );
  const quote = await Fees.renewalQuote(db, tx, { year: Fee.currentYear(now) + 1, now }),
    today = Fee.sydneyDate(now);
  if (today < quote.window.opensOn || today > quote.window.renewalDueOn)
    hold('renewal-window-closed', 'The next financial-year renewal window is not open.');
  const periodId = E.hash([membershipId, quote.fee.period.startYear]),
    existing = await tx.get(db.doc('membershipPeriods/' + periodId));
  if (existing.exists)
    hold(
      'existing-period-review-required',
      'A record for that renewal year already exists. Review it before issuing another charge.'
    );
  const history = await tx.get(
    db
      .collection('membershipPeriods')
      .where('membershipId', '==', membershipId)
      .orderBy('__name__')
      .limit(201)
  );
  if (history.size > 200)
    hold(
      'history-review-required',
      'A paginated financial history review is required before renewal.',
      422
    );
  const ledger = history.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  for (const p of ledger) {
    if (
      p.personId !== member.personId ||
      !require('./membership-eligibility-model').validDate(p.startDate) ||
      !require('./membership-eligibility-model').validDate(p.endDate) ||
      p.feeSnapshot?.currency !== 'AUD' ||
      !['verified', 'verified-no-charge'].includes(p.paymentStatus) ||
      p.financialReviewRequired === true ||
      !Number.isSafeInteger(p.expectedCents) ||
      !Number.isSafeInteger(p.verifiedPaidCents) ||
      p.expectedCents < 0 ||
      p.verifiedPaidCents < 0 ||
      p.verifiedPaidCents > p.expectedCents ||
      p.startDate > today ||
      p.expectedCents !== p.verifiedPaidCents
    )
      hold(
        'dues-review-required',
        'Reconcile recorded dues and financial history before issuing next-year renewal.'
      );
  }
  const proposal = {
    ledgerHash: E.hash(ledger),
    membershipId,
    personId: member.personId,
    currentPeriodId: member.currentPeriodId,
    currentPeriodHash: E.hash(current),
    admissionDecisionId: member.admissionDecisionId,
    admissionHash: E.hash(decision),
    membershipHash: E.hash(raw),
    feeSnapshot: quote.fee,
    window: quote.window,
    periodId,
    ...(syntheticTestBilling ? { syntheticTestBilling } : {})
  };
  return { member, person, proposal, proposalHash: E.hash(proposal) };
}
async function prepare(db, tx, actor, input, now) {
  await Access.requireAccess(db, actor, ['membership-finance'], tx);
  return source(db, tx, input, now, { syntheticTest: true });
}
const reviewRef = (db, membershipId, year) =>
  db.doc('_membershipRenewalReviews/' + E.hash([membershipId, year]));
async function writeBill(db, tx, c, { actorUid, notes, automatic = false }, now) {
  const { periodId, feeSnapshot } = c.proposal,
    billingDecisionId = randomUUID(),
    createdAt = new Date(now).toISOString(),
    review = reviewRef(db, c.member.id, feeSnapshot.period.startYear),
    oldReview = await tx.get(review);
  tx.create(db.doc('_membershipDecisions/' + billingDecisionId), {
    state: 'fee-issued',
    category: 'ordinary',
    membershipId: c.member.id,
    personId: c.member.personId,
    periodId,
    feeSnapshot,
    previousCurrentPeriodId: c.member.currentPeriodId,
    admissionDecisionId: c.member.admissionDecisionId,
    ...(c.proposal.syntheticTestBilling
      ? { syntheticTestBilling: c.proposal.syntheticTestBilling }
      : {}),
    issuanceMode: automatic ? 'automatic-clear-renewal' : 'officer-reviewed',
    ...(automatic
      ? { issuedBy: actorUid, policyId: 'automatic-clear-renewals-v1' }
      : { reviewedBy: actorUid, reviewedAt: createdAt, notes }),
    createdAt
  });
  tx.create(db.doc('membershipPeriods/' + periodId), {
    periodId,
    membershipId: c.member.id,
    personId: c.member.personId,
    startDate: feeSnapshot.period.startDate,
    endDate: feeSnapshot.period.endDate,
    feeSnapshot,
    expectedCents: feeSnapshot.totalCents,
    verifiedPaidCents: 0,
    paymentStatus: 'awaiting-payment',
    allocationIds: [],
    billingDecisionId,
    ...(c.proposal.syntheticTestBilling
      ? { syntheticTestBilling: c.proposal.syntheticTestBilling }
      : {}),
    createdAt
  });
  if (oldReview.exists)
    tx.update(review, {
      state: 'resolved-bill-issued',
      periodId,
      billingDecisionId,
      resolvedAt: createdAt,
      resolvedBy: actorUid,
      lastCheckedAt: createdAt
    });
  audit(
    db,
    tx,
    actorUid,
    'membership.renewal_bill_issued',
    {
      membershipId: c.member.id,
      periodId,
      billingDecisionId,
      issuanceMode: automatic ? 'automatic-clear-renewal' : 'officer-reviewed',
      ...(c.proposal.syntheticTestBilling ? { syntheticTest: true } : {})
    },
    now
  );
  return {
    membershipId: c.member.id,
    periodId,
    billingDecisionId,
    status: 'fee-issued',
    currentMembershipUnchanged: true
  };
}
async function preview(db, actor, input, { now = Date.now() } = {}) {
  return db.runTransaction(async (tx) => {
    const c = await prepare(db, tx, actor, input || {}, now);
    audit(
      db,
      tx,
      actor.uid,
      'membership.renewal_bill_previewed',
      { membershipId: c.member.id, targetYear: c.proposal.feeSnapshot.period.startYear },
      now
    );
    return {
      membershipId: c.member.id,
      membershipNumber: c.member.membershipNumber,
      name: [c.person.profile?.firstName, c.person.profile?.lastName].filter(Boolean).join(' '),
      feeSnapshot: c.proposal.feeSnapshot,
      window: c.proposal.window,
      proposalHash: c.proposalHash,
      enabled: process.env.MWA_MEMBERSHIP_RENEWALS_ENABLED === 'true'
    };
  });
}
async function issue(
  db,
  actor,
  input,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_RENEWALS_ENABLED === 'true' } = {}
) {
  await Access.requireAccess(db, actor, ['membership-finance']);
  if (!enabled) M.fail(503, 'Annual renewal bill issuance has not been released.');
  valid(input?.membershipId);
  valid(input?.requestId);
  if (
    input.reviewed !== true ||
    typeof input.proposalHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.proposalHash) ||
    typeof input.notes !== 'string' ||
    !input.notes.trim() ||
    input.notes.length > 1200
  )
    M.fail(400, 'Preview the approved annual fee, confirm the review and record a short note.');
  const value = {
      membershipId: input.membershipId,
      proposalHash: input.proposalHash,
      notes: input.notes.trim()
    },
    fingerprint = E.hash(value),
    requestRef = db.doc(
      '_membershipPaymentRequests/' + E.hash(['renewal-bill', actor.uid, input.requestId])
    );
  return db.runTransaction(async (tx) => {
    await Access.requireAccess(db, actor, ['membership-finance'], tx);
    const previous = (await tx.get(requestRef)).data();
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        M.fail(409, 'This request was already used for a different renewal.');
      return { ...previous.result, replayed: true };
    }
    const c = await prepare(db, tx, actor, input, now);
    if (c.proposalHash !== input.proposalHash)
      M.fail(409, 'Membership or approved fees changed. Preview the renewal again.');
    const result = await writeBill(db, tx, c, { actorUid: actor.uid, notes: value.notes }, now),
      createdAt = new Date(now).toISOString();
    tx.create(requestRef, { fingerprint, result, createdAt, actorUid: actor.uid });
    return { ...result, replayed: false };
  });
}
async function list(db, actor, after) {
  await Access.requireAccess(db, actor, ['membership-finance']);
  let query = db.collection('memberships').orderBy('__name__');
  if (after) query = query.startAfter(valid(after));
  const snap = await query.limit(51).get(),
    items = [];
  for (const doc of snap.docs.slice(0, 50)) {
    const member = doc.data();
    if (member.category !== 'ordinary' || member.status !== 'active' || !M.validId(member.personId))
      continue;
    const person = (await db.doc('communityPeople/' + member.personId).get()).data();
    if (!person || person.mergedInto) continue;
    items.push({
      membershipId: doc.id,
      membershipNumber: member.membershipNumber || '',
      name: [person.profile?.firstName, person.profile?.lastName].filter(Boolean).join(' ')
    });
  }
  await Access.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.renewal_queue_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return {
    items,
    next: snap.size > 50 ? snap.docs[49].id : null,
    enabled: process.env.MWA_MEMBERSHIP_RENEWALS_ENABLED === 'true'
  };
}
// source/writeBill are trusted worker helpers; HTTP routes must use preview/issue.
module.exports = { preview, issue, list, source, writeBill, reviewRef };
