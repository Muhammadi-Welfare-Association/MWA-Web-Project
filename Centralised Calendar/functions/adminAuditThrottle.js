const { createHash } = require('node:crypto');
const { auditEntry } = require('./auditModel');

const SIGNIN_DENIED_THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const THROTTLE_COLLECTION = '_adminAuditThrottle';

function signinDeniedThrottleKey(identity, reason) {
  const normId = String(identity || '')
    .trim()
    .toLowerCase();
  const normReason = String(reason || '')
    .trim()
    .toLowerCase();
  return createHash('sha256').update(`${normId}|${normReason}`).digest('hex');
}

/**
 * Transactionally deduplicates `admin.signin_denied` audit writes per (identity, reason)
 * within a cooldown window so repeated unauthorized sign-in loops cannot flood `auditLog`.
 * Tracks suppressed attempts and reports `suppressedSinceLastLog` on the next emitted log.
 */
async function recordThrottledSigninDenied({
  db,
  identity,
  reason,
  userId = null,
  userEmail = '',
  nowMs = Date.now(),
  windowMs = SIGNIN_DENIED_THROTTLE_WINDOW_MS
}) {
  const key = signinDeniedThrottleKey(identity, reason);
  const throttleRef = db.collection(THROTTLE_COLLECTION).doc(key);
  const auditRef = db.collection('auditLog').doc();
  const normalizedReason = String(reason || 'not-listed');

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(throttleRef);
    const data = snap.exists ? snap.data() || {} : null;
    const lastLoggedAtMs = Number(data?.lastLoggedAtMs || 0);

    if (data && Number.isFinite(lastLoggedAtMs) && nowMs - lastLoggedAtMs < windowMs) {
      const nextSuppressed = Number(data.suppressedCount || 0) + 1;
      tx.set(
        throttleRef,
        {
          lastLoggedAtMs,
          suppressedCount: nextSuppressed,
          lastSuppressedAtMs: nowMs,
          reason: normalizedReason,
          expiresAt: new Date(nowMs + windowMs * 2)
        },
        { merge: true }
      );
      return { logged: false, suppressedCount: nextSuppressed };
    }

    const suppressedSinceLastLog = data ? Number(data.suppressedCount || 0) : 0;
    const note =
      suppressedSinceLastLog > 0
        ? `${normalizedReason} (${suppressedSinceLastLog} repeated attempt(s) suppressed in prior window)`
        : normalizedReason;

    tx.set(throttleRef, {
      lastLoggedAtMs: nowMs,
      suppressedCount: 0,
      lastSuppressedAtMs: null,
      reason: normalizedReason,
      expiresAt: new Date(nowMs + windowMs * 2)
    });

    tx.set(
      auditRef,
      auditEntry(
        {
          entityType: 'admin',
          entityId: identity,
          action: 'admin.signin_denied',
          userId,
          userEmail,
          note,
          ...(suppressedSinceLastLog > 0 ? { diff: { suppressedSinceLastLog } } : {})
        },
        new Date(nowMs).toISOString()
      )
    );

    return { logged: true, suppressedSinceLastLog };
  });
}

module.exports = {
  SIGNIN_DENIED_THROTTLE_WINDOW_MS,
  THROTTLE_COLLECTION,
  signinDeniedThrottleKey,
  recordThrottledSigninDenied
};
