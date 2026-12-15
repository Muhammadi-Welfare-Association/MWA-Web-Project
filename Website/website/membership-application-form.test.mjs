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
const { default: Form, NomineePanel } = module.exports;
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
