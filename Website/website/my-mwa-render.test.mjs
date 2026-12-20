import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const directory = path.dirname(fileURLToPath(import.meta.url));
const built = await build({
  entryPoints: [path.join(directory, 'MyMwa.jsx')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'portal-service-fixture',
      setup(b) {
        b.onResolve({ filter: /community-auth\.js$/ }, () => ({
          path: 'service',
          namespace: 'fixture'
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents:
            'export const verifyMembershipCard=()=>{};export const communityAuth=null;export const communityReady=Promise.resolve();export const portalApi=()=>{};export const passwordLogin=()=>{};export const sendMobileLinkCode=()=>{};export const confirmMobileLink=()=>{};export const clearMobileVerifier=()=>{};export const enableExistingMobile=()=>{};export const googleConfirmNeeded=()=>true;export const googleSignIn=()=>{};export const emailCodeAvailable=true;export const sessionProvider=async()=>"custom";export const sendEmailCode=()=>{};export const confirmEmailCode=()=>{};export const contactChangeAvailable=true;export const membershipClaimAvailable=true;export const recoverAccount=()=>{};export const mobileRegistrationAvailable=false;export const sendMobileSignInCode=()=>{};export const confirmMobileSignIn=()=>{};',
          loader: 'js'
        }));
      }
    }
  ]
});
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
const render = (data) =>
  renderToStaticMarkup(
    React.createElement(module.exports.MembershipStatus, {
      data,
      uid: 'synthetic',
      onSubmitted: () => {}
    })
  );
test('non-members receive application choices but no injected member details or benefits', () => {
  for (const canReadMemberDetails of [false, undefined]) {
    const html = render({
      kind: 'non-member',
      canReadMemberDetails,
      action: 'apply',
      membership: { membershipNumber: 'PRIVATE-NUMBER' },
      benefits: [{ id: 'private', title: 'PRIVATE-BENEFIT' }]
    });
    // The form opens after any saved draft has loaded; its fields are tested with the form.
    assert.match(html, /Loading your application/);
    assert.doesNotMatch(html, /PRIVATE-NUMBER|PRIVATE-BENEFIT|Your membership<\/h3>/);
  }
});
test('member view requires both authoritative admission flags; pending applications stay on own status', () => {
  const own = {
    kind: 'member',
    canReadMemberDetails: true,
    membership: { membershipNumber: '0007', status: 'approved' },
    benefits: []
  };
  assert.match(render(own), /Membership number: 0007/);
  assert.doesNotMatch(render({ ...own, canReadMemberDetails: false }), /Membership number: 0007/);
  const pending = render({
    kind: 'non-member',
    canReadMemberDetails: false,
    application: { state: 'pending_referral_verification' },
    benefits: []
  });
  assert.match(pending, /pending referral verification/);
  assert.doesNotMatch(pending, /Submit membership application/);
});

test('own applicant status explains the mandatory personal meeting without private meeting evidence', () => {
  const pending = render({
    kind: 'non-member',
    canReadMemberDetails: false,
    application: {
      state: 'in_person_review_required',
      inPersonReviewRequired: true,
      secretaryMeeting: { notes: 'PRIVATE-NOTES' },
      referrals: [{ referrerNameSnapshot: 'PRIVATE-REFEREE' }]
    },
    benefits: []
  });
  assert.match(pending, /come to MWA personally/);
  assert.match(pending, /both referees are entered and verified/);
  assert.doesNotMatch(pending, /PRIVATE-NOTES|PRIVATE-REFEREE|Your membership<\/h3>/);
  const met = render({
    kind: 'non-member',
    canReadMemberDetails: false,
    application: { state: 'pending_referral_verification', inPersonReviewRequired: false },
    benefits: []
  });
  assert.doesNotMatch(met, /come to MWA personally/);
});

