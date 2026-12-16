const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SIGNIN_DENIED_THROTTLE_WINDOW_MS,
  THROTTLE_COLLECTION,
  signinDeniedThrottleKey,
  recordThrottledSigninDenied
} = require('./adminAuditThrottle');

function createMockDb() {
  const docs = new Map();
  let autoId = 0;

  function docRef(path) {
    return {
      path,
      id: path.split('/').pop(),
      get: async () => ({
        exists: docs.has(path),
        data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined)
      })
    };
  }

  return {
    docs,
    collection: (name) => ({
      doc: (id) => docRef(`${name}/${id || 'auto-' + ++autoId}`)
    }),
    runTransaction: async (fn) => {
      const tx = {
        get: async (ref) => ref.get(),
        set: (ref, data, opts) => {
          if (opts?.merge && docs.has(ref.path)) {
            docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(data) });
          } else {
            docs.set(ref.path, structuredClone(data));
          }
        }
      };
      return fn(tx);
    }
  };
}

function auditEntries(db) {
  return [...db.docs.entries()].filter(([k]) => k.startsWith('auditLog/')).map(([, v]) => v);
}

test('recordThrottledSigninDenied logs first denial, suppresses repeats within window, and reports suppressed count after window', async () => {
  const db = createMockDb();
  const t0 = Date.parse('2026-12-16T04:00:00.000Z');

  const first = await recordThrottledSigninDenied({
    db,
    identity: 'intruder@example.com',
    reason: 'not-listed',
    userId: 'uid-1',
    userEmail: 'intruder@example.com',
    nowMs: t0
  });
  assert.deepEqual(first, { logged: true, suppressedSinceLastLog: 0 });
  assert.equal(auditEntries(db).length, 1);
  assert.equal(auditEntries(db)[0].action, 'admin.signin_denied');
  assert.equal(auditEntries(db)[0].note, 'not-listed');

  // Repeated attempts within the 15-minute window are suppressed.
  const second = await recordThrottledSigninDenied({
    db,
    identity: 'intruder@example.com',
    reason: 'not-listed',
    userId: 'uid-1',
    userEmail: 'intruder@example.com',
    nowMs: t0 + 60_000
  });
  const third = await recordThrottledSigninDenied({
    db,
    identity: 'intruder@example.com',
    reason: 'not-listed',
    userId: 'uid-1',
    userEmail: 'intruder@example.com',
    nowMs: t0 + 120_000
  });
  assert.deepEqual(second, { logged: false, suppressedCount: 1 });
  assert.deepEqual(third, { logged: false, suppressedCount: 2 });
  assert.equal(auditEntries(db).length, 1);

  // Different reason for same identity is tracked independently.
  const differentReason = await recordThrottledSigninDenied({
    db,
    identity: 'intruder@example.com',
    reason: 'expired',
    userId: 'uid-1',
    userEmail: 'intruder@example.com',
    nowMs: t0 + 125_000
  });
  assert.deepEqual(differentReason, { logged: true, suppressedSinceLastLog: 0 });
  assert.equal(auditEntries(db).length, 2);

  // After the window elapses, next denial logs and reports the 2 suppressed attempts.
  const afterWindow = await recordThrottledSigninDenied({
    db,
    identity: 'intruder@example.com',
    reason: 'not-listed',
    userId: 'uid-1',
    userEmail: 'intruder@example.com',
    nowMs: t0 + SIGNIN_DENIED_THROTTLE_WINDOW_MS + 1000
  });
  assert.deepEqual(afterWindow, { logged: true, suppressedSinceLastLog: 2 });
  const logs = auditEntries(db);
  assert.equal(logs.length, 3);
  assert.match(logs[2].note, /2 repeated attempt\(s\) suppressed/);
  assert.deepEqual(logs[2].diff, { suppressedSinceLastLog: 2 });

  const key = signinDeniedThrottleKey('intruder@example.com', 'not-listed');
  assert.equal(db.docs.get(`${THROTTLE_COLLECTION}/${key}`).suppressedCount, 0);
});
