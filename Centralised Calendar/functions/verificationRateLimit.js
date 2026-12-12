const { randomInt } = require('node:crypto');
const bookingVerification = require('./bookingVerification');

const VERIFICATION_WINDOW_MS = 15 * 60 * 1000;
const VERIFICATION_CONTACT_MAX = 3;
const VERIFICATION_IP_MAX = 10;
const VERIFICATION_GLOBAL_SHARDS = 10;
const VERIFICATION_GLOBAL_SHARD_MAX = 50;

async function runRateLimitBatch(db, limits, { now, windowMs, createExpiry }) {
  let blocked = false;
  await db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(limits.map((limit) => tx.get(limit.ref)));
    const windows = snapshots.map((snapshot, index) => {
      const current = snapshot.exists ? snapshot.data() : {};
      const active = Number(current.windowStartedAt) > now - windowMs;
      return {
        limit: limits[index],
        count: active ? Number(current.count) || 0 : 0,
        startedAt: active ? current.windowStartedAt : now
      };
    });
    if (windows.some((window) => window.count >= window.limit.max)) {
      blocked = true;
      return;
    }
    for (const window of windows) {
      tx.set(window.limit.ref, {
        count: window.count + 1,
        windowStartedAt: window.startedAt,
        expiresAt: createExpiry(now + windowMs)
      });
    }
  });
  return !blocked;
}

async function takeVerificationRateLimit({
  db,
  secret,
  contact,
  ip,
  HttpsError,
  Timestamp,
  now = Date.now(),
  windowMs = VERIFICATION_WINDOW_MS,
  contactMax = VERIFICATION_CONTACT_MAX,
  ipMax = VERIFICATION_IP_MAX,
  globalShards = VERIFICATION_GLOBAL_SHARDS,
  globalShardMax = VERIFICATION_GLOBAL_SHARD_MAX,
  pickShard = (count) => randomInt(0, count)
}) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new HttpsError('failed-precondition', 'Booking verification is not configured.');
  }

  const createExpiry = (ms) =>
    Timestamp && typeof Timestamp.fromMillis === 'function'
      ? Timestamp.fromMillis(ms)
      : new Date(ms);

  const callerLimits = [
    {
      ref: db
        .collection('_bookingVerificationRateLimits')
        .doc(bookingVerification.rateLimitId(secret, 'contact', contact)),
      max: contactMax
    },
    {
      ref: db
        .collection('_bookingVerificationRateLimits')
        .doc(bookingVerification.rateLimitId(secret, 'ip', ip)),
      max: ipMax
    }
  ];

  const callerAllowed = await runRateLimitBatch(db, callerLimits, {
    now,
    windowMs,
    createExpiry
  });
  if (!callerAllowed) {
    throw new HttpsError(
      'resource-exhausted',
      'Too many verification attempts. Please wait before trying again.'
    );
  }

  const shardCount = Math.max(1, Number(globalShards) || VERIFICATION_GLOBAL_SHARDS);
  const shardIndex = Math.abs(Number(pickShard(shardCount)) || 0) % shardCount;
  const globalLimits = [
    {
      ref: db
        .collection('_bookingVerificationRateLimits')
        .doc(bookingVerification.rateLimitId(secret, 'global', `shard-${shardIndex}`)),
      max: globalShardMax
    }
  ];

  const globalAllowed = await runRateLimitBatch(db, globalLimits, {
    now,
    windowMs,
    createExpiry
  });
  if (!globalAllowed) {
    throw new HttpsError(
      'resource-exhausted',
      'Verification is temporarily busy. Please wait a few minutes before trying again.'
    );
  }
}

module.exports = {
  VERIFICATION_WINDOW_MS,
  VERIFICATION_CONTACT_MAX,
  VERIFICATION_IP_MAX,
  VERIFICATION_GLOBAL_SHARDS,
  VERIFICATION_GLOBAL_SHARD_MAX,
  takeVerificationRateLimit
};
