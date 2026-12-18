import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const here = path.dirname(fileURLToPath(import.meta.url));
async function load(file) {
  const built = await build({
    entryPoints: [path.join(here, file)],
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
  return module.exports;
}
const { FeeRequest } = await load('MembershipMergeFees.jsx'),
  { MemberDetail } = await load('MembershipRegister.jsx');
const item = {
  requestId: 'r1',
  revision: 1,
  status: 'waiting',
  feesStatus: 'waiting',
  names: ['Synthetic Person'],
  requestedBy: 's@example.invalid',
  requestedAt: '2026-12-18T00:00:00.000Z',
  expiresAt: '2027-01-01T00:00:00.000Z',
  choices: {},
  note: '',
  returnDue: false,
  returned: null,
  memberships: {
    keptNumber: 'MWA-0001',
    duplicateNumber: 'MWA-0009',
    closedBills: [],
    lines: [
      {
        periodId: 'p',
        year: '2026–2027',
        paidCents: 14000,
        receipts: ['MR-1'],
        outcome: 'extra',
        countedCents: 0,
        extraCents: 14000
      }
    ]
  }
};
const render = (canAct, change = {}) =>
  renderToStaticMarkup(
    React.createElement(FeeRequest, {
      item: { ...item, ...change },
      canAct,
      enabled: true,
      busy: false,
      onDecide() {},
      onReturned() {}
    })
  );

test('only the Treasurer can act, and an extra payment needs a choice', () => {
  const mine = render(true);
  assert.match(mine, /\$140\.00 was paid on MWA-0009 \(receipt MR-1\)/);
  assert.match(mine, /Return it to the payer/);
  assert.match(mine.match(/<button[^>]*>Confirm fees/)[0], /disabled/);
  assert.doesNotMatch(render(false), /<button|<select/);
});

test('an approved return stays listed until the Treasurer records it', () => {
  const due = { status: 'approved', feesStatus: 'confirmed', returnDue: true };
  assert.match(render(true, due), /Record the return/);
  assert.match(render(false, due), /still has to be returned/);
  assert.doesNotMatch(render(false, due), /<button/);
  const returned = { returnedOn: '2026-12-20', reference: 'T-44' };
  assert.match(
    render(true, { ...due, returnDue: false, returned }),
    /returned on 20 Dec 2026, reference\s+T-44/
  );
});

test('the register shows a merged membership, and money only when it is sent', () => {
  const duplicate = {
      membershipNumber: 'MWA-0009',
      joinedOn: '2026-09-01',
      standing: 'active',
      mergedOn: '2026-12-18',
      years: null,
      receipts: null
    },
    detail = (d) =>
      renderToStaticMarkup(
        React.createElement(MemberDetail, {
          item: { membershipId: 'm1', status: 'active', duplicates: [d] },
          request() {}
        })
      );
  assert.match(detail(duplicate), /Merged membership MWA-0009/);
  assert.doesNotMatch(detail(duplicate), /\$/);
  const paid = {
    ...duplicate,
    years: [{ period: '2026–2027', paidCents: 14000, countedCents: 12000 }]
  };
  assert.match(detail(paid), /\$140\.00 paid, \$120\.00 counted on this membership/);
});
