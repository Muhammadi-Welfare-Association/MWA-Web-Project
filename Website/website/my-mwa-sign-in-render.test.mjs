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
  stdin: {
    contents: `export { default as SignIn } from './MyMwaSignIn.jsx';
      export { default as Contacts } from './CommunityContacts.jsx';
      export { IdentityList } from './HeaderIdentity.jsx';`,
    resolveDir: directory,
    loader: 'js'
  },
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
import {
  adminIdentity,
  communityIdentity,
  hasCommunitySession,
  maskMobile,
  publishCommunityIdentity,
  readCommunityIdentity
} from './community-identity-display.mjs';
const { SignIn, Contacts, IdentityList } = module.exports;
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
test('sign in and create account both offer Mobile and Email, with Mobile first', () => {
  for (const mode of ['signin', 'register']) {
    const mobile = render(SignIn, { mode });
    assert.match(mobile, /aria-pressed="true"[^>]*>.*?Mobile<\/button>/);
    assert.doesNotMatch(mobile, /Continue with Google/);
    const email = render(SignIn, { mode, initialMethod: 'email' });
    assert.ok(email.indexOf('Continue with Google') < email.indexOf('id="my-mwa-username"'));
    assert.match(
      email,
      /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Microsoft \(coming soon\)/
    );
    assert.match(email, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Apple \(coming soon\)/);
  }
  assert.doesNotMatch(render(SignIn, { mode: 'register', initialMethod: 'email' }), /Password/);
});
test('the missing contact is shown as unverified and can be skipped; nothing shows once both exist', () => {
  const html = render(Contacts, { contacts: { email: '', mobile: '+61491570006' } });
  assert.match(html, /Email: not added <strong>Unverified/);
  assert.match(html, /Mobile: \+61491570006 <strong>Verified/);
  assert.match(html, /Email me a 6-digit code/);
  assert.match(html, /Skip for now/);
  assert.equal(render(Contacts, { contacts: { email: 'a@b.c', mobile: '+61491570006' } }), '');
});
test('the header shows nothing when signed out and labels both sign-ins with their roles', () => {
  assert.equal(render(IdentityList, { admin: adminIdentity({}), community: null }), '');
  const session = { user: { email: 'officer@example.invalid' }, isAdmin: true };
  assert.equal(adminIdentity({ ...session, isOwner: true }).role, 'Super Admin');
  assert.equal(adminIdentity(session).role, 'Admin');
  assert.equal(adminIdentity({ user: session.user }), null);
  const admin = adminIdentity({ ...session, membershipOffice: 'secretary' }),
    phoneOnly = { uid: 'u', phoneNumber: '+61491570006' },
    community = communityIdentity(phoneOnly, { accountStatus: 'active', kind: 'non-member' });
  const html = render(IdentityList, { admin, community });
  assert.match(html, /officer@example\.invalid/);
  assert.match(html, /Admin: Admin, Secretary/);
  assert.match(html, /My MWA: Community member/);
  assert.doesNotMatch(html, /491570006/);
  assert.equal(maskMobile('+61491570006'), '+61 ••• 006');
  assert.equal(
    communityIdentity(phoneOnly, { kind: 'member', canReadMemberDetails: true }).role,
    'Member'
  );
  assert.equal(communityIdentity(phoneOnly, null).role, 'Account setup not finished');
});
test('the saved header identity never contains a contact, and is ignored for another account', () => {
  const saved = new Map(),
    storage = {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key)
    },
    before = [globalThis.sessionStorage, globalThis.window];
  try {
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: storage,
      configurable: true,
      writable: true
    });
    globalThis.window = { dispatchEvent() {} };
    const user = { uid: 'u', email: 'person@example.invalid', phoneNumber: '+61491570006' },
      identity = communityIdentity(user, { accountStatus: 'active' });
    publishCommunityIdentity(identity);
    assert.deepEqual(
      [...saved.values()].map((v) => JSON.parse(v)),
      [{ uid: 'u', role: 'Community member' }]
    );
    assert.deepEqual(readCommunityIdentity(user, storage), identity);
    assert.equal(readCommunityIdentity({ ...user, uid: 'other' }, storage), null);
    publishCommunityIdentity(null);
    assert.equal(readCommunityIdentity(user, storage), null);
  } finally {
    [globalThis.sessionStorage, globalThis.window] = before;
  }
});
test('public pages only load the community sign-in when a saved session exists', () => {
  assert.equal(hasCommunitySession({}), false);
  assert.equal(hasCommunitySession({ 'firebase:authUser:key:[DEFAULT]': '{}' }), false);
  assert.equal(hasCommunitySession({ 'firebase:authUser:key:mwa-community-portal': '{}' }), true);
});
