import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const indexHtml = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const mobileMenuCss = fs.readFileSync(path.join(dir, 'mobile-menu.css'), 'utf8');

test('Support MWA | Donate dropdown stays right-aligned on desktop in index.html', () => {
  assert.match(indexHtml, /id="mwa-support-menu"/);
  assert.match(indexHtml, /class="mwa-support-options"/);
  assert.match(indexHtml, /\.mwa-support-options\{[^}]*right:0;/);
});

test('Support MWA | Donate dropdown centers and clamps within viewport at <=1199px (#133)', () => {
  const mobileMediaMatch = mobileMenuCss.match(/@media\(max-width:1199px\)\{([\s\S]*)\}\s*@media/m);
  assert.ok(mobileMediaMatch, 'Expected @media(max-width:1199px) block in mobile-menu.css');
  const mobileBlock = mobileMediaMatch[1];

  const ruleMatch = mobileBlock.match(/\.garden \.mwa-support-options\{([^}]+)\}/);
  assert.ok(
    ruleMatch,
    'Expected .garden .mwa-support-options rule inside @media(max-width:1199px)'
  );
  const declarations = ruleMatch[1];

  assert.match(declarations, /left:50%/);
  assert.match(declarations, /right:auto/);
  assert.match(declarations, /transform:translateX\(-50%\)/);
  assert.match(declarations, /width:min\(320px,calc\(100vw - 28px\)\)/);
  assert.match(declarations, /max-width:calc\(100vw - 28px\)/);
  assert.match(declarations, /box-sizing:border-box/);
});
