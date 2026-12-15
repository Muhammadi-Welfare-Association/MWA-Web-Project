'use strict';
const M = require('./community-identity');
const RECENT_AUTH_SECONDS = 15 * 60;
function identity(token, user, { recent = false, now = Date.now() } = {}) {
  const provider = token?.firebase?.sign_in_provider;
  if (
    !M.validId(token?.uid) ||
    !user ||
    user.uid !== token.uid ||
    user.disabled ||
    !(
      ['password', 'google.com', 'phone'].includes(provider) ||
      (provider === 'custom' && token.mwaPasswordLogin === true)
    )
  )
    M.fail(401, 'Sign in with a verified account to continue.');
  const email =
    token.email_verified === true &&
    user.emailVerified === true &&
    M.email(token.email) === M.email(user.email)
      ? M.email(user.email)
      : '';
  const mobile =
    M.mobile(token.phone_number) && M.mobile(token.phone_number) === M.mobile(user.phoneNumber)
      ? M.mobile(user.phoneNumber)
      : '';
  if (!email && !mobile) M.fail(403, 'Verify your email or mobile before continuing.');
  const age = now / 1000 - token.auth_time;
  if (recent && (!Number.isFinite(age) || age < -60 || age > RECENT_AUTH_SECONDS))
    M.fail(401, 'Sign in again before activating your profile.');
  const passwordAuthenticated =
    provider === 'custom' &&
    token.mwaPasswordLogin === true &&
    Number.isSafeInteger(token.mwaPasswordVerifiedAt);
  const proofAge = now / 1000 - token.mwaPasswordVerifiedAt;
  if (
    recent &&
    provider === 'custom' &&
    (!passwordAuthenticated || proofAge < -60 || proofAge > RECENT_AUTH_SECONDS)
  )
    M.fail(401, 'Confirm your password again before changing account identity.');
  return {
    uid: token.uid,
    email,
    mobile,
    passwordAuthenticated,
    // Google proves the mailbox itself, so these accounts need no separate MWA password.
    googleAuthenticated: provider === 'google.com' && !!email
  };
}
/** SMS or an emailed link alone never opens an account; a password or Google sign-in does. */
function accountAuthenticated(who) {
  return (
    who?.passwordAuthenticated === true ||
    who?.googleAuthenticated === true ||
    who?.personalAdminGoogle === true
  );
}
/** A new email sign-up may only prove its own address; everyone else needs a recent sign-in. */
function emailCodeIdentity(token, user, options = {}) {
  const email = M.email(user?.email);
  if (
    token?.firebase?.sign_in_provider === 'password' &&
    M.validId(token.uid) &&
    user?.uid === token.uid &&
    !user.disabled &&
    !user.emailVerified &&
    !user.phoneNumber &&
    email &&
    M.email(token.email) === email &&
    !email.endsWith('@mwa-login.invalid')
  )
    return { uid: token.uid, pendingEmail: email };
  return identity(token, user, { ...options, recent: true });
}
function registration(input, who) {
  if (input?.privacyAccepted !== true)
    M.fail(400, 'Acknowledge the privacy notice before continuing.');
  const profile = M.cleanProfile({ ...input.profile, email: who.email, mobile: who.mobile });
  return profile;
}
function admissionVerified(record, decision, personId) {
  const category = ['ordinary', 'honorary'].includes(record?.category) ? record.category : null;
  const award =
    category !== 'honorary' ||
    (decision?.admissionType === 'honorary-award' &&
      decision?.award?.verified === true &&
      decision?.award?.executiveCommitteeNominationReference &&
      decision?.award?.generalMeetingResolutionReference &&
      decision?.award?.resolutionType === 'ordinary');
  return (
    !!category &&
    decision?.category === category &&
    !!award &&
    !!record &&
    record.personId === personId &&
    ['approved', 'active'].includes(record.status) &&
    !!decision &&
    decision.state === 'approved' &&
    decision.personId === personId &&
    decision.membershipId === record.id
  );
}
// Underlying verified current-year payment, before any synthetic-test classification.
function paidCurrentPeriod(record, decision, personId, period, now = Date.now()) {
  const category = record?.category,
    approved = admissionVerified(record, decision, personId);
  const today = require('./membership-fees-model').sydneyDate(now);
  return (
    approved &&
    category === 'ordinary' &&
    record.status === 'active' &&
    record.currentPeriodId === period?.periodId &&
    decision?.paymentVerified === true &&
    decision.periodId === period?.periodId &&
    period?.membershipId === record.id &&
    period.personId === personId &&
    ['verified', 'verified-no-charge'].includes(period.paymentStatus) &&
    Number.isSafeInteger(period.expectedCents) &&
    period.expectedCents >= 0 &&
    period.expectedCents === period.verifiedPaidCents &&
    period.financialReviewRequired !== true &&
    period.startDate <= today &&
    period.endDate >= today
  );
}
function membershipProjection(record, decision, personId, period, now = Date.now()) {
  const category = record?.category,
    approved = admissionVerified(record, decision, personId);
  const current = paidCurrentPeriod(record, decision, personId, period, now);
  // Configured benefits and governance eligibility remain separate from payment status.
  return approved
    ? {
        kind: 'member',
        canReadMemberDetails: true,
        membership: {
          membershipId: record.id,
          category,
          membershipNumber: record.membershipNumber,
          status: record.status
        },
        financialStatus: record.syntheticTestActivation
          ? 'test-payment-only'
          : category === 'honorary'
            ? 'fee-exempt-requires-eligibility-review'
            : current
              ? 'paid-current-period'
              : 'not-confirmed',
        ...(category === 'honorary' ? { votingAllowed: false, officeHoldingAllowed: false } : {}),
        benefits: []
      }
    : {
        kind: 'non-member',
        canReadMemberDetails: false,
        action: record ? 'contact-secretary' : 'apply',
        benefits: []
      };
}
module.exports = {
  identity,
  accountAuthenticated,
  emailCodeIdentity,
  registration,
  membershipProjection,
  paidCurrentPeriod,
  admissionVerified,
  RECENT_AUTH_SECONDS
};
