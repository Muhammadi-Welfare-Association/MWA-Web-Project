import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, '..', '..');

test('index.html openModal and gallery preview use safe DOM construction without innerHTML/outerHTML', () => {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /function openModal\(nodes\)\{[^}]*body\.replaceChildren\(/);
  assert.doesNotMatch(html, /body\.innerHTML\s*=/);
  assert.doesNotMatch(html, /outerHTML/);
  assert.match(html, /artSrc\.cloneNode\(true\)/);
});

test('service-pages.js validates photo URLs via mwaSafePhotoUrl/allowlist and validates mailto emails', () => {
  const src = fs.readFileSync(path.join(dir, 'service-pages.js'), 'utf8');
  assert.match(src, /window\.mwaSafePhotoUrl/);
  assert.match(src, /parsed\.protocol === 'https:'/);
  assert.match(src, /image\.src = safePhoto/);
  assert.match(src, /email\.removeAttribute\('href'\)/);
});

test('EnquiriesPage.jsx validates thread.email before building mailto href', () => {
  const src = fs.readFileSync(path.join(dir, 'EnquiriesPage.jsx'), 'utf8');
  assert.match(src, /export function safeMailtoHref\(value\)/);
  assert.match(src, /safeMailtoHref\(thread\.email\)/);
  assert.doesNotMatch(src, /href=\{'mailto:' \+ thread\.email\}/);
});

test('SocialModeration.jsx enforces strict https URL validation on source and post links', () => {
  const src = fs.readFileSync(
    path.join(repoRoot, 'Centralised Calendar', 'src', 'components', 'SocialModeration.jsx'),
    'utf8'
  );
  assert.match(src, /export function safeHttpsUrl\(value\)/);
  assert.match(src, /parsed\.protocol === 'https:'/);
  assert.match(src, /const sourceHref = safeHttpsUrl\(source\.url\)/);
  assert.match(src, /const postHref = safeHttpsUrl\(post\.url\)/);
  assert.doesNotMatch(src, /href=\{source\.url\}/);
  assert.doesNotMatch(src, /href=\{post\.url\}/);
});
