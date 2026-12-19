import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const websiteFirebase = JSON.parse(
  readFileSync(new URL('../firebase.json', import.meta.url), 'utf8')
);
const calendarFirebase = JSON.parse(
  readFileSync(new URL('../../Centralised Calendar/firebase.json', import.meta.url), 'utf8')
);

function wildcardHeaders(hostingEntry) {
  const rule = (hostingEntry.headers || []).find((entry) => entry.source === '**');
  assert.ok(rule, 'Expected a wildcard "**" headers rule');
  return Object.fromEntries(rule.headers.map((h) => [h.key, h.value]));
}

function assertBaselineSecurityHeaders(headers, label, microphone = '()') {
  assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN', `${label}: X-Frame-Options`);
  assert.equal(
    headers['Strict-Transport-Security'],
    'max-age=31536000; includeSubDomains',
    `${label}: HSTS`
  );
  assert.equal(headers['X-Content-Type-Options'], 'nosniff', `${label}: nosniff`);
  assert.equal(
    headers['Referrer-Policy'],
    'strict-origin-when-cross-origin',
    `${label}: Referrer-Policy`
  );
  assert.equal(
    headers['Permissions-Policy'],
    `camera=(), microphone=${microphone}, geolocation=(), payment=()`,
    `${label}: Permissions-Policy`
  );
  const csp = headers['Content-Security-Policy'] || '';
  assert.match(csp, /frame-ancestors 'self'/, `${label}: CSP frame-ancestors`);
  assert.match(csp, /object-src 'none'/, `${label}: CSP object-src`);
  assert.match(csp, /base-uri 'self'/, `${label}: CSP base-uri`);
  assert.doesNotMatch(csp, /upgrade-insecure-requests/, `${label}: keep emulator HTTP compatible`);
}

test('Website hosting target emits baseline security headers and compatible CSP', () => {
  const site = websiteFirebase.hosting.find((entry) => entry.target === 'website');
  assert.ok(site);
  const headers = wildcardHeaders(site);
  assertBaselineSecurityHeaders(headers, 'Website/firebase.json [website]', '(self)'); // Khadim voice
  const csp = headers['Content-Security-Policy'];
  assert.match(csp, /frame-src 'self'[^;]*https:\/\/www\.youtube-nocookie\.com/);
  assert.match(csp, /connect-src 'self'[^;]*https:\/\/\*\.googleapis\.com/);
  assert.match(csp, /script-src 'self' 'unsafe-inline'[^;]*https:\/\/apis\.google\.com/);
  assert.match(csp, /form-action 'self' https:\/\/checkout\.stripe\.com/);
});

test('Calendar redirect hosting targets emit baseline security headers with strict CSP', () => {
  const websiteCal = websiteFirebase.hosting.find((entry) => entry.target === 'calendar');
  assert.ok(websiteCal);
  for (const [label, entry] of [
    ['Website/firebase.json [calendar]', websiteCal],
    ['Centralised Calendar/firebase.json', calendarFirebase.hosting]
  ]) {
    const headers = wildcardHeaders(entry);
    assertBaselineSecurityHeaders(headers, label);
    const csp = headers['Content-Security-Policy'];
    assert.match(csp, /script-src 'self'(?:;|$)/, `${label}: strict script-src`);
    assert.match(csp, /style-src 'self'(?:;|$)/, `${label}: strict style-src`);
    assert.doesNotMatch(csp, /'unsafe-inline'/, `${label}: no unsafe-inline on redirect`);
  }
});
