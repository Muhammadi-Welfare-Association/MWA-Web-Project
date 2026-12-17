import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const built = await build({
  entryPoints: [
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipApplications.jsx')
  ],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external'
});
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
const {
  ApplicantEmails,
  RefereesNeeded,
  ApplicantForm,
  SecretaryMeeting,
  RefereeReview,
  EcDecision
} = module.exports;
const render = (component, props) =>
  renderToStaticMarkup(React.createElement(component, { busy: false, onSave() {}, ...props }));
const referral = {
  slot: 1,
  referrerMembershipId: 'member-1',
  referrerNameSnapshot: 'Synthetic Referee',
  verificationStatus: 'pending'
};
const app = {
  applicationId: 'a',
  revision: 1,
  state: 'pending_referral_verification',
  meetingRequired: false,
  inPersonReviewComplete: false,
  secretaryMeeting: null
};
test('two applicant nominees can be verified without a meeting form', () => {
  const meeting = render(SecretaryMeeting, { app, canVerify: true });
  assert.match(meeting, /No in-person meeting is needed/);
  assert.doesNotMatch(meeting, /<form/);
  const referee = render(RefereeReview, { app, referral, canVerify: true });
  assert.match(referee, /Verify existing nominee/);
  assert.doesNotMatch(referee, /Find referee 1 by name/);
});
test('a required meeting is recorded before referees can be reviewed or replaced', () => {
  const waiting = { ...app, state: 'in_person_review_required', meetingRequired: true };
  assert.match(render(SecretaryMeeting, { app: waiting, canVerify: true }), /Record in-person/);
  assert.doesNotMatch(
    render(RefereeReview, { app: waiting, referral, canVerify: true }),
    /Verify existing nominee/
  );
  const met = { ...waiting, inPersonReviewComplete: true };
  assert.match(
    render(RefereeReview, { app: met, referral, canVerify: true }),
    /Find referee 1 by name/
  );
});
test('officers without authority get no controls and EC decisions require resolution evidence', () => {
  assert.doesNotMatch(render(RefereeReview, { app, referral, canVerify: false }), /<form/);
  const pending = render(EcDecision, { app });
  assert.match(pending, /<input(?=[^>]*required)[^>]*name="ecResolutionDate"/);
  assert.match(pending, /<input(?=[^>]*required)[^>]*name="ecResolutionReference"/);
  assert.match(pending, /<option value="approve" disabled/);
  assert.doesNotMatch(
    render(EcDecision, { app: { ...app, state: 'ready_for_approval' } }),
    /<option value="approve" disabled/
  );
  assert.equal(render(EcDecision, { app: { ...app, state: 'rejected' } }), '');
});
test('officers see the form answers, with reported history highlighted', () => {
  const form = {
    address: { street: '1 A St', suburb: 'Kemps Creek', state: 'NSW', postcode: '2178' },
    age: 40,
    nswResidentSince: '2010-01-01',
    previousMember: false,
    expelled: false,
    organisations: [],
    declarations: ['adult'],
    signedName: 'Synthetic Person',
    signedDate: '2026-12-15'
  };
  const plain = render(ApplicantForm, { form });
  assert.match(plain, /1 A St, Kemps Creek NSW 2178/);
  assert.doesNotMatch(plain, /Check before the EC decision/);
  const flagged = render(ApplicantForm, {
    form: { ...form, expelled: true, expulsionReason: '<b>Dispute</b>' }
  });
  assert.match(flagged, /reports an expulsion/);
  assert.match(flagged, /&lt;b&gt;Dispute/);
  assert.match(render(ApplicantForm, { form: null }), /before the full online form/);
});
test('missing referees are plain to see, and only authorised officers can email', () => {
  const short = { ...app, refereesNeeded: 2, submittedAt: '2026-12-10T02:00:00.000Z', emails: [] },
    show = (extra, props) =>
      render(RefereesNeeded, {
        app: { ...short, ...extra },
        canVerify: true,
        emailsOn: true,
        ...props
      });
  assert.match(show(), /Needs 2 referees<\/strong> · Applied 10 Dec 2026/);
  assert.match(show(), /No answer\? Send an email/);
  assert.match(show({ refereesNeeded: 1 }), /Needs 1 more referee/);
  assert.equal(show({ refereesNeeded: 0 }), '');
  assert.doesNotMatch(show({}, { canVerify: false }), /<button/);
  assert.match(show({}, { emailsOn: false }), /Emails are switched off/);
  const today = [{ kind: 'contact', state: 'sent', at: new Date().toISOString() }];
  assert.doesNotMatch(show({ emails: today }), /<button/);
});
test('officers see what happened to each applicant email and when to phone instead', () => {
  const at = '2026-12-17T02:00:00.000Z',
    html = render(ApplicantEmails, {
      emails: [
        { kind: 'received', state: 'sent', reason: null, at },
        { kind: 'referee', state: 'not-sent', reason: 'application-moved-on', at },
        { kind: 'approved', state: 'not-sent', reason: 'undeliverable', at }
      ]
    });
  assert.match(html, /Application received: sent 17 Dec(ember)? 2026/);
  assert.match(html, /not sent, because the application had already moved on/);
  assert.match(html, /not delivered, because the email was returned\. Please phone/);
  assert.equal(html.match(/Please phone/g).length, 1);
  assert.match(
    render(ApplicantEmails, { emails: [{ kind: 'rejected', state: 'attention', at }] }),
    /Check the MWA mailbox/
  );
  assert.equal(render(ApplicantEmails, { emails: [] }), '');
});
