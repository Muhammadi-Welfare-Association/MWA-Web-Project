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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipAccountMerge.jsx')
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
const { MergeRequest } = module.exports;
const record = (personId, extra) => ({
  personId,
  name: 'Synthetic Person',
  email: '',
  mobile: '',
  suburb: '',
  activity: 0,
  account: null,
  membership: null,
  ...extra
});
const account = (email, kept) => ({ email, mobile: '', google: false, lastSignIn: null, kept });
const item = {
  requestId: 'r1',
  revision: 1,
  status: 'waiting',
  reason: 'Seen face to face.',
  method: 'in-person',
  requestedBy: 'secretary@example.invalid',
  requestedAt: '2026-12-17T00:00:00.000Z',
  expiresAt: '2026-12-31T00:00:00.000Z',
  accountPending: false,
  canUndo: false,
  undo: null,
  view: {
    both: true,
    survivorId: 'p1',
    otherId: 'p2',
    keepPersonId: 'p2',
    activityMoving: 1,
    records: [
      record('p1', {
        stays: true,
        account: account('old@example.invalid', false),
        membership: { number: 'MWA-0001', standing: 'active', joinedOn: '2020-03-01' }
      }),
      record('p2', { stays: false, account: account('new@example.invalid', true) })
    ]
  }
};
const render = (role, change = {}) =>
  renderToStaticMarkup(
    React.createElement(MergeRequest, {
      item: { ...item, ...change },
      role,
      enabled: true,
      busy: false,
      onAct() {},
      onUndoCheck() {}
    })
  );

test('only a Super Admin can approve, and only the Secretary can withdraw', () => {
  const owner = render('super-admin'),
    secretary = render('secretary'),
    viewer = render('viewer');
  assert.match(owner, /Approve merge/);
  assert.match(owner, /Reject/);
  assert.doesNotMatch(owner, /Withdraw/);
  assert.match(secretary, /Withdraw request/);
  assert.doesNotMatch(secretary, /Approve merge|Reject/);
  assert.doesNotMatch(viewer, /<button/);
});

test('the request says which account closes and that the membership does not change', () => {
  const html = render('viewer');
  assert.match(html, /old@example\.invalid will be closed/);
  assert.match(html, /keeps signing in with new@example\.invalid/);
  assert.match(html, /number, join date and standing do not change/);
});

const memberships = {
  rule: 'earlier',
  keptNumber: 'MWA-0001',
  duplicateNumber: 'MWA-0009',
  closedBills: ['2027–2028'],
  lines: [
    {
      periodId: 'pd1',
      year: '2026–2027',
      paidCents: 14000,
      receipts: ['MR-1'],
      outcome: 'counted',
      countedCents: 12000,
      extraCents: 2000
    }
  ]
};
test('two memberships: the Super Admin waits for the Treasurer and sees what happens', () => {
  const view = { ...item.view, both: false, memberships },
    approve = (html) => html.match(/<button[^>]*>Approve merge/)[0],
    waiting = render('super-admin', { view, fees: { status: 'waiting', choices: {} } });
  assert.match(waiting, /Waiting for the Treasurer/);
  assert.match(waiting, /Treasurer must confirm the fees/);
  assert.match(approve(waiting), /disabled/);
  assert.match(waiting, /MWA-0001 is kept because it has the earlier joining date/);
  assert.match(waiting, /MWA-0009 is marked as a duplicate of MWA-0001/);
  assert.match(waiting, /\$120\.00 counts once for MWA-0001, using the same receipt/);
  const fees = { status: 'confirmed', by: 't@example.invalid', note: '', choices: { pd1: 'keep' } },
    ready = render('super-admin', { view, fees });
  assert.doesNotMatch(ready, /Treasurer must confirm/);
  assert.match(ready, /Treasurer’s decision: mwa keeps it/i);
});

test('undo is offered to the Secretary, and an unfinished account step is shown', () => {
  const done = { status: 'approved', canUndo: true, undoUntil: '2027-01-16T00:00:00.000Z' };
  assert.match(render('secretary', done), /Undo this merge/);
  assert.doesNotMatch(render('super-admin', done), /Undo this merge/);
  const undo = { status: 'waiting', reason: 'Wrong person.', requestedBy: 's@example.invalid' };
  assert.match(render('super-admin', { status: 'approved', undo }), /Approve undo/);
  const pending = { status: 'approved', accountPending: true };
  assert.match(render('secretary', pending), /Finish the account step/);
  assert.doesNotMatch(render('viewer', pending), /<button/);
});
