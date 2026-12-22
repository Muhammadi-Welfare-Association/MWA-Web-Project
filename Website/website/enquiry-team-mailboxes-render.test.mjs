import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const directory = path.dirname(fileURLToPath(import.meta.url));
async function load() {
  const built = await build({
    entryPoints: [path.join(directory, 'EnquiryTeamMailboxes.jsx')],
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
const D = '@muhammadiwelfare.org.au',
  mailboxes = [
    ['info', ['General enquiry', 'Community feedback', 'Volunteering']],
    ['tutoring', ['Tutoring']],
    ['school', ['Saturday School']],
    ['secretary', ['Membership']]
  ].map(([key, topics]) => ({
    key,
    address: key + D,
    topics,
    connected: false,
    secretName: 'GMAIL_OAUTH_REFRESH_TOKEN_' + key.toUpperCase()
  }));
test('owner sees four team mailbox cards with Connect buttons (#378)', async () => {
  const { default: Cards } = await load();
  const html = renderToStaticMarkup(
    React.createElement(Cards, { mailboxes, owner: true, sender: 'admin' + D })
  ).replace(/<wbr\/>/g, '');
  for (const m of mailboxes) assert.ok(html.includes(m.address));
  assert.equal(html.match(/>Connect</g)?.length, 4);
  assert.match(html, /General enquiry, Community feedback, Volunteering/);
  assert.equal(html.match(/Not set up/g)?.length, 4);
  assert.doesNotMatch(html, /<ol/);
});
test('read-only admins see the cards but no Connect button or setup steps', async () => {
  const { default: Cards } = await load();
  const html = renderToStaticMarkup(
    React.createElement(Cards, { mailboxes, owner: false, sender: 'admin' + D })
  ).replace(/<wbr\/>/g, '');
  assert.ok(html.includes('tutoring' + D));
  assert.doesNotMatch(html, />Connect</);
  assert.doesNotMatch(html, /secrets:set/);
  assert.equal(renderToStaticMarkup(React.createElement(Cards, { mailboxes: [] })), '');
});
test('setup steps name the mailbox secret and read-only access', async () => {
  const { TeamMailboxSteps } = await load();
  const html = renderToStaticMarkup(
    React.createElement(TeamMailboxSteps, { mailbox: mailboxes[1] })
  );
  assert.match(html, /tutoring@muhammadiwelfare\.org\.au/);
  assert.match(html, /firebase functions:secrets:set GMAIL_OAUTH_REFRESH_TOKEN_TUTORING/);
  assert.match(html, /read-only Gmail access/);
});
