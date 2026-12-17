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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipPrivacyNotice.jsx')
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
const { canSeePrivacyNotice, NoticeEditor, Versions } = module.exports;
const { FIRST } = createRequire(import.meta.url)('../functions/membership-privacy-notice.js');
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
test('officers see the page with admissions access, or with an office', () => {
  const session = (modules, membershipOffice) => ({
    isAdmin: true,
    membershipOffice,
    canAccess: (id) => modules.includes(id)
  });
  assert.equal(canSeePrivacyNotice(session(['membership-admin'])), true);
  assert.equal(canSeePrivacyNotice(session(['membership-approval'])), true);
  assert.equal(canSeePrivacyNotice(session(['membership-finance'], 'treasurer')), true);
  assert.equal(canSeePrivacyNotice(session(['membership-finance'])), false);
  assert.equal(canSeePrivacyNotice(session(['membership-community'], 'treasurer')), false);
});
test('the editor previews the wording, and unchanged wording cannot be published', () => {
  const html = render(NoticeEditor, { current: FIRST, busy: false });
  assert.match(html, /EC meeting date or reference/);
  assert.match(html, /What applicants will see/);
  assert.match(html, /<button disabled="">Publish new version/);
  const list = render(Versions, {
    versions: [
      {
        ...FIRST,
        version: 2,
        ecReference: 'EC 10 December',
        publishedByName: 'S. Example',
        publishedAt: '2026-12-11T02:00:00.000Z'
      },
      FIRST
    ]
  });
  assert.match(list, /Version 2, published 11 Dec 2026 by S\. Example\. EC: EC 10 December/);
  assert.match(list, /Version 1, the starting wording/);
});
