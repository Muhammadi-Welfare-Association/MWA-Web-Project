'use strict';

// Static Cutover Parity, Security Invariants & Pre-Flight Verifier Tests (#193 / VS-20).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

async function loadVerifier() {
  const scriptUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts/verify-expenses-cutover.mjs')).href;
  return import(scriptUrl);
}

test('VS-20 cutover pre-flight verifier passes 100% for UAT target while keeping production live gate locked OFF', async () => {
  const { evaluateExpensesCutoverReadiness } = await loadVerifier();
  const uatReport = evaluateExpensesCutoverReadiness({ target: 'uat', root: REPO_ROOT });

  assert.equal(
    uatReport.ready,
    true,
    `Expected UAT cutover readiness to pass, got failures: ${JSON.stringify(
      uatReport.checks.filter((c) => c.status !== 'pass')
    )}`
  );
  assert.equal(uatReport.failedCount, 0);
  assert.equal(uatReport.totalCount, 9);

  // Production target must flag ONLY admin-modules-gate while expenses.live remains false.
  const prodReport = evaluateExpensesCutoverReadiness({ target: 'production', root: REPO_ROOT });
  const failedIds = prodReport.checks.filter((c) => c.status !== 'pass').map((c) => c.id);
  assert.deepEqual(
    failedIds,
    ['admin-modules-gate'],
    'While awaiting formal MWA cutover approval, only expenses.live === false should hold the production gate'
  );
});

test('VS-20 cutover verifier rejects unsupported target values', async () => {
  const { evaluateExpensesCutoverReadiness } = await loadVerifier();
  assert.throws(
    () => evaluateExpensesCutoverReadiness({ target: 'staging', root: REPO_ROOT }),
    /Expected "uat" or "production"/
  );
});
