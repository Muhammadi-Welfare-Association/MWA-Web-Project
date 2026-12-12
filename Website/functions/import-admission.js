'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model'),
  E = require('./membership-payment-evidence');
const id = (v) =>
    M.validId(v) ? v : M.fail(400, 'Choose a valid historical admission reference.'),
  hash = E.hash;
async function context(db, tx, historyId) {
  const history = (await tx.get(db.doc('_membershipImportHistory/' + id(historyId)))).data();
  if (!history || history.historyId !== historyId || !history.identityVerifiedBy || !history.result)
    M.fail(404, 'Reviewed historical import not found.');
  const { personId, membershipId, membershipNumber } = history.result,
    memberRef = db.doc('memberships/' + id(membershipId)),
    member = (await tx.get(memberRef)).data(),
    person = (await tx.get(db.doc('communityPeople/' + id(personId)))).data();
  if (
    !member ||
    !person ||
    person.mergedInto ||
    member.personId !== personId ||
    member.membershipNumber !== membershipNumber ||
    history.sourceHash !== hash(history.source)
  )
    M.fail(409, 'Historical admission or identity evidence changed.');
  if (member.admissionDecisionId)
    M.fail(
      409,
      'Existing admission evidence must be preserved. Use a reviewed correction workflow.'
    );
  const owner = (await tx.get(db.doc('_communityPersonAccounts/' + personId))).data(),
    account = M.validId(owner?.uid)
      ? (await tx.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
      : null,
    accounts = await tx.get(
      db.collection('_communityAccountLinks').where('personId', '==', personId).limit(2)
    );
  if (
    (owner &&
      (!account ||
        account.personId !== personId ||
        account.status !== 'active' ||
        account.identityAssistancePending === true ||
        accounts.size !== 1 ||
        accounts.docs[0].id !== owner.uid)) ||
    (!owner && accounts.size)
  )
    M.fail(409, 'Resolve the account/identity hold before admission certification.');
  const index = (await tx.get(db.doc('_communityMembershipIndex/' + personId))).data(),
    number = (await tx.get(db.doc('_membershipNumbers/' + M.hash(membershipNumber)))).data(),
    members = await tx.get(db.collection('memberships').where('personId', '==', personId).limit(2)),
    numbers = await tx.get(
      db.collection('memberships').where('membershipNumber', '==', membershipNumber).limit(2)
    );
  if (
    index?.membershipId !== membershipId ||
    number?.membershipId !== membershipId ||
    number?.membershipNumber !== membershipNumber ||
    members.size !== 1 ||
    members.docs[0].id !== membershipId ||
    numbers.size !== 1 ||
    numbers.docs[0].id !== membershipId
  )
    M.fail(409, 'Historical membership uniqueness requires review.');
  const referrerRef = db.doc('_membershipReferrerSearch/' + membershipId),
    referrer = (await tx.get(referrerRef)).data(),
    state = (await tx.get(db.doc('_communityState/identity'))).data();
  if (referrer && referrer.personId !== personId)
    M.fail(409, 'Referrer indexing conflicts with the member identity.');
  return {
    historyId,
    history,
    personId,
    membershipId,
    membershipNumber,
    memberRef,
    member,
    person,
    owner: owner || null,
    account: account || null,
    referrerRef,
    generation: state?.generation || 0
  };
}
const token = (c) =>
  hash({
    history: c.history,
    member: c.member,
    person: c.person,
    owner: c.owner,
    account: c.account,
    generation: c.generation
  });
async function preview(db, actor, input) {
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-approval'], tx);
    const c = await context(db, tx, input.historyId);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.historical_admission_previewed',
      userId: actor.uid,
      historyId: c.historyId,
      membershipId: c.membershipId,
      timestamp: new Date().toISOString()
    });
    return {
      historyId: c.historyId,
      membershipId: c.membershipId,
      personId: c.personId,
      membershipNumber: c.membershipNumber,
      name: [c.person.profile?.firstName, c.person.profile?.lastName].filter(Boolean).join(' '),
      category: c.history.source.category,
      joinDate: c.history.source.joinDate,
      recordedStatus: c.history.source.recordedStatus,
      migrationReference: c.history.source.migrationReference,
      reviewToken: token(c),
      enabled: process.env.MWA_MEMBERSHIP_HISTORICAL_ADMISSION_ENABLED === 'true'
    };
  });
}
function proof(input, now) {
  if (
    input.historicalAdmissionVerified !== true ||
    input.confirmed !== true ||
    !Dates.validDate(input.joinDate) ||
    input.joinDate > Fee.sydneyDate(now) ||
    !['ordinary', 'honorary'].includes(input.category) ||
    !['active', 'former', 'suspended'].includes(input.verifiedStatus) ||
    typeof input.sourceReference !== 'string' ||
    input.sourceReference.trim().length < 3 ||
    input.sourceReference.length > 500 ||
    typeof input.notes !== 'string' ||
    input.notes.trim().length < 12 ||
    input.notes.length > 1200 ||
    typeof input.reviewToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.reviewToken)
  )
    M.fail(
      400,
      'Verify the original register, joining date, category and standing, record evidence, and confirm historical admission.'
    );
  let award = null;
  if (input.category === 'honorary') {
    const a = input.award;
    if (
      a?.verified !== true ||
      typeof a.executiveCommitteeNominationReference !== 'string' ||
      !a.executiveCommitteeNominationReference.trim() ||
      a.executiveCommitteeNominationReference.length > 500 ||
      typeof a.generalMeetingResolutionReference !== 'string' ||
      !a.generalMeetingResolutionReference.trim() ||
      a.generalMeetingResolutionReference.length > 500 ||
      a.resolutionType !== 'ordinary'
    )
      M.fail(
        400,
        'Honorary admission requires verified EC nomination and a general-meeting ordinary-resolution reference.'
      );
    award = {
      verified: true,
      executiveCommitteeNominationReference: a.executiveCommitteeNominationReference.trim(),
      generalMeetingResolutionReference: a.generalMeetingResolutionReference.trim(),
      resolutionType: 'ordinary'
    };
  }
  return {
    historyId: id(input.historyId),
    reviewToken: input.reviewToken,
    historicalAdmissionVerified: true,
    confirmed: true,
    joinDate: input.joinDate,
    category: input.category,
    verifiedStatus: input.verifiedStatus,
    sourceReference: input.sourceReference.trim(),
    notes: input.notes.trim(),
    award
  };
}
async function certify(
  db,
  actor,
  input,
  { enabled = process.env.MWA_MEMBERSHIP_HISTORICAL_ADMISSION_ENABLED === 'true', now } = {}
) {
  await Store.requireAccess(db, actor, ['membership-approval']);
  if (!enabled) M.fail(503, 'Historical admission certification is not enabled.');
  id(input.operationId);
  const at = now ?? Date.now(),
    body = proof(input, at),
    requestRef = db.doc(
      '_membershipImportRequests/' + hash(['historical-admission', actor.uid, input.operationId])
    ),
    fingerprint = hash(body),
    decisionId = randomUUID();
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-approval'], tx);
    const previous = await tx.get(requestRef);
    if (previous.exists) {
      if (previous.data().fingerprint !== fingerprint)
        M.fail(409, 'This certification operation ID was already used.');
      return { ...previous.data().result, replayed: true };
    }
    const c = await context(db, tx, body.historyId);
    if (body.reviewToken !== token(c))
      M.fail(409, 'Historical admission or identity changed. Preview again.');
    if (
      (c.history.source.category && body.category !== c.history.source.category) ||
      (c.member.category && body.category !== c.member.category) ||
      (c.history.source.joinDate && body.joinDate !== c.history.source.joinDate) ||
      (c.member.joinedAt && Dates.day(c.member.joinedAt) !== body.joinDate) ||
      (c.history.source.recordedStatus !== 'review-required' &&
        body.verifiedStatus !== c.history.source.recordedStatus)
    )
      M.fail(
        409,
        'Certification conflicts with the recorded category, joining date or source standing. Correct source evidence separately.'
      );
    const timestamp = new Date(at).toISOString(),
      status = { active: 'approved', former: 'ceased', suspended: 'suspended' }[
        body.verifiedStatus
      ],
      decision = {
        state: 'approved',
        category: body.category,
        personId: c.personId,
        membershipId: c.membershipId,
        admissionType:
          body.category === 'honorary' ? 'honorary-award' : 'ordinary-historical-register',
        paymentVerified: false,
        actorUid: actor.uid,
        createdAt: timestamp,
        historicalAdmission: {
          historyId: c.historyId,
          joinDate: body.joinDate,
          verifiedStatus: body.verifiedStatus,
          sourceReference: body.sourceReference,
          notes: body.notes,
          verifiedBy: actor.uid,
          verifiedAt: timestamp
        },
        ...(body.award ? { award: body.award } : {})
      };
    const result = {
      historyId: c.historyId,
      personId: c.personId,
      membershipId: c.membershipId,
      admissionDecisionId: decisionId,
      status,
      financialStatus: 'not-confirmed'
    };
    tx.create(db.doc('_membershipDecisions/' + decisionId), decision);
    tx.update(c.memberRef, {
      category: body.category,
      joinedAt: body.joinDate,
      status,
      admissionDecisionId: decisionId,
      historicalAdmissionCertifiedAt: timestamp,
      updatedAt: timestamp
    });
    if (body.verifiedStatus === 'active')
      tx.set(c.referrerRef, {
        personId: c.personId,
        tokens: require('./membership-application').searchTokens(
          { ...c.member, membershipId: c.membershipId },
          c.person.profile || {}
        )
      });
    tx.create(db.doc('_membershipImportCertifications/' + decisionId), {
      decisionId,
      historyId: c.historyId,
      beforeMembership: c.member,
      ...body,
      actorUid: actor.uid,
      createdAt: timestamp
    });
    tx.create(requestRef, { fingerprint, result, createdAt: timestamp });
    tx.set(db.doc('_communityState/identity'), { generation: c.generation + 1 });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.historical_admission_certified',
      userId: actor.uid,
      historyId: c.historyId,
      membershipId: c.membershipId,
      personId: c.personId,
      admissionDecisionId: decisionId,
      timestamp
    });
    return { ...result, replayed: false };
  });
}
async function list(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-approval']);
  let q = db.collection('_membershipImportHistory').orderBy('__name__');
  if (after) q = q.startAfter(id(after));
  const snap = await q.limit(51).get(),
    items = [];
  for (const doc of snap.docs.slice(0, 50)) {
    const h = doc.data(),
      member = M.validId(h.result?.membershipId)
        ? (await db.doc('memberships/' + h.result.membershipId).get()).data()
        : null;
    if (member?.admissionDecisionId) continue;
    items.push({
      historyId: doc.id,
      membershipId: h.result?.membershipId,
      membershipNumber: h.result?.membershipNumber,
      name: [h.source?.profile?.firstName, h.source?.profile?.lastName].filter(Boolean).join(' '),
      category: h.source?.category || null
    });
  }
  await Store.requireAccess(db, actor, ['membership-approval']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.historical_admission_queue_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return { items, next: snap.size > 50 ? snap.docs[49].id : null };
}
module.exports = { preview, certify, list };
