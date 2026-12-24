import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { facts, fileSize, safeDocument, searchDocuments } from './resource-format.mjs';
import { SISTANI_BOOKS } from './sistani-books.mjs';
import { adminReturnTarget } from './admin-entry-route.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)),
  require = createRequire(import.meta.url);
const doc = (over = {}) => ({
  id: 'a',
  title: 'MWA Constitution',
  description: 'How MWA is governed.',
  category: 'Governance',
  date: '2026-05-04',
  featured: true,
  href: '/documents/mwa-constitution.pdf',
  size: 370000,
  pages: 26,
  state: 'visible',
  revision: 3,
  version: 2,
  khadim: 'waiting',
  versions: [{ version: 1, fileName: 'old.pdf', uploadedAt: '2026-01-02T00:00:00Z', size: 10 }],
  ...over
});
const form = doc({
  id: 'b',
  title: 'Will Form',
  description: 'Prepare a Will.',
  category: 'Forms',
  featured: false,
  date: '',
  href: '/documents/will-form.pdf',
  versions: []
});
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
            contents: 'export const auth={currentUser:null};export default ()=>null;',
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
test('facts, search and links are plain and safe', () => {
  assert.equal(fileSize(500), '1 KB');
  assert.equal(fileSize(20 * 1024 * 1024), '20 MB');
  assert.equal(facts(doc()), 'PDF · 26 pages · 361 KB · 4 May 2026');
  assert.deepEqual(
    searchDocuments([form, doc()], 'mwa').map((d) => d.id),
    ['a']
  );
  assert.deepEqual(searchDocuments([form, doc()], 'will', 'Governance'), []);
  for (const bad of ['https://evil.invalid/a.pdf', '/documents/../x.pdf', 'javascript:1', null])
    assert.equal(safeDocument(bad), false);
  assert.equal(adminReturnTarget('/admin-login?module=resources'), '/admin-login?module=resources');
});
test('the public page groups documents by category and opens the PDF', async () => {
  const { ResourcesView } = await load('ResourcesPage.jsx');
  const page = html(ResourcesView, {
    documents: [doc(), form],
    categories: ['Governance', 'Policies', 'Forms']
  });
  assert.match(page, /<h2>Governance<\/h2>/);
  assert.match(page, /href="\/documents\/will-form\.pdf" target="_blank" rel="noopener"/);
  assert(!page.includes('Policies'), 'an empty category is not offered');
  assert.match(html(ResourcesView, { documents: [], categories: [] }), /href="\/#resources"/);
});
test('religious books open on Sistani.org and are never copies kept by MWA', async () => {
  const { ResourcesView, withBooks } = await load('ResourcesPage.jsx');
  assert.equal(SISTANI_BOOKS.length, 6);
  for (const book of SISTANI_BOOKS)
    assert.match(book.href, /^https:\/\/www\.sistani\.org\/english\/book\/\d+\/$/);
  assert.deepEqual(withBooks([]), []);
  const page = html(ResourcesView, {
    documents: withBooks([doc(), form]),
    categories: ['Governance', 'Forms', 'Religious']
  });
  assert.match(page, /<h2>Religious books<\/h2>/);
  assert.match(page, /Islamic Laws\..* Opens Sistani\.org\./);
  assert.equal(page.match(/Opens on Sistani\.org/g).length, 6);
  assert(!/sistani[^"]*\.pdf/i.test(page));
});
test('officers see only the buttons their access allows', async () => {
  const { LibraryView, TextReview, DocumentForm, fileProblem } = await load('ResourcesAdmin.jsx');
  const view = (access, documents = [doc(), form]) =>
    html(LibraryView, { library: { access, documents, starters: ['MWA Constitution'] } });
  const editor = view({ edit: true, approve: false }),
    approver = view({ edit: false, approve: true }),
    owner = view({ edit: true, approve: true });
  for (const word of [
    'Add a document',
    'Replace file',
    'Edit details',
    'Hide',
    'Use this version'
  ]) {
    assert(editor.includes(word), word);
    assert(!approver.includes(word), 'approver must not see ' + word);
    assert(owner.includes(word), word);
  }
  assert(!editor.includes('Khadim’s text') && approver.includes('Khadim’s text'));
  assert.match(view({ edit: true }, []), /Bring in the four documents/);
  assert(!view({ approve: true }, []).includes('Bring in'));
  const adding = html(DocumentForm, {
    mode: 'add',
    categories: ['Forms'],
    limits: { bytes: 20971520 }
  });
  assert.match(adding, /Everything here is public/);
  assert.match(adding, /MWA may publish this document/);
  const text = html(TextReview, {
    text: { title: 'X', text: '# 1 A\nWords', prepared: false },
    limit: 5
  });
  assert.match(text, /please check it/);
  assert.match(text, /too long for Khadim/);
  assert.match(
    html(TextReview, { text: { title: 'X', text: '' }, limit: 5 }),
    /probably because it is a scan/
  );
  assert.match(fileProblem({ name: 'a.docx', size: 1 }, 10), /PDF/);
  assert.match(fileProblem({ name: 'a.pdf', size: 99999999 }, 20971520), /20 MB or less/);
  assert.equal(fileProblem({ name: 'a.PDF', size: 1 }, 10), '');
});
test('the route is hidden from the home page and sent to the right service', () => {
  const page = readFileSync(path.join(here, 'index.html'), 'utf8');
  assert(page.includes('html[data-mwa-route="resources"] #main'));
  const { hosting } = JSON.parse(readFileSync(path.join(here, '../firebase.json'), 'utf8')),
    rules = hosting[0].rewrites.map((r) => r.source);
  for (const source of ['/api/resources', '/api/resources/**', '/documents/**'])
    assert(rules.indexOf(source) >= 0 && rules.indexOf(source) < rules.indexOf('/api/**'), source);
});
