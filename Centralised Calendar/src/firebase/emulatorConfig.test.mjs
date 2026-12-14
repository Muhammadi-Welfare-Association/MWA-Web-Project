import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMULATOR_HOSTS, shouldUseEmulators } from './emulatorConfig.mjs';

test('shouldUseEmulators requires BOTH DEV=true and VITE_USE_FIREBASE_EMULATORS=true', () => {
  assert.equal(shouldUseEmulators({ DEV: false, VITE_USE_FIREBASE_EMULATORS: 'true' }), false);
  assert.equal(shouldUseEmulators({ DEV: true, VITE_USE_FIREBASE_EMULATORS: 'false' }), false);
  assert.equal(shouldUseEmulators({ DEV: true }), false);
  assert.equal(shouldUseEmulators({}), false);
  assert.equal(shouldUseEmulators({ DEV: true, VITE_USE_FIREBASE_EMULATORS: 'true' }), true);
  assert.equal(EMULATOR_HOSTS.host, '127.0.0.1');
  assert.equal(EMULATOR_HOSTS.authPort, 9099);
  assert.equal(EMULATOR_HOSTS.firestorePort, 8080);
  assert.equal(EMULATOR_HOSTS.functionsPort, 5001);
});
