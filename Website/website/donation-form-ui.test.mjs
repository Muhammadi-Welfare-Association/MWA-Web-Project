import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const indexHtml = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const polishCss = fs.readFileSync(path.join(dir, 'website-polish.css'), 'utf8');
const registrationsCss = fs.readFileSync(path.join(dir, 'registrations.css'), 'utf8');
const donationFieldsJs = fs.readFileSync(path.join(dir, 'donation-fields.js'), 'utf8');

test('Donation frequency selector uses compact 3-segment pill toggle with accessible radios (#136)', () => {
  const modeMatch = indexHtml.match(
    /<div class="donation-mode-cards">([\s\S]*?)<\/div><p id="donation-mode-help"/
  );
  assert.ok(modeMatch, 'Expected .donation-mode-cards followed by #donation-mode-help');
  const cardsHtml = modeMatch[1];

  assert.match(cardsHtml, /value="one_off" checked><span>One-off<\/span>/);
  assert.match(cardsHtml, /value="recurring_only"><span>Recurring<\/span>/);
  assert.match(cardsHtml, /value="both"><span>Both<\/span>/);
  assert.doesNotMatch(cardsHtml, /<small>/);

  assert.match(
    polishCss,
    /\.donation-mode-cards\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/
  );
  assert.match(
    polishCss,
    /\.donation-mode-cards label:has\(input:checked\)[^{]*\{[^}]*background:var\(--primary\)/
  );
  assert.match(
    polishCss,
    /\.donation-mode-cards input\{[^}]*position:absolute!important[^}]*opacity:0/
  );
});

test('Donation form flattens nested fieldsets while preserving semantic legend grouping (#136)', () => {
  assert.match(indexHtml, /<fieldset id="niaz-fields" class="donation-fund-details"/);
  assert.match(indexHtml, /<fieldset id="niaz-event-fields" class="donation-sub-group"/);
  assert.match(indexHtml, /<fieldset id="fitra-fields" class="donation-fund-details"/);
  assert.match(indexHtml, /<fieldset id="khums-fields" class="donation-fund-details"/);

  assert.match(polishCss, /\.donation-box fieldset\{border:0;border-radius:0;padding:0;/);
  assert.match(
    polishCss,
    /\.donation-box \.donation-fund-details\{[^}]*border:0;border-left:3px solid var\(--accent\)/
  );
  assert.match(
    polishCss,
    /\.donation-box \.donation-sub-group\{[^}]*border:0;border-top:1px solid var\(--line\)/
  );
});

test('Niaz event selection cards fix radio sizing and use theme tokens (#136)', () => {
  const niazLine = registrationsCss.split('\n').find((line) => line.includes('.niaz-event-option'));
  assert.ok(niazLine, 'Expected .niaz-event-option rules in registrations.css');

  assert.match(niazLine, /\.niaz-event-option\{[^}]*background:var\(--paper\)/);
  assert.match(niazLine, /\.niaz-event-option\{[^}]*border:1px solid var\(--line\)/);
  assert.match(
    niazLine,
    /\.niaz-event-option input\{[^}]*width:18px!important[^}]*height:18px!important[^}]*flex:0 0 18px[^}]*padding:0!important/
  );
  assert.doesNotMatch(niazLine, /#fff|rgba\(0,0,0,\.15\)/);
});

test('Niaz event loader auto-selects when exactly one confirmed event exists (#136)', () => {
  assert.match(donationFieldsJs, /const autoSelectSingle = d\.events\.length === 1;/);
  assert.match(donationFieldsJs, /if \(autoSelectSingle\) input\.checked = true;/);
  assert.match(donationFieldsJs, /1 event found and selected for this date\./);
});

test('Donation form enforces Law-of-Proximity vertical field spacing (#136)', () => {
  assert.match(polishCss, /\.donation-box label\[for\]\{margin:16px 0 6px\}/);
  assert.match(polishCss, /\.donation-box fieldset>legend\+label\[for\]\{margin-top:0\}/);
  assert.match(polishCss, /\.donation-box \.tiny\{margin:6px 0 0\}/);
});

