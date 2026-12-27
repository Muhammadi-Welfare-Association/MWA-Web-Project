import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { releaseProblem } from './check-release.mjs';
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

test('a website release without its Firebase settings is stopped', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'mwa-release-')),
    file = path.join(folder, 'firebaseConfig-x.js');
  try {
    assert.match(releaseProblem(folder), /no finished build/);
    assert.match(releaseProblem(path.join(folder, 'missing')), /no finished build/);
    // Exactly what went live on 27 December 2026.
    writeFileSync(file, 'var e={apiKey:``,authDomain:``,projectId:``,appId:``};');
    assert.match(releaseProblem(folder), /no Firebase settings/);
    writeFileSync(file, `var e={apiKey:\`\`,projectId:\`${CANONICAL_PROJECT_ID}\`};`);
    assert.match(releaseProblem(folder), /no Firebase settings/);
    writeFileSync(
      file,
      `var e={apiKey:\`k\`,authDomain:\`a\`,projectId:\`${CANONICAL_PROJECT_ID}\`,appId:\`i\`};`
    );
    assert.equal(releaseProblem(folder), '');
  } finally {
    rmSync(folder, { recursive: true });
  }
  const config = JSON.parse(readFileSync(new URL('./firebase.json', import.meta.url), 'utf8'));
  const site = config.hosting.find((item) => item.target === 'website');
  assert.deepEqual(site.predeploy, ['node check-release.mjs']);
});
test('every section that a menu links to stays in place while the page loads', () => {
  const script = readFileSync(new URL('./website/website-polish.js', import.meta.url), 'utf8');
  const listed = /\[([^\]]*)\]\.includes\(id\)/.exec(script)[1].match(/[\w-]+/g);
  for (const id of ['events', 'services', 'school', 'donate', 'contact'])
    assert(listed.includes(id));
});
