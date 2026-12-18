'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  Model = require('./my-mwa-model');
const linkRef = (db, uid) => db.doc('_communityAccountLinks/' + uid);
const stamp = () => new Date().toISOString();
async function limit(db, uid, now = Date.now()) {
  const ref = db.doc('_communityPortalLimits/' + uid);
  await db.runTransaction(async (tx) => {
    const previous = (await tx.get(ref)).data(),
      current =
        previous && now - previous.windowStart < 60000 ? previous : { windowStart: now, count: 0 };
    if (current.count >= 60) M.fail(429, 'Please wait before trying again.');
    tx.set(ref, { windowStart: current.windowStart, count: current.count + 1 });
  });
}
function audit(db, tx, uid, action, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: uid,
    timestamp: stamp(),
    ...details
  });
}
async function activate(db, who, input) {
  const profile = Model.registration(input, who),
    personId = randomUUID(),
    consent = require('./membership-consent').capture(input);
  return db.runTransaction(async (tx) => {
    const [link, review, limit, state] = await Promise.all([
      tx.get(linkRef(db, who.uid)),
      tx.get(db.doc('_communityClaimReviews/' + who.uid)),
      tx.get(db.doc('_communityAccountLimits/' + who.uid)),
      tx.get(db.doc('_communityState/identity'))
    ]);
    if (link.exists) return { accountStatus: 'active' };
    if (review.exists)
      return {
        accountStatus: 'assisted-review',
        message:
          'Your identity needs assistance before a community profile can be linked. No existing profile details are shown.'
      };
    const now = Date.now(),
      previous = limit.data(),
      count = previous && now - previous.windowStart < 15 * 60000 ? previous.count : 0;
    if (count >= 5) M.fail(429, 'Please wait before trying activation again.');
    const hashes = M.contactHashes(profile),
      contacts = await Promise.all(
        hashes.map((key) => tx.get(db.doc('_communityContactIndex/' + key)))
      ),
      identifiers = await Promise.all(
        hashes.map((key) => tx.get(db.doc('_communityLoginIdentifiers/' + key)))
      );
    // Someone recognised by contact and name signs up normally, so they can verify their other
    // contact and reclaim the membership. Everyone else with a known contact goes to the Secretary.
    const holders = contacts.flatMap((doc) => doc.data()?.personIds || []),
      collision =
        identifiers.some((doc) => doc.exists) ||
        (holders.length > 0 &&
          !(await require('./community-identity-link').recognised(db, tx, holders, profile)));
    const createdAt = stamp();
    tx.set(db.doc('_communityAccountLimits/' + who.uid), {
      windowStart: count ? previous.windowStart : now,
      count: count + 1
    });
    if (collision) {
      tx.create(db.doc('_communityClaimReviews/' + who.uid), {
        uid: who.uid,
        status: 'pending',
        submittedProfile: profile,
        // Kept for the officer; it is not applied until the identity is resolved.
        ...(consent ? { membershipConsent: consent } : {}),
        verifiedContacts: { email: who.email, mobile: who.mobile },
        contactHashes: hashes,
        createdAt
      });
      audit(db, tx, who.uid, 'membership.identity_assistance_requested');
      return {
        accountStatus: 'assisted-review',
        message:
          'Your identity needs assistance before a community profile can be linked. No existing profile details are shown.'
      };
    }
    const contactVerifiedAt = {
      email: who.email ? createdAt : null,
      mobile: who.mobile ? createdAt : null
    };
    tx.create(db.doc('communityPeople/' + personId), {
      personId,
      profile,
      revision: 1,
      contactVerification: { email: !!who.email, mobile: !!who.mobile },
      contactVerifiedAt,
      createdAt,
      updatedAt: createdAt,
      createdBy: who.uid,
      privacyAcknowledgedAt: createdAt,
      source: 'verified-self-registration'
    });
    tx.create(linkRef(db, who.uid), {
      uid: who.uid,
      personId,
      verifiedContacts: { email: who.email, mobile: who.mobile },
      contactVerifiedAt,
      verifiedAt: createdAt,
      createdAt,
      status: 'active',
      passwordRequired: !who.googleAuthenticated,
      passwordSetupRequired: !Model.accountAuthenticated(who),
      ...(who.googleAuthenticated ? { signInProvider: 'google.com' } : {})
    });
    tx.create(db.doc('_communityPersonAccounts/' + personId), {
      uid: who.uid,
      personId,
      createdAt
    });
    for (const [i, key] of hashes.entries()) {
      tx.set(db.doc('_communityContactIndex/' + key), {
        personIds: [...(contacts[i].data()?.personIds || []), personId].sort()
      });
      tx.create(db.doc('_communityLoginIdentifiers/' + key), {
        uid: who.uid,
        personId,
        verifiedAt: createdAt
      });
    }
    tx.set(db.doc('_communityState/identity'), { generation: (state.data()?.generation || 0) + 1 });
    // Optional membership consent box (#282): a new account is never a member yet, and its
    // email has just been verified.
    if (consent && who.email)
      require('./membership-drive').applyConsent(
        db,
        tx,
        personId,
        { record: null, member: false, sealed: true },
        {
          profile,
          email: who.email,
          kind: 'my-mwa-sign-up',
          sourceId: who.uid,
          consent,
          label: 'My MWA sign-up'
        }
      );
    audit(db, tx, who.uid, 'membership.community_account_activated', { personId });
    return { accountStatus: 'active' };
  });
}
async function session(db, who) {
  const link = await linkRef(db, who.uid).get();
  if (!link.exists) {
    const review = await db.doc('_communityClaimReviews/' + who.uid).get(),
      status = review.data()?.status;
    return {
      accountStatus: review.exists ? 'assisted-review' : 'needs-profile',
      ...(review.exists
        ? {
            reviewStatus: ['pending', 'rejected', 'recovery-required'].includes(status)
              ? status
              : 'pending'
          }
        : {}),
      kind: 'non-member',
      canReadMemberDetails: false,
      benefits: []
    };
  }
  const account = link.data();
  if (account.status === 'closed')
    M.fail(
      403,
      'This account was closed because you have another My MWA account. Sign in with that one, or contact the Membership Secretary.'
    );
  if (!Model.accountAuthenticated(who))
    return {
      accountStatus: 'password-required',
      useGoogle: account.signInProvider === 'google.com',
      passwordSetupRequired: account.passwordSetupRequired === true,
      kind: 'non-member',
      canReadMemberDetails: false,
      benefits: []
    };
  if (account.status !== 'active' || !M.validId(account.personId))
    M.fail(403, 'Your profile needs assistance. Contact the Membership Secretary.');
  // A changed or merely claimed identifier never unlocks the previous person's profile.
  if (!(
    (who.email && who.email === account.verifiedContacts?.email) ||
    (who.mobile && who.mobile === account.verifiedContacts?.mobile)
  ))
    M.fail(403, 'Your verified contact changed. Contact the Membership Secretary for assistance.');
  const [person, owner, memberships, application] = await Promise.all([
    db.doc('communityPeople/' + account.personId).get(),
    db.doc('_communityPersonAccounts/' + account.personId).get(),
    db.collection('memberships').where('personId', '==', account.personId).limit(2).get(),
    db.doc('_membershipApplicantIndex/' + account.personId).get()
  ]);
  if (!person.exists || person.data().mergedInto || owner.data()?.uid !== who.uid)
    M.fail(403, 'Your profile needs assistance. Contact the Membership Secretary.');
  let projection = Model.membershipProjection(null, null, account.personId);
  if (memberships.size === 1) {
    const doc = memberships.docs[0];
    let record = { ...doc.data(), id: doc.id };
    const decision = M.validId(record.admissionDecisionId)
      ? await db.doc('_membershipDecisions/' + record.admissionDecisionId).get()
      : null;
    const period = M.validId(record.currentPeriodId)
      ? await db.doc('membershipPeriods/' + record.currentPeriodId).get()
      : null;
    const renewal = Model.admissionVerified(
      { ...record, status: 'active' },
      decision?.data(),
      account.personId
    )
      ? await require('./membership-renewal-payments').status(db, who, record)
      : null;
    if (renewal?.rolledOver) {
      record = { ...(await doc.ref.get()).data(), id: doc.id };
      const freshDecision = await db
          .doc('_membershipDecisions/' + record.admissionDecisionId)
          .get(),
        freshPeriod = await db.doc('membershipPeriods/' + record.currentPeriodId).get();
      projection = Model.membershipProjection(
        record,
        freshDecision.data(),
        account.personId,
        freshPeriod.data()
      );
    } else
      projection = Model.membershipProjection(
        record,
        decision?.data(),
        account.personId,
        period?.data()
      );
    if (renewal?.data)
      projection = {
        ...projection,
        renewalPayment: renewal.data,
        ...(!projection.canReadMemberDetails ? { action: 'renew-existing-membership' } : {})
      };
    if (projection.canReadMemberDetails)
      projection = {
        ...projection,
        governance: await require('./membership-eligibility').own(db, record, { who }),
        benefits: await require('./membership-benefits').own(db, record, { who }),
        renewal: await require('./membership-renewal').own(db, record, { who })
      };
    if (record.status === 'ceased' || record.returnedPaymentRequestId) {
      const reinstatement = await require('./membership-reinstatement').status(db, who, record);
      if (reinstatement) projection = { ...projection, action: 'reinstate', reinstatement };
    }
  }
  if (memberships.size > 1)
    projection = {
      ...projection,
      action: 'contact-secretary',
      notice: 'Membership records require review.'
    };
  // Return only own public application state; never referrals, private notes or other people.
  const state = application.data()?.state;
  const rawDue = application.data()?.paymentDue,
    due =
      rawDue?.currency === 'AUD' &&
      ['totalCents', 'annualFeeCents', 'joiningFeeCents'].every(
        (k) => Number.isSafeInteger(rawDue[k]) && rawDue[k] >= 0
      ) &&
      rawDue.totalCents === rawDue.annualFeeCents + rawDue.joiningFeeCents
        ? Object.fromEntries(
            [
              'currency',
              'totalCents',
              'annualFeeCents',
              'joiningFeeCents',
              'periodStartDate',
              'periodEndDate'
            ].map((k) => [k, rawDue[k]])
          )
        : null;
  if (
    !projection.canReadMemberDetails &&
    [
      'draft',
      'in_person_review_required',
      'referral_correction_required',
      'referral_assistance_required',
      'pending_referral_verification',
      'ready_for_approval',
      'pending_approval',
      'approved_pending_payment',
      'rejected',
      'withdrawn'
    ].includes(state)
  )
    projection = {
      ...projection,
      action: state === 'draft' ? 'continue-application' : 'track-application',
      application: {
        state,
        applicationId: application.data().applicationId,
        inPersonReviewRequired: application.data()?.inPersonReviewRequired !== false,
        canWithdraw: require('./membership-application-lifecycle').OPEN.includes(state),
        ...(state === 'approved_pending_payment'
          ? {
              paymentDue: due,
              feeReviewRequired:
                !!due && due.periodEndDate < require('./membership-fees-model').sydneyDate(),
              paymentMethods: {
                stripe: process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true',
                manual: process.env.MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED === 'true'
              }
            }
          : {})
      }
    };
  if (['withdrawn', 'rejected'].includes(state) && projection.action === 'track-application') {
    const history = await db.doc('_membershipApplicantHistory/' + account.personId).get(),
      rule = require('./membership-application-lifecycle').reapply(
        application.data(),
        history.data()
      );
    projection = {
      ...projection,
      ...(rule.allowed ? { action: 'apply' } : {}),
      application: {
        ...projection.application,
        reapply: { allowed: rule.allowed, from: rule.from || null, reason: rule.reason || null }
      }
    };
  }
  if (memberships.empty && projection.action === 'apply') {
    const Link = require('./community-identity-link'),
      found = await db.runTransaction((tx) => Link.reclaimable(db, tx, who.uid, account));
    if (found)
      projection = { ...projection, action: 'reclaim-membership', reclaim: Link.summary(found) };
  }
  const data = person.data().profile || {};
  return {
    accountStatus: 'active',
    personId: account.personId,
    profile: {
      firstName: data.firstName || '',
      lastName: data.lastName || '',
      preferredName: data.preferredName || ''
    },
    security: { canLinkMobile: Model.accountAuthenticated(who) },
    contacts: {
      email: account.verifiedContacts?.email || '',
      mobile: account.verifiedContacts?.mobile || ''
    },
    identityAssistancePending: account.identityAssistancePending === true,
    ...(account.identityRequest ? { identityRequest: account.identityRequest } : {}),
    ...contactSecurity(account),
    ...projection
  };
}
/** The waiting periods, and the seven-day notice after a verified contact was replaced. */
function contactSecurity(account, now = Date.now()) {
  const Change = require('./community-contact-change'),
    locks = Object.fromEntries(
      ['email', 'mobile'].map((field) => {
        const until = Change.lockedUntil(account, field, now);
        return [field, until ? new Date(until).toISOString() : null];
      })
    ),
    last = account.lastContactChange;
  return {
    contactLocks: locks,
    ...(last && Date.parse(last.changedAt) + Change.WAIT > now ? { contactNotice: last } : {})
  };
}
async function linkMobile(db, who) {
  if (!Model.accountAuthenticated(who) || !who.mobile)
    M.fail(403, 'Confirm your sign-in and verify the mobile on this same account.');
  return db.runTransaction(async (tx) => {
    const ref = linkRef(db, who.uid),
      link = await tx.get(ref),
      data = link.data();
    if (data?.status !== 'active' || !M.validId(data.personId))
      M.fail(403, 'Activate your community profile first.');
    const hash = M.hash(['mobile', who.mobile]),
      indexRef = db.doc('_communityLoginIdentifiers/' + hash),
      contactRef = db.doc('_communityContactIndex/' + hash);
    const [index, contact, person, state, owner] = await Promise.all([
      tx.get(indexRef),
      tx.get(contactRef),
      tx.get(db.doc('communityPeople/' + data.personId)),
      tx.get(db.doc('_communityState/identity')),
      tx.get(db.doc('_communityPersonAccounts/' + data.personId))
    ]);
    if (!person.exists || person.data().mergedInto || owner.data()?.uid !== who.uid)
      M.fail(409, 'Your identity needs review.');
    const others = (contact.data()?.personIds || []).filter(
      (id) => id !== data.personId && id !== data.awaitingPersonId
    );
    if (
      (index.exists && index.data().uid !== who.uid) ||
      (others.length > 0 &&
        !(await require('./community-identity-link').recognised(
          db,
          tx,
          others,
          person.data().profile
        )))
    ) {
      tx.set(db.doc('_communityClaimReviews/' + who.uid + '-mobile-' + hash.slice(0, 16)), {
        uid: who.uid,
        personId: data.personId,
        type: 'mobile-link',
        status: 'pending',
        verifiedContacts: { mobile: who.mobile },
        createdAt: stamp()
      });
      tx.update(ref, { identityAssistancePending: true });
      audit(db, tx, who.uid, 'membership.mobile_link_assistance_requested', {
        personId: data.personId
      });
      return {
        status: 'assisted-review',
        message:
          'The Membership Secretary needs to review this mobile before it can be enabled for sign-in.'
      };
    }
    if (data.verifiedContacts?.mobile && data.verifiedContacts.mobile !== who.mobile)
      M.fail(409, 'Replacing a verified mobile needs the controlled contact-change workflow.');
    // Confirming the same number again must not restart the wait before an email change.
    if (data.verifiedContacts?.mobile === who.mobile && index.exists) return { ok: true };
    const timestamp = stamp();
    tx.set(indexRef, { uid: who.uid, personId: data.personId, verifiedAt: timestamp });
    tx.set(contactRef, {
      personIds: [...new Set([...(contact.data()?.personIds || []), data.personId])]
    });
    tx.update(ref, {
      verifiedContacts: { ...data.verifiedContacts, mobile: who.mobile },
      'contactVerifiedAt.mobile': timestamp
    });
    if (person.data().profile?.mobile && M.mobile(person.data().profile.mobile) !== who.mobile)
      tx.create(db.collection('_communityContactHistory').doc(), {
        personId: data.personId,
        field: 'mobile',
        previous: person.data().profile.mobile,
        replacement: who.mobile,
        updatedAt: timestamp,
        actorUid: who.uid
      });
    tx.update(person.ref, {
      'profile.mobile': who.mobile,
      'contactVerification.mobile': true,
      'contactVerifiedAt.mobile': timestamp,
      revision: (person.data().revision || 0) + 1,
      updatedAt: timestamp
    });
    tx.set(db.doc('_communityState/identity'), { generation: (state.data()?.generation || 0) + 1 });
    audit(db, tx, who.uid, 'membership.mobile_identifier_linked', { personId: data.personId });
    return { ok: true };
  });
}
async function credentialReady(db, who) {
  if (!who.passwordAuthenticated) M.fail(403, 'Complete password sign-in first.');
  return db.runTransaction(async (tx) => {
    const ref = linkRef(db, who.uid),
      snap = await tx.get(ref);
    if (snap.data()?.status !== 'active') M.fail(403, 'Activate your community profile first.');
    tx.update(ref, { passwordSetupRequired: false });
    return { ok: true };
  });
}
async function requestAssistance(db, who, input) {
  if (!Model.accountAuthenticated(who))
    M.fail(403, 'Confirm your sign-in before requesting contact assistance.');
  const mobile = M.mobile(input?.mobile);
  if (!mobile) M.fail(400, 'Choose a valid mobile for review.');
  return db.runTransaction(async (tx) => {
    const ref = linkRef(db, who.uid),
      link = await tx.get(ref),
      data = link.data();
    if (data?.status !== 'active' || !M.validId(data.personId))
      M.fail(403, 'Activate your community profile first.');
    const owner = await tx.get(db.doc('_communityPersonAccounts/' + data.personId));
    if (owner.data()?.uid !== who.uid) M.fail(403, 'Your identity needs review.');
    const request = db.doc(
        '_communityClaimReviews/' + M.hash([who.uid, 'native-contact-conflict', mobile])
      ),
      old = await tx.get(request),
      rateRef = db.doc('_communityAccountLimits/assistance-' + who.uid),
      rate = await tx.get(rateRef),
      now = Date.now(),
      period =
        rate.data() && now - rate.data().windowStart < 86400000
          ? rate.data()
          : { windowStart: now, count: 0 };
    if (['pending', 'recovery-required'].includes(old.data()?.status))
      return {
        status: 'assisted-review',
        message:
          'Your contact request is queued for identity assistance. No account or mobile sign-in has been merged.'
      };
    if (period.count >= 3)
      M.fail(429, 'Please contact the Membership Secretary for further identity assistance.');
    tx.set(request, {
      uid: who.uid,
      personId: data.personId,
      type: 'native-contact-conflict',
      status: 'pending',
      verifiedContacts: { email: who.email || '' },
      requestedMobile: mobile,
      mobileVerified: false,
      createdAt: stamp()
    });
    tx.set(rateRef, { windowStart: period.windowStart, count: period.count + 1 });
    tx.update(ref, { identityAssistancePending: true });
    audit(db, tx, who.uid, 'membership.contact_conflict_queued', { personId: data.personId });
    return {
      status: 'assisted-review',
      message:
        'Your contact request is queued for identity assistance. No account or mobile sign-in has been merged.'
    };
  });
}
module.exports = { activate, session, limit, linkMobile, credentialReady, requestAssistance };