test('unpaid carried approval requires officer fee review without exposing payment or member controls', () => {
  const html = render({
    kind: 'non-member',
    canReadMemberDetails: false,
    application: {
      state: 'approved_pending_payment',
      inPersonReviewRequired: false,
      feeReviewRequired: true,
      paymentDue: {
        currency: 'AUD',
        totalCents: 14000,
        periodStartDate: '2026-07-01',
        periodEndDate: '2027-06-30'
      },
      paymentMethods: { stripe: true, manual: true }
    },
    membership: { membershipNumber: 'PRIVATE' },
    benefits: [{ id: 'secret', title: 'PRIVATE-BENEFIT' }]
  });
  assert.match(html, /EC approval is retained/);
  assert.match(html, /officer must review and issue/);
  assert.doesNotMatch(
    html,
    /Pay securely with Stripe|Check Stripe payment status|PRIVATE|Submit membership application|come to MWA personally/
  );
});

test('ceased members use explanation-only reinstatement without new application/referees or member benefits', () => {
  const base = {
    kind: 'non-member',
    canReadMemberDetails: false,
    action: 'reinstate',
    membership: { membershipNumber: 'PRIVATE-NUMBER' },
    benefits: [{ id: 'secret', title: 'PRIVATE-BENEFIT' }]
  };
  const initial = render({
    ...base,
    reinstatement: { eligible: true, enabled: true, state: 'explanation_required' }
  });
  assert.match(initial, /Explanation for reinstatement/);
  assert.doesNotMatch(
    initial,
    /Submit membership application|Find referee|PRIVATE-NUMBER|PRIVATE-BENEFIT/
  );
  const paid = render({
    ...base,
    reinstatement: { eligible: true, enabled: true, state: 'awaiting_office_approval' }
  });
  assert.match(paid, /payment is verified/);
  assert.match(paid, /inactive until an authorised office bearer/);
  assert.doesNotMatch(
    paid,
    /Pay securely with Stripe|Your membership<\/h3>|Submit membership application|PRIVATE/
  );
});

