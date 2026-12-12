const test = require('node:test');
const assert = require('node:assert/strict');
const bookingVerification = require('./bookingVerification');
const {
  VERIFICATION_CONTACT_MAX,
  VERIFICATION_IP_MAX,
  VERIFICATION_GLOBAL_SHARDS,
  VERIFICATION_GLOBAL_SHARD_MAX,
  takeVerificationRateLimit
} = require('./verificationRateLimit');

class MockHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function createMockDb() {
  const store = new Map();
  let txCount = 0;

  return {
    store,
    getTxCount: () => txCount,
    collection(name) {
      return {
        doc(id) {
          return { path: `${name}/${id}` };
        }
      };
    },
    async runTransaction(fn) {
      txCount += 1;
      const pending = [];
      const tx = {
        async get(ref) {
          const data = store.get(ref.path);
          return {
            exists: data !== undefined,
            data: () => (data ? { ...data } : undefined)
          };
        },
        set(ref, value) {
          pending.push([ref.path, { ...value }]);
        }
      };
      await fn(tx);
      for (const [path, value] of pending) store.set(path, value);
    }
  };
}

const SECRET = 'a'.repeat(40);

test('takeVerificationRateLimit enforces per-contact limit without burning global quota on rejected attempts', async () => {
  const db = createMockDb();
  const now = 1_700_000_000_000;
  const globalShardPath = `_bookingVerificationRateLimits/${bookingVerification.rateLimitId(
    SECRET,
    'global',
    'shard-0'
  )}`;

  for (let i = 0; i < VERIFICATION_CONTACT_MAX; i += 1) {
    await takeVerificationRateLimit({
      db,
      secret: SECRET,
      contact: 'visitor@example.org',
      ip: '203.0.113.10',
      HttpsError: MockHttpsError,
      now,
      pickShard: () => 0
    });
  }

  assert.equal(db.store.get(globalShardPath).count, VERIFICATION_CONTACT_MAX);

  await assert.rejects(
    () =>
      takeVerificationRateLimit({
        db,
        secret: SECRET,
        contact: 'visitor@example.org',
        ip: '203.0.113.10',
        HttpsError: MockHttpsError,
        now,
        pickShard: () => 0
      }),
    (err) => err instanceof MockHttpsError && err.code === 'resource-exhausted'
  );

  // Rejected caller must NOT touch or increment the decoupled global shard
  assert.equal(db.store.get(globalShardPath).count, VERIFICATION_CONTACT_MAX);
});

test('takeVerificationRateLimit enforces per-IP limit across contacts without consuming global quota when blocked', async () => {
  const db = createMockDb();
  const now = 1_700_000_000_000;
  const globalShardPath = `_bookingVerificationRateLimits/${bookingVerification.rateLimitId(
    SECRET,
    'global',
    'shard-2'
  )}`;

  for (let i = 0; i < VERIFICATION_IP_MAX; i += 1) {
    await takeVerificationRateLimit({
      db,
      secret: SECRET,
      contact: `user${i}@example.org`,
      ip: '203.0.113.20',
      HttpsError: MockHttpsError,
      now,
      pickShard: () => 2
    });
  }

  assert.equal(db.store.get(globalShardPath).count, VERIFICATION_IP_MAX);

  await assert.rejects(
    () =>
      takeVerificationRateLimit({
        db,
        secret: SECRET,
        contact: 'another@example.org',
        ip: '203.0.113.20',
        HttpsError: MockHttpsError,
        now,
        pickShard: () => 2
      }),
    (err) => err instanceof MockHttpsError && err.code === 'resource-exhausted'
  );

  assert.equal(db.store.get(globalShardPath).count, VERIFICATION_IP_MAX);
});

test('takeVerificationRateLimit shards global safety cap across independent shards', async () => {
  const db = createMockDb();
  const now = 1_700_000_000_000;

  assert.equal(VERIFICATION_GLOBAL_SHARDS, 10);
  assert.equal(VERIFICATION_GLOBAL_SHARD_MAX, 50);

  // Fill shard 1 to a small custom cap of 2
  for (let i = 0; i < 2; i += 1) {
    await takeVerificationRateLimit({
      db,
      secret: SECRET,
      contact: `person${i}@example.org`,
      ip: `198.51.100.${i + 1}`,
      HttpsError: MockHttpsError,
      now,
      globalShardMax: 2,
      pickShard: () => 1
    });
  }

  // Shard 1 is now saturated
  await assert.rejects(
    () =>
      takeVerificationRateLimit({
        db,
        secret: SECRET,
        contact: 'person3@example.org',
        ip: '198.51.100.3',
        HttpsError: MockHttpsError,
        now,
        globalShardMax: 2,
        pickShard: () => 1
      }),
    (err) => err instanceof MockHttpsError && err.code === 'resource-exhausted'
  );

  // Another shard remains available
  await takeVerificationRateLimit({
    db,
    secret: SECRET,
    contact: 'person4@example.org',
    ip: '198.51.100.4',
    HttpsError: MockHttpsError,
    now,
    globalShardMax: 2,
    pickShard: () => 3
  });
});

test('takeVerificationRateLimit rejects missing/short HMAC secret with failed-precondition', async () => {
  const db = createMockDb();
  await assert.rejects(
    () =>
      takeVerificationRateLimit({
        db,
        secret: 'too-short',
        contact: 'visitor@example.org',
        ip: '203.0.113.10',
        HttpsError: MockHttpsError
      }),
    (err) => err instanceof MockHttpsError && err.code === 'failed-precondition'
  );
});
