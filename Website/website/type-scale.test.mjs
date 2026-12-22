import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('the site-wide type scale loads after the other shared styles (#376)', () => {
  const bridge = read('./firebase-bridge.jsx');
  const scale = bridge.indexOf("import './type-scale.css';");
  assert.ok(scale > 0, 'type-scale.css is imported');
  for (const css of ['firebase-website.css', 'website-polish.css', 'home-sections.css'])
    assert.ok(bridge.indexOf(`import './${css}';`) < scale, css + ' loads first');
});

test('the type scale never sets text below 12px and keeps headings above body text (#376)', () => {
  const css = read('./type-scale.css');
  for (const [, size] of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g))
    assert.ok(Number(size) >= 12, 'font-size ' + size + 'px is at least 12px');
  const px = (name) => Number(css.match(new RegExp(`--t-${name}:\\s*(\\d+)px`))[1]);
  assert.ok(px('sub') > px('body') && px('body') > px('label') && px('label') > px('small'));
  assert.ok(px('small') > px('eyebrow') && px('eyebrow') >= 12);
});
