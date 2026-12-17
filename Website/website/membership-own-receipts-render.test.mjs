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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipOwnReceipts.jsx')
  ],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  plugins: [
    {
      name: 'portal-service-fixture',
      setup(b) {
        b.onResolve({ filter: /community-auth\.js$/ }, () => ({
          path: 'service',
          namespace: 'fixture'
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export const portalApi=()=>{};'
        }));
      }
    }
  ]
});
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
const Receipts = module.exports.default;
const render = (props) =>
  renderToStaticMarkup(React.createElement(Receipts, { uid: 'u1', enabled: true, ...props }));
test('own receipts stay hidden while payment history is switched off', () => {
  assert.equal(render({ enabled: false }), '');
  assert.match(render({}), /Show my receipts/);
});
test('each valid receipt can be downloaded; a returned one says why it cannot', () => {
  const html = render({
    initial: {
      accountUid: 'u1',
      items: [
        {
          receiptId: 'r2',
          number: 'MWA-M-2027-000002',
          paidOn: '2027-07-02',
          period: { startDate: '2027-07-01', endDate: '2028-06-30' },
          amountCents: 12000,
          fullyPaid: false,
          test: false,
          valid: true
        },
        {
          receiptId: 'r3',
          number: 'MWA-TEST-2026-000003',
          paidOn: '2026-08-01',
          period: { startDate: '2026-07-01', endDate: '2027-06-30' },
          amountCents: 12000,
          fullyPaid: true,
          test: true,
          valid: false
        }
      ]
    }
  });
  assert.match(html, /aria-label="Download receipt MWA-M-2027-000002 as a PDF"/);
  assert.match(html, /\$120\.00 \(part payment\)/);
  assert.match(html, /MWA-TEST-2026-000003 \(test\)/);
  assert.match(html, /No longer valid: the money was returned/);
  assert.equal((html.match(/Download PDF/g) || []).length, 1);
  assert.match(render({ initial: { accountUid: 'u1', items: [] } }), /no membership fee receipts/);
});
