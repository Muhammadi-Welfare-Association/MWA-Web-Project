import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({
  entryPoints: [path.join(here, 'membership-page.js')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  loader: { '.css': 'empty' }
});
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
const P = module.exports;
const rules = await build({
  entryPoints: [path.join(here, 'membership-join-rules.js')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm'
});
const { JOIN_RULES } = await import(
  'data:text/javascript,' + encodeURIComponent(rules.outputFiles[0].text)
);

test('the page says who can join, how to join and links to the application', () => {
  const html = P.pageMarkup();
  for (const rule of JOIN_RULES) assert.ok(html.includes(rule.summary), rule.key);
  for (const step of P.STEPS) assert.ok(html.includes(step));
  assert.equal(html.match(/href="\/my-mwa\?view=application"/g).length, 2);
  // Benefits stay hidden until the public information arrives with at least one.
  assert.match(html, /class="membership-page-benefits"[^>]*hidden/);
});
test('who can join uses the same rules the application asks applicants to declare', () => {
  assert.deepEqual(
    JOIN_RULES.map((r) => r.key),
    ['adult', 'nswResident', 'faith', 'constitution']
  );
  const { DECLARATIONS } = createRequire(import.meta.url)(
    '../functions/membership-application-form.js'
  );
  for (const rule of JOIN_RULES) assert.ok(DECLARATIONS.includes(rule.key), rule.key);
});
test('fees show the annual fee, the joining fee only above $0, and a fallback', () => {
  assert.deepEqual(P.feeLines({ annualFeeCents: 14000, joiningFeeCents: 0 }), [
    'Annual membership fee: $140.',
    P.YEAR_LINE,
    'Fees are paid after your application is approved.'
  ]);
  assert.deepEqual(P.feeLines({ annualFeeCents: 14050, joiningFeeCents: 2500 }).slice(0, 2), [
    'Annual membership fee: $140.50.',
    'Joining fee, paid once when you first join: $25.'
  ]);
  for (const bad of [null, undefined, {}, { annualFeeCents: -1, joiningFeeCents: 0 }])
    assert.deepEqual(P.feeLines(bad), [P.FEE_FALLBACK, P.YEAR_LINE]);
});
test('only well-formed benefits are shown', () => {
  assert.deepEqual(P.benefitItems(null), []);
  assert.deepEqual(P.benefitItems({ benefits: 'x' }), []);
  assert.deepEqual(
    P.benefitItems({
      benefits: [
        { title: 'Vote', description: 'At general meetings.' },
        { title: ' ', description: 'x' },
        { title: 'No description' },
        { title: 'x'.repeat(121), description: 'Too long' }
      ]
    }),
    [{ title: 'Vote', description: 'At general meetings.' }]
  );
});
