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
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'MembershipReportLists.jsx')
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
const { ReportResult, default: Reports } = module.exports;
const request = () => new Promise(() => {});
const receipts = {
  report: 'receipts',
  title: 'Receipt register',
  today: '2026-12-17',
  from: '2026-07-01',
  to: '2027-06-30',
  formats: ['xlsx', 'csv', 'pdf'],
  columns: [
    { key: 'number', label: 'Receipt number' },
    { key: 'name', label: 'Member' },
    { key: 'amountCents', label: 'Amount', kind: 'money' }
  ],
  rows: [{ number: 'R-0001', name: 'Amina Synthetic', amountCents: 16000 }],
  summary: [
    { label: 'Receipts', value: 1 },
    { label: 'Total received', value: 16000, kind: 'money' }
  ]
};
test('a report shows its dates, summary, table and download formats', () => {
  const html = renderToStaticMarkup(
    React.createElement(ReportResult, { data: receipts, request, exporter: true })
  );
  assert.match(html, /From 2026-07-01 to 2027-06-30/);
  assert.match(html, /<dt>Total received<\/dt><dd>\$160\.00<\/dd>/);
  assert.match(html, /<th scope="col">Receipt number<\/th>/);
  assert.match(html, /<td>Amina Synthetic<\/td>/);
  for (const f of ['Excel', 'CSV', 'PDF']) assert.match(html, new RegExp('>' + f + '<'));
  assert.match(html, /Reason for downloading/);
  assert.match(html, /The download is logged/);
});
test('without Export access there is no download form; an empty report says so', () => {
  const html = renderToStaticMarkup(
    React.createElement(ReportResult, {
      data: { ...receipts, rows: [], formats: ['xlsx', 'csv'] },
      request,
      exporter: false
    })
  );
  assert.doesNotMatch(html, /Download this report/);
  assert.match(html, /Nothing to show\./);
  const year = renderToStaticMarkup(
    React.createElement(ReportResult, {
      data: {
        ...receipts,
        report: 'ec-summary',
        title: 'EC summary',
        from: undefined,
        year: { startYear: 2026, finished: false }
      },
      request,
      exporter: false
    })
  );
  assert.match(year, /1 July 2026 to 30 June 2027 \(year not finished\)/);
});
test('the receipt register is offered only with finance access', () => {
  const without = renderToStaticMarkup(
      React.createElement(Reports, { request, finance: false, exporter: false })
    ),
    withFinance = renderToStaticMarkup(
      React.createElement(Reports, { request, finance: true, exporter: true })
    );
  assert.doesNotMatch(without, /Receipt register/);
  assert.match(withFinance, /Receipt register/);
  for (const r of ['Renewal arrears', 'Application progress', 'New members', 'EC summary'])
    assert.match(without, new RegExp(r));
  assert.match(without, /Loading report/);
});
