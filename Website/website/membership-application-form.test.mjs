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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipApplication.jsx')
  ],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  plugins: [
    {
      name: 'portal-service-fixture',
      setup(b) {
        b.onResolve({ filter: /community-auth\.js$/ }, () => ({
          path: 'service',
          namespace: 'fixture'
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export const portalApi=()=>{};'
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
const { default: Loader, ApplicationForm: Form, NomineePanel, PrivacyStep } = module.exports;
const { FIRST } = createRequire(import.meta.url)('../functions/membership-privacy-notice.js');
const { DECLARATIONS } = createRequire(import.meta.url)(
  '../functions/membership-application-form.js'
);
const render = (component, props) =>
  renderToStaticMarkup(React.createElement(component, { busy: false, ...props }));
test('the online form asks for every manual-form section and the server declarations', () => {
  const html = render(Form, {});
  for (const name of [
    'street',
    'suburb',
    'postcode',
    'homePhone',
    'alternateEmail',
    'age',
    'nswResidentSince',
    'previousMember',
    'expelled',
    'signedName'
  ])
    assert.match(html, new RegExp(`name="${name}"`));
  const shown = [...html.matchAll(/name="declaration-(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(shown, DECLARATIONS);
  assert.match(html, /clause 3\.1/);
  assert.match(html, /Other organisations/);
});
test('the form waits for any saved draft, then puts the saved answers back', () => {
  assert.match(render(Loader, {}), /Loading your application/);
  const html = render(Form, {
    draft: {
      pathway: 'one_known',
      fields: { street: '1 Synthetic Street', suburb: 'Testville', age: '40', signedName: 'A B' },
      previousMember: true,
      expelled: false,
      organisations: [{ name: 'Synthetic Club', membershipNumber: '', joined: '', period: '' }],
      referees: [{ membershipId: 'synthetic-member', label: 'Synthetic Referee · 0001' }],
      declarations: ['adult', 'faith'],
      expiresOn: '2027-03-17'
    }
  });
  assert.match(html, /value="1 Synthetic Street"/);
  assert.match(html, /value="Testville"/);
  assert.match(html, /value="Synthetic Club"/);
  assert.match(html, /Synthetic Referee · 0001/);
  assert.match(
    html,
    /<input[^>]*value="one_known"[^>]*checked=""|checked=""[^>]*value="one_known"/
  );
  assert.match(html, /name="lapseReason"/);
  const ticked = [...html.matchAll(/<input[^>]*name="declaration-(\w+)"[^>]*>/g)]
    .filter((m) => /checked/.test(m[0]))
    .map((m) => m[1]);
  assert.deepEqual(ticked, ['adult', 'faith']);
  assert.doesNotMatch(html.match(/<input[^>]*name="privacyAccepted"[^>]*>/)?.[0] || '', /checked/);
  assert.match(html, /kept until 17 March 2027/);
  assert.match(html, /Save and finish later/);
});
test('nobody can apply until the privacy notice is shown, and its box is required', () => {
  const html = render(Form, {});
  assert.match(html, /Loading the privacy notice/);
  assert.match(html, /<button disabled="">Submit membership application/);
  const step = render(PrivacyStep, {
    privacy: { ...FIRST, notice: 'One <b>\n\nTwo' },
    error: false
  });
  assert.equal((step.match(/<p /g) || []).length, 2);
  // Plain text only: markup typed by an officer is shown, never run.
  assert.match(step, /One &lt;b&gt;/);
  const box = step.match(/<input[^>]*name="privacyAccepted"[^>]*>/)[0];
  assert.match(box, /type="checkbox"/);
  assert.match(box, /required/);
  assert.doesNotMatch(step, /checked/);
  assert.match(render(PrivacyStep, { privacy: null, error: true }), /you cannot apply yet/);
});
test('a chosen nominee replaces the search, and a blank panel shows only the search', () => {
  const blank = render(NomineePanel, { slot: 1, value: null });
  assert.match(blank, /<fieldset><legend>Referee 1/);
  assert.match(blank, /Find referee 1/);
  assert.doesNotMatch(blank, /Remove referee/);
  const chosen = render(NomineePanel, { slot: 1, value: { membershipId: 'm', label: 'S***' } });
  assert.match(chosen, /S\*\*\*/);
  assert.match(chosen, /Remove referee 1/);
  assert.doesNotMatch(chosen, /<input|Find referee/);
});