test('eligibility tags and tenure countdowns appear only for verified member views', () => {
  const governance = {
    voting: {
      status: 'not_yet_eligible',
      reason: 'twelve-month-wait',
      eligibleFrom: '2027-03-12',
      tenureRemaining: { months: 3, days: 0 }
    },
    ecElectionVoting: {
      status: 'not_yet_eligible',
      reason: 'twelve-month-wait',
      eligibleFrom: '2027-03-12',
      tenureRemaining: { months: 3, days: 0 }
    },
    officeHolding: { status: 'review_required', reason: 'continuous-good-standing-review-required' }
  };
  const member = render({
    kind: 'member',
    canReadMemberDetails: true,
    membership: { membershipNumber: '0007', category: 'ordinary', status: 'active' },
    governance,
    benefits: []
  });
  assert.match(member, /Not yet eligible\. 3 months remaining\./);
  assert.match(
    member,
    /Review required\. Continuous membership in good standing needs a verified review\./
  );
  assert.match(member, /data-state="not_yet_eligible"/);
  // Badge details live in a hover/focus/tap popup tied to each badge control.
  assert.match(member, /aria-describedby="[^"]+-voting"/);
  assert.match(member, /role="tooltip"[^>]*hidden/);
  assert.doesNotMatch(member, /About eligibility|2027-03-12|membership-badge-reason| title="/);
  const outsider = render({
    kind: 'non-member',
    canReadMemberDetails: false,
    action: 'apply',
    governance
  });
  assert.doesNotMatch(outsider, /3 months remaining|Your eligibility|Hold Office/);
});

test('renewal forecasts are member-only and cannot display a joining charge or payment control', () => {
  const renewal = {
    status: 'scheduled',
    period: { label: '2027-2028', startDate: '2027-07-01' },
    opensOn: '2027-04-01',
    openingDaysBeforeYearEnd: 90,
    daysUntilOpen: 12,
    annualFeeCents: 14000
  };
  const member = {
    kind: 'member',
    canReadMemberDetails: true,
    membership: { membershipNumber: '0007', status: 'active', category: 'ordinary' },
    renewal
  };
  const html = renderToStaticMarkup(
    React.createElement(module.exports.MembershipStatus, { data: member, uid: 'u' })
  );
  assert.match(html, /1 April 2027/);
  assert.match(html, /90 calendar days/);
  assert.match(html, /No joining fee/);
  assert.doesNotMatch(html, /Pay renewal/);
  const hidden = renderToStaticMarkup(
    React.createElement(module.exports.MembershipStatus, {
      data: { ...member, kind: 'non-member', canReadMemberDetails: false },
      uid: 'u'
    })
  );
  assert.doesNotMatch(hidden, /Annual renewal|90 calendar days/);
});

test('renewal payments stay own-account and early verified payment exposes no premature or non-member benefits', () => {
  const renewalPayment = {
      status: 'awaiting-payment',
      period: { label: '2027-2028', startDate: '2027-07-01', endDate: '2028-06-30' },
      annualFeeCents: 14000,
      totalCents: 14000,
      currency: 'AUD',
      startsOn: '2027-07-01',
      paymentAvailable: true,
      methods: { stripe: true, manual: true }
    },
    member = {
      kind: 'member',
      canReadMemberDetails: true,
      membership: { membershipNumber: '0007', category: 'ordinary', status: 'active' },
      renewalPayment,
      benefits: []
    };
  assert.match(render(member), /Pay securely with Stripe/);
  assert.match(render(member), /Early payment leaves the current period unchanged/);
  const paid = render({ ...member, renewalPayment: { ...renewalPayment, status: 'paid-ahead' } });
  assert.match(paid, /renewal payment is verified/);
  assert.doesNotMatch(paid, /Pay securely with Stripe|Check Stripe payment status/);
  const outsider = render({
    ...member,
    kind: 'non-member',
    canReadMemberDetails: false,
    action: 'apply',
    benefits: [{ id: 'secret', title: 'PRIVATE-BENEFIT' }]
  });
  assert.doesNotMatch(outsider, /Annual renewal|Pay securely with Stripe|PRIVATE-BENEFIT/);
  const suspended = render({
    ...member,
    kind: 'non-member',
    canReadMemberDetails: false,
    action: 'renew-existing-membership',
    benefits: [{ id: 'secret', title: 'PRIVATE-BENEFIT' }]
  });
  assert.match(suspended, /Renew your existing membership/);
  assert.match(suspended, /Pay securely with Stripe/);
  assert.doesNotMatch(suspended, /Membership number: 0007|PRIVATE-BENEFIT|Your eligibility/);
});
test('applying needs both contacts verified, and the form opens once they are', () => {
  const apply = { kind: 'non-member', canReadMemberDetails: false, action: 'apply', benefits: [] };
  for (const contacts of [
    { email: 'a@example.invalid', mobile: '' },
    { email: '', mobile: '+61491570006' }
  ]) {
    const html = render({ ...apply, contacts });
    assert.match(html, /Once your email and mobile are both verified/);
    assert.doesNotMatch(html, /Submit membership application/);
  }
  assert.match(
    render({ ...apply, contacts: { email: 'a@example.invalid', mobile: '+61491570006' } }),
    /Loading your application/
  );
});
test('an open application can be withdrawn; an ended one shows when the person may apply again', () => {
  const base = { kind: 'non-member', canReadMemberDetails: false, benefits: [] };
  const open = render({
    ...base,
    action: 'track-application',
    application: {
      state: 'pending_referral_verification',
      applicationId: 'synthetic-app',
      inPersonReviewRequired: false,
      canWithdraw: true
    }
  });
  assert.match(open, /Withdraw my application/);
  assert.doesNotMatch(open, /Loading your application/);
  const again = render({
    ...base,
    action: 'apply',
    application: { state: 'withdrawn', reapply: { allowed: true } }
  });
  assert.match(again, /withdrawn by you/);
  assert.match(again, /start a new application/);
  assert.match(again, /Loading your application/);
  assert.doesNotMatch(again, /Withdraw my application/);
  const refused = render({
    ...base,
    action: 'track-application',
    application: {
      state: 'rejected',
      reapply: { allowed: false, reason: 'after-refusal', from: '2027-12-17' }
    }
  });
  assert.match(refused, /not approved/);
  assert.match(refused, /apply again from 2027-12-17/);
  assert.doesNotMatch(refused, /Loading your application|Withdraw my application/);
  const limit = render({
    ...base,
    action: 'track-application',
    application: { state: 'withdrawn', reapply: { allowed: false, reason: 'withdrawal-limit' } }
  });
  assert.match(limit, /contact the Membership Secretary about applying again/);
  assert.doesNotMatch(limit, /Loading your application/);
});
