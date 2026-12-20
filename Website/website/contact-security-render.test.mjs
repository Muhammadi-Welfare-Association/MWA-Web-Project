import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const directory = path.dirname(fileURLToPath(import.meta.url));
async function load(file) {
  const built = await build({
    entryPoints: [path.join(directory, file)],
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
              'export const contactChangeAvailable=true,emailCodeAvailable=true,communityAuth=null;export const googleConfirmNeeded=(replace)=>replace||globalThis.askGoogle;const f=()=>{};export {f as portalApi,f as recoverAccount,f as clearMobileVerifier,f as confirmEmailCode,f as confirmMobileLink,f as enableExistingMobile,f as sendEmailCode,f as sendMobileLinkCode,f as sessionProvider};',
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
  return module.exports;
}
const Security = await load('ContactSecurity.jsx'),
  Approvals = await load('ContactApprovals.jsx'),
  Claims = await load('MembershipClaims.jsx'),
  Contacts = await load('CommunityContacts.jsx');
const render = (type, props) => renderToStaticMarkup(React.createElement(type, props));
const contacts = { email: 'person@example.invalid', mobile: '+61400000001' };

test('a verified contact shows when it can be changed, and why it cannot be yet', () => {
  const show = (data, field = 'mobile') =>
    render(Security.ChangeContact, { field, data: { contacts, ...data } });
  assert.match(show({ contactLocks: {} }), /Change my mobile/);
  const locked = show({ contactLocks: { mobile: '2026-12-23T00:00:00.000Z' } });
  assert.match(locked, /from 23 December 2026/);
  assert.match(locked, /Membership Secretary in person/);
  assert.doesNotMatch(show({ identityAssistancePending: true }), /<button/);
  assert.match(show({ contacts: { mobile: contacts.mobile } }), /verify your email before/);
});

test('the seven-day notice and claim status use plain messages', () => {
  assert.equal(render(Security.ContactNotice, {}), '');
  assert.match(
    render(Security.ContactNotice, {
      notice: { field: 'email', changedAt: '2026-12-16T00:00:00.000Z' }
    }),
    /email was changed on 16 December 2026.*If this was not you/s
  );
  const claim = (status) =>
    render(Security.MembershipClaim, { request: status && { status }, onDone() {} });
  assert.match(claim(), /Membership number/);
  assert.doesNotMatch(claim('pending'), /<form/);
  assert.match(claim('awaiting-member'), /update your email or mobile/);
  assert.match(claim('rejected'), /apply for membership.*<form/s);
});

test('a matched membership shows only a partly hidden name and number before it is connected', () => {
  const html = render(Security.MembershipReclaim, {
    data: { name: 'Ali H.', number: 'ending 123' },
    onDone() {},
    onDecline() {}
  });
  assert.match(html, /Ali H\..*membership number ending 123/s);
  assert.match(html, /nothing to pay/);
  assert.match(html, /disabled=""[^>]*>Connect my membership/);
  assert.match(html, /This is not mine/);
});

test('each officer sees only their own step of a contact approval', () => {
  const row = (extra) => ({
      id: 'synthetic',
      type: 'contact-recovery',
      status: 'awaiting-approval',
      name: 'Synthetic Person',
      field: 'email',
      notes: 'Synthetic face-to-face check',
      expiresAt: Date.now() + 60000,
      ...extra
    }),
    show = (office, extra) =>
      render(Approvals.default, { office, items: [row(extra)], request() {}, onChange() {} });
  assert.match(show('president'), /Approve<\/button>/);
  assert.doesNotMatch(show('president'), /New request/);
  assert.doesNotMatch(show('secretary'), /Approve<\/button>/);
  assert.match(show('secretary'), /New request/);
  assert.match(show('secretary', { status: 'approved' }), /Show a one-time recovery code/);
  assert.doesNotMatch(show('treasurer', { status: 'approved' }), /one-time recovery code/);
  assert.doesNotMatch(show(undefined), /<button|New request/);
  assert.match(show('president', { expiresAt: Date.now() - 1 }), /No open contact approvals/);
});

test('the identity screen and signed-out recovery render', () => {
  assert.match(
    render(Claims.default, { request: async () => ({ items: [] }), office: 'secretary' }),
    /Identity assistance.*Contact approvals/s
  );
  assert.match(render(Security.RecoverAccount, { onDone() {} }), /works once and lasts 24 hours/);
});

test('adding a mobile straight after a Google sign-in does not open Google again (#330)', () => {
  const mobile = (props) => render(Contacts.VerifyMobile, { onDone() {}, ...props });
  globalThis.askGoogle = false;
  const recent = mobile({ google: true });
  assert.match(recent, />Text me a code</);
  assert.doesNotMatch(recent, /Google will ask|password/i);
  assert.match(mobile({ google: true, linkedMobile: '+61400000001' }), />Use this mobile</);
  assert.match(
    mobile({ google: true, replace: true }),
    /Google will ask.*Confirm with Google and text me a code/s
  );
  globalThis.askGoogle = true;
  assert.match(
    mobile({ google: true }),
    /Google will ask.*Confirm with Google and text me a code/s
  );
  assert.match(
    mobile({ google: true, linkedMobile: '+61400000001' }),
    />Confirm with Google and use this mobile</
  );
  const password = mobile({ google: false });
  assert.match(password, /Your account password.*>Text me a code</s);
  assert.doesNotMatch(password, /Google/);
  delete globalThis.askGoogle;
});
