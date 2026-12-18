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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipCommunityReview.jsx')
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
const { ReviewItem, CatchUp } = module.exports;
const reasons = [
  { id: 'not-community', label: 'Not a community member' },
  { id: 'spam', label: 'Spam or nonsense' }
];
const enquiry = {
  id: 'a'.repeat(64),
  kind: 'enquiry',
  label: 'Enquiry',
  reason: 'needs-confirmation',
  reasonText: 'Confirm whether this person is part of the community.',
  status: 'open',
  contact: { name: 'Hassan Mehdi', email: 'hassan@example.org', mobile: '', suburb: '' },
  topic: 'Volunteering',
  sourceDate: '2026-12-02T00:00:00.000Z',
  candidates: [],
  personId: null,
  suggestion: null,
  revision: 1,
  people: []
};
const render = (el) => renderToStaticMarkup(el);
const noop = () => {};

test('an officer who can act sees confirm, link and dismiss; a viewer sees none', () => {
  const owner = render(
    React.createElement(ReviewItem, {
      item: enquiry,
      canAct: true,
      busy: false,
      reasons,
      onAct: noop,
      onMerge: noop
    })
  );
  for (const text of [
    'Add as new person',
    'Link to',
    'Dismiss because',
    'Volunteering',
    'Hassan Mehdi'
  ])
    assert.ok(owner.includes(text), text);
  const viewer = render(
    React.createElement(ReviewItem, {
      item: enquiry,
      canAct: false,
      busy: false,
      reasons,
      onAct: noop,
      onMerge: noop
    })
  );
  assert.ok(viewer.includes('Hassan Mehdi'));
  for (const text of ['Add as new person', 'Dismiss', '<button'])
    assert.ok(!viewer.includes(text), text);
});

test('a possible duplicate offers merge or keep, never a second person', () => {
  const html = render(
    React.createElement(ReviewItem, {
      item: {
        ...enquiry,
        kind: 'niaz-sponsor',
        label: 'Niaz sponsor',
        reason: 'possible-duplicate',
        topic: null,
        personId: 'new1',
        people: [
          { personId: 'ali', name: 'Ali Raza', email: 'ali@example.org', mobile: '', suburb: '' },
          {
            personId: 'new1',
            name: 'Ali Raza',
            email: 'ali.two@example.org',
            mobile: '',
            suburb: ''
          }
        ]
      },
      canAct: true,
      busy: false,
      reasons,
      onAct: noop,
      onMerge: noop
    })
  );
  for (const text of [
    'Merge into Ali Raza',
    'Mark as merged',
    'Keep separate',
    'Recorded as: Ali Raza'
  ])
    assert.ok(html.includes(text), text);
  assert.ok(!html.includes('Add as new person'));
  const closed = render(
    React.createElement(ReviewItem, {
      item: { ...enquiry, status: 'closed', outcome: 'dismissed', dismissReason: 'spam' },
      canAct: true,
      busy: false,
      reasons,
      onAct: noop,
      onMerge: noop
    })
  );
  for (const text of ['Dismissed', 'Spam or nonsense', 'Reopen'])
    assert.ok(closed.includes(text), text);
});

test('catch up lists only the sources the officer may run', () => {
  const html = render(
    React.createElement(CatchUp, {
      data: {
        sources: [
          { kind: 'niaz-eoi', label: 'Niaz application', mode: 'auto' },
          { kind: 'event-contact', label: 'Venue or event booking', mode: 'queue' }
        ]
      },
      request: noop,
      onDone: noop
    })
  );
  assert.ok(html.includes('Niaz application'));
  assert.ok(html.includes('Venue or event booking (to the queue)'));
  assert.ok(!html.includes('Run catch up'));
});
