const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const {
  parseKeyRing,
  normalizeAustralianBsb,
  normalizeAustralianAccountNumber,
  maskBsb,
  maskAccountNumber,
  maskAccountHolder,
  volunteerPayeeId,
  encryptPayeeBankDetails,
  decryptPayeeBankDetails
} = require('./expensesPayeeVault');

const KEY_V1_HEX = randomBytes(32).toString('hex');
const KEY_V2_B64 = randomBytes(32).toString('base64');

test('parseKeyRing supports versioned rotation lists, fails closed in prod, and allows emulator fallback only when FUNCTIONS_EMULATOR=true', () => {
  const ring = parseKeyRing(`v2:${KEY_V2_B64},v1:${KEY_V1_HEX}`, {});
  assert.equal(ring.activeVersion, 2);
  assert.equal(ring.keys.size, 2);
  assert.equal(ring.keys.get(1).length, 32);
  assert.equal(ring.keys.get(2).length, 32);

  const single = parseKeyRing(KEY_V1_HEX, {});
  assert.equal(single.activeVersion, 1);

  assert.throws(
    () => parseKeyRing('', {}),
    (err) => err.status === 503 && err.code === 'payee-key-unavailable'
  );
  assert.throws(
    () => parseKeyRing('too-short', {}),
    (err) => err.status === 503 && err.code === 'payee-key-invalid'
  );

  const emuRing = parseKeyRing('', { FUNCTIONS_EMULATOR: 'true' });
  assert.equal(emuRing.activeVersion, 1);
  assert.equal(emuRing.keys.get(1).length, 32);
});

test('Australian BSB and account number normalization and masking enforce canonical formats', () => {
  assert.equal(normalizeAustralianBsb('062000'), '062-000');
  assert.equal(normalizeAustralianBsb(' 062-456 '), '062-456');
  assert.throws(
    () => normalizeAustralianBsb('12345'),
    (err) => err.status === 400
  );

  assert.equal(normalizeAustralianAccountNumber('1234 5678'), '12345678');
  assert.equal(normalizeAustralianAccountNumber('123456'), '123456');
  assert.throws(
    () => normalizeAustralianAccountNumber('1234'),
    (err) => err.status === 400
  );

  assert.equal(maskBsb('062-456'), '***-456');
  assert.equal(maskAccountNumber('12345678'), '****5678');
  assert.equal(maskAccountNumber('123456'), '****456');
  assert.equal(maskAccountHolder('Abul Hasan'), 'Ab** Ha***');
});

test('AES-256-GCM encrypts with active key version, decrypts across key rotation, and blocks AAD tampering', () => {
  const payeeId = volunteerPayeeId('Volunteer@MWA.Test');
  const v1Enc = encryptPayeeBankDetails(
    { accountHolder: 'Zainab Ali', bsb: '062-456', accountNumber: '12345678' },
    {
      payeeId,
      ownerType: 'volunteer',
      ownerId: 'volunteer@mwa.test',
      rawSecret: `v1:${KEY_V1_HEX}`,
      env: {}
    }
  );

  assert.equal(v1Enc.maskedBsb, '***-456');
  assert.equal(v1Enc.maskedAccountNumber, '****5678');
  assert.equal(v1Enc.encryptedPayload.algorithm, 'aes-256-gcm');
  assert.equal(v1Enc.encryptedPayload.keyVersion, 1);

  // Zero plaintext anywhere in the encrypted output
  const serialized = JSON.stringify(v1Enc);
  assert.doesNotMatch(serialized, /062-456/);
  assert.doesNotMatch(serialized, /12345678/);
  assert.doesNotMatch(serialized, /Zainab Ali/);

  // Decrypts cleanly after key rotation to v2 (with v1 still in ring)
  const decrypted = decryptPayeeBankDetails(v1Enc.encryptedPayload, {
    payeeId,
    ownerType: 'volunteer',
    ownerId: 'volunteer@mwa.test',
    rawSecret: `v2:${KEY_V2_B64},v1:${KEY_V1_HEX}`,
    env: {}
  });
  assert.deepEqual(decrypted, {
    accountHolder: 'Zainab Ali',
    bsb: '062-456',
    accountNumber: '12345678'
  });

  // Transplanting ciphertext to another payeeId fails GCM authentication
  assert.throws(() =>
    decryptPayeeBankDetails(v1Enc.encryptedPayload, {
      payeeId: volunteerPayeeId('other@mwa.test'),
      ownerType: 'volunteer',
      ownerId: 'volunteer@mwa.test',
      rawSecret: `v2:${KEY_V2_B64},v1:${KEY_V1_HEX}`,
      env: {}
    })
  );
});
