'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  Store = require('./community-store'),
  Meeting = require('./membership-meeting'),
  Model = require('./my-mwa-model'),
  Secretary = require('./membership-secretary'),
  ApplicantEmails = require('./membership-applicant-emails');
const OPEN_LIMIT = 500;
function id(value) {
  if (!M.validId(value)) M.fail(400, 'Choose a valid application or membership ID.');
  return value;
}
function notes(value) {
  return typeof value === 'string' && value.trim() && value.length <= 1200
    ? value.trim()
    : M.fail(400, 'Record a reason or verification note (up to 1,200 characters).');
}
const active = (state) =>
  [
    'referral_assistance_required',
    'pending_referral_verification',
    'referral_correction_required',
    'ready_for_approval',
    'pending_approval',
    'in_person_review_required'
  ].includes(state);
const nextState = Meeting.nextState;
function audit(db, tx, actor, action, details) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: actor.uid,
    timestamp: new Date().toISOString(),
    ...details
  });
}
async function list(db, actor, after = '', show = '') {
  let current;
  try {
    current = await Store.requireAccess(db, actor, ['membership-admin']);
  } catch (e) {
    if (e.status !== 403) throw e;
    current = await Store.requireAccess(db, actor, ['membership-approval']);
  }
  const collection = db.collection('membershipApplications'),
    needsReferees = show === 'needs-referees';
  let docs,
    next = null;
  if (needsReferees) {
    // Read every open application, so nobody waiting is hidden on a later page.
    const open = await collection
      .where('state', 'in', ApplicantEmails.UNDECIDED)
      .limit(OPEN_LIMIT + 1)
      .get();
    if (open.size > OPEN_LIMIT)
      M.fail(422, 'There are too many open applications to list safely. Show all applications.');
    docs = open.docs
      .filter((doc) => Meeting.refereesNeeded(doc.data()) > 0)
      .sort((a, b) =>
        String(a.data().submittedAt || '').localeCompare(String(b.data().submittedAt || ''))
      );
  } else {
    let query = collection.orderBy('__name__');
    if (after) query = query.startAfter(id(after));
    docs = (await query.limit(51).get()).docs;
    if (docs.length > 50) next = docs[49].id;
    docs = docs.slice(0, 50);
  }
  const privateAllowed = current.modules.includes('membership-admin');
  await Store.requireAccess(db, actor, [
    privateAllowed ? 'membership-admin' : 'membership-approval'
  ]);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.applications_viewed',
    userId: actor.uid,
    count: docs.length,
    timestamp: new Date().toISOString()
  });
  const emails = await ApplicantEmails.statuses(
    db,
    docs.map((doc) => doc.id)
  );
  return {
    items: docs.map((doc) => {
      const a = doc.data(),
        p = a.profileSnapshot || {};
      return {
        applicationId: doc.id,
        applicantPersonId: a.applicantPersonId,
        revision: a.revision,
        state:
          a.state === 'in_person_review_required'
            ? nextState(a.referrals || [], a.secretaryMeeting, Meeting.required(a))
            : a.state,
        meetingRequired: Meeting.required(a),
        refereesNeeded: active(a.state) ? Meeting.refereesNeeded(a) : 0,
        category: a.category || null,
        submittedAt: a.submittedAt,
        name: [p.firstName, p.lastName].filter(Boolean).join(' '),
        ...(privateAllowed
          ? {
              email: p.email || '',
              mobile: p.mobile || '',
              applicationForm: a.applicationForm || null,
              privacy: a.privacy || null,
              withdrawalReason: a.withdrawal?.reason || ''
            }
          : {}),
        inPersonReviewComplete:
          Meeting.complete(a.secretaryMeeting) &&
          Secretary.valid(a.secretaryMeeting.recordedAuthority),
        secretaryMeeting: a.secretaryMeeting
          ? { ...a.secretaryMeeting, ...(!privateAllowed ? { notes: undefined } : {}) }
          : null,
        referrals: a.referrals || [],
        withdrawnAt: a.withdrawal?.at || null,
        earlier: (a.earlier || []).map(({ state, at }) => ({ state, at })),
        membershipId: a.membershipId || null,
        emails: emails[doc.id] || []
      };
    }),
    next,
    emailsOn: ApplicantEmails.enabled(),
    secretaryActionsAllowed: await Secretary.allowed(db, actor)
  };
}
async function findReferees(db, actor, input) {
  await Secretary.authority(db, actor);
  const app = await db.doc('membershipApplications/' + id(input.applicationId)).get();
  if (!app.exists || !active(app.data().state) || !Meeting.complete(app.data().secretaryMeeting))
    M.fail(409, 'Record the in-person meeting before arranging referees.');
  const result = await require('./membership-application').findNominees(
    db,
    app.data().applicantPersonId,
    input.query,
    { usageId: M.hash(['admin-referee-search', actor.uid]), budget: 100, fullMember: true }
  );
  await Secretary.authority(db, actor);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.referees_searched',
    userId: actor.uid,
    count: result.items.length,
    timestamp: new Date().toISOString()
  });
  return result;
}
async function meeting(db, actor, input) {
  const applicationId = id(input.applicationId),
    action = input.action,
    reason = notes(input.notes);
  if (!['record', 'invalidate'].includes(action))
    M.fail(400, 'Choose an in-person meeting review action.');
  if (action === 'record' && (input.attested !== true || !Meeting.validDate(input.meetingDate)))
    M.fail(400, 'Confirm the in-person meeting and choose its actual date, not a future date.');
  return db.runTransaction(async (tx) => {
    const secretaryAuthority = await Secretary.authority(db, actor, tx);
    const ref = db.doc('membershipApplications/' + applicationId),
      snap = await tx.get(ref),
      app = snap.data();
    if (!app || !active(app.state) || app.revision !== input.revision)
      M.fail(409, 'The application changed. Reload before recording the meeting.');
    const timestamp = new Date().toISOString(),
      previous = app.secretaryMeeting || null,
      secretaryMeeting = {
        status: action === 'record' ? 'completed' : 'correction-required',
        method: 'in-person',
        attested: action === 'record',
        meetingDate: action === 'record' ? input.meetingDate : null,
        notes: reason,
        recordedBy: actor.uid,
        recordedAuthority: secretaryAuthority,
        recordedAt: timestamp,
        revision: (previous?.revision || 0) + 1
      };
    const referrals = app.referrals.map((r) =>
        r.verificationStatus === 'verified'
          ? {
              ...r,
              verificationStatus: 'pending',
              eligibilityAttested: false,
              verifiedBy: null,
              verifiedAuthority: null,
              verifiedAt: null,
              verificationNotes: null,
              meetingRevision: null
            }
          : r
      ),
      // Withdrawing meeting evidence always calls for a new meeting.
      meetingRequired = action === 'invalidate' || Meeting.required(app),
      state = nextState(referrals, secretaryMeeting, meetingRequired),
      revision = app.revision + 1;
    await Secretary.authority(db, actor, tx);
    tx.update(ref, {
      secretaryMeeting,
      meetingRequired,
      referrals,
      state,
      revision,
      updatedAt: timestamp
    });
    tx.set(db.doc('_membershipApplicantIndex/' + app.applicantPersonId), {
      applicationId,
      state,
      inPersonReviewRequired: meetingRequired && !Meeting.complete(secretaryMeeting),
      updatedAt: timestamp
    });
    tx.create(ref.collection('history').doc(), {
      action: 'secretary-meeting-reviewed',
      before: previous,
      after: secretaryMeeting,
      previousReferrals: app.referrals,
      actorUid: actor.uid,
      createdAt: timestamp,
      revision
    });
    audit(db, tx, actor, 'membership.secretary_meeting_reviewed', {
      applicationId,
      decision: action,
      revision
    });
    return { applicationId, state, revision };
  });
}
async function referral(db, actor, input) {
  const applicationId = id(input.applicationId),
    slot = input.slot,
    memberId = input.referrerMembershipId || null,
    status = input.status;
  if (
    ![1, 2].includes(slot) ||
    (memberId && !M.validId(memberId)) ||
    !['pending', 'verified', 'not_verified', 'assistance_requested'].includes(status)
  )
    M.fail(400, 'Choose a valid referral action.');
  const reason = notes(input.notes);
  if (status === 'verified' && (!memberId || input.eligibilityAttested !== true))
    M.fail(400, 'Select a real nominee and attest that you checked eligibility.');
  if (
    (memberId && status === 'assistance_requested') ||
    (!memberId && status !== 'assistance_requested')
  )
    M.fail(400, 'Choose a nominee or request referral assistance.');
  return db.runTransaction(async (tx) => {
    const secretaryAuthority = await Secretary.authority(db, actor, tx);
    const ref = db.doc('membershipApplications/' + applicationId),
      snap = await tx.get(ref),
      app = snap.data();
    if (!app || !active(app.state) || app.revision !== input.revision)
      M.fail(409, 'The application changed. Reload before reviewing.');
    const old = app.referrals.find((r) => r.slot === slot),
      others = app.referrals.filter((r) => r.slot !== slot);
    if (!old || (memberId && others.some((r) => r.referrerMembershipId === memberId)))
      M.fail(400, 'Choose two distinct nominees.');
    const changed = old.referrerMembershipId !== memberId;
    if (memberId && changed && !Meeting.complete(app.secretaryMeeting))
      M.fail(409, 'Record the in-person meeting before arranging a different referee.');
    if (status === 'verified' && !Meeting.satisfied(app))
      M.fail(409, 'This application needs an in-person meeting before referees can be verified.');
    if (changed && status === 'verified')
      M.fail(409, 'Save the replacement nominee first, then verify it separately.');
    let referrerNameSnapshot = null,
      referrerPersonId = null,
      referrerMembershipNumber = null,
      referrerCategorySnapshot = null;
    if (memberId) {
      const member = await tx.get(db.doc('memberships/' + memberId)),
        m = member.data();
      if (
        !m ||
        !['ordinary', 'honorary'].includes(m.category) ||
        !['approved', 'active'].includes(m.status) ||
        m.personId === app.applicantPersonId ||
        !M.validId(m.admissionDecisionId)
      )
        M.fail(400, 'Choose an existing approved member other than the applicant.');
      const decision = await tx.get(db.doc('_membershipDecisions/' + m.admissionDecisionId));
      if (!Model.admissionVerified({ ...m, id: memberId }, decision.data(), m.personId))
        M.fail(409, 'Nominee admission evidence needs review.');
      const person = await tx.get(db.doc('communityPeople/' + m.personId));
      if (!person.exists || person.data().mergedInto) M.fail(409, 'Nominee identity needs review.');
      referrerNameSnapshot = [person.data().profile?.firstName, person.data().profile?.lastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      referrerCategorySnapshot = m.category;
      referrerPersonId = m.personId;
      referrerMembershipNumber = m.membershipNumber || '';
      if (!referrerNameSnapshot)
        M.fail(
          409,
          'Record the referee name on their existing community profile before nomination.'
        );
      const otherId = others.find((r) => r.referrerMembershipId)?.referrerMembershipId;
      if (otherId) {
        const other = await tx.get(db.doc('memberships/' + otherId));
        if (other.data()?.personId === m.personId)
          M.fail(400, 'Two different people must provide the referrals.');
      }
    }
    const stamp = new Date().toISOString(),
      next = {
        slot,
        referrerMembershipId: memberId,
        referrerCategorySnapshot,
        referrerNameSnapshot,
        referrerPersonId,
        referrerMembershipNumber,
        meetingRevision:
          status === 'verified' ? Meeting.evidenceRevision(app.secretaryMeeting) : null,
        verificationStatus: status,
        nominationSource:
          old.referrerMembershipId === memberId ? old.nominationSource : 'secretary',
        eligibilityAttested: status === 'verified',
        verificationNotes: reason,
        verifiedBy: status === 'verified' ? actor.uid : null,
        verifiedAuthority: status === 'verified' ? secretaryAuthority : null,
        verifiedAt: status === 'verified' ? stamp : null
      };
    const referrals = [...others, next].sort((a, b) => a.slot - b.slot),
      meetingRequired = Meeting.required(app) || changed || !memberId || status === 'not_verified',
      state = nextState(referrals, app.secretaryMeeting, meetingRequired),
      revision = app.revision + 1;
    await Secretary.authority(db, actor, tx);
    tx.update(ref, { referrals, meetingRequired, state, revision, updatedAt: stamp });
    tx.set(db.doc('_membershipApplicantIndex/' + app.applicantPersonId), {
      applicationId,
      state,
      inPersonReviewRequired: meetingRequired && !Meeting.complete(app.secretaryMeeting),
      updatedAt: stamp
    });
    tx.create(ref.collection('history').doc(), {
      action: 'referral-reviewed',
      slot,
      before: old,
      after: next,
      actorUid: actor.uid,
      createdAt: stamp,
      revision
    });
    // One email covers every referee refused before the first of them is replaced.
    if (status === 'not_verified' && !ApplicantEmails.refused(app.referrals))
      ApplicantEmails.queue(db, tx, { applicationId, kind: 'referee', step: revision });
    audit(db, tx, actor, 'membership.referral_reviewed', { applicationId, slot, status, revision });
    return { applicationId, state, revision };
  });
}
async function decide(db, actor, input) {
  const applicationId = id(input.applicationId),
    decision = input.decision,
    reason = notes(input.reason),
    ecReference =
      typeof input.ecResolutionReference === 'string' ? input.ecResolutionReference.trim() : '';
  if (!['approve', 'reject'].includes(decision)) M.fail(400, 'Choose a decision.');
  // The next permanent member number is given on approval (#260); none is typed.
  let number = '',
    allocated = null;
  if (
    !Meeting.validDate(input.ecResolutionDate) ||
    !ecReference ||
    ecReference.length > 120 ||
    M.hasControl(ecReference)
  )
    M.fail(
      400,
      'Record the Executive Committee resolution date (not a future date) and its reference (up to 120 characters).'
    );
  const ecResolution = { date: input.ecResolutionDate, reference: ecReference };
  return db.runTransaction(async (tx) => {
    const recordedAuthority = await Secretary.authority(db, actor, tx);
    const ref = db.doc('membershipApplications/' + applicationId),
      snapshot = await tx.get(ref),
      app = snapshot.data();
    if (!app) M.fail(404, 'Application not found.');
    if (['approved', 'approved_pending_payment'].includes(app.state) && decision === 'approve') {
      const existing = await tx.get(db.doc('memberships/' + app.membershipId));
      if (!existing.data()?.membershipNumber)
        M.fail(409, 'The approved membership record is missing.');
      return { applicationId, membershipId: app.membershipId, state: app.state, replayed: true };
    }
    if (!active(app.state) || app.revision !== input.revision)
      M.fail(409, 'The application changed. Reload before deciding.');
    const person = await tx.get(db.doc('communityPeople/' + app.applicantPersonId));
    if (!person.exists || person.data().mergedInto) M.fail(409, 'Applicant identity needs review.');
    const account = M.validId(app.applicantUid)
        ? await tx.get(db.doc('_communityAccountLinks/' + app.applicantUid))
        : null,
      owner = await tx.get(db.doc('_communityPersonAccounts/' + app.applicantPersonId));
    if (
      account?.data()?.personId !== app.applicantPersonId ||
      account.data()?.status !== 'active' ||
      owner.data()?.uid !== app.applicantUid
    )
      M.fail(409, 'Applicant account identity needs review.');
    let memberId, decisionId, index, oldIndex, numberIndex, oldNumber, existing, state, feeSnapshot;
    if (decision === 'approve') {
      if (app.category !== 'ordinary')
        M.fail(
          409,
          'This is not a classified Ordinary membership application. Honorary awards require their separate governance process.'
        );
      if (account.data()?.identityAssistancePending === true)
        M.fail(409, 'Resolve the pending identity assistance before approval.');
      if (
        !Meeting.satisfied(app) ||
        (Meeting.complete(app.secretaryMeeting) &&
          !Secretary.valid(app.secretaryMeeting.recordedAuthority))
      )
        M.fail(409, 'An authorised officer must record the in-person meeting before approval.');
      if (
        app.state !== 'ready_for_approval' ||
        nextState(app.referrals || [], app.secretaryMeeting, Meeting.required(app)) !==
          'ready_for_approval' ||
        !Array.isArray(app.referrals) ||
        app.referrals.length !== 2 ||
        new Set(app.referrals.map((r) => r.slot)).size !== 2 ||
        app.referrals.some((r) => ![1, 2].includes(r.slot)) ||
        new Set(app.referrals.map((r) => r.referrerMembershipId)).size !== 2 ||
        app.referrals.some(
          (r) =>
            r.verificationStatus !== 'verified' ||
            r.eligibilityAttested !== true ||
            !Secretary.valid(r.verifiedAuthority) ||
            !r.verificationNotes ||
            !r.verifiedBy ||
            typeof r.verifiedAt !== 'string' ||
            !Number.isFinite(Date.parse(r.verifiedAt)) ||
            !r.referrerNameSnapshot ||
            (r.meetingRevision ?? null) !== Meeting.evidenceRevision(app.secretaryMeeting)
        )
      )
        M.fail(409, 'Two distinct officer-verified, eligible referrals are required.');
      const people = new Set();
      let ordinaryReferee = false;
      for (const r of app.referrals) {
        id(r.referrerMembershipId);
        const member = await tx.get(db.doc('memberships/' + r.referrerMembershipId)),
          m = member.data();
        if (
          !m ||
          r.referrerCategorySnapshot !== m.category ||
          r.referrerPersonId !== m.personId ||
          m.personId === app.applicantPersonId ||
          !['approved', 'active'].includes(m.status) ||
          !M.validId(m.admissionDecisionId)
        )
          M.fail(409, 'A nominee is no longer admitted. Review referrals again.');
        const admitted = await tx.get(db.doc('_membershipDecisions/' + m.admissionDecisionId)),
          person = await tx.get(db.doc('communityPeople/' + m.personId));
        if (
          !Model.admissionVerified(
            { ...m, id: r.referrerMembershipId },
            admitted.data(),
            m.personId
          ) ||
          !person.exists ||
          person.data().mergedInto ||
          people.has(m.personId)
        )
          M.fail(409, 'A nominee admission or identity changed. Review again.');
        people.add(m.personId);
        if (m.category === 'ordinary') ordinaryReferee = true;
      }
      if (!ordinaryReferee)
        M.fail(
          409,
          'At least one verified referee must be a current Ordinary Member under clause 5.1.'
        );
      allocated = await require('./import-people').next(db, tx);
      number = allocated.number;
      index = db.doc('_communityMembershipIndex/' + app.applicantPersonId);
      numberIndex = db.doc('_membershipNumbers/' + M.hash(number));
      [oldIndex, oldNumber, existing, state] = await Promise.all([
        tx.get(index),
        tx.get(numberIndex),
        tx.get(
          db.collection('memberships').where('personId', '==', app.applicantPersonId).limit(1)
        ),
        tx.get(db.doc('_communityState/identity'))
      ]);
      const numberMatches = await tx.get(
        db.collection('memberships').where('membershipNumber', '==', number).limit(1)
      );
      if (oldIndex.exists || existing.size)
        M.fail(409, 'Resolve the existing membership before approving.');
      if (oldNumber.exists || numberMatches.size)
        M.fail(
          409,
          'The next member number is already in use. Ask for the number counter to be checked.'
        );
      feeSnapshot = await require('./membership-fees').approvalQuote(db, tx);
      memberId = randomUUID();
      decisionId = randomUUID();
    }
    const stamp = new Date().toISOString(),
      newState = decision === 'approve' ? 'approved_pending_payment' : 'rejected';
    if (memberId) {
      allocated.write();
      const record = {
        category: 'ordinary',
        personId: app.applicantPersonId,
        membershipId: memberId,
        membershipNumber: number,
        status: 'approved_pending_payment',
        paymentState: 'awaiting_verification',
        admissionDecisionId: decisionId,
        feeSnapshot,
        applicationId,
        createdAt: stamp
      };
      tx.create(db.doc('memberships/' + memberId), record);
      tx.create(db.doc('_membershipDecisions/' + decisionId), {
        state: 'approved_pending_payment',
        category: 'ordinary',
        admissionType: 'ordinary-ec-approval',
        feeSnapshot,
        personId: app.applicantPersonId,
        membershipId: memberId,
        applicationId,
        reason,
        ecResolution,
        recordedAuthority,
        secretaryMeeting: Meeting.complete(app.secretaryMeeting)
          ? {
              method: 'in-person',
              meetingDate: app.secretaryMeeting.meetingDate,
              recordedBy: app.secretaryMeeting.recordedBy,
              recordedAt: app.secretaryMeeting.recordedAt,
              revision: app.secretaryMeeting.revision
            }
          : null,
        referees: app.referrals.map((r) => ({
          membershipId: r.referrerMembershipId,
          personId: r.referrerPersonId,
          category: r.referrerCategorySnapshot,
          name: r.referrerNameSnapshot,
          verifiedBy: r.verifiedBy,
          verifiedAt: r.verifiedAt
        })),
        actorUid: actor.uid,
        createdAt: stamp
      });
      tx.create(index, { personId: app.applicantPersonId, membershipId: memberId });
      tx.create(numberIndex, { membershipId: memberId, membershipNumber: number });
      tx.set(db.doc('_communityState/identity'), {
        generation: (state.data()?.generation || 0) + 1
      });
    }
    tx.update(ref, {
      state: newState,
      revision: app.revision + 1,
      membershipId: memberId || null,
      ...(feeSnapshot ? { feeSnapshot } : {}),
      decision: {
        action: decision,
        reason,
        ecResolution,
        recordedAuthority,
        actorUid: actor.uid,
        createdAt: stamp
      }
    });
    tx.set(db.doc('_membershipApplicantIndex/' + app.applicantPersonId), {
      applicationId,
      state: newState,
      membershipId: memberId || null,
      // Refused applicants may apply again a year after this date.
      decidedOn: ecResolution.date,
      inPersonReviewRequired: !Meeting.satisfied(app),
      ...(feeSnapshot
        ? {
            paymentDue: {
              currency: feeSnapshot.currency,
              totalCents: feeSnapshot.totalCents,
              annualFeeCents: feeSnapshot.annualFeeCents,
              joiningFeeCents: feeSnapshot.joiningFeeCents,
              periodStartDate: feeSnapshot.period.startDate,
              periodEndDate: feeSnapshot.period.endDate
            }
          }
        : {}),
      updatedAt: stamp
    });
    ApplicantEmails.queue(db, tx, {
      applicationId,
      kind: decision === 'approve' ? 'approved' : 'rejected',
      step: app.revision + 1
    });
    audit(db, tx, actor, 'membership.application_' + newState, {
      applicationId,
      personId: app.applicantPersonId,
      recordedAuthority,
      ecResolution,
      ...(memberId ? { membershipId: memberId } : {})
    });
    return { applicationId, state: newState, membershipId: memberId || null, replayed: false };
  });
}
async function claims(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-community']);
  let query = db.collection('_communityClaimReviews').orderBy('__name__');
  if (after) query = query.startAfter(id(after));
  const snap = await query.limit(51).get();
  await Store.requireAccess(db, actor, ['membership-community']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.claim_queue_viewed',
    userId: actor.uid,
    count: Math.min(snap.size, 50),
    timestamp: new Date().toISOString()
  });
  return {
    items: snap.docs.slice(0, 50).map((doc) => {
      const value = doc.data(),
        p = value.submittedProfile || {},
        contact = value.verifiedContacts || {};
      return {
        id: doc.id,
        name: [p.firstName, p.lastName].filter(Boolean).join(' '),
        email: contact.email || '',
        mobile: contact.mobile || '',
        requestedMobile: value.requestedMobile || '',
        type: value.type || 'account-claim',
        status: value.status,
        createdAt: value.createdAt,
        ...(value.type === 'membership-claim'
          ? {
              claimedNumber: value.claimedNumber || '',
              previousContact: value.previousContact || '',
              note: value.note || ''
            }
          : {}),
        // The second officer needs the Secretary's evidence. Code details are never listed.
        ...(['contact-waiver', 'contact-recovery'].includes(value.type)
          ? { field: value.field, notes: value.notes || '', expiresAt: value.expiresAt }
          : {})
      };
    }),
    next: snap.size > 50 ? snap.docs[49].id : null
  };
}
// Identity requests an officer must act on. `awaiting-member` waits for the person instead.
const CLAIMS_WAITING = ['pending', 'recovery-required', 'awaiting-approval'];
module.exports = {
  list,
  referral,
  decide,
  nextState,
  claims,
  CLAIMS_WAITING,
  meeting,
  findReferees
};
