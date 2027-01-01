import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { numberIn, safeReference, searchBoard } from './aalim-board.mjs';
import { createChatStore, taqleedFrom } from './mwa-assistant-session.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)),
  require = createRequire(import.meta.url);
async function load(entry) {
  const built = await build({
    entryPoints: [path.join(here, entry)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'fixture',
        setup(b) {
          b.onResolve({ filter: /^@calendar\// }, (a) => ({ path: a.path, namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const firebaseConfig={}, appCheck=null;',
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
const item = (over = {}) => ({
  number: 1001,
  question: 'May I pray on a plane?',
  answer: 'Sample <b>answer</b>.\nSecond line.',
  topic: 'Prayer',
  scholar: 'Ayatullah Sistani',
  reference: '',
  publishedAt: '2027-01-01T01:00:00Z',
  askedAt: '2026-12-30T01:00:00Z',
  deleteAfter: '2027-03-30T01:00:00Z',
  followsSistani: false,
  revision: 0,
  ...over
});
const urdu = item({ number: 1002, question: 'کیا مچھلی حلال ہے؟', topic: 'Food', answer: 'x' });
const html = (type, props) => renderToStaticMarkup(React.createElement(type, props));
test('the board is searched by words in either language, by topic, or by number', () => {
  const items = [item(), urdu],
    found = (...args) => searchBoard(items, ...args).map((i) => i.number);
  assert.deepEqual(found(''), [1001, 1002]);
  assert.deepEqual(found('PLANE pray'), [1001]);
  assert.deepEqual(found('مچھلی'), [1002]);
  assert.deepEqual(found('', 'Food'), [1002]);
  assert.deepEqual(found('question 1002'), [1002]);
  assert.deepEqual(found('1003'), []);
  assert.equal(numberIn('pray 1001'), null);
  assert.equal(safeReference('javascript:alert(1)'), '');
});
test('an answer shows its number and whose ruling it follows, and never runs as code', async () => {
  const { BoardView } = await load('AalimBoard.jsx');
  const page = html(BoardView, { items: [item(), urdu], topics: ['Prayer', 'Food', 'Other'] });
  assert.match(page, /Question 1001/);
  assert.match(page, /According to Ayatullah Sistani/);
  assert(page.includes('&lt;b&gt;') && !page.includes('<b>answer'));
  assert(!page.includes('>Other<'), 'empty topics are not offered');
  const waiting = html(BoardView, { items: [item()], topics: [], initialQuery: '1009' });
  assert.match(waiting, /Question 1009 has no published answer/);
});
test('the Resident Aalim sees waiting questions with both choices; the public page has neither', async () => {
  const { DeskView, AnswerForm } = await load('AalimDesk.jsx');
  const data = {
    waiting: [item({ answer: undefined })],
    published: [urdu],
    off: [],
    topics: ['Prayer', 'Food']
  };
  const desk = html(DeskView, { data, busy: false, status: '', onChange: () => {} });
  assert.match(desk, /Waiting \(1\)/);
  assert.match(desk, /does not follow Ayatullah Sistani/);
  assert.match(desk, />Write an answer</);
  assert.match(desk, />Discard</);
  assert(!desk.includes('Super Admin'));
  const byAdmin = { ...data, waiting: [item({ changedBy: 'admin' })] };
  assert.match(html(DeskView, { data: byAdmin, status: '' }), /Last changed by the Super Admin/);
  const form = (live) => html(AnswerForm, { item: item(), topics: ['Prayer'], live });
  assert.match(form(false), /Save, keep private/);
  assert(!form(true).includes('keep private'), 'a public answer cannot be saved as private');
  const { BoardView } = await load('AalimBoard.jsx');
  const board = html(BoardView, { items: [item()], topics: [] });
  assert(!/Discard|Edit answer|Publish/.test(board));
});
test('the direct form asks for agreement and for no personal details', async () => {
  const { AskForm } = await load('AalimAsk.jsx');
  const page = html(AskForm, { onSent: () => {} });
  assert.match(page, /without my name/);
  assert(!/type="(?:email|tel)"/.test(page) && !/checked=""/.test(page));
});
test('the open question to the Aalim is kept in the chat, and an old one is never answered later', () => {
  const box = new Map(),
    store = createChatStore({
      getItem: (k) => box.get(k),
      setItem: (k, v) => box.set(k, v),
      removeItem: (k) => box.delete(k)
    });
  const open = { state: 'follows', step: 'send', question: 'May I pray on a plane?' };
  const offer = { role: 'model', text: 'Shall I?', taqleed: open };
  store.save('guest', [offer]);
  assert.deepEqual(taqleedFrom(store.load('guest')), open);
  const later = [offer, { role: 'user', text: 'Hello' }, { role: 'model', text: 'Welcome.' }];
  assert.deepEqual(taqleedFrom(later), { state: 'follows' });
});
test('the pages have their own addresses and the links wait for the switch', () => {
  const index = readFileSync(path.join(here, 'index.html'), 'utf8'),
    service = readFileSync(path.join(here, 'service-pages.js'), 'utf8');
  for (const route of ['/aalim-board', '/aalim-board/ask', '/aalim-board/answers'])
    assert(index.includes(`'${route}':`), route);
  assert.match(service, /service-board" hidden/);
  assert.match(service, /if \(!board\?\.enabled\) return;/);
});
