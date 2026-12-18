import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({
  entryPoints: [path.join(here, 'MembershipConsentBox.jsx')],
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
const Box = module.exports.default;
const prompt = await build({
  entryPoints: [path.join(here, 'membership-consent-prompt.js')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs'
});
const promptModule = { exports: {} };
new Function('module', 'exports', prompt.outputFiles[0].text)(promptModule, promptModule.exports);
const { consentFields, CONSENT_VERSION } = promptModule.exports;

test('the consent box is unticked, shows the agreed wording, and is hidden while switched off', () => {
  const html = renderToStaticMarkup(
    React.createElement(Box, { checked: false, onChange: () => {}, shown: true })
  );
  assert.match(html, /type="checkbox"/);
  assert.doesNotMatch(html, /checked=""/);
  assert.match(html, /I am 18 or over and I&#x27;d like MWA to email me about becoming a member/);
  assert.equal(
    renderToStaticMarkup(
      React.createElement(Box, { checked: false, onChange: () => {}, shown: false })
    ),
    ''
  );
});

test('every public form sends the tick only when ticked', async () => {
  const fs = await import('node:fs');
  for (const file of [
    'contact-form.js',
    'donations.js',
    'NiazEOI.jsx',
    'Registrations.jsx',
    'MyMwa.jsx'
  ])
    assert.match(
      fs.readFileSync(path.join(here, file), 'utf8'),
      /consentFields\(|readConsent\(\)/,
      file
    );
  assert.match(
    fs.readFileSync(
      path.join(here, '../../Centralised Calendar/src/components/BookingModal.jsx'),
      'utf8'
    ),
    /membershipConsent: true, consentVersion/
  );
  assert.deepEqual(consentFields(false), {});
  assert.deepEqual(consentFields(true), {
    membershipConsent: true,
    consentVersion: CONSENT_VERSION
  });
  assert.match(CONSENT_VERSION, /^2026-12-v1$/);
});
