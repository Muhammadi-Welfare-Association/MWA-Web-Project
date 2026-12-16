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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipPaymentHolds.jsx')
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
const { Hold, default: Page } = module.exports;
const item = {
  holdId: 'h1',
  name: 'Synthetic Member',
  membershipNumber: 'SYN-001',
  target: 'renewal',
  amountCents: 14000,
  test: true,
  reason: 'refunded-or-disputed',
  detail: null,
  counted: true,
  since: '2026-12-15T02:00:00.000Z',
  latestNote: null,
  proposal: null
};
const proposal = {
  proposalId: 'p1',
  outcome: 'returned',
  reason: 'Refund shown in Stripe.',
  name: 'Synthetic Treasurer',
  at: '2026-12-17T02:00:00.000Z'
};
const render = (props) =>
  renderToStaticMarkup(
    React.createElement(Hold, {
      item,
      canPropose: false,
      canDecide: false,
      busy: false,
      open: '',
      setOpen() {},
      send() {},
      ...props
    })
  );
test('each officer sees only their own step, and a viewer sees no buttons', () => {
  const viewer = render({ item: { ...item, proposal } });
  assert.match(viewer, /Test payment/);
  assert.match(viewer, /already counted/);
  assert.match(viewer, /Synthetic Treasurer proposed/);
  assert.doesNotMatch(viewer, /<button/);
  const treasurer = render({ canPropose: true, item: { ...item, proposal } });
  assert.match(treasurer, /Change proposal/);
  assert.doesNotMatch(treasurer, />Approve</);
  assert.doesNotMatch(render({ canDecide: true }), />Approve</);
  const decider = render({ canDecide: true, item: { ...item, proposal } });
  assert.match(decider, />Approve</);
  assert.match(decider, /Do not approve/);
  assert.doesNotMatch(decider, /Propose what to do|Change proposal/);
});
test('the forms say what each choice does and ask for a reason', () => {
  const propose = render({ canPropose: true, open: 'h1:propose' });
  assert.match(propose, /Accept the payment/);
  assert.match(propose, /The money went back/);
  assert.match(propose, /Do not write card or bank details/);
  const approve = render({
    canDecide: true,
    open: 'h1:approve',
    item: { ...item, proposal }
  });
  assert.match(approve, /Approve: The money went back/);
  // A form opened before the proposal was withdrawn shows nothing to approve.
  assert.doesNotMatch(render({ canDecide: true, open: 'h1:approve' }), /Approve:/);
  assert.match(
    renderToStaticMarkup(React.createElement(Page, { request: async () => ({}) })),
    /Loading payments on hold/
  );
});
