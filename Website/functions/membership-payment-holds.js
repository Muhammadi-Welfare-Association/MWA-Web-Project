'use strict';
// Card payments on hold (#242, D21). The Treasurer proposes; the President or Secretary decides.
// Neither can force a payment through: Stripe and the member's record are read again each time.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Store = require('./community-store'),
  { OWNER_EMAIL } = require('./adminAccess');
const COLLECTION = '_membershipPaymentHolds',
  DECIDERS = ['president', 'secretary'],
  COUNTED = ['activated', 'settled'],
  enabled = () => process.env.MWA_MEMBERSHIP_PAYMENT_HOLDS_ENABLED === 'true',
  iso = (now) => new Date(now).toISOString(),
  gone = () => FieldValue.delete(),
  holdId = (applicationId, sessionId) =>
    E.hash(['payment-hold', applicationId, sessionId || 'no-session']),
  holdRef = (db, id) => db.doc(COLLECTION + '/' + id),
  targetOf = (applicationId) =>
    applicationId.startsWith('rn_')
      ? 'renewal'
      : applicationId.startsWith('ri_')
        ? 'return'
        : 'first',
  ownerPath = (applicationId) =>
    ({
      renewal: 'membershipPeriods/' + applicationId.slice(3),
      return: 'membershipReinstatements/' + applicationId.slice(3),
      first: 'membershipApplications/' + applicationId
    })[targetOf(applicationId)];
const note = (value) =>
  typeof value === 'string' && value.trim() && value.length <= 1200
    ? value.trim()
    : M.fail(400, 'Write a short reason, without card or bank details.');
const validHold = (id) =>
  /^[a-f0-9]{64}$/.test(id || '') ? id : M.fail(400, 'Choose a payment on hold.');
