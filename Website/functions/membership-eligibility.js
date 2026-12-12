'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Membership = require('./my-mwa-model'),
  Policy = require('./membership-eligibility-model'),
  Fees = require('./membership-fees-model');
const id = (value) =>
  M.validId(value) ? value : M.fail(400, 'Choose a valid membership reference.');
async function context(db, tx, memberId, { now = Date.now() } = {}) {
  const memberRef = db.doc('memberships/' + id(memberId)),
    snap = await tx.get(memberRef),
    record = { ...snap.data(), id: memberId };
  if (!snap.exists || !M.validId(record.personId) || !M.validId(record.admissionDecisionId))
    M.fail(409, 'Membership admission evidence needs review.');
  const decision = (
      await tx.get(db.doc('_membershipDecisions/' + record.admissionDecisionId))
    ).data(),
    person = (await tx.get(db.doc('communityPeople/' + record.personId))).data();
  if (
    !Membership.admissionVerified(record, decision, record.personId) ||
    !person ||
    person.mergedInto
  )
    M.fail(409, 'An admitted member with a current identity is required.');
  const periods = await tx.get(
    db
      .collection('membershipPeriods')
      .where('membershipId', '==', memberId)
      .orderBy('__name__')
      .limit(201)
  );
  if (periods.size > 200) M.fail(422, 'A paginated membership history review is required.');
  const entries = periods.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
    period = entries.find((p) => p.id === record.currentPeriodId),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + record.personId))).data(),
    account = M.validId(owner?.uid)
      ? (await tx.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
      : null;
  const identityHold =
    !!owner &&
    (!account ||
      account.status !== 'active' ||
      account.personId !== record.personId ||
      account.identityAssistancePending === true);
  const today = Fees.sydneyDate(now),
    dueOn = (p) => p.dueDate || p.startDate || p.feeSnapshot?.period?.startDate,
    knownMoneyDue = entries.some(
      (p) =>
        Number.isSafeInteger(p.expectedCents) &&
        Number.isSafeInteger(p.verifiedPaidCents) &&
        (p.expectedCents > p.verifiedPaidCents ||
          (p.assessedLateFeeCents || 0) - (p.waivedLateFeeCents || 0) >
            (p.verifiedLateFeePaidCents || 0)) &&
        (!Policy.validDate(dueOn(p)) || dueOn(p) <= today)
    ),
    ledgerUnverified = entries.some(
      (p) =>
        !Policy.validDate(dueOn(p)) ||
        !Number.isSafeInteger(p.expectedCents) ||
        !Number.isSafeInteger(p.verifiedPaidCents) ||
        p.expectedCents < 0 ||
        p.verifiedPaidCents < 0 ||
        p.verifiedPaidCents > p.expectedCents ||
        p.feeSnapshot?.currency !== 'AUD' ||
        p.financialReviewRequired === true
    );
  // A reviewed future renewal is not yet a current debt. Keep an existing
  // current-day governance attestation valid until that future period begins.
  const digestEntries = [];
  for (const p of entries) {
    let deferred = false;
    if (
      p.id !== record.currentPeriodId &&
      p.startDate > today &&
      p.id === p.periodId &&
      p.id === E.hash([record.id, p.feeSnapshot?.period?.startYear]) &&
      M.validId(p.billingDecisionId) &&
      ['awaiting-payment', 'verified', 'verified-no-charge'].includes(p.paymentStatus)
    ) {
      const billing = (await tx.get(db.doc('_membershipDecisions/' + p.billingDecisionId))).data();
      deferred =
        billing?.admissionDecisionId === record.admissionDecisionId &&
        require('./membership-notification-plan').eligibility(
          { ...record, membershipId: record.id },
          { ...p, verifiedPaidCents: 0 },
          billing,
          { now }
        ).eligible;
    }
    if (
      !deferred &&
      p.id !== record.currentPeriodId &&
      p.startDate > today &&
      p.paymentStatus === 'part-paid'
    ) {
      try {
        const partial = await require('./membership-renewal-payments').read(db, tx, p.id, { now });
        deferred =
          partial.dailyLedger.before.totalReceivedCents > 0 &&
          !partial.paid &&
          partial.period.billingDecisionId === p.billingDecisionId;
      } catch (error) {
        if (![409, 422, 503].includes(error.status)) throw error;
      }
    }
    if (!deferred) digestEntries.push(p);
  }
  const history = await require('./membership-history').load(db, tx, record);
  const sourceDigest = E.hash({
    record,
    decision,
    periods: digestEntries,
    identityHold,
    ownerUid: owner?.uid || null,
    standingHistory: history.sourceDigest
  });
  const projection = Membership.membershipProjection(
      record,
      decision,
      record.personId,
      period,
      now
    ),
    head = (await tx.get(db.doc('_membershipEligibilityReviews/' + memberId))).data(),
    sealedReview = M.validId(head?.reviewId)
      ? (await tx.get(db.doc('_membershipEligibilityHistory/' + head.reviewId))).data()
      : null,
    review = head && sealedReview && E.hash(head) === E.hash(sealedReview) ? head : null;
  return {
    record,
    decision,
    history,
    standingHistoryUnverified: history.reviewRequired,
    periods: entries,
    knownMoneyDue,
    ledgerUnverified,
    identityHold,
    ownerUid: owner?.uid || null,
    account,
    sourceDigest,
    financialCurrent: projection.financialStatus === 'paid-current-period',
    review,
    name: [person.profile?.firstName, person.profile?.lastName].filter(Boolean).join(' ')
  };
}
function project(c, now) {
  return Policy.assessment({ ...c, admitted: true, now });
}
async function own(db, record, { now = Date.now(), who } = {}) {
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, record.id, { now });
    if (E.hash(c.record) !== E.hash(record))
      M.fail(409, 'Membership changed. Refresh your status.');
    if (
      !who ||
      c.ownerUid !== who.uid ||
      !(
        (who.email && who.email === c.account?.verifiedContacts?.email) ||
        (who.mobile && who.mobile === c.account?.verifiedContacts?.mobile)
      )
    )
      M.fail(403, 'Your verified account mapping changed. Sign in again.');
    return project(c, now);
  });
}
async function preview(db, actor, value, { now = Date.now() } = {}) {
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance', 'membership-approval'], tx);
    const c = await context(db, tx, value.membershipId, { now });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.eligibility_review_previewed',
      userId: actor.uid,
      membershipId: c.record.id,
      timestamp: new Date(now).toISOString()
    });
    return {
      membershipId: c.record.id,
      name: c.name,
      category: c.record.category,
      sourceDigest: c.sourceDigest,
      ordinaryMemberSince: Policy.day(c.record.joinedAt) || null,
      reinstatedOn: Policy.day(c.record.reinstatedAt) || null,
      history: c.history,
      assessment: project(c, now)
    };
  });
}
async function save(
  db,
  actor,
  value,
  {
    now = Date.now(),
    enabled = process.env.MWA_MEMBERSHIP_ELIGIBILITY_REVIEW_ENABLED === 'true'
  } = {}
) {
  await Store.requireAccess(db, actor, ['membership-finance', 'membership-approval']);
  if (!enabled) M.fail(503, 'Eligibility review recording is not enabled.');
  id(value.membershipId);
  id(value.operationId);
  if (
    value.ordinaryTenureVerified !== true ||
    !Policy.validDate(value.ordinaryMemberSince) ||
    value.ordinaryMemberSince > Fees.sydneyDate(now) ||
    typeof value.allMoneyDuePaid !== 'boolean' ||
    typeof value.goodStandingConfirmed !== 'boolean' ||
    typeof value.sourceReference !== 'string' ||
    !value.sourceReference.trim() ||
    value.sourceReference.length > 500 ||
    typeof value.notes !== 'string' ||
    !value.notes.trim() ||
    value.notes.length > 1200 ||
    typeof value.sourceDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sourceDigest)
  )
    M.fail(400, 'Verify the register date, dues and source reference, and record review notes.');
  if (
    value.goodStandingConfirmed &&
    (!Policy.validDate(value.goodStandingSince) ||
      value.goodStandingSince < value.ordinaryMemberSince ||
      value.goodStandingSince > Fees.sydneyDate(now))
  )
    M.fail(400, 'Choose the verified start of continuous Ordinary membership in good standing.');
  const body = {
      membershipId: value.membershipId,
      sourceDigest: value.sourceDigest,
      ordinaryMemberSince: value.ordinaryMemberSince,
      ordinaryTenureVerified: true,
      allMoneyDuePaid: value.allMoneyDuePaid,
      goodStandingConfirmed: value.goodStandingConfirmed,
      goodStandingSince: value.goodStandingConfirmed ? value.goodStandingSince : null,
      sourceReference: value.sourceReference.trim(),
      notes: value.notes.trim(),
      standingHistoryReviewed: value.standingHistoryReviewed === true
    },
    fingerprint = E.hash(body),
    requestRef = db.doc('_membershipEligibilityRequests/' + E.hash([actor.uid, value.operationId]));
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance', 'membership-approval'], tx);
    const old = (await tx.get(requestRef)).data();
    if (old) {
      if (old.fingerprint !== fingerprint) M.fail(409, 'This review operation was already used.');
      return { ...old.result, replayed: true };
    }
    const c = await context(db, tx, value.membershipId, { now });
    if (c.sourceDigest !== body.sourceDigest)
      M.fail(409, 'Membership or payment history changed. Reload the review.');
    if (c.history.events.length && body.standingHistoryReviewed !== true)
      M.fail(400, 'Review and acknowledge the recorded suspension and cessation history.');
    if (c.history.reviewRequired && (body.allMoneyDuePaid || body.goodStandingConfirmed))
      M.fail(409, 'Resolve incomplete standing-history evidence before clearing eligibility.');
    if (c.record.category !== 'ordinary')
      M.fail(409, 'Honorary membership cannot receive voting or office eligibility.');
    if (c.identityHold) M.fail(409, 'Resolve the identity hold before recording eligibility.');
    if (body.allMoneyDuePaid && (c.knownMoneyDue || c.ledgerUnverified))
      M.fail(
        409,
        'Recorded membership dues and payment exceptions must be reconciled before clearing all money due.'
      );
    const recorded = Policy.day(c.record.joinedAt),
      created =
        c.decision.admissionType === 'ordinary-payment-activation'
          ? Policy.day(c.decision.createdAt)
          : null;
    if (created && recorded && created !== recorded)
      M.fail(409, 'The admission and joining dates conflict. Correct their source first.');
    const known = created || recorded,
      reinstated = Policy.day(c.record.reinstatedAt);
    if (known && body.ordinaryMemberSince !== known)
      M.fail(
        409,
        'The reviewed register date must match the recorded membership date; correct its source separately.'
      );
    if (reinstated && body.goodStandingConfirmed && body.goodStandingSince < reinstated)
      M.fail(
        409,
        'Cessation breaks continuous membership. Use the reinstatement date or a later verified good-standing date.'
      );
    const reviewId = randomUUID(),
      review = {
        ...body,
        reviewId,
        personId: c.record.personId,
        admissionDecisionId: c.record.admissionDecisionId,
        asOfDate: Fees.sydneyDate(now),
        validUntil: Policy.endOfSydneyDay(now),
        reviewedAt: new Date(now).toISOString(),
        reviewedBy: actor.uid
      };
    tx.create(db.doc('_membershipEligibilityHistory/' + reviewId), review);
    tx.set(db.doc('_membershipEligibilityReviews/' + c.record.id), review);
    const result = {
      membershipId: c.record.id,
      reviewId,
      assessment: project({ ...c, review }, now)
    };
    tx.create(requestRef, {
      fingerprint,
      result,
      actorUid: actor.uid,
      createdAt: new Date(now).toISOString()
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.eligibility_review_recorded',
      userId: actor.uid,
      membershipId: c.record.id,
      reviewId,
      timestamp: new Date(now).toISOString()
    });
    return { ...result, replayed: false };
  });
}
async function list(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-finance', 'membership-approval']);
  let query = db.collection('memberships').orderBy('__name__');
  if (after) query = query.startAfter(id(after));
  const rows = await query.limit(51).get(),
    items = [];
  for (const doc of rows.docs.slice(0, 50)) {
    const m = doc.data();
    if (!['approved', 'active'].includes(m.status)) continue;
    const person = M.validId(m.personId)
      ? (await db.doc('communityPeople/' + m.personId).get()).data()
      : null;
    items.push({
      membershipId: doc.id,
      membershipNumber: m.membershipNumber || '',
      category: m.category || null,
      name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' ')
    });
  }
  await Store.requireAccess(db, actor, ['membership-finance', 'membership-approval']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.eligibility_queue_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return {
    items,
    next: rows.size > 50 ? rows.docs[49].id : null,
    enabled: process.env.MWA_MEMBERSHIP_ELIGIBILITY_REVIEW_ENABLED === 'true'
  };
}
module.exports = { context, own, preview, save, list };
