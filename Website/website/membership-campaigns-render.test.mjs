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
const { CampaignList } = await load('MembershipCampaigns.jsx'),
  { default: Report } = await load('MembershipDriveReport.jsx');
const invite = {
    state: 'prepared',
    matched: 5,
    leftOut: { 'no-consent': 3 },
    willReceive: 2,
    preparedAt: '2026-12-18T01:00:00.000Z',
    expired: false,
    names: ['Synthetic One', 'Synthetic Two']
  },
  data = {
    sendingEnabled: true,
    canPrepare: true,
    canSend: true,
    reasons: { 'no-consent': 'No email consent' },
    options: { suburbs: ['Austral'], engagement: [], membership: [] },
    items: [
      {
        id: 'c',
        name: 'Synthetic campaign',
        filters: { suburb: 'austral', tags: [], membership: '', activity: '' },
        invite,
        reminder: null
      }
    ]
  };
const list = (extra) =>
  renderToStaticMarkup(
    React.createElement(CampaignList, { data: { ...data, ...extra }, busy: false, act() {} })
  );
test('the sender sees the exact count, the reasons and the names before confirming', () => {
  const html = list();
  assert.match(html, /Send invitation to 2 people/);
  assert.match(html, /No email consent: 3/);
  assert.match(html, /Synthetic One/);
  assert.match(html, /Suburb: Austral/);
  assert.match(html, /Cancel this list/);
});
test('a viewer, or anyone while sending is off, gets no send button', () => {
  assert.doesNotMatch(list({ canSend: false, canPrepare: false }), /<button/);
  assert.doesNotMatch(list({ sendingEnabled: false }), /Send invitation/);
  const president = list({ canPrepare: false });
  assert.match(president, /Send invitation to 2 people/);
  assert.doesNotMatch(president, /Cancel this list/);
});
test('the report shows counts with rates of invitations sent', () => {
  const html = renderToStaticMarkup(
    React.createElement(Report, {
      data: {
        asOf: '2026-12-18T01:00:00.000Z',
        consentedProspects: 4,
        converted: 1,
        contactAllowedCount: 3,
        reviewRequired: 0,
        conversionRate: 0.25,
        stages: { joined: 1 },
        consentSources: { 'niaz-eoi': { consented: 4, joined: 1 } },
        campaigns: [
          {
            id: 'c',
            name: 'Synthetic campaign',
            sent: 120,
            failed: 0,
            uncertain: 0,
            skipped: 0,
            waiting: 0,
            reminders: 0,
            unsubscribed: 0,
            applied: 6,
            admitted: 3,
            unsubscribeRate: 0,
            appliedRate: 0.05,
            admittedRate: 0.025
          }
        ],
        notFromCampaign: { applied: 2, admitted: 1 }
      }
    })
  );
  assert.match(html, /6 \(5\.0%\)/);
  assert.match(html, /Approved \/ joined/);
  assert.match(html, /Niaz application/);
});
