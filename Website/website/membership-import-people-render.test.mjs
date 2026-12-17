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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipImportPeople.jsx')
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
const People = module.exports.default;
const person = (key, extra = {}) => ({
    key,
    legacyIds: key.split('|'),
    firstName: 'Ali',
    lastName: 'Example',
    firstJoined: '2016-01-01',
    lastFeePaid: '2025-07-05',
    status: 'lapsed',
    corrected: null,
    flags: [],
    ...extra
  }),
  plan = (extra = {}) => ({
    people: [person('OLD-1|OLD-2'), person('OLD-3', { flags: ['email-left-off'] })],
    conflicts: [
      { id: 'OLD-1|OLD-3', oldIds: ['OLD-1', 'OLD-3'], matches: ['name', 'email'], decision: null }
    ],
    shared: [],
    errors: [{ worksheetRow: 9, oldId: 'EXAMPLE-1', issues: ['This is the example row.'] }],
    ready: false,
    finalised: null,
    counts: { rows: 4, people: 2, merged: 1, conflicts: 1, undecided: 1, shared: 0, errors: 1 },
    ...extra
  }),
  render = (preview) =>
    renderToStaticMarkup(
      React.createElement(People, {
        job: { jobId: 'j', preview },
        request: () => {},
        onChanged: () => {}
      })
    );
test('the officer sees problems, open conflicts and people in numbering order', () => {
  const html = render(plan());
  assert.match(html, /4 rows make 2 people/);
  assert.match(html, /Row 9 \(EXAMPLE-1\): This is the example row\./);
  assert.match(html, /Old IDs OLD-1 and OLD-3: same name and email/);
  assert.match(html, /Same person: merge/);
  assert.match(html, /OLD-1, OLD-2/);
  assert.match(html, /Shared email kept by another person/);
  assert.match(html, /<button disabled="">Confirm member numbers/);
});
test('shared contacts offer each holder, and confirmed numbers lock the preview', () => {
  const share = render(
    plan({
      shared: [
        {
          id: 's1',
          field: 'mobile',
          value: '+61412345678',
          keeper: null,
          people: [
            { oldId: 'OLD-1', name: 'Ali Example' },
            { oldId: 'OLD-3', name: 'Fatima Example' }
          ]
        }
      ]
    })
  );
  assert.match(share, /Give to Fatima Example \(OLD-3\)/);
  const done = render(
    plan({
      conflicts: [],
      errors: [],
      ready: true,
      finalised: { first: 'MWA-0005', last: 'MWA-0006', byName: 'Officer' }
    })
  );
  assert.match(done, /Member numbers MWA-0005 to MWA-0006 were confirmed/);
  assert.doesNotMatch(done, /Confirm member numbers|>Correct</);
});
