'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  Store = require('./my-mwa-store'),
  Model = require('./my-mwa-model'),
  ApplicantEmails = require('./membership-applicant-emails'),
  Privacy = require('./membership-privacy-notice');
const counts = { two_known: 2, one_known: 1, assistance_needed: 0 };
function searchTokens(record, profile) {
  const tokens = new Set(['number:' + M.hash(String(record.membershipNumber || ''))]);
  const key = M.keys(profile);
  for (const value of [key.name, ...key.name.split(' ')])
    for (let length = 3; length <= Math.min(value.length, 100); length++)
      tokens.add('name:' + value.slice(0, length));
  if (key.email) tokens.add('email:' + M.hash(key.email));
  if (key.mobile) tokens.add('mobile:' + M.hash(key.mobile));
  return [...tokens];
}
async function account(db, who) {
  const result = await Store.session(db, who);
  if (result.accountStatus !== 'active' || result.canReadMemberDetails)
    M.fail(409, 'An active non-member community profile is required.');
  return result;
}
async function nominee(db, id) {
  if (!M.validId(id)) return null;
  const snap = await db.doc('memberships/' + id).get(),
    record = snap.data();
  if (
    !record ||
    record.syntheticTestActivation ||
    !['ordinary', 'honorary'].includes(record.category) ||
    !['approved', 'active'].includes(record.status) ||
    !M.validId(record.admissionDecisionId) ||
    !M.validId(record.personId)
  )
    return null;
  const decision = await db.doc('_membershipDecisions/' + record.admissionDecisionId).get();
  if (!Model.admissionVerified({ ...record, id }, decision.data(), record.personId)) return null;
  const person = await db.doc('communityPeople/' + record.personId).get();
  if (!person.exists || person.data().mergedInto) return null;
  return {
    ...record,
    id,
    referrerNameSnapshot: [person.data().profile?.firstName, person.data().profile?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim()
  };
}
async function search(db, who, query) {
  const self = await account(db, who);
  return findNominees(db, self.personId, query, { usageId: who.uid });
}
async function findNominees(db, personId, query, { usageId, budget = 20, fullMember = false }) {
  if (!M.validId(usageId)) M.fail(400, 'Choose a valid search context.');
  if (typeof query !== 'string' || query.trim().length < 3 || query.length > 100)
    M.fail(400, 'Enter at least three characters.');
  const usage = db.doc('_membershipReferrerLimits/' + usageId),
    now = Date.now();
  await db.runTransaction(async (tx) => {
    const old = (await tx.get(usage)).data(),
      current = old && now - old.start < 3600000 ? old : { start: now, count: 0 };
    if (current.count >= budget)
      M.fail(429, 'Please contact the Membership Secretary for help finding referrers.');
    tx.set(usage, { start: current.start, count: current.count + 1 });
  });
  const q = M.normalName(query),
    mail = M.email(query),
    phone = M.mobile(query),
    tokens = [
      'name:' + q,
      'number:' + M.hash(query.trim()),
      ...(mail ? ['email:' + M.hash(mail)] : []),
      ...(phone ? ['mobile:' + M.hash(phone)] : [])
    ];
  const snap = await db
    .collection('_membershipReferrerSearch')
    .where('tokens', 'array-contains-any', tokens)
    .limit(7)
    .get();
  if (snap.size > 6) M.fail(422, 'Enter a more specific name or membership number.');
  const items = [];
  for (const doc of snap.docs) {
    if (doc.data().personId === personId) continue;
    const record = await nominee(db, doc.id);
    if (!record) continue;
    if (record.personId === personId) continue;
    const person = await db.doc('communityPeople/' + record.personId).get();
    if (!person.exists || person.data().mergedInto) continue;
    const profile = person.data().profile || {},
      key = M.keys(profile);
    if (
      record.membershipNumber === query.trim() ||
      key.name.includes(q) ||
      (mail && key.email === mail) ||
      (phone && key.mobile === phone)
    )
      items.push({
        membershipId: doc.id,
        label: fullMember
          ? `${profile.firstName || 'Member'} ${profile.lastName || ''} · ${record.membershipNumber}`
          : `${profile.firstName || 'Member'} ${profile.lastName?.slice(0, 1) || ''}. · number ending ${String(record.membershipNumber || '').slice(-3)}`
      });
    if (items.length > 5)
      M.fail(422, 'More than five members match. Enter a more specific name or membership number.');
  }
  return {
    items,
    notice:
      'Nomination only. The Secretary must check eligibility and verify each referral; no member contact information is disclosed.'
  };
}
async function submit(db, who, input) {
  if (input?.category !== undefined && input.category !== 'ordinary')
    M.fail(
      400,
      'Only Ordinary membership can be applied for. Honorary membership is awarded, not applied for.'
    );
  const self = await account(db, who),
    count = counts[input?.pathway],
    ids = input?.referrerMembershipIds;
  if (!self.contacts?.email || !self.contacts?.mobile)
    M.fail(409, 'Verify both your email and your mobile in My MWA before applying.');
  if (
    count === undefined ||
    !Array.isArray(ids) ||
    ids.length !== count ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !M.validId(id))
  )
    M.fail(400, 'Choose the required number of distinct nominees for this pathway.');
  const applicationForm = require('./membership-application-form').clean(input.form);
  const nominations = [];
  for (const id of ids) {
    const member = await nominee(db, id);
    if (!member || !member.referrerNameSnapshot || member.personId === self.personId)
      M.fail(400, 'Choose distinct existing member nominees other than yourself.');
    nominations.push(member);
  }
  if (nominations.length === 2 && !nominations.some((member) => member.category === 'ordinary'))
    M.fail(400, 'At least one referee must be a current Ordinary Member under clause 5.1.');
  if (new Set(nominations.map((member) => member.personId)).size !== nominations.length)
    M.fail(400, 'Two different people must provide the referrals.');
  const applicationId = randomUUID(),
    index = db.doc('_membershipApplicantIndex/' + self.personId);
  return db.runTransaction(async (tx) => {
    const link = await tx.get(db.doc('_communityAccountLinks/' + who.uid)),
      person = await tx.get(db.doc('communityPeople/' + self.personId)),
      current = await tx.get(index),
      memberships = await tx.get(
        db.collection('memberships').where('personId', '==', self.personId).limit(1)
      );
    if (
      link.data()?.personId !== self.personId ||
      link.data()?.status !== 'active' ||
      !person.exists ||
      person.data().mergedInto
    )
      M.fail(409, 'Your community profile changed. Refresh before applying.');
    if (!link.data().verifiedContacts?.email || !link.data().verifiedContacts?.mobile)
      M.fail(409, 'Verify both your email and your mobile in My MWA before applying.');
    const Lifecycle = require('./membership-application-lifecycle');
    // An open or approved application is a repeat of this request; an ended one may be followed.
    if (current.exists && !['withdrawn', 'rejected'].includes(current.data().state)) {
      return {
        applicationId: current.data().applicationId,
        state: current.data().state,
        replayed: true
      };
    }
    const again = current.exists
      ? await Lifecycle.beforeSubmit(db, tx, self.personId, current.data(), Date.now())
      : null;
    if (memberships.size)
      M.fail(409, 'Your membership record needs review before another application can be created.');
    const reviewed = [];
    for (const member of nominations) {
      const ref = await tx.get(db.doc('memberships/' + member.id)),
        decision = await tx.get(db.doc('_membershipDecisions/' + member.admissionDecisionId)),
        person = await tx.get(db.doc('communityPeople/' + member.personId));
      if (
        !Model.admissionVerified(
          { ...ref.data(), id: member.id },
          decision.data(),
          member.personId
        ) ||
        ref.data()?.personId !== member.personId ||
        !['approved', 'active'].includes(ref.data()?.status) ||
        ref.data()?.admissionDecisionId !== member.admissionDecisionId ||
        decision.data()?.state !== 'approved' ||
        decision.data()?.personId !== member.personId ||
        decision.data()?.membershipId !== member.id ||
        !person.exists ||
        person.data().mergedInto
      )
        M.fail(409, 'A nominee changed. Review your selection.');
      reviewed.push(member.id);
    }
    const meetingRequired = count < 2,
      state = meetingRequired ? 'referral_assistance_required' : 'pending_referral_verification',
      createdAt = new Date().toISOString(),
      privacy = await Privacy.accepted(db, tx, input.privacy, createdAt);
    const referrals = [0, 1].map((slot) => ({
      slot: slot + 1,
      referrerMembershipId: reviewed[slot] || null,
      referrerCategorySnapshot: nominations[slot]?.category || null,
      referrerPersonId: nominations[slot]?.personId || null,
      referrerNameSnapshot: nominations[slot]?.referrerNameSnapshot || null,
      referrerMembershipNumber: nominations[slot]?.membershipNumber || null,
      verificationStatus: reviewed[slot] ? 'pending' : 'assistance_requested',
      nominationSource: 'applicant'
    }));
    tx.create(db.doc('membershipApplications/' + applicationId), {
      applicationId,
      category: 'ordinary',
      applicantPersonId: self.personId,
      applicantUid: who.uid,
      profileSnapshot: person.data().profile,
      state,
      referralPathway: input.pathway,
      referrals,
      applicationForm,
      meetingRequired,
      declarationAcceptedAt: createdAt,
      privacy,
      submittedAt: createdAt,
      revision: 1,
      ...(again ? { earlier: again.earlier } : {})
    });
    // Replaces the record of an ended application; earlier ones stay in the history.
    tx.set(index, { applicationId, state, inPersonReviewRequired: meetingRequired, createdAt });
    again?.write(tx);
    tx.delete(Lifecycle.draftRef(db, self.personId));
    ApplicantEmails.queue(db, tx, { applicationId, kind: 'received', step: 1 });
    require('./membership-staff-alert').queue(db, tx, applicationId);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.application_submitted',
      applicationId,
      personId: self.personId,
      userId: who.uid,
      nomineeCount: count,
      timestamp: createdAt
    });
    return { applicationId, state, replayed: false };
  });
}
module.exports = { search, submit, searchTokens, findNominees, account };
