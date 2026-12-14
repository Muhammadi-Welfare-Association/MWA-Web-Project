import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_PERSONAS,
  assertLocalEmulatorHost,
  buildAuthBatchPayload,
  buildSeedDocuments
} from './seed-local-emulators.mjs';

test('assertLocalEmulatorHost allows only 127.0.0.1 or localhost and blocks remote hosts', () => {
  assert.equal(assertLocalEmulatorHost('127.0.0.1:9099', 'Auth'), '127.0.0.1:9099');
  assert.equal(assertLocalEmulatorHost('localhost:8080', 'Firestore'), 'localhost:8080');
  assert.throws(
    () => assertLocalEmulatorHost('firestore.googleapis.com:443', 'Firestore'),
    /non-local host/
  );
  assert.throws(() => assertLocalEmulatorHost('192.168.1.10:8080', 'Firestore'), /non-local host/);
  assert.throws(() => assertLocalEmulatorHost('', 'Auth'), /non-local host/);
});

test('buildSeedDocuments seeds all 4 personas into adminAllowlist and _expensesUat_access cleanly', () => {
  assert.equal(LOCAL_PERSONAS.length, 4);
  const docs = buildSeedDocuments('2026-12-14T00:00:00.000Z');
  assert.equal(docs['users/local-super-admin'].role, 'admin');
  assert.equal(docs['adminAllowlist/admin@muhammadiwelfare.org.au'].uid, 'local-super-admin');
  assert.deepEqual(docs['_expensesUat_access/treasurer.local@mwa.test'].roles, ['treasurer']);
  assert.equal(docs['_expensesUat_access/volunteer.local@mwa.test'].status, 'active');
  assert.equal(docs['adminAllowlist/volunteer.local@mwa.test'], undefined);
  assert.equal(docs['_expensesUat_access/suspended.local@mwa.test'].status, 'suspended');
});

test('buildAuthBatchPayload attaches google.com providerUserInfo to every local persona', () => {
  const payload = buildAuthBatchPayload();
  assert.equal(payload.users.length, 4);
  for (const user of payload.users) {
    assert.equal(user.emailVerified, true);
    assert.equal(user.providerUserInfo[0].providerId, 'google.com');
    assert.equal(user.providerUserInfo[0].email, user.email);
  }
});