/** Super Admin has no office here on purpose: they can look but not act. */
async function officer(db, actor, offices, tx) {
  if (!enabled()) M.fail(503, 'Payments on hold is not switched on.');
  const { modules } = await Store.requireAccess(db, actor, [], tx);
  const email = M.email(actor.token?.email),
    ref = db.doc('adminAllowlist/' + email),
    entry = (await (tx ? tx.get(ref) : ref.get())).data(),
    office =
      entry?.uid === actor.uid && email !== OWNER_EMAIL ? entry.membershipOffice || null : null;
  // The President and Secretary work from the main Membership screens, not always Finance.
  if (
    !modules.includes('membership-finance') &&
    !(DECIDERS.includes(office) && modules.includes('membership-admin'))
  )
    M.fail(403, 'Explicit membership access is required.');
  if (offices && !offices.includes(office))
    M.fail(
      403,
      offices.length === 1
        ? 'Only the Treasurer can propose how to clear a payment.'
        : 'Only the President, Secretary or Treasurer can do this.'
    );
  return { uid: actor.uid, email, office, name: actor.token?.name || email };
}
/** A payment already found to have gone back; late Stripe messages about it change nothing. */
async function wasReturned(db, applicationId, sessionId) {
  return (await holdRef(db, holdId(applicationId, sessionId)).get()).data()?.status === 'returned';
}
/** Kept when a card payment is counted, so it can be undone exactly if the money goes back. */
function recordBaseline(db, tx, { allocationId, applicationId, periods, now }) {
  tx.create(db.doc('_membershipPaymentBaselines/' + allocationId), {
    applicationId,
    periods,
    createdAt: iso(now)
  });
}
async function evidence(stripe, { applicationId, sessionId }, checkout, mode) {
  if (!stripe) M.fail(503, 'Card payments are not switched on, so Stripe cannot be checked.');
  if (!sessionId) M.fail(409, 'This hold has no Stripe payment to check. Ask for technical help.');
  const S = require('./membership-stripe');
  let session,
    disputes = [],
    refunds = [];
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent.latest_charge']
    });
    const charge = session.payment_intent?.latest_charge;
    if (charge?.disputed) {
      const page = await stripe.disputes.list({ charge: charge.id, limit: 20 });
      disputes = page.data;
      if (page.has_more || !disputes.length) throw Error('incomplete');
    }
    if (charge?.amount_refunded > 0) {
      const page = await stripe.refunds.list({ charge: charge.id, limit: 100 });
      refunds = page.data;
      if (page.has_more) throw Error('incomplete');
    }
  } catch {
    M.fail(503, 'Stripe could not be checked. Try again later.');
  }
  const intent = session.payment_intent,
    charge = intent?.latest_charge;
  if (
    session.id !== sessionId ||
    !S.modeMatches(session.livemode, mode) ||
    session.metadata?.integration !== S.TAG ||
    session.metadata?.applicationId !== applicationId ||
    typeof intent === 'string' ||
    typeof charge === 'string'
  )
    return { accept: false, returned: false, why: 'Stripe’s record belongs to something else.' };
  const sum = (rows) => rows.reduce((n, r) => n + r.amount, 0),
    refunded = sum(refunds.filter((r) => r.status === 'succeeded')),
    pending = refunds.some((r) => ['pending', 'requires_action'].includes(r.status)),
    won = disputes.filter((d) => ['won', 'warning_closed'].includes(d.status)),
    lostRows = disputes.filter((d) => d.status === 'lost'),
    lost = sum(lostRows),
    open = disputes.length > won.length + lostRows.length,
    neverTaken =
      session.status === 'expired' &&
      session.payment_status === 'unpaid' &&
      (!intent || intent.status === 'canceled'),
    taken = charge?.paid === true && charge.captured === true,
    returned = neverTaken || (taken && !open && !pending && refunded + lost >= charge.amount),
    clearedDisputes = won.map((d) => d.id),
    current = !!checkout && checkout.sessionId === sessionId;
  let accept = false,
    why = '';
  if (open) why = 'The bank has not finished the dispute yet.';
  else if (pending) why = 'A refund is still being processed.';
  else if (returned) why = 'The money has gone back, so this payment cannot be accepted.';
  else if (refunded + lost > 0) why = 'Only part of the money went back, so it stays on hold.';
  else if (!taken) why = 'Stripe has not confirmed that the money was received.';
  else if (!current)
    why =
      'This came from an earlier payment attempt. Refund it in Stripe, then choose “The money went back”.';
  else
    try {
      accept = S.verifySession(session, { ...checkout, clearedDisputes }, { mode }).ready === true;
      if (!accept) why = 'Stripe has not confirmed that the money was received.';
    } catch (error) {
      if (error.status !== 409) throw error;
      why = 'Stripe’s details do not match the fee that was due.';
    }
  return {
    session,
    accept,
    returned,
    why,
    clearedDisputes,
    token: E.hash([
      session.status,
      session.payment_status,
      charge?.id || null,
      refunded,
      disputes.map((d) => d.id + ':' + d.status).sort()
    ])
  };
}
/** Every read for one hold. `exceptions` are the unresolved records for this same payment. */
async function load(db, tx, id) {
  validHold(id);
  const read = (query) => (tx ? tx.get(query) : query.get()),
    open = await read(
      db.collection('_membershipPaymentExceptions').where('status', '==', 'needs-review').limit(501)
    );
  if (open.size > 500) M.fail(422, 'Too many payments are on hold to check safely.');
  const exceptions = open.docs.filter(
    (d) => holdId(d.data().applicationId, d.data().sessionId) === id
  );
  if (!exceptions.length) M.fail(409, 'This payment is no longer on hold. Refresh the page.');
  const { applicationId, sessionId = null } = exceptions[0].data(),
    checkoutRef = db.doc('_membershipStripeCheckouts/' + applicationId),
    checkout = (await read(checkoutRef)).data() || null,
    current = !!checkout && checkout.sessionId === sessionId;
  return {
    id,
    applicationId,
    sessionId,
    exceptions,
    checkoutRef,
    checkout,
    current,
    counted: current && COUNTED.includes(checkout.status),
    hold: (await read(holdRef(db, id))).data() || null
  };
}
function record(db, tx, id, who, action, details, now) {
  tx.create(holdRef(db, id).collection('history').doc(), {
    action,
    by: { uid: who.uid, name: who.name, office: who.office },
    at: iso(now),
    ...details
  });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.payment_hold_' + action,
    userId: who.uid,
    holdId: id,
    timestamp: iso(now)
  });
}
const base = (h) => ({ applicationId: h.applicationId, sessionId: h.sessionId, status: 'open' });
async function propose(db, actor, stripe, input, { mode = 'test', now = Date.now() } = {}) {
  await officer(db, actor, ['treasurer']);
  const reason = note(input?.reason),
    outcome = input.outcome;
  if (!['accept', 'returned'].includes(outcome)) M.fail(400, 'Choose what should happen.');
  const before = await load(db, null, input.holdId),
    proof = await evidence(stripe, before, before.checkout, mode);
  if (outcome === 'accept' && !proof.accept) M.fail(409, proof.why);
  if (outcome === 'returned' && !proof.returned)
    M.fail(409, 'Stripe does not show that all of the money went back. ' + proof.why);
  return db.runTransaction(async (tx) => {
    const who = await officer(db, actor, ['treasurer'], tx),
      h = await load(db, tx, input.holdId);
    if (outcome === 'returned' && h.counted) await planReversal(db, tx, h, who, now);
    const proposal = {
      proposalId: randomUUID(),
      outcome,
      reason,
      token: proof.token,
      by: { uid: who.uid, name: who.name, email: who.email },
      at: iso(now)
    };
    tx.set(holdRef(db, h.id), { ...base(h), proposal }, { merge: true });
    record(db, tx, h.id, who, 'proposed', { outcome, reason }, now);
    return { holdId: h.id, outcome };
  });
}
async function addNote(db, actor, input, { now = Date.now() } = {}) {
  const text = note(input?.reason);
  return db.runTransaction(async (tx) => {
    const who = await officer(db, actor, ['treasurer', ...DECIDERS], tx),
      h = await load(db, tx, input.holdId);
    tx.set(
      holdRef(db, h.id),
      { ...base(h), latestNote: { text, name: who.name, at: iso(now) } },
      { merge: true }
    );
    record(db, tx, h.id, who, 'noted', { reason: text }, now);
    return { holdId: h.id };
  });
}
/** Records that a hold marked, other than the checkout itself. */
async function flaggedRecords(db, tx, h) {
  if (!h.current) return [];
  const out = [],
    add = async (path, field) => {
      const ref = db.doc(path),
        value = (await tx.get(ref)).data();
      if (value?.[field]) out.push({ ref, field });
      return value;
    };
  if (targetOf(h.applicationId) === 'renewal') {
    await add(ownerPath(h.applicationId), 'financialReviewRequired');
    return out;
  }
  const owner = await add(ownerPath(h.applicationId), 'paymentReviewRequired');
  if (h.counted && M.validId(owner?.membershipId)) {
    const member = (await tx.get(db.doc('memberships/' + owner.membershipId))).data();
    if (M.validId(member?.currentPeriodId))
      await add('membershipPeriods/' + member.currentPeriodId, 'financialReviewRequired');
  }
  return out;
}
/**
 * Works out how to undo a payment that was already counted. Reads only; `write` applies it. It
 * refuses whenever something recorded later was built on the payment.
 */
