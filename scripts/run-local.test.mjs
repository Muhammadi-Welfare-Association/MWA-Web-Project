import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_MWA_DEV_PORTS,
  PROJECT_ID,
  buildTargetSpec,
  isSafeStoppableProcess
} from './run-local.mjs';

test('buildTargetSpec builds clean specs for emulators, expenses-api, and local', () => {
  const emu = buildTargetSpec('emulators', 'win32');
  assert.equal(emu.command, 'firebase.cmd');
  assert.ok(emu.args.includes(PROJECT_ID));
  assert.ok(emu.ports.includes(8080));
  assert.ok(emu.ports.includes(9099));
  assert.ok(emu.ports.includes(5001));

  const api = buildTargetSpec('expenses-api', 'linux');
  assert.equal(api.command, 'firebase');
  assert.equal(api.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
  assert.equal(api.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
  assert.deepEqual(api.ports, [5002]);

  const local = buildTargetSpec('local', 'win32');
  assert.equal(local.command, 'npm.cmd');
  assert.equal(local.env.VITE_USE_FIREBASE_EMULATORS, 'true');
  assert.deepEqual(local.ports, [5174]);

  assert.throws(() => buildTargetSpec('unknown'), /Unknown target/);
  assert.ok(ALL_MWA_DEV_PORTS.includes(8080));
  assert.ok(ALL_MWA_DEV_PORTS.includes(5174));
});

test('isSafeStoppableProcess matches only MWA Firebase/Vite Java and Node processes', () => {
  assert.equal(
    isSafeStoppableProcess({
      name: 'java.exe',
      commandLine:
        'java.exe -jar cloud-firestore-emulator-v1.22.0.jar --port 8080 --project_id ' + PROJECT_ID
    }),
    true
  );
  assert.equal(
    isSafeStoppableProcess({
      name: 'node.exe',
      commandLine:
        'node.exe D:\\Projects\\MWA-Web-Project\\Website\\node_modules\\vite\\bin\\vite.js'
    }),
    true
  );
  assert.equal(
    isSafeStoppableProcess({
      name: 'java.exe',
      commandLine: 'java.exe -jar unrelated-enterprise-app.jar'
    }),
    false
  );
  assert.equal(
    isSafeStoppableProcess({
      name: 'postgres.exe',
      commandLine: 'postgres.exe -D /data'
    }),
    false
  );
});
