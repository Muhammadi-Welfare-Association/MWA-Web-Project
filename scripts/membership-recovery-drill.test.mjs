import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { argumentsFor, quoteShellPath, outputRoot } from './membership-recovery-drill.mjs';
const require = createRequire(import.meta.url),
  { guard } = require('../Website/functions/membership-recovery-fixture.js');
test('native recovery refuses real projects and missing/remote emulator endpoints before loading services', () => {
  const env = {
    GCLOUD_PROJECT: 'demo-mwa-backup-drill',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9197',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8187',
    FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9297'
  };
  assert.doesNotThrow(() => guard(env));
  for (const [key, value] of [
    ['GCLOUD_PROJECT', 'real-production-project'],
    ['FIREBASE_AUTH_EMULATOR_HOST', ''],
    ['FIRESTORE_EMULATOR_HOST', 'remote.invalid:8187'],
    ['FIREBASE_STORAGE_EMULATOR_HOST', ''],
    ['STORAGE_EMULATOR_HOST', 'https://storage.googleapis.com']
  ])
    assert.throws(() => guard({ ...env, [key]: value }));
});
test('native recovery argument and shell paths reject project overrides and shell substitution', () => {
  const cli = path.join(os.tmpdir(), 'firebase.js');
  assert.equal(argumentsFor(['--help']).help, true);
  assert.equal(argumentsFor(['--firebase-cli', cli]).cli, cli);
  assert.throws(() => argumentsFor(['--project', 'real-production-project']));
  assert.throws(() => argumentsFor(['--firebase-cli', 'relative.js']));
  assert.equal(
    quoteShellPath(path.join(os.tmpdir(), 'safe path.js')),
    '"' + path.join(os.tmpdir(), 'safe path.js') + '"'
  );
  for (const text of ['a$(secret).js', 'a`secret`.js', 'a%TOKEN%.js', 'a&secret.js'])
    assert.throws(() => quoteShellPath(path.join(os.tmpdir(), text)));
});
test('credential-bearing native exports cannot be placed in the repository', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  await assert.rejects(outputRoot(path.join(root, 'unsafe-native-export')), /Git checkout/);
  assert.ok(path.isAbsolute(await outputRoot(path.join(os.tmpdir(), 'mwa-safe-native-output'))));
});