async function planReversal(db, tx, h, who, now) {
  const later = () =>
      M.fail(
        409,
        'Something recorded later depends on this payment, so it cannot be undone here. Keep it on hold and ask for technical help.'
      ),
    data = async (path) => (await tx.get(db.doc(path))).data(),
    today = Fee.sydneyDate(now),
    at = iso(now),
    referenceId = E.hash(['stripe', h.checkout.mode, h.checkout.verifiedReference]),
    allocationId = E.hash([referenceId, h.applicationId]),
    allocation = await data('_membershipPaymentAllocations/' + allocationId),
    reference = await data('_membershipPaymentReferences/' + referenceId),
    baseline = await data('_membershipPaymentBaselines/' + allocationId);
  if (!allocation || !reference || baseline?.applicationId !== h.applicationId) later();
  const memberRef = db.doc('memberships/' + allocation.membershipId),
    member = (await tx.get(memberRef)).data(),
    stateRef = db.doc('_communityState/identity'),
    state = (await tx.get(stateRef)).data(),
    admission = M.validId(member?.admissionDecisionId)
      ? await data('_membershipDecisions/' + member.admissionDecisionId)
      : null,
    periods = await tx.get(
      db
        .collection('membershipPeriods')
        .where('membershipId', '==', allocation.membershipId)
        .limit(201)
    ),
    receipts = await tx.get(
      db.collection('_membershipReceipts').where('allocationIds', 'array-contains', allocationId)
    ),
    live = Object.fromEntries(periods.docs.map((d) => [d.id, d.data()])),
    ids = Object.keys(baseline.periods),
    newest = ids
      .map((id) => live[id]?.endDate || '')
      .sort()
      .at(-1);
  if (
    !member ||
    periods.size > 200 ||
    ids.some((id) => !live[id]) ||
    newest < today ||
    Object.entries(live).some(([id, p]) => !ids.includes(id) && p.startDate > newest)
  )
    later();
  const target = targetOf(h.applicationId),
    writes = [],
    update = (ref, value) => writes.push(() => tx.update(ref, value)),
    restored = { ...baseline.periods },
    archived = { member, periods: Object.fromEntries(ids.map((id) => [id, live[id]])) };
  const suspend = (details) => {
    const decisionId = randomUUID();
    writes.push(() =>
      tx.create(db.doc('_membershipDecisions/' + decisionId), {
        state: 'suspended',
        category: 'ordinary',
        membershipId: allocation.membershipId,
        personId: allocation.personId,
        returnedPayment: true,
        effectiveDate: today,
        actorUid: who.uid,
        createdAt: at,
        ...details
      })
    );
    return decisionId;
  };
  if (target === 'first') {
    const appRef = db.doc(ownerPath(h.applicationId)),
      app = (await tx.get(appRef)).data(),
      fee = app?.feeSnapshot;
    if (
      app?.state !== 'approved' ||
      member.status !== 'active' ||
      admission?.admissionType !== 'ordinary-payment-activation' ||
      admission.applicationId !== h.applicationId ||
      E.hash(admission.paymentAllocationIds) !== E.hash([allocationId]) ||
      !M.validId(member.previousApprovalDecisionId)
    )
      later();
    update(memberRef, {
      status: 'approved_pending_payment',
      paymentState: 'awaiting_verification',
      admissionDecisionId: member.previousApprovalDecisionId,
      previousApprovalDecisionId: gone(),
      currentPeriodId: gone(),
      joinedAt: gone(),
      activatedAt: gone()
    });
    update(appRef, {
      state: 'approved_pending_payment',
      revision: app.revision + 1,
      activatedAt: gone(),
      paymentVerifiedAt: gone()
    });
    writes.push(() =>
      tx.set(db.doc('_membershipApplicantIndex/' + app.applicantPersonId), {
        applicationId: h.applicationId,
        state: 'approved_pending_payment',
        membershipId: allocation.membershipId,
        inPersonReviewRequired: false,
        paymentDue: {
          currency: fee.currency,
          totalCents: fee.totalCents,
          annualFeeCents: fee.annualFeeCents,
          joiningFeeCents: fee.joiningFeeCents,
          periodStartDate: fee.period.startDate,
          periodEndDate: fee.period.endDate
        },
        updatedAt: at
      })
    );
    writes.push(() => tx.delete(db.doc('_membershipReferrerSearch/' + allocation.membershipId)));
  } else if (target === 'renewal') {
    const id = h.applicationId.slice(3),
      p = live[id],
      before = restored[id],
      billing = p && (await data('_membershipDecisions/' + p.billingDecisionId)),
      activated = member.currentPeriodId === id;
    if (
      member.status !== 'active' ||
      !billing ||
      E.hash(p.allocationIds) !== E.hash([...(before.allocationIds || []), allocationId]) ||
      (activated
        ? admission?.admissionType !== 'ordinary-renewal-payment' || admission.periodId !== id
        : member.currentPeriodId !== billing.previousCurrentPeriodId)
    )
      later();
    restored[id] = {
      ...before,
      paymentRevision: (p.paymentRevision || 0) + 1,
      paymentReturned: { at, holdId: h.id }
    };
    const overdue = today >= p.feeSnapshot.period.startYear + '-08-01';
    if (activated || overdue)
      update(memberRef, {
        ...(activated
          ? {
              admissionDecisionId: billing.admissionDecisionId,
              currentPeriodId: billing.previousCurrentPeriodId,
              previousAdmissionDecisionId: gone(),
              renewedAt: gone()
            }
          : {}),
        ...(overdue
          ? {
              status: 'suspended',
              paymentState: 'payment-returned',
              suspensionDecisionId: suspend({
                reason: 'annual-fee-nonpayment',
                overduePeriodId: id,
                previousAdmissionDecisionId: billing.admissionDecisionId
              })
            }
          : {})
      });
  } else {
    const requestId = h.applicationId.slice(3),
      requestRef = db.doc(ownerPath(h.applicationId)),
      request = (await tx.get(requestRef)).data(),
      statement = M.validId(request?.statementId)
        ? await data('_membershipDuesStatements/' + request.statementId)
        : null,
      pieces = await tx.get(
        db
          .collection('_membershipPaymentPeriodAllocations')
          .where('allocationId', '==', allocationId)
      ),
      approved = request?.state === 'reinstated';
    if (
      !statement ||
      E.hash(request.paymentAllocationIds) !== E.hash([allocationId]) ||
      !(approved
        ? member.status === 'active' &&
          admission?.admissionType === 'ordinary-reinstatement' &&
          admission.reinstatementRequestId === requestId
        : request.state === 'awaiting_office_approval' && member.status === 'ceased')
    )
      later();
    // The new year's fee was issued by this payment; paying again issues it again.
    archived.decisions = {};
    for (const line of statement.lines.filter((l) => !l.billingDecisionId)) {
      const decisionId = live[line.periodId]?.billingDecisionId;
      if (!M.validId(decisionId)) later();
      const path = '_membershipDecisions/' + decisionId;
      archived.decisions[decisionId] = (await data(path)) || null;
      writes.push(() => tx.delete(db.doc(path)));
    }
    for (const piece of pieces.docs) update(piece.ref, { reversedAt: at });
    update(requestRef, {
      state: 'awaiting_payment',
      revision: request.revision + 1,
      paymentVerified: gone(),
      paymentVerifiedAt: gone(),
      paymentAllocationIds: gone()
    });
    update(db.doc('_membershipReinstatementIndex/' + allocation.membershipId), {
      state: 'awaiting_payment'
    });
    if (approved)
      update(memberRef, {
        status: 'suspended',
        paymentState: 'payment-returned',
        returnedPaymentRequestId: requestId,
        suspensionDecisionId: suspend({
          reason: 'returned-payment',
          reinstatementRequestId: requestId,
          previousAdmissionDecisionId: member.admissionDecisionId
        })
      });
  }
  for (const id of ids) {
    const ref = db.doc('membershipPeriods/' + id);
    writes.push(() => (restored[id] ? tx.set(ref, restored[id]) : tx.delete(ref)));
  }
  update(db.doc('_membershipPaymentAllocations/' + allocationId), {
    reversedAt: at,
    reversalHoldId: h.id
  });
  update(db.doc('_membershipPaymentReferences/' + referenceId), {
    refunded: true,
    reversedAt: at,
    reversalHoldId: h.id
  });
  for (const doc of receipts.docs)
    update(doc.ref, {
      voidedAt: at,
      state: 'voided',
      needsOfficer: false,
      nextAttempt: gone(),
      lease: gone()
    });
  writes.push(() => tx.set(stateRef, { generation: (state?.generation || 0) + 1 }));
  return { restored: ids, archived, write: () => writes.forEach((write) => write()) };
}
/** Put a payment straight back on hold when accepting it did not finish. */
async function reopen(db, h, detail, now) {
  await db.runTransaction(async (tx) => {
    const checkout = (await tx.get(h.checkoutRef)).data();
    if (checkout?.sessionId !== h.sessionId || COUNTED.includes(checkout.status)) return;
    tx.update(h.checkoutRef, { status: 'payment-review-required', financialReviewRequired: true });
    for (const doc of h.exceptions)
      tx.update(doc.ref, { status: 'needs-review', detail, updatedAt: iso(now) });
  });
}
async function decide(db, actor, stripe, input, options = {}) {
  const { mode = 'test', now = Date.now() } = options;
  await officer(db, actor, DECIDERS);
  if (!['approve', 'refuse'].includes(input?.decision)) M.fail(400, 'Choose approve or refuse.');
  const reason = note(input.reason),
    refuse = input.decision === 'refuse',
    before = await load(db, null, input.holdId),
    proof = refuse ? null : await evidence(stripe, before, before.checkout, mode);
  const { h, ...reply } = await db.runTransaction(async (tx) => {
    const who = await officer(db, actor, DECIDERS, tx),
      h = await load(db, tx, input.holdId),
      proposal = h.hold?.proposal;
    if (!proposal || proposal.proposalId !== input.proposalId)
      M.fail(409, 'The proposal changed. Refresh the page before deciding.');
    if (proposal.by.uid === who.uid) M.fail(403, 'Someone else must approve your own proposal.');
    if (refuse) {
      tx.update(holdRef(db, h.id), {
        proposal: gone(),
        latestNote: { text: 'Not approved: ' + reason, name: who.name, at: iso(now) }
      });
      record(db, tx, h.id, who, 'refused', { outcome: proposal.outcome, reason, proposal }, now);
      return { holdId: h.id, refused: true };
    }
    const treasurer = (await tx.get(db.doc('adminAllowlist/' + proposal.by.email))).data();
    if (treasurer?.uid !== proposal.by.uid || treasurer.membershipOffice !== 'treasurer')
      M.fail(409, 'The officer who proposed this is no longer Treasurer. Ask for a new proposal.');
    if (proof.token !== proposal.token || !proof[proposal.outcome])
      M.fail(409, 'Stripe’s record changed after this was proposed. Ask for a new proposal.');
    const flagged = await flaggedRecords(db, tx, h),
      owner = (await tx.get(db.doc(ownerPath(h.applicationId)))).data(),
      returned = proposal.outcome === 'returned',
      reversal = returned && h.counted ? await planReversal(db, tx, h, who, now) : null;
    if (h.current)
      tx.update(h.checkoutRef, {
        financialReviewRequired: gone(),
        ...(returned
          ? { status: 'closed-unpaid', closedBy: who.uid, closedAt: iso(now) }
          : {
              ...(h.counted ? {} : { status: 'open' }),
              clearedDisputes: proof.clearedDisputes
            })
      });
    // A restored period no longer carries the mark.
    for (const f of flagged)
      if (!reversal?.restored.includes(f.ref.id)) tx.update(f.ref, { [f.field]: gone() });
    reversal?.write();
    for (const doc of h.exceptions)
      tx.update(doc.ref, {
        status: 'resolved',
        outcome: proposal.outcome,
        resolvedAt: iso(now),
        holdId: h.id
      });
    tx.set(holdRef(db, h.id), {
      applicationId: h.applicationId,
      sessionId: h.sessionId,
      status: returned ? 'returned' : 'accepted',
      personId: owner?.personId || owner?.applicantPersonId || null,
      counted: h.counted,
      decidedAt: iso(now),
      ...(returned ? { followUp: true } : {})
    });
    record(
      db,
      tx,
      h.id,
      who,
      'approved',
      {
        outcome: proposal.outcome,
        reason,
        proposal,
        ...(reversal ? { reversal: reversal.archived } : {})
      },
      now
    );
    return { holdId: h.id, outcome: proposal.outcome, counted: h.counted, h };
  });
  if (reply.outcome !== 'accept' || reply.counted) return reply;
  // Not counted yet: run the normal settlement, which checks everything itself.
  let settled = null;
  try {
    settled = await require('./membership-stripe').fulfill(
      db,
      h.applicationId,
      proof.session,
      (await h.checkoutRef.get()).data(),
      options
    );
  } catch {
    // Reported below; the payment goes back on hold.
  }
  if (settled?.activated || settled?.paymentVerified) return reply;
  await reopen(db, h, 'The payment could not be counted. Check the member’s record.', now);
  const still = (
    await db
      .collection('_membershipPaymentExceptions')
      .where('applicationId', '==', h.applicationId)
      .get()
  ).docs.find((d) => d.data().status === 'needs-review' && d.data().sessionId === h.sessionId);
  return {
    ...reply,
    stillHeld: true,
    reason: still?.data().detail || 'The payment could not be counted.'
  };
}
async function describe(db, applicationId, personId) {
  const data = async (path) => (await db.doc(path).get()).data(),
    owner = await data(ownerPath(applicationId)),
    who = personId || owner?.personId || owner?.applicantPersonId,
    person = M.validId(who) ? await data('communityPeople/' + who) : null,
    member = M.validId(owner?.membershipId)
      ? await data('memberships/' + owner.membershipId)
      : null;
  return {
    target: targetOf(applicationId),
    owner,
    member,
    mobile: person?.profile?.mobile || '',
    name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' '),
    membershipNumber: member?.membershipNumber || ''
  };
}
/** While true, the usual 30 September cut-off and automatic ending do not apply to this bill. */
const extended = (period) => !!period?.paymentReturned && !period.paymentReturned.endApproved;
const stillUnpaid = (d) =>
  d.target === 'renewal' && extended(d.owner) && d.owner.verifiedPaidCents < d.owner.expectedCents;
