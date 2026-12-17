import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const built = await build({
  entryPoints: [path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipRegister.jsx')],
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
const { MemberDetail, default: Register } = module.exports;
const item = {
    membershipId: 'm1',
    membershipNumber: 'MWA-0002',
    legacyIds: ['OLD-1'],
    name: 'Bilal Alpha',
    category: 'ordinary',
    status: 'active',
    joinedOn: '2024-03-01',
    hasAccount: true,
    contact: null,
    fees: null,
    joining: {
      applicationDate: '2024-01-10',
      referees: ['Referee One', 'Referee Two'],
      ecDate: '2024-02-20',
      ecReference: 'EC-24/3',
      imported: false,
      importedJoinDate: null
    },
    receipts: [
      { receiptId: 'r1', number: 'MR-0001', paidOn: '2024-03-01', amountCents: 14000, valid: true }
    ],
    emails: [{ kind: 'reminder', on: '2025-06-01', outcome: 'sent' }],
    calls: [{ kind: 'fee', on: '2025-07-15', outcome: 'will-pay' }],
    timeline: [
      { kind: 'suspended', on: '2025-08-01' },
      { kind: 'contact-corrected', on: '2025-02-02', fields: ['mobile'] }
    ],
    notes: [
      {
        noteId: 'n1',
        text: 'Asked for paper receipts.',
        byName: 'Officer',
        at: '2025-03-03T00:00:00Z'
      }
    ],
    canWriteNotes: true
  },
  render = (v) =>
    renderToStaticMarkup(
      React.createElement(MemberDetail, { item: v, request: () => {}, onChanged: () => {} })
    );
test('an officer sees joining, receipts, contact history, changes and notes', () => {
  const html = render(item);
  for (const text of [
    'Referee One, Referee Two',
    'reference EC-24/3',
    'MR-0001',
    'Download PDF',
    'Fee reminder, sent',
    'Fee call, will pay',
    'Suspended',
    'Details corrected by an officer (mobile)',
    'Asked for paper receipts.',
    'keep them factual',
    'Save note'
  ])
    assert.ok(html.replace(/<!-- -->/g, '').includes(text), text);
});
test('without finance access or note writing, those parts are hidden', () => {
  const html = render({ ...item, receipts: null, canWriteNotes: false, notes: [] });
  assert.doesNotMatch(html, /Receipts|Download PDF|Save note/);
  assert.match(html, /No notes\./);
  const imported = render({
    ...item,
    joining: { ...item.joining, imported: true, importedJoinDate: '2016-01-01' }
  });
  assert.match(imported.replace(/<!-- -->/g, ''), /Added from old records, joined 1 Jan 2016/);
});
test('the register offers a joining year and sort order', () => {
  const html = renderToStaticMarkup(
    React.createElement(Register, { request: () => new Promise(() => {}) })
  );
  assert.match(html, /Year joined/);
  assert.match(html, /Joined, newest first/);
});
