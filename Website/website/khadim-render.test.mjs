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
  const render = (enabled) =>
    renderToStaticMarkup(
      React.createElement(KhadimSwitch, {
        settings: { enabled, revision: 1, updatedAt: null, usage: { today: 34, limit: 500 } },
        busy: false,
        onChange() {}
      })
    );
  assert.match(render(true), /role="switch"[^>]*checked/);
  assert.doesNotMatch(render(false), /checked/);
  assert.match(render(true), /34 of 500/);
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
