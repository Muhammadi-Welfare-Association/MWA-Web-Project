import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as G from '../guides/content.mjs';
import { GUIDE_ACCESS, guidesFor, searchGuides, words } from './help-access.mjs';
import { adminReturnTarget } from './admin-entry-route.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)),
  require = createRequire(import.meta.url),
  data = (audience) =>
    JSON.parse(readFileSync(path.join(G.paths.help, audience + '.json'), 'utf8')),
  guides = await G.readGuides(),
  approvals = G.readApprovals(),
  open = data('public'),
  officers = data('officers');

test('the Help Centre holds exactly the approved words, each audience apart', () => {
  for (const audience of ['public', 'officers'])
    assert.deepEqual(data(audience), G.forHelpCentre(guides, approvals, audience));
  assert(open.every((g) => guides.find((x) => x.id === g.id).audience === 'public'));
  assert(!open.some((g) => GUIDE_ACCESS[g.id]));
  assert.deepEqual(
    readdirSync(path.join(G.paths.help, 'screens')).sort(),
    G.helpPictures(guides, approvals)
  );
});
test('a draft or edited guide never appears', () => {
  const guide = guides[0],
    edited = { ...guide, pages: [...guide.pages, { title: 'New', body: '<p>New</p>' }] };
  assert.deepEqual(G.forHelpCentre([guide], {}, guide.audience), []);
  assert.deepEqual(G.forHelpCentre([edited], approvals, guide.audience), []);
});
test('the screen version changes no words and every picture and PDF exists', () => {
  for (const guide of [...open, ...officers]) {
    const source = guides.find((g) => g.id === guide.id);
    guide.pages.forEach((page, i) =>
      assert.equal(G.plain(page.body), G.plain(source.pages[i + 1].body))
    );
    assert(!/Contents|class="toc"/.test(guide.brief), guide.id);
    assert(existsSync(path.join(G.paths.published, guide.id + '.pdf')));
    for (const [, src] of JSON.stringify(guide).matchAll(/src=\\"([^"\\]+)\\"/g))
      assert(existsSync(path.join(here, 'public', src)), src);
  }
});
test('officers see only the guides of modules they can open; the Super Admin sees all', () => {
  const catalog = require('../functions/adminModules.json').modules.map((m) => m.id);
  assert.deepEqual(
    Object.keys(GUIDE_ACCESS).sort(),
    guides.filter((g) => g.audience === 'officers').map((g) => g.id)
  );
  for (const id of Object.values(GUIDE_ACCESS).flat()) assert(catalog.includes(id), id);
  const seen = (...modules) => guidesFor(officers, (id) => modules.includes(id)).map((g) => g.id);
  assert.deepEqual(seen(), []);
  assert.deepEqual(seen('gallery'), ['media']);
  assert.deepEqual(seen('niaz-read'), ['niaz-admin']);
  assert.deepEqual(seen('donations'), ['donations-admin']);
  assert.equal(seen(...catalog).length, officers.length);
  assert.deepEqual(
    guidesFor([{ id: 'unlisted' }], () => true),
    []
  );
});
test('search needs every word, ignores small words and finds the right page', () => {
  assert.equal(words('<p>A &amp;amp; B&nbsp;&amp;lt; <b>C</b></p>'), 'A &amp; B &lt; C');
  assert.deepEqual(searchGuides(open, '  '), []);
  assert.deepEqual(searchGuides(open, 'zzzqqq'), []);
  assert.equal(searchGuides(open, 'how do I register for saturday school')[0].guide.id, 'learning');
  assert.equal(searchGuides(officers, 'invite judge')[0].guide.id, 'competitions');
  assert(searchGuides(officers, 'send to list').some((r) => r.guide.id === 'tools'));
  assert(searchGuides(open, 'hall').every((r) => !/[<>]/.test(r.snippet)));
});
test('a signed-out officer returns to the guide they opened, and nowhere else', () => {
  for (const good of [
    '/admin-login?module=help-centre',
    '/admin-login?module=help-centre&guide=niaz-admin',
    '/admin-login?module=help-centre&guide=niaz-admin&page=3'
  ])
    assert.equal(adminReturnTarget(good), good);
  for (const bad of [
    '/admin-login?module=help-centre&guide=//evil.invalid',
    '/admin-login?module=help-centre&guide=a&next=/cms'
  ])
    assert.equal(adminReturnTarget(bad), null);
});
test('the pages render: public list, officer list, brief, detailed and a guide without access', async () => {
  const built = await build({
    entryPoints: [path.join(here, 'HelpCentre.jsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'calendar',
        setup(b) {
          b.onResolve({ filter: /^@calendar/ }, () => ({ path: 'x', namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const useAuth=()=>({}); export default ()=>null;',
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
  const link = (guide, page) => ({ href: `?guide=${guide || ''}&page=${page || 1}` }),
    show = (props, place) =>
      renderToStaticMarkup(
        React.createElement(module.exports.HelpView, {
          guides: open,
          link,
          place,
          query: '',
          setQuery() {},
          ...props
        })
      ),
    media = guidesFor(officers, (id) => id === 'gallery');
  const list = show({}, { guide: '', page: 1 });
  for (const guide of open) assert(list.includes(guide.name));
  assert(!list.includes('Niaz Administration'));
  const mine = show({ officers: media }, { guide: '', page: 1 });
  assert(mine.includes('Media Hub') && mine.includes('Donations'));
  assert(!mine.includes('Niaz Administration'));
  assert.match(show({ officers: media }, { guide: 'niaz-admin', page: 2 }), /do not have access/);
  assert.match(show({}, { guide: 'donations', page: 1 }), /Need more detail/);
  assert.match(show({}, { guide: 'donations', page: 2 }), /Choose what to support/);
  assert.match(show({}, { guide: 'donations', page: 99 }), /no such page/);
  assert.match(show({ query: 'zzzqqq' }, { guide: '', page: 1 }), /Nothing found/);
});