/** Unpaid and past the normal end date: the officers, not the calendar, decide. */
const canEnd = (d, today) =>
  stillUnpaid(d) &&
  d.member?.status === 'suspended' &&
  today >= d.owner.feeSnapshot.period.startYear + '-10-01';
async function list(db, actor, { now = Date.now() } = {}) {
  const who = await officer(db, actor),
    [open, followUps] = await Promise.all([
      db
        .collection('_membershipPaymentExceptions')
        .where('status', '==', 'needs-review')
        .limit(201)
        .get(),
      db.collection(COLLECTION).where('followUp', '==', true).limit(201).get()
    ]);
  if (open.size > 200 || followUps.size > 200)
    M.fail(422, 'There are too many payments on hold to list at once. No partial list was shown.');
  const groups = new Map();
  for (const doc of open.docs) {
    const v = doc.data(),
      id = holdId(v.applicationId, v.sessionId),
      old = groups.get(id);
    if (!old || (old.updatedAt || '') < (v.updatedAt || '')) groups.set(id, v);
  }
  const items = await Promise.all(
      [...groups].map(async ([id, v]) => {
        const [hold, checkout, d] = await Promise.all([
            holdRef(db, id).get(),
            db.doc('_membershipStripeCheckouts/' + v.applicationId).get(),
            describe(db, v.applicationId)
          ]),
          p = hold.data()?.proposal,
          c = checkout.data(),
          current = !!c && c.sessionId === (v.sessionId || null);
        return {
          holdId: id,
          name: d.name,
          membershipNumber: d.membershipNumber,
          target: d.target,
          amountCents: v.totalCents ?? (current ? (c.totalCents ?? null) : null),
          test: (v.mode || c?.mode) !== 'live',
          reason: v.reason,
          detail: v.detail || null,
          counted: current && COUNTED.includes(c.status),
          since: v.updatedAt || null,
          latestNote: hold.data()?.latestNote || null,
          proposal: p
            ? {
                proposalId: p.proposalId,
                outcome: p.outcome,
                reason: p.reason,
                name: p.by.name,
                at: p.at
              }
            : null
        };
      })
    ),
    today = Fee.sydneyDate(now),
    returned = [];
  for (const doc of followUps.docs) {
    const v = doc.data(),
      d = await describe(db, v.applicationId, v.personId),
      waiting = v.counted && stillUnpaid(d);
    if (v.phonedAt && !waiting) continue;
    returned.push({
      holdId: doc.id,
      name: d.name,
      membershipNumber: d.membershipNumber,
      target: d.target,
      mobile: d.mobile,
      decidedAt: v.decidedAt,
      phonedAt: v.phonedAt || null,
      canEnd: waiting && canEnd(d, today)
    });
  }
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.payment_holds_viewed',
    userId: who.uid,
    count: items.length,
    timestamp: iso(now)
  });
  return {
    items: items.sort((a, b) => (a.since || '').localeCompare(b.since || '')),
    returned,
    canPropose: who.office === 'treasurer',
    canDecide: DECIDERS.includes(who.office)
  };
}
async function phoned(db, actor, input, { now = Date.now() } = {}) {
  const ref = holdRef(db, validHold(input?.holdId));
  return db.runTransaction(async (tx) => {
    const who = await officer(db, actor, DECIDERS, tx),
      v = (await tx.get(ref)).data();
    if (v?.status !== 'returned') M.fail(409, 'This payment changed. Refresh the page.');
    tx.update(ref, {
      phonedAt: iso(now),
      // A renewal stays listed until it is paid or an officer lets the membership end.
      ...(v.counted && targetOf(v.applicationId) === 'renewal' ? {} : { followUp: false })
    });
    record(db, tx, ref.id, who, 'phoned', {}, now);
    return { holdId: ref.id };
  });
}
/** Lets the normal standing check end a membership it would otherwise leave suspended. */
async function allowEnd(db, actor, input, { now = Date.now() } = {}) {
  const reason = note(input?.reason),
    ref = holdRef(db, validHold(input.holdId));
  return db.runTransaction(async (tx) => {
    const who = await officer(db, actor, DECIDERS, tx),
      v = (await tx.get(ref)).data();
    if (v?.status !== 'returned' || targetOf(v.applicationId) !== 'renewal')
      M.fail(409, 'This payment changed. Refresh the page.');
    const periodRef = db.doc(ownerPath(v.applicationId)),
      owner = (await tx.get(periodRef)).data(),
      member = owner ? (await tx.get(db.doc('memberships/' + owner.membershipId))).data() : null;
    if (!canEnd({ target: 'renewal', owner, member }, Fee.sydneyDate(now)))
      M.fail(409, 'This membership has been paid or cannot be ended yet.');
    tx.update(periodRef, {
      'paymentReturned.endApproved': { by: who.uid, name: who.name, reason, at: iso(now) }
    });
    tx.update(ref, { followUp: false });
    record(db, tx, ref.id, who, 'end_allowed', { reason }, now);
    return { holdId: ref.id };
  });
}
module.exports = {
  enabled,
  holdId,
  wasReturned,
  recordBaseline,
  evidence,
  extended,
  list,
  propose,
  addNote,
  decide,
  phoned,
  allowEnd
};
