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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'CommunityDirectoryFilters.jsx')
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
const { default: Filters, DirectorySummary, NO_FILTERS } = module.exports;
const owner = {
  asOf: '2026-12-18T01:00:00.000Z',
  summary: {
    total: 3,
    membership: { financial: 1, member: 0, former: 0, applicant: 1, never: 1 },
    engagement: { 'niaz-sponsor': 2, 'website-user': 2 }
  },
  options: {
    suburbs: ['Austral', 'Kemps Creek'],
    engagement: [
      { id: 'niaz-sponsor', label: 'Niaz Sponsor' },
      { id: 'website-user', label: 'Registered Website User' }
    ],
    membership: [
      { id: 'financial', label: 'Financial Member' },
      { id: 'member', label: 'Member (not financial)' },
      { id: 'former', label: 'Lapsed or Former Member' },
      { id: 'applicant', label: 'Membership Applicant' },
      { id: 'never', label: 'Never Member' }
    ]
  }
};
const readOnly = {
  asOf: owner.asOf,
  summary: { total: 3, membership: null, engagement: { 'website-user': 2 } },
  options: {
    suburbs: ['Austral'],
    engagement: [{ id: 'website-user', label: 'Registered Website User' }],
    membership: []
  }
};
const render = (data) =>
  renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Filters, {
        options: data.options,
        value: NO_FILTERS,
        busy: false,
        onApply: () => {}
      }),
      React.createElement(DirectorySummary, { data })
    )
  );
test('an officer with every grant gets all filters and both kinds of count', () => {
  const html = render(owner);
  for (const text of [
    'Suburb',
    'Kemps Creek',
    'Membership',
    'Financial Member',
    'Last activity',
    'No linked activity',
    'Niaz Sponsor',
    '3 people match',
    'adds up to the total',
    'people can have more than one'
  ])
    assert.ok(html.includes(text), text);
});
test('an officer with Community access only sees no membership or Niaz filters or counts', () => {
  const html = render(readOnly);
  assert.ok(html.includes('Registered Website User'));
  assert.ok(html.includes('3 people match'));
  assert.doesNotMatch(html, /Niaz|Financial Member|Never Member|adds up to the total/);
  assert.doesNotMatch(html, /<label>Membership/);
});
test('nothing breaks before the first answer arrives', () => {
  const html = renderToStaticMarkup(
    React.createElement(React.Fragment, null, [
      React.createElement(Filters, { key: 1, value: NO_FILTERS, onApply: () => {} }),
      React.createElement(DirectorySummary, { key: 2, data: null })
    ])
  );
  assert.match(html, /Any suburb/);
  assert.doesNotMatch(html, /people match/);
});
