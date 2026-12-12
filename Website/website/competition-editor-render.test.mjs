import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const root = path.dirname(fileURLToPath(import.meta.url));
const result = await build({
  entryPoints: [path.join(root, 'CompetitionConfigurationDetails.jsx')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external'
});
const module = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
const Editor = module.exports.default;
const config = {
  categories: [
    {
      id: 'under12',
      name: 'Under 12',
      eligibilityOverride: { minAge: 0, maxAge: 11 },
      participantLimit: 100
    }
  ],
  form: {
    registration: [
      {
        id: 'age',
        type: 'number',
        label: 'Age',
        required: true,
        options: [],
        visibility: 'private'
      }
    ],
    submission: []
  },
  assessment: { criteria: [{ id: 'originality', name: 'Originality', weight: 100 }] },
  voting: { method: 'one-per-person', limit: 1 },
  stages: ['draft', 'submission-open', 'completed', 'archived', 'cancelled'],
  prizes: [{ id: 'winner', name: 'First prize', type: 'cash', value: 1000 }],
  deliverables: [
    {
      id: 'source',
      name: 'Editable source',
      description: 'Vector',
      formats: ['svg'],
      required: true
    }
  ]
};
test('generic category, criteria, stage and award controls render', () => {
  for (const [section, expected] of [
    ['categories', 'Under 12'],
    ['criteria', 'Originality'],
    ['workflow', 'Submission Open'],
    ['awards', 'Editable source']
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(Editor, { section, config, onChange: () => {} })
    );
    assert.match(html, new RegExp(expected));
  }
});
