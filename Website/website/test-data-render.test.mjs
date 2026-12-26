import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { adminReturnTarget } from './admin-entry-route.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)),
  require = createRequire(import.meta.url);
async function load(entry, isOwner) {
  const built = await build({
    entryPoints: [path.join(here, entry)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    loader: { '.css': 'empty', '.png': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
    plugins: [
      {
        name: 'fixture',
        setup(b) {
          b.onResolve({ filter: /^@(calendar|mwa)\// }, (a) => ({
            path: a.path,
            namespace: 'fixture'
          }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `export const useAuth=()=>({isOwner:${isOwner},isAdmin:true,canAccess:()=>true});export const auth={currentUser:null};export default ()=>null;`,
            loader: 'js'
          }));
        }
      }
    ]
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    require,
    module,
    module.exports
  );
  return module.exports;
}
const html = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const nothing = () => {};
const item = (over = {}) => ({
  id: 'a',
  name: 'Zahra Sample',
  reference: 'MWA-R-1',
  detail: 'School form',
  date: '2026-12-20T01:00:00Z',
  includes: [],
  blockers: [],
  digest: 'd',
  ...over
});
test('only the Super Admin sees the card and the page', async () => {
  for (const isOwner of [true, false]) {
    const home = html((await load('AdminConsole.jsx', isOwner)).default);
    assert.equal(home.includes('module=test-data'), isOwner);
    const page = html((await load('TestDataAdmin.jsx', isOwner)).default);
    assert.equal(page.includes('Only the MWA Super Admin can use this page.'), !isOwner);
    assert.equal(page.includes('nothing is ticked for you'), isOwner);
  }
  const target = '/admin-login?module=test-data';
  assert.equal(adminReturnTarget(target), target);
});
test('records start unticked, and a family is offered but never added by itself', async () => {
  const { RecordList } = await load('TestDataAdmin.jsx', true);
  const family = { group: 'f', groupName: 'the same family' },
    items = [item(family), item({ id: 'b', ...family }), item({ id: 'c' })],
    show = (chosen, max = 20) =>
      html(RecordList, {
        items,
        chosen: new Set(chosen),
        max,
        onToggle: nothing,
        onGroup: nothing
      });
  assert.doesNotMatch(show([]), /checked=|Also tick/);
  assert.match(show(['a']), /Also tick 1 more from the same family/);
  assert.equal(show(['a'], 1).match(/<input[^>]*disabled/g).length, 2, 'the limit holds');
});
test('the last step shows what goes and what is kept, and Delete starts switched off', async () => {
  const { ConfirmDelete } = await load('TestDataAdmin.jsx', true),
    show = (items) => html(ConfirmDelete, { items, days: 30, onDelete: nothing, onClose: nothing });
  const page = show([
    item({ includes: [{ name: 'uploaded file', count: 2 }] }),
    item({ id: 'b', blockers: ['It is a real payment.'] })
  ]);
  assert.match(page, /Delete 1 test record\?/);
  assert.match(page, /Also goes: 2 uploaded files/);
  assert.match(page, /Not deleted:.*It is a real payment\./s);
  assert.match(page, /<button class="btn test-data-danger" disabled="">Delete/);
  const kept = show([item({ blockers: ['It is a real payment.'] })]);
  assert.match(kept, /These records are kept/);
  assert.doesNotMatch(kept, /Type DELETE/);
});
test('the go-live lock says what it does before and after', async () => {
  const { GoLive, BinList } = await load('TestDataAdmin.jsx', true);
  assert.match(html(GoLive, { liveAt: null }), /This cannot be undone/);
  const live = html(GoLive, { liveAt: '2027-01-05T21:00:00Z' });
  assert.match(live, /went live on 6 Jan 2027/);
  assert.doesNotMatch(live, /<button/);
  assert.match(html(BinList, { items: [] }), /The bin is empty/);
});
