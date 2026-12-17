'use strict';
const { randomUUID } = require('node:crypto'),
  { FieldValue } = require('firebase-admin/firestore'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Model = require('./membership-reinstatement-model'),
  Store = require('./community-store'),
  Fee = require('./membership-fees-model'),
  FeeStore = require('./membership-fees'),
  Portal = require('./my-mwa-store');
const id = (value) =>
    M.validId(value) ? value : M.fail(400, 'Choose a valid reinstatement reference.'),
  target = (id) => 'ri_' + id;
const stamp = (now) => new Date(now).toISOString();
function audit(db, tx, uid, action, details, now) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: uid,
    ...details,
    timestamp: stamp(now)
  });
}
/**
 * `assisted` is for a return the Secretary recorded (#220): the member may have no My MWA account.
 * If an account exists, it must still be the active account of this same person.
 */
async function memberContext(db, tx, memberId, { now = Date.now(), uid, assisted = false } = {}) {
  const memberRef = db.doc('memberships/' + id(memberId));
  let member = (await tx.get(memberRef)).data(),
    returned = null;
  // Reinstated, then the money went back (#242): suspended, and the same return is paid again.
  if (member?.status === 'suspended' && M.validId(member.returnedPaymentRequestId)) {
    const read = async (key) =>
        M.validId(key) ? (await tx.get(db.doc('_membershipDecisions/' + key))).data() : null,
      proof = await read(member.admissionDecisionId),
      suspension = await read(member.suspensionDecisionId);
    if (
      proof?.admissionType !== 'ordinary-reinstatement' ||
      proof.reinstatementRequestId !== member.returnedPaymentRequestId ||
      suspension?.state !== 'suspended' ||
      suspension.reason !== 'returned-payment' ||
      suspension.membershipId !== memberId
    )
      M.fail(409, 'The membership history needs assistance.');
    returned = { suspensionDecisionId: member.suspensionDecisionId };
    member = { ...member, status: 'ceased', admissionDecisionId: proof.cessationDecisionId };
  }
  if (!member || !M.validId(member.personId) || !M.validId(member.admissionDecisionId))
    M.fail(409, 'The membership history needs assistance.');
  const cessationRef = db.doc('_membershipDecisions/' + member.admissionDecisionId),
    ceased = (await tx.get(cessationRef)).data();
  if (!M.validId(ceased?.previousAdmissionDecisionId))
    M.fail(409, 'Verified nonpayment cessation evidence is required.');
  const approvalRef = db.doc('_membershipDecisions/' + ceased.previousAdmissionDecisionId),
    approval = (await tx.get(approvalRef)).data();
  if (!Model.cessation(member, ceased, approval, memberId, Fee.sydneyDate(now)))
    M.fail(409, 'This process only covers a verified cessation for unpaid annual fees.');
  const [owner, person, index, number, state] = await Promise.all([
    tx.get(db.doc('_communityPersonAccounts/' + member.personId)),
    tx.get(db.doc('communityPeople/' + member.personId)),
    tx.get(db.doc('_communityMembershipIndex/' + member.personId)),
    tx.get(db.doc('_membershipNumbers/' + E.hash(member.membershipNumber))),
    tx.get(db.doc('_communityState/identity'))
  ]);
  const ownerUid = owner.data()?.uid;
  if (!(assisted && !owner.exists) && (!M.validId(ownerUid) || (uid && ownerUid !== uid)))
    M.fail(403, 'Use your existing membership account.');
  const account = ownerUid
    ? (await tx.get(db.doc('_communityAccountLinks/' + ownerUid))).data()
    : null;
  if (
    !person.exists ||
    person.data().mergedInto ||
    (ownerUid &&
      (account?.status !== 'active' ||
        account.personId !== member.personId ||
        account.identityAssistancePending === true)) ||
    index.data()?.membershipId !== memberId ||
    number.data()?.membershipId !== memberId
  )
    M.fail(409, 'Resolve the identity/account hold before reinstatement.');
  return {
    memberRef,
    member,
    cessationRef,
    ceased,
    approvalRef,
    approval,
    uid: ownerUid || null,
    person: person.data(),
    state,
    returned
  };
}
async function owner(db, who) {
  const own = await Portal.session(db, who);
  if (own.accountStatus !== 'active' || !require('./my-mwa-model').accountAuthenticated(who))
    M.fail(403, 'Complete secure sign-in with your existing account.');
  const rows = await db
    .collection('memberships')
    .where('personId', '==', own.personId)
    .limit(2)
    .get();
  if (rows.size !== 1) M.fail(409, 'Your membership history needs assistance.');
  return { own, memberId: rows.docs[0].id };
}
async function submit(
  db,
  who,
  value,
  { enabled = process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED === 'true', now = Date.now() } = {}
) {
  if (!enabled) M.fail(503, 'Membership reinstatement is not enabled.');
  const text = Model.explanation(value?.explanation),
    self = await owner(db, who);
  return db.runTransaction(async (tx) => {
    const c = await memberContext(db, tx, self.memberId, { now, uid: who.uid }),
      indexRef = db.doc('_membershipReinstatementIndex/' + self.memberId),
      old = (await tx.get(indexRef)).data();
    if (old?.cessationDecisionId === c.cessationRef.id)
      return { requestId: old.requestId, state: old.state, replayed: true };
    const requestId = randomUUID(),
      createdAt = stamp(now);
    tx.create(db.doc('membershipReinstatements/' + requestId), {
      requestId,
      membershipId: self.memberId,
      applicantPersonId: c.member.personId,
      applicantUid: who.uid,
      cessationDecisionId: c.cessationRef.id,
      originalAdmissionDecisionId: c.approvalRef.id,
      explanation: text,
      state: 'awaiting_dues_assessment',
      revision: 1,
      createdAt
    });
    tx.set(indexRef, {
      requestId,
      state: 'awaiting_dues_assessment',
      cessationDecisionId: c.cessationRef.id
    });
    audit(
      db,
      tx,
      who.uid,
      'membership.reinstatement_requested',
      { requestId, membershipId: self.memberId },
      now
    );
    return { requestId, state: 'awaiting_dues_assessment', replayed: false };
  });
}
const HOW = ['in-person', 'phone', 'writing'];
async function secretary(db, actor, tx) {
  if ((await require('./membership-secretary').authority(db, actor, tx)) !== 'secretary')
    M.fail(403, 'Only the Membership Secretary can start a return for a member.');
}
const released = () => {
  if (process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED !== 'true')
    M.fail(503, 'Membership reinstatement is not enabled.');
};
async function withoutAccount(db, tx, memberId, now) {
  const c = await memberContext(db, tx, memberId, { now, assisted: true });
  if (c.uid)
    M.fail(409, 'This member has a My MWA account. Ask them to sign in and request their return.');
  return c;
}
/** Find the ended membership by its full number, so the Secretary can check it is the right person. */
async function findForReturn(db, actor, input, { now = Date.now() } = {}) {
  released();
  await secretary(db, actor);
  const number = M.text(input?.membershipNumber, 'membership number', 60),
    index = (await db.doc('_membershipNumbers/' + E.hash(number)).get()).data();
  if (!M.validId(index?.membershipId)) M.fail(404, 'No membership has this number.');
  return db.runTransaction(async (tx) => {
    const c = await withoutAccount(db, tx, index.membershipId, now),
      old = (await tx.get(db.doc('_membershipReinstatementIndex/' + c.memberRef.id))).data();
    if (old?.cessationDecisionId === c.cessationRef.id)
      M.fail(409, 'A return has already been started for this member.');
    audit(
      db,
      tx,
      actor.uid,
      'membership.return_member_viewed',
      { membershipId: c.memberRef.id },
      now
    );
    const p = c.person.profile || {};
    return {
      membershipId: c.memberRef.id,
      membershipNumber: c.member.membershipNumber,
      name: [p.firstName, p.lastName].filter(Boolean).join(' '),
      endedOn: c.ceased.effectiveDate
    };
  });
}
/** The Secretary records the explanation of a member who has no My MWA account. */
async function submitAssisted(db, actor, input, { now = Date.now() } = {}) {
  released();
  const text = Model.explanation(input?.explanation),
    memberId = id(input.membershipId);
  if (!HOW.includes(input.how)) M.fail(400, 'Choose how the explanation was given.');
  if (!require('./membership-meeting').validDate(input.receivedOn, now))
    M.fail(400, 'Enter the date it was given. It cannot be in the future.');
  if (input.identityConfirmed !== true)
    M.fail(400, 'Confirm who the person is before starting their return.');
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    const c = await withoutAccount(db, tx, memberId, now),
      indexRef = db.doc('_membershipReinstatementIndex/' + memberId),
      old = (await tx.get(indexRef)).data();
    if (input.receivedOn < c.ceased.effectiveDate)
      M.fail(400, 'The explanation must be given after the membership ended.');
    if (old?.cessationDecisionId === c.cessationRef.id)
      return { requestId: old.requestId, state: old.state, replayed: true };
    const requestId = randomUUID();
    tx.create(db.doc('membershipReinstatements/' + requestId), {
      requestId,
      membershipId: memberId,
      applicantPersonId: c.member.personId,
      applicantUid: null,
      assisted: {
        how: input.how,
        receivedOn: input.receivedOn,
        identityConfirmed: true,
        recordedBy: actor.uid
      },
      cessationDecisionId: c.cessationRef.id,
      originalAdmissionDecisionId: c.approvalRef.id,
      explanation: text,
      state: 'awaiting_dues_assessment',
      revision: 1,
      createdAt: stamp(now)
    });
    tx.set(indexRef, {
      requestId,
      state: 'awaiting_dues_assessment',
      cessationDecisionId: c.cessationRef.id
    });
    audit(
      db,
      tx,
      actor.uid,
      'membership.reinstatement_recorded_for_member',
      { requestId, membershipId: memberId, how: input.how },
      now
    );
    return { requestId, state: 'awaiting_dues_assessment', replayed: false };
  });
}
/** Returns in progress, for the follow-up page. */
async function inProgress(db) {
  const rows = await db
    .collection('membershipReinstatements')
    .where('state', 'in', [
      'awaiting_dues_assessment',
      'awaiting_payment',
      'awaiting_office_approval'
    ])
    .limit(201)
    .get();
  if (rows.size > 200)
    M.fail(422, 'There are too many returns to list at once. No partial list was shown.');
  return Promise.all(
    rows.docs.map(async (doc) => {
      const a = doc.data(),
        read = async (path) => (await db.doc(path).get()).data(),
        [person, member, statement, link] = await Promise.all([
          read('communityPeople/' + a.applicantPersonId),
          read('memberships/' + a.membershipId),
          M.validId(a.statementId) ? read('_membershipDuesStatements/' + a.statementId) : null,
          M.validId(a.statementId) ? read('_membershipReturnLinks/' + a.statementId) : null
        ]),
        waiting = !!a.assisted && a.state === 'awaiting_payment',
        bounced =
          waiting && link?.state === 'sent' && M.validId(link.emailKey)
            ? await read('_membershipEmailProblems/' + link.emailKey)
            : null,
        linkState = !waiting
          ? null
          : bounced && bounced.at >= link.sentAt
            ? 'undeliverable'
            : link?.state || 'not-sent',
        call = ['not-sent', 'attention', 'undeliverable'].includes(linkState);
      return {
        requestId: doc.id,
        name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' '),
        membershipNumber: member?.membershipNumber || '',
        state: a.state,
        assisted: a.assisted ? { how: a.assisted.how, receivedOn: a.assisted.receivedOn } : null,
        totalCents: statement?.totalCents ?? null,
        link: linkState ? { state: linkState, reason: link?.reason || null } : null,
        // The number is shown only where a call is needed.
        mobile: call ? person?.profile?.mobile || '' : null
      };
    })
  );
}
async function requestContext(db, tx, requestId, { now = Date.now() } = {}) {
  const ref = db.doc('membershipReinstatements/' + id(requestId)),
    app = (await tx.get(ref)).data();
  if (!app) M.fail(404, 'Reinstatement request not found.');
  const c = await memberContext(db, tx, app.membershipId, {
    now,
    uid: app.applicantUid,
    assisted: !!app.assisted && !app.applicantUid
  });
  if (
    c.cessationRef.id !== app.cessationDecisionId ||
    c.approvalRef.id !== app.originalAdmissionDecisionId ||
    app.applicantPersonId !== c.member.personId ||
    !Model.explanation(app.explanation)
  )
    M.fail(409, 'The original reinstatement evidence changed.');
  return { ...c, ref, app };
}
async function paidEvidence(db, tx, c, p, periodId, now = Date.now()) {
  const newCurrent = await require('./membership-daily-reinstatement').newCurrentCharge(
    db,
    tx,
    c,
    p,
    periodId
  );
  if (p.dailyReinstatementAssessment) {
    await require('./membership-daily-reinstatement').verify(db, tx, c, p, periodId, now);
    return;
  }
  const rate = await require('./membership-daily-settlement').rate(db, tx, p.feeSnapshot, {
    historical: true,
    now
  });
  if (rate && !newCurrent) {
    const value = await require('./membership-daily-reinstatement').read(
      db,
      tx,
      c,
      p,
      periodId,
      now
    );
    if (['verified', 'verified-no-charge'].includes(p.paymentStatus) && !value.q.fullyPaid)
      M.fail(409, 'Recorded late fees still need payment or EC waiver.');
    return;
  }
  let total = 0;
  const ordinary = p.allocationIds || [],
    split = p.reinstatementAllocationIds || [];
  if (
    !Array.isArray(ordinary) ||
    !Array.isArray(split) ||
    ordinary.length + split.length > 80 ||
    new Set([...ordinary, ...split]).size !== ordinary.length + split.length
  )
    M.fail(409, 'The recorded payment allocations need review.');
  for (const key of ordinary) {
    const a = (await tx.get(db.doc('_membershipPaymentAllocations/' + id(key)))).data();
    if (
      !a ||
      a.membershipId !== c.memberRef.id ||
      a.personId !== c.member.personId ||
      a.currency !== 'AUD' ||
      !a.verifiedAt ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents < 0
    )
      M.fail(409, 'Recorded payment proof needs review.');
    total += a.amountCents;
  }
  for (const key of split) {
    const a = (await tx.get(db.doc('_membershipPaymentPeriodAllocations/' + id(key)))).data();
    if (
      !a ||
      a.membershipId !== c.memberRef.id ||
      a.periodId !== periodId ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents < 0
    )
      M.fail(409, 'The period allocation needs review.');
    const source = (
      await tx.get(db.doc('_membershipPaymentAllocations/' + id(a.allocationId)))
    ).data();
    if (
      !source ||
      source.membershipId !== c.memberRef.id ||
      source.personId !== c.member.personId ||
      source.currency !== 'AUD' ||
      !source.verifiedAt ||
      source.amountCents < a.amountCents
    )
      M.fail(409, 'The payment source needs review.');
    total += a.amountCents;
  }
  if (total !== p.verifiedPaidCents) M.fail(409, 'Recorded paid amounts need reconciliation.');
}
async function bill(db, tx, c, doc, now) {
  const p = doc.data();
  if (
    !p ||
    p.membershipId !== c.memberRef.id ||
    p.personId !== c.member.personId ||
    p.financialReviewRequired ||
    !M.validId(p.billingDecisionId)
  )
    M.fail(409, 'A historical fee period needs verified billing evidence.');
  const proof = (await tx.get(db.doc('_membershipDecisions/' + p.billingDecisionId))).data();
  if (
    proof?.state !== 'fee-issued' ||
    proof.category !== 'ordinary' ||
    p.feeSnapshot?.currency !== 'AUD' ||
    proof.membershipId !== c.memberRef.id ||
    proof.personId !== c.member.personId ||
    proof.periodId !== doc.id ||
    E.hash(proof.feeSnapshot) !== E.hash(p.feeSnapshot) ||
    p.startDate !== p.feeSnapshot?.period?.startDate ||
    p.endDate !== p.feeSnapshot?.period?.endDate ||
    p.expectedCents !== p.feeSnapshot?.totalCents ||
    p.feeSnapshot?.joiningFeeCents !== 0
  )
    M.fail(409, 'Recorded unpaid membership fees need financial review.');
  Model.total([p]);
  await paidEvidence(db, tx, c, p, doc.id, now);
  return {
    periodId: doc.id,
    expectedCents: p.expectedCents,
    verifiedPaidCents: p.verifiedPaidCents,
    feeSnapshot: p.feeSnapshot,
    startDate: p.startDate,
    endDate: p.endDate,
    billingDecisionId: p.billingDecisionId,
    existing: true,
    previousAllocationIds: p.allocationIds || [],
    previousReinstatementAllocationIds: p.reinstatementAllocationIds || []
  };
}
async function dues(db, tx, c, now) {
  const rows = await tx.get(
    db.collection('membershipPeriods').where('membershipId', '==', c.memberRef.id).limit(201)
  );
  if (rows.size > 200) M.fail(422, 'A paginated financial review is required.');
  // An unresolved earlier renewal payment must not be collected again as reinstatement dues.
  for (const doc of rows.docs) {
    const p = doc.data();
    if (p.feeSnapshot?.purpose !== 'renewal') continue;
    const checkout = (await tx.get(db.doc('_membershipStripeCheckouts/rn_' + doc.id))).data();
    if (
      checkout &&
      (checkout.financialReviewRequired ||
        !['closed-unpaid', 'expired-unpaid', 'settled'].includes(checkout.status))
    )
      M.fail(
        409,
        'Reconcile the existing annual renewal checkout before reinstatement dues are assessed.'
      );
  }
  const current = await FeeStore.approvalQuote(db, tx, { now });
  delete current.preparedAt;
  const currentPeriod = Fee.period(Fee.currentYear(now)),
    currentId = E.hash([c.memberRef.id, currentPeriod.startYear]),
    lines = [];
  let overdue = false,
    currentLine = null;
  for (const doc of rows.docs) {
    const p = doc.data();
    if (doc.id === c.ceased.overduePeriodId) overdue = true;
    if (doc.id !== currentId && p.startDate > c.ceased.effectiveDate) {
      if (p.expectedCents > p.verifiedPaidCents)
        M.fail(409, 'Reconcile recorded post-cessation charges before assessing dues.');
      continue;
    }
    if (p.financialReviewRequired)
      M.fail(409, 'Reconcile payment exceptions before assessing dues.');
    if (
      p.expectedCents === p.verifiedPaidCents &&
      p.paymentStatus === 'verified' &&
      doc.id !== currentId
    ) {
      await paidEvidence(db, tx, c, p, doc.id, now);
      continue;
    }
    const line = await bill(db, tx, c, doc, now);
    if (doc.id === currentId) currentLine = line;
    else if (line.expectedCents > line.verifiedPaidCents || p.paymentStatus === 'late-fee-pending')
      lines.push(line);
  }
  if (!overdue)
    M.fail(409, 'The recorded overdue period must be reviewed before assessing total dues.');
  if (currentLine) {
    const snapshot = currentLine.feeSnapshot,
      version =
        snapshot.feeVersionId === Fee.Policy.baseline.versionId
          ? Fee.Policy.baseline
          : M.validId(snapshot.feeVersionId)
            ? (await tx.get(db.doc('_membershipFeeVersions/' + snapshot.feeVersionId))).data()
            : null;
    if (
      !version ||
      version.effectiveFromYear > currentPeriod.startYear ||
      snapshot.annualFeeCents !== version.annualFeeCents ||
      snapshot.totalCents !== version.annualFeeCents
    )
      M.fail(409, 'The current-year fee needs approved schedule evidence.');
  }
  if (!currentLine) {
    const snapshot = {
      ...current,
      purpose: 'renewal',
      joiningFeeCents: 0,
      totalCents: current.annualFeeCents
    };
    currentLine = {
      periodId: currentId,
      expectedCents: snapshot.totalCents,
      verifiedPaidCents: 0,
      feeSnapshot: snapshot,
      startDate: currentPeriod.startDate,
      endDate: currentPeriod.endDate,
      billingDecisionId: null,
      existing: false,
      previousAllocationIds: []
    };
  }
  lines.push(currentLine);
  lines.sort(
    (a, b) => a.startDate.localeCompare(b.startDate) || a.periodId.localeCompare(b.periodId)
  );
  if (lines.length > 20) M.fail(422, 'Review long-running dues separately before reinstatement.');
  const assessed = await require('./membership-daily-reinstatement').decorate(
    db,
    tx,
    c,
    lines,
    now
  );
  return {
    lines: assessed.lines,
    currentPeriodId: currentId,
    period: currentPeriod,
    ...Model.total(assessed.lines, {
      lateFeeCents: assessed.lateFeeCents,
      waivedLateFeeCents: assessed.waivedLateFeeCents
    }),
    lateFeeAuthority:
      assessed.lateFeeCents || assessed.waivedLateFeeCents
        ? 'source-verified-daily-rate-and-EC-waiver'
        : null
  };
}
async function prepare(db, tx, actor, value, now) {
  await Store.requireAccess(db, actor, ['membership-finance'], tx);
  const c = await requestContext(db, tx, value.requestId, { now });
  if (c.app.revision !== value.revision)
    M.fail(409, 'The request changed. Reload before assessing dues.');
  if (c.app.state !== 'awaiting_dues_assessment') {
    if (
      c.app.state !== 'awaiting_payment' ||
      c.app.paymentVerified ||
      !M.validId(c.app.statementId)
    )
      M.fail(409, 'Only unpaid dues can be reassessed.');
    const old = (await tx.get(db.doc('_membershipDuesStatements/' + c.app.statementId))).data();
    if (!old) M.fail(409, 'The previous dues statement needs review.');
    const checkout = (
      await tx.get(db.doc('_membershipStripeCheckouts/' + target(c.ref.id)))
    ).data();
    if (
      checkout &&
      (!['closed-unpaid', 'expired-unpaid'].includes(checkout.status) ||
        checkout.financialReviewRequired)
    )
      M.fail(409, 'Reconcile the old checkout unpaid before reassessing dues.');
    const exceptions = await tx.get(
      db.collection('_membershipPaymentExceptions').where('applicationId', '==', target(c.ref.id))
    );
    if (exceptions.docs.some((d) => d.data().status !== 'resolved'))
      M.fail(409, 'Resolve the payment exception before reassessing dues.');
  }
  const statement = await dues(db, tx, c, now);
  return { c, statement, proposalHash: E.hash(statement) };
}
async function preview(db, actor, value, { now = Date.now() } = {}) {
  return db.runTransaction(async (tx) => {
    const { c, statement, proposalHash } = await prepare(db, tx, actor, value, now);
    audit(
      db,
      tx,
      actor.uid,
      'membership.reinstatement_dues_previewed',
      { requestId: c.ref.id },
      now
    );
    return { requestId: c.ref.id, revision: c.app.revision, statement, proposalHash };
  });
}
async function issue(
  db,
  actor,
  value,
  { enabled = process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED === 'true', now = Date.now() } = {}
) {
  if (!enabled) M.fail(503, 'Membership reinstatement is not enabled.');
  if (
    value.reviewed !== true ||
    typeof value.notes !== 'string' ||
    !value.notes.trim() ||
    value.notes.length > 1200
  )
    M.fail(400, 'Attest your dues review and record its reason.');
  if (value.membershipWaiverCents || value.annualFeeWaiverCents || value.discountCents)
    M.fail(400, 'Membership fees cannot be waived.');
  if (value.lateFeeCents || value.waivedLateFeeCents)
    M.fail(400, 'No authorised late-payment fee is currently assessed.');
  const operationId = id(value.operationId),
    fingerprint = E.hash({
      requestId: value.requestId,
      proposalHash: value.proposalHash,
      notes: value.notes.trim()
    }),
    operationRef = db.doc(
      '_membershipPaymentRequests/' + E.hash(['reinstatement-dues', actor.uid, operationId])
    );
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const previous = (await tx.get(operationRef)).data();
    if (previous) {
      if (previous.fingerprint !== fingerprint) M.fail(409, 'This operation was already used.');
      return { ...previous.result, replayed: true };
    }
    const { c, statement, proposalHash } = await prepare(db, tx, actor, value, now);
    if (proposalHash !== value.proposalHash)
      M.fail(409, 'Recorded dues or current fees changed. Preview again.');
    const statementId = randomUUID();
    tx.create(db.doc('_membershipDuesStatements/' + statementId), {
      ...statement,
      statementId,
      previousStatementId: c.app.statementId || null,
      requestId: c.ref.id,
      membershipId: c.memberRef.id,
      personId: c.member.personId,
      reviewedBy: actor.uid,
      reviewedAt: stamp(now),
      notes: value.notes.trim()
    });
    tx.update(c.ref, { statementId, state: 'awaiting_payment', revision: c.app.revision + 1 });
    // A member with an account pays in My MWA; only a return the Secretary started needs a link.
    if (c.app.assisted)
      require('./membership-return-links').queue(db, tx, {
        statementId,
        requestId: c.ref.id,
        totalCents: statement.totalCents,
        now
      });
    tx.update(db.doc('_membershipReinstatementIndex/' + c.memberRef.id), {
      state: 'awaiting_payment'
    });
    audit(
      db,
      tx,
      actor.uid,
      'membership.reinstatement_dues_issued',
      { requestId: c.ref.id, statementId },
      now
    );
    const result = { requestId: c.ref.id, state: 'awaiting_payment' };
    tx.create(operationRef, { fingerprint, result, createdAt: stamp(now), actorUid: actor.uid });
    return { ...result, replayed: false };
  });
}
async function paymentContext(db, tx, key, { now = Date.now() } = {}) {
  if (process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED !== 'true')
    M.fail(503, 'Membership reinstatement payments are not enabled.');
  const c = await requestContext(db, tx, key.slice(3), { now });
  if (c.app.state !== 'awaiting_payment' || !M.validId(c.app.statementId))
    M.fail(409, 'Reviewed dues awaiting payment are required.');
  const statement = (await tx.get(db.doc('_membershipDuesStatements/' + c.app.statementId))).data();
  if (
    !statement ||
    statement.requestId !== c.ref.id ||
    statement.membershipId !== c.memberRef.id ||
    statement.personId !== c.member.personId ||
    statement.period.startYear !== Fee.currentYear(now)
  )
    M.fail(409, 'The dues statement needs a new financial review.');
  const live = await dues(db, tx, c, now);
  if (E.hash(live) !== E.hash(Object.fromEntries(Object.keys(live).map((k) => [k, statement[k]]))))
    M.fail(409, 'Recorded dues changed. Do not pay an outdated statement.');
  const periodsBefore = {};
  for (const line of statement.lines)
    periodsBefore[line.periodId] =
      (await tx.get(db.doc('membershipPeriods/' + line.periodId))).data() || null;
  return {
    ...c,
    target: 'reinstatement',
    statement,
    periodsBefore,
    snapshot: {
      currency: 'AUD',
      annualFeeCents: statement.membershipFeeCents,
      joiningFeeCents: 0,
      totalCents: statement.totalCents,
      ...(statement.lateFeeCents || statement.waivedLateFeeCents
        ? { lateFeeCents: statement.lateFeeCents - statement.waivedLateFeeCents }
        : {}),
      period: statement.period,
      statementId: c.app.statementId
    }
  };
}
function settle(db, tx, c, allocationIds, actorUid, now, details) {
  const pieces = require('./membership-daily-reinstatement').pieces(c.statement, details);
  for (const line of c.statement.lines) {
    const selected = pieces.filter((p) => p.periodId === line.periodId),
      ids = selected.map((p) => p.pieceId);
    let billingDecisionId = line.billingDecisionId;
    if (!billingDecisionId) {
      billingDecisionId = E.hash(['reinstatement-fee-issued', c.app.statementId, line.periodId]);
      tx.create(db.doc('_membershipDecisions/' + billingDecisionId), {
        state: 'fee-issued',
        admissionType: 'reinstatement-current-year-fee',
        category: 'ordinary',
        membershipId: c.memberRef.id,
        personId: c.member.personId,
        periodId: line.periodId,
        feeSnapshot: line.feeSnapshot,
        statementId: c.app.statementId,
        actorUid: c.statement.reviewedBy,
        createdAt: c.statement.reviewedAt
      });
    }
    const ref = db.doc('membershipPeriods/' + line.periodId),
      assessment = line.dailyAssessment,
      record = {
        billingDecisionId,
        periodId: line.periodId,
        membershipId: c.memberRef.id,
        personId: c.member.personId,
        startDate: line.startDate,
        endDate: line.endDate,
        feeSnapshot: line.feeSnapshot,
        expectedCents: line.expectedCents,
        verifiedPaidCents: line.expectedCents,
        paymentStatus: line.expectedCents === 0 ? 'verified-no-charge' : 'verified',
        allocationIds: line.previousAllocationIds,
        reinstatementPaymentAllocationIds: allocationIds,
        reinstatementAllocationIds: [...(line.previousReinstatementAllocationIds || []), ...ids],
        reinstatementStatementId: c.app.statementId,
        ...(!line.existing ? { reinstatementAnnualFeeAtReadmission: true } : {}),
        ...(assessment
          ? {
              dailyReinstatementAssessment: assessment,
              assessedLateFeeCents: assessment.grossLateFeeCents,
              waivedLateFeeCents: assessment.waivedLateFeeCents,
              verifiedLateFeePaidCents: assessment.lateFeePaidCents + assessment.lateFeeDueCents,
              principalPaidOn:
                assessment.principalPaidOn ||
                selected
                  .filter((p) => p.component === 'principal')
                  .map((p) => p.receivedDate)
                  .sort()
                  .at(-1) ||
                Fee.sydneyDate(now)
            }
          : {})
      };
    if (line.existing) tx.update(ref, record);
    else tx.create(ref, { ...record, createdAt: stamp(now) });
  }
  for (const piece of pieces)
    tx.create(db.doc('_membershipPaymentPeriodAllocations/' + piece.pieceId), {
      ...piece,
      membershipId: c.memberRef.id,
      requestId: c.ref.id,
      verifiedAt: stamp(now)
    });
  require('./membership-receipts').recordReturn(db, tx, c, { allocationIds, details, now });
  // An office-bearer already approved this return; paying again lifts the suspension.
  const resumed = !!c.returned,
    nextState = resumed ? 'reinstated' : 'awaiting_office_approval';
  if (resumed) {
    const decisionId = randomUUID();
    tx.create(db.doc('_membershipDecisions/' + decisionId), {
      state: 'approved',
      category: 'ordinary',
      admissionType: 'ordinary-reinstatement',
      membershipId: c.memberRef.id,
      personId: c.member.personId,
      previousAdmissionDecisionId: c.approvalRef.id,
      cessationDecisionId: c.cessationRef.id,
      reinstatementRequestId: c.ref.id,
      statementId: c.app.statementId,
      paymentVerified: true,
      periodId: c.statement.currentPeriodId,
      liftedSuspensionDecisionId: c.returned.suspensionDecisionId,
      actorUid,
      notes: 'Dues paid again after an earlier payment was returned.',
      createdAt: stamp(now)
    });
    tx.update(c.memberRef, {
      status: 'active',
      paymentState: 'verified',
      admissionDecisionId: decisionId,
      currentPeriodId: c.statement.currentPeriodId,
      suspensionDecisionId: FieldValue.delete(),
      returnedPaymentRequestId: FieldValue.delete()
    });
    tx.set(db.doc('_communityState/identity'), {
      generation: (c.state.data()?.generation || 0) + 1
    });
  }
  tx.update(c.ref, {
    state: nextState,
    revision: c.app.revision + 1,
    paymentVerified: true,
    paymentVerifiedAt: stamp(now),
    paymentAllocationIds: allocationIds
  });
  tx.update(db.doc('_membershipReinstatementIndex/' + c.memberRef.id), { state: nextState });
  audit(
    db,
    tx,
    actorUid,
    'membership.reinstatement_dues_paid',
    { requestId: c.ref.id, statementId: c.app.statementId },
    now
  );
  return {
    requestId: c.ref.id,
    paymentVerified: true,
    activated: resumed,
    status: resumed ? 'active' : 'awaiting-office-approval'
  };
}
async function approve(
  db,
  actor,
  value,
  { enabled = process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED === 'true', now = Date.now() } = {}
) {
  if (!enabled) M.fail(503, 'Membership reinstatement is not enabled.');
  if (
    value.approved !== true ||
    typeof value.notes !== 'string' ||
    !value.notes.trim() ||
    value.notes.length > 1200
  )
    M.fail(400, 'Record your approval and review notes.');
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance', 'membership-approval'], tx);
    const prior = (await tx.get(db.doc('membershipReinstatements/' + id(value.requestId)))).data();
    if (prior?.membershipId) {
      const synthetic = (await tx.get(db.doc('memberships/' + prior.membershipId))).data();
      await require('./membership-test-activation').recheck(
        db,
        tx,
        synthetic ? { ...synthetic, id: prior.membershipId } : null,
        target(value.requestId),
        now
      );
    }
    if (prior?.state === 'reinstated') {
      const current = (await tx.get(db.doc('memberships/' + prior.membershipId))).data(),
        proof = M.validId(current?.admissionDecisionId)
          ? (await tx.get(db.doc('_membershipDecisions/' + current.admissionDecisionId))).data()
          : null;
      if (current?.status !== 'active' || proof?.reinstatementRequestId !== value.requestId)
        M.fail(409, 'The membership state changed.');
      return { requestId: value.requestId, state: 'reinstated', activated: true, replayed: true };
    }
    const c = await requestContext(db, tx, value.requestId, { now });
    if (
      c.app.state !== 'awaiting_office_approval' ||
      c.app.revision !== value.revision ||
      c.app.paymentVerified !== true ||
      !c.app.paymentVerifiedAt ||
      !Array.isArray(c.app.paymentAllocationIds)
    )
      M.fail(409, 'Verified total dues and a member explanation are required before approval.');
    const statement = (
        await tx.get(db.doc('_membershipDuesStatements/' + c.app.statementId))
      ).data(),
      checkout = (await tx.get(db.doc('_membershipStripeCheckouts/' + target(c.ref.id)))).data();
    if (
      c.app.paymentReviewRequired ||
      checkout?.financialReviewRequired ||
      !statement ||
      statement.period.startYear !== Fee.currentYear(now)
    )
      M.fail(409, 'Review the current dues and payment evidence first.');
    if (
      statement.currency !== 'AUD' ||
      c.app.paymentAllocationIds.length > 10 ||
      new Set(c.app.paymentAllocationIds).size !== c.app.paymentAllocationIds.length
    )
      M.fail(409, 'The payment evidence needs reconciliation.');
    let verifiedTotal = 0;
    for (const allocationId of c.app.paymentAllocationIds) {
      const a = (await tx.get(db.doc('_membershipPaymentAllocations/' + id(allocationId)))).data();
      if (
        !a ||
        a.applicationId !== target(c.ref.id) ||
        a.membershipId !== c.memberRef.id ||
        a.personId !== c.member.personId ||
        a.currency !== 'AUD' ||
        !a.verifiedAt ||
        a.financialReviewRequired ||
        !Number.isSafeInteger(a.amountCents) ||
        a.amountCents < 0
      )
        M.fail(409, 'The reinstatement payment evidence changed.');
      const source = (
        await tx.get(db.doc('_membershipPaymentReferences/' + id(a.referenceId)))
      ).data();
      if (
        !source ||
        !source.verifiedAt ||
        source.financialReviewRequired ||
        source.refunded ||
        source.allocatedCents < a.amountCents
      )
        M.fail(409, 'The receipt evidence needs review.');
      verifiedTotal += a.amountCents;
    }
    if (verifiedTotal !== statement.totalCents)
      M.fail(409, 'All assessed dues must be verified before reinstatement.');
    for (const line of statement.lines) {
      const p = (await tx.get(db.doc('membershipPeriods/' + line.periodId))).data();
      if (
        !p ||
        p.verifiedPaidCents !== line.expectedCents ||
        (p.paymentStatus !== 'verified' && p.paymentStatus !== 'verified-no-charge') ||
        p.financialReviewRequired ||
        p.reinstatementStatementId !== c.app.statementId
      )
        M.fail(409, 'All membership dues must remain fully verified.');
      await paidEvidence(db, tx, c, p, line.periodId, now);
      if (line.dailyAssessment) {
        const live = await require('./membership-daily-reinstatement').verify(
          db,
          tx,
          c,
          p,
          line.periodId,
          now
        );
        if (live.waiverDecisionId !== line.dailyAssessment.waiverDecisionId)
          M.fail(409, 'Review changed EC waiver evidence before reinstatement.');
      }
    }
    const decisionId = randomUUID();
    tx.create(db.doc('_membershipDecisions/' + decisionId), {
      state: 'approved',
      category: 'ordinary',
      admissionType: 'ordinary-reinstatement',
      membershipId: c.memberRef.id,
      personId: c.member.personId,
      previousAdmissionDecisionId: c.approvalRef.id,
      cessationDecisionId: c.cessationRef.id,
      reinstatementRequestId: c.ref.id,
      statementId: c.app.statementId,
      paymentVerified: true,
      periodId: statement.currentPeriodId,
      actorUid: actor.uid,
      notes: value.notes.trim(),
      createdAt: stamp(now)
    });
    tx.update(c.memberRef, {
      status: 'active',
      admissionDecisionId: decisionId,
      currentPeriodId: statement.currentPeriodId,
      reinstatedAt: stamp(now)
    });
    tx.update(c.ref, {
      state: 'reinstated',
      revision: c.app.revision + 1,
      approvedBy: actor.uid,
      approvedAt: stamp(now)
    });
    tx.update(db.doc('_membershipReinstatementIndex/' + c.memberRef.id), { state: 'reinstated' });
    tx.set(db.doc('_communityState/identity'), {
      generation: (c.state.data()?.generation || 0) + 1
    });
    audit(
      db,
      tx,
      actor.uid,
      'membership.reinstated_by_office_bearer',
      { requestId: c.ref.id, membershipId: c.memberRef.id },
      now
    );
    return { requestId: c.ref.id, state: 'reinstated', activated: true };
  });
}
async function list(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-finance']);
  let query = db.collection('membershipReinstatements').orderBy('__name__');
  if (after) query = query.startAfter(id(after));
  const rows = await query.limit(51).get(),
    items = [];
  for (const doc of rows.docs.slice(0, 50)) {
    const a = doc.data(),
      person = (await db.doc('communityPeople/' + a.applicantPersonId).get()).data(),
      statement = M.validId(a.statementId)
        ? (await db.doc('_membershipDuesStatements/' + a.statementId).get()).data()
        : null,
      checkout = (await db.doc('_membershipStripeCheckouts/' + target(doc.id)).get()).data();
    items.push({
      requestId: doc.id,
      applicationId: target(doc.id),
      membershipId: a.membershipId,
      name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' '),
      state: a.state,
      revision: a.revision,
      explanation: a.explanation,
      assisted: a.assisted ? { how: a.assisted.how, receivedOn: a.assisted.receivedOn } : null,
      statement: statement
        ? {
            lines: statement.lines.map((p) => ({
              periodId: p.periodId,
              periodLabel: p.feeSnapshot.period.label,
              expectedCents: p.expectedCents,
              verifiedPaidCents: p.verifiedPaidCents
            })),
            membershipFeeCents: statement.membershipFeeCents,
            lateFeeCents: statement.lateFeeCents,
            waivedLateFeeCents: statement.waivedLateFeeCents,
            totalCents: statement.totalCents,
            period: statement.period
          }
        : null,
      stripeStatus: checkout?.status || null,
      paymentReviewRequired: a.paymentReviewRequired === true,
      periodCurrent: !statement || statement.period.startYear === Fee.currentYear()
    });
  }
  await Store.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.reinstatements_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: stamp(Date.now())
  });
  return {
    items,
    next: rows.size > 50 ? rows.docs[49].id : null,
    enabled: process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED === 'true',
    manualEnabled: process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true'
  };
}
async function status(db, who, record) {
  try {
    const c = await db.runTransaction((tx) => memberContext(db, tx, record.id, { uid: who.uid })),
      index = (await db.doc('_membershipReinstatementIndex/' + record.id).get()).data();
    let result = {
      eligible: true,
      enabled: process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED === 'true',
      state: 'explanation_required'
    };
    if (index?.cessationDecisionId === c.cessationRef.id && M.validId(index.requestId)) {
      const app = (await db.doc('membershipReinstatements/' + index.requestId).get()).data();
      if (
        !app ||
        (app.applicantUid ? app.applicantUid !== who.uid : !app.assisted) ||
        app.applicantPersonId !== c.member.personId
      )
        M.fail(403, 'The reinstatement request needs assistance.');
      const statement = M.validId(app.statementId)
        ? (await db.doc('_membershipDuesStatements/' + app.statementId).get()).data()
        : null;
      result = {
        ...result,
        state: app.state,
        paymentReviewRequired: app.paymentReviewRequired === true,
        ...(statement
          ? {
              dues: {
                currency: 'AUD',
                lines: statement.lines.map((line) => ({
                  period: line.feeSnapshot.period.label,
                  expectedCents: line.expectedCents,
                  verifiedPaidCents: line.verifiedPaidCents,
                  outstandingCents: line.expectedCents - line.verifiedPaidCents
                })),
                membershipFeeCents: statement.membershipFeeCents,
                lateFeeCents: statement.lateFeeCents,
                waivedLateFeeCents: statement.waivedLateFeeCents,
                totalCents: statement.totalCents
              },
              periodCurrent: statement.period.startYear === Fee.currentYear()
            }
          : {}),
        paymentMethods: {
          stripe: process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true',
          manual: process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true'
        }
      };
    }
    return result;
  } catch (error) {
    if ([403, 409].includes(error.status)) return null;
    throw error;
  }
}
async function owned(db, who) {
  const self = await owner(db, who),
    index = (await db.doc('_membershipReinstatementIndex/' + self.memberId).get()).data();
  if (!M.validId(index?.requestId))
    M.fail(409, 'Submit your explanation before paying reinstatement dues.');
  return {
    applicationId: target(index.requestId),
    app: { ...(await db.doc('membershipReinstatements/' + index.requestId).get()).data() }
  };
}
module.exports = {
  target,
  submit,
  findForReturn,
  submitAssisted,
  inProgress,
  memberContext,
  requestContext,
  preview,
  issue,
  paymentContext,
  settle,
  approve,
  owned,
  list,
  status
};
