import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANONICAL_PROJECT_ID, checkBuildEnv } from './build-env-guard.mjs';

test('production build for the canonical project fails without an explicit Khadim flag', () => {
  for (const value of [undefined, '', 'yes', 'TRUE']) {
    const r = checkBuildEnv({
      VITE_FIREBASE_PROJECT_ID: CANONICAL_PROJECT_ID,
      VITE_MWA_AI_ENABLED: value
    });
    assert.equal(r.production, true);
    assert.equal(r.errors.length, 1, String(value));
    assert.match(r.errors[0], /VITE_MWA_AI_ENABLED must be set to "true" or "false"/);
  }
});

test('explicit true or false passes for production', () => {
  for (const value of ['true', 'false', ' true ']) {
    const r = checkBuildEnv({
      VITE_FIREBASE_PROJECT_ID: CANONICAL_PROJECT_ID,
      VITE_MWA_AI_ENABLED: value
    });
    assert.deepEqual([r.errors, r.warnings], [[], []]);
  }
});

test('synthetic demo-mwa (CI/test) builds only warn', () => {
  const r = checkBuildEnv({ VITE_FIREBASE_PROJECT_ID: 'demo-mwa' });
  assert.equal(r.production, false);
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 1);
});