test('Locked Event-specific Niaz donation mode renders prominent accessible info callout (#136)', () => {
  assert.match(indexHtml, /id="donation-mode-help" class="tiny"/);
  assert.match(
    indexHtml,
    /id="donation-mode-lock" class="donation-mode-lock" role="status" aria-live="polite" hidden/
  );
  assert.match(donationFieldsJs, /if \(lockNote\) lockNote\.hidden = !specific;/);
  assert.match(
    donationFieldsJs,
    /pill\.title = 'Event-specific Niaz donations are one-off only\.'/
  );
  assert.match(polishCss, /\.donation-mode-lock[^{]*\{[^}]*border-left:3px solid var\(--accent\)/);
});

test('iOS Safari date inputs are clamped to container width and left-aligned (#136)', () => {
  const dateRule = polishCss.match(/input\[type=date\]\{([^}]+)\}/);
  assert.ok(dateRule, 'Expected global input[type=date] rule in website-polish.css');
  const decls = dateRule[1];
  assert.match(decls, /width:100%/);
  assert.match(decls, /max-width:100%/);
  assert.match(decls, /min-width:0/);
  assert.match(decls, /-webkit-appearance:none/);
  assert.match(decls, /appearance:none/);
  assert.match(decls, /text-align:left/);
});

test('Empty Donation Form date inputs show Select date placeholder and calendar icon (#141)', () => {
  assert.match(
    indexHtml,
    /<span class="date-input-wrap" data-empty="true"><input id="niaz-date" type="date" required><span class="date-input-placeholder" aria-hidden="true">Select date<\/span>/
  );
  assert.match(
    indexHtml,
    /<span class="date-input-wrap" data-empty="true"><input id="recurring-first-date" type="date" required><span class="date-input-placeholder" aria-hidden="true">Select date<\/span>/
  );
  assert.match(
    polishCss,
    /\.date-input-wrap\[data-empty="true"\] input\[type=date\]:not\(:focus\)[^{]*\{color:transparent\}/
  );
  assert.match(polishCss, /\.date-input-placeholder\{[^}]*pointer-events:none/);
  assert.match(donationFieldsJs, /function syncDatePlaceholders\(\)/);
  assert.match(donationFieldsJs, /wrap\.dataset\.empty = String\(!input\.value\)/);
});

test('Membership Fee is a dropdown choice with its own fields, kept apart from donations (#220)', () => {
  const feeJs = fs.readFileSync(path.join(dir, 'membership-fee.js'), 'utf8'),
    donationsJs = fs.readFileSync(path.join(dir, 'donations.js'), 'utf8');
  // Hidden until released: the option is added only when the build flag is on.
  assert.doesNotMatch(indexHtml, /<option>Membership Fee<\/option>/);
  assert.match(feeJs, /VITE_MWA_MEMBERSHIP_FEE_ENABLED === 'true'/);
  assert.match(
    indexHtml,
    /<fieldset id="membership-fields" class="donation-fund-details" hidden disabled>/
  );
  // The amount is text from the membership record, never an input.
  assert.match(indexHtml, /<strong id="membership-amount"><\/strong>/);
  assert.doesNotMatch(indexHtml, /<input[^>]*id="membership-amount"/);
  // Donation choices disappear, and the donation checkout is never used for a fee.
  assert.match(donationFieldsJs, /toggle\('membership-fields', membership\)/);
  assert.match(donationFieldsJs, /toggle\('one-off-fields', !membership &&/);
  assert.ok(
    donationsJs.indexOf("=== 'Membership Fee') return") <
      donationsJs.indexOf("fetch('/api/donations/checkout'")
  );
  assert.doesNotMatch(feeJs, /api\/donations/);
});
