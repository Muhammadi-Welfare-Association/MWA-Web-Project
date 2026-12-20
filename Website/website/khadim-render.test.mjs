import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const here = path.dirname(fileURLToPath(import.meta.url)),
  require = createRequire(import.meta.url);
async function load(file) {
  const built = await build({
    entryPoints: [path.resolve(here, file)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    define: { 'import.meta.env': '{}' },
    alias: { '@calendar': path.resolve(here, '../../Centralised Calendar/src') },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'no-firebase',
        setup(b) {
          b.onResolve({ filter: /firebase\/firebase\.js$/ }, () => ({
            path: 'firebase',
            namespace: 'fixture'
          }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const auth={currentUser:null};',
            loader: 'js'
          }));
        }
      }
    ]
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    require,
    module,
    module.exports
  );
  return module.exports;
}
test('Khadim switch shows its state, today’s usage and what turning it off does', async () => {
  const { KhadimSwitch } = await load(
    '../../Centralised Calendar/src/components/KhadimSettings.jsx'
  );
  const render = (enabled, voiceEnabled = false) =>
    renderToStaticMarkup(
      React.createElement(KhadimSwitch, {
        settings: {
          enabled,
          voiceEnabled,
          revision: 1,
          updatedAt: null,
          usage: { today: 34, limit: 500 },
          voiceUsage: { today: 6, limit: 100 }
        },
        busy: false,
        onChange() {}
      })
    );
  assert.match(render(true), /role="switch"[^>]*checked/);
  assert.doesNotMatch(render(false), /checked/);
  assert.match(render(true), /34 of 500/);
  assert.match(render(true), /6 of 100/);
  assert.equal(render(true, true).match(/checked=""/g).length, 2);
  assert.match(render(false, true), /Voice is not available while MWA Khadim is off/);
});
test('saving a Khadim switch says clearly what was saved', async () => {
  const { savedMessage } = await load(
    '../../Centralised Calendar/src/components/KhadimSettings.jsx'
  );
  const say = (change, enabled, voiceEnabled) => savedMessage(change, { enabled, voiceEnabled });
  assert.match(say({ voiceEnabled: true }, true, true), /Voice is on\. Open Khadim/);
  assert.match(say({ voiceEnabled: true }, false, true), /unavailable while MWA Khadim is off/);
  assert.match(say({ voiceEnabled: false }, true, false), /Voice is off/);
  assert.match(say({ enabled: false }, false, true), /Khadim is off/);
});
test('Khadim opens with only a greeting, the question box, the microphone and a short notice', async () => {
  const { default: MwaAssistant } = await load('MwaAssistant.jsx');
  const render = (voice) =>
    renderToStaticMarkup(React.createElement(MwaAssistant, { ask() {}, voice }));
  for (const part of [/Ask by voice/, /your recording is sent to Google/]) {
    assert.match(render({}), part);
    assert.doesNotMatch(render(null), part);
  }
  assert.match(render({}), /How can I help you\?/);
  assert.match(render({}), /<summary>[^]*Questions go to Google AI[^]*Privacy[^]*<\/summary>/);
  // Language and mute wait until the microphone is used; there are no task buttons or suggestions.
  assert.doesNotMatch(render({}), /اردو|Mute voice|Book an event|Offer Niaz|Donate/);
});
test('each reply offers one main button: the guided form, or else the page', async () => {
  const { MainButton } = await load('MwaAssistant.jsx');
  const show = (...links) => renderToStaticMarkup(React.createElement(MainButton, { links }));
  const book = { id: 'book', title: 'Open event booking form', href: '/calendar/' };
  const school = { id: 'school', title: 'MWA Saturday School', href: '/saturday-school/' };
  assert.equal(show(book, school).match(/<(a|button)/g).length, 1);
  assert.match(show(book, school), /<button[^]*Book a venue/);
  assert.match(show(school, book), /<a href="\/saturday-school\/"/);
  assert.match(show({ id: 'contact', title: 'Contact', href: '/#contact' }), /Send an enquiry/);
  assert.equal(show({ id: 'x', title: 'x', href: 'https://evil.example/' }), '');
  assert.equal(show(), '');
});
test('a how-to answer links its approved guide as well as the main button', async () => {
  const { MainButton, GuideLink } = await load('MwaAssistant.jsx');
  const show = (part, links) => renderToStaticMarkup(React.createElement(part, { links }));
  const links = [
    { id: 'guide-sample', title: 'Sample guide', href: '/guides/sample.pdf#page=2' },
    { id: 'book', title: 'Open event booking form', href: '/calendar/' }
  ];
  assert.match(show(GuideLink, links), /href="\/guides\/sample\.pdf#page=2"[^]*Sample guide/);
  assert.match(show(MainButton, links), /Book a venue/);
  assert.equal(show(GuideLink, links.slice(1)), '');
  assert.equal(show(MainButton, links.slice(0, 1)), '');
});
test('joining rules and steps given to Khadim match the public Membership page', async () => {
  const { JOIN_RULES } = await load('membership-join-rules.js'),
    page = await load('membership-page.js'),
    copy = require('../functions/membership-public-copy.json');
  assert.deepEqual(
    copy.joinRules,
    JOIN_RULES.map((rule) => rule.summary)
  );
  assert.deepEqual(copy.steps, page.STEPS);
  assert.equal(copy.yearLine, page.YEAR_LINE);
});
