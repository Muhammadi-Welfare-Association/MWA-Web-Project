const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { onCall: rawOnCall, HttpsError } = require('firebase-functions/v2/https');
const {
  MWA_ALLOWED_ORIGINS,
  REST_READ_LIMIT_MAX,
  REST_WRITE_LIMIT_MAX,
  allowedOriginsForEnv,
  callableCorsOrigins,
  createCalendarOnCall,
  resolveRestPostEventAuth,
  createRestCorsMiddleware,
  restRateLimitOptions,
  mapRestHttpsErrorCode,
  applyRestEventStatusDecision
} = require('./restSecurity');

function buildHarness({ env = {} } = {}) {
  let handlerHits = 0;
  const app = express();
  app.set('trust proxy', 1);
  app.use(createRestCorsMiddleware({ env }));
  app.use(express.json());

  const readLimiter = rateLimit(
    restRateLimitOptions({ limit: REST_READ_LIMIT_MAX, windowMs: 60_000 })
  );
  const writeLimiter = rateLimit(
    restRateLimitOptions({ limit: REST_WRITE_LIMIT_MAX, windowMs: 60_000 })
  );

  app.get('/v1/events', readLimiter, (_req, res) => {
    handlerHits += 1;
    res.json({ events: [] });
  });
  app.get('/v1/availability', readLimiter, (_req, res) => {
    handlerHits += 1;
    res.json({ busy: [] });
  });
  app.post('/v1/events', writeLimiter, (_req, res) => {
    handlerHits += 1;
    res.status(201).json({ id: 'evt_new' });
  });
  app.patch('/v1/events/:id/status', writeLimiter, (req, res) => {
    handlerHits += 1;
    res.json({ id: req.params.id, status: req.body?.status || 'confirmed' });
  });

  return { app, getHits: () => handlerHits };
}

async function withServer(app, fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('allowedOriginsForEnv includes localhost only when FUNCTIONS_EMULATOR is true', () => {
  const prod = allowedOriginsForEnv({});
  for (const origin of MWA_ALLOWED_ORIGINS) {
    assert.equal(prod.has(origin), true, `Expected ${origin} in prod allowlist`);
  }
  assert.equal(prod.has('http://localhost:5174'), false);
  assert.equal(prod.has('http://127.0.0.1:5000'), false);

  const emu = allowedOriginsForEnv({ FUNCTIONS_EMULATOR: 'true' });
  assert.equal(emu.has('http://localhost:5000'), true);
  assert.equal(emu.has('http://localhost:5173'), true);
  assert.equal(emu.has('http://localhost:5174'), true);
  assert.equal(emu.has('http://127.0.0.1:5174'), true);
  assert.equal(emu.has('http://localhost:9999'), false);
});

test('CORS middleware allows MWA web origins, blocks disallowed origins on preflight and mutations, and permits originless calls', async () => {
  const { app, getHits } = buildHarness({ env: {} });
  await withServer(app, async (baseUrl) => {
    for (const origin of [
      'https://muhammadiwelfare.org.au',
      'https://eventscalendar.muhammadiwelfare.org.au',
      'https://mwa-community-web.web.app',
      'https://project-7a4fb531-414f-4ade-88e.web.app'
    ]) {
      const preflight = await fetch(`${baseUrl}/v1/events`, {
        method: 'OPTIONS',
        headers: { Origin: origin }
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.match(preflight.headers.get('vary') || '', /Origin/i);
      assert.equal(preflight.headers.get('x-content-type-options'), 'nosniff');

      const getRes = await fetch(`${baseUrl}/v1/events`, {
        headers: { Origin: origin }
      });
      assert.equal(getRes.status, 200);
      assert.equal(getRes.headers.get('access-control-allow-origin'), origin);
    }

    // Disallowed third-party and localhost origins in production mode
    for (const badOrigin of [
      'https://evil.example',
      'https://muhammadiwelfare.org.au.evil.example',
      'http://localhost:5174'
    ]) {
      const badPreflight = await fetch(`${baseUrl}/v1/events`, {
        method: 'OPTIONS',
        headers: { Origin: badOrigin }
      });
      assert.equal(badPreflight.status, 403);
      assert.equal(badPreflight.headers.get('access-control-allow-origin'), null);

      const hitsBefore = getHits();
      const badPost = await fetch(`${baseUrl}/v1/events`, {
        method: 'POST',
        headers: { Origin: badOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Blocked' })
      });
      assert.equal(badPost.status, 403);
      assert.equal(badPost.headers.get('access-control-allow-origin'), null);

      const badPatch = await fetch(`${baseUrl}/v1/events/evt_1/status`, {
        method: 'PATCH',
        headers: { Origin: badOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'confirmed' })
      });
      assert.equal(badPatch.status, 403);
      assert.equal(badPatch.headers.get('access-control-allow-origin'), null);
      assert.equal(
        getHits(),
        hitsBefore,
        'Blocked cross-origin mutations must not reach route handlers'
      );

      const passiveGet = await fetch(`${baseUrl}/v1/events`, {
        headers: { Origin: badOrigin }
      });
      assert.equal(passiveGet.status, 200);
      assert.equal(passiveGet.headers.get('access-control-allow-origin'), null);
    }

    // Originless server-to-server callers continue to work without CORS headers
    const s2sPost = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Server call' })
    });
    assert.equal(s2sPost.status, 201);
    assert.equal(s2sPost.headers.get('access-control-allow-origin'), null);

    const originlessOptions = await fetch(`${baseUrl}/v1/events`, { method: 'OPTIONS' });
    assert.equal(originlessOptions.status, 403);
  });
});

test('CORS middleware allows localhost dev origins when FUNCTIONS_EMULATOR=true', async () => {
  const { app } = buildHarness({ env: { FUNCTIONS_EMULATOR: 'true' } });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5174',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5174');
  });
});

test('Route rate limiters enforce 60/min on GET routes and 15/min on POST/PATCH per client IP with HTTP 429', async () => {
  const { app, getHits } = buildHarness({ env: {} });
  await withServer(app, async (baseUrl) => {
    for (let i = 0; i < REST_WRITE_LIMIT_MAX; i += 1) {
      const ok = await fetch(`${baseUrl}/v1/events/evt_1/status`, {
        method: 'PATCH',
        headers: {
          'X-Forwarded-For': '203.0.113.10',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status: 'confirmed' })
      });
      assert.equal(ok.status, 200);
    }

    const hitsBeforeBlockedWrite = getHits();
    const blockedWrite = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: {
        'X-Forwarded-For': '203.0.113.10',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    assert.equal(blockedWrite.status, 429);
    const writeBody = await blockedWrite.json();
    assert.match(writeBody.error, /Too many requests/i);
    assert.equal(
      getHits(),
      hitsBeforeBlockedWrite,
      'Rate-limited request must short-circuit before handler'
    );

    // Independent client IP is unaffected
    const otherIpWrite = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: {
        'X-Forwarded-For': '203.0.113.11',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    assert.equal(otherIpWrite.status, 201);

    // Read tier allows 60/min and blocks the 61st with HTTP 429
    for (let i = 0; i < REST_READ_LIMIT_MAX; i += 1) {
      const path = i % 2 === 0 ? '/v1/events' : '/v1/availability';
      const ok = await fetch(`${baseUrl}${path}`, {
        headers: { 'X-Forwarded-For': '198.51.100.25' }
      });
      assert.equal(ok.status, 200);
    }
    const blockedRead = await fetch(`${baseUrl}/v1/availability`, {
      headers: { 'X-Forwarded-For': '198.51.100.25' }
    });
    assert.equal(blockedRead.status, 429);

    // Spoofing leftmost X-Forwarded-For hops must not bypass the rightmost GFE IP bucket
    for (let i = 0; i < REST_WRITE_LIMIT_MAX; i += 1) {
      const ok = await fetch(`${baseUrl}/v1/events`, {
        method: 'POST',
        headers: {
          'X-Forwarded-For': `192.0.2.${i + 1}, 203.0.113.77`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({})
      });
      assert.equal(ok.status, 201);
    }
    const spoofedBlocked = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: {
        'X-Forwarded-For': '192.0.2.250, 203.0.113.77',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    assert.equal(spoofedBlocked.status, 429);
  });
});

test('applyRestEventStatusDecision enforces audience/venue conflict parity, refreshes neighborhood, and clears conflicts on reject/cancel', async () => {
  const stored = {
    evt_1: {
      title: 'Evening Majlis',
      venueId: 'main-hall',
      audience: 'women',
      startAt: '2026-12-15T08:00:00.000Z',
      endAt: '2026-12-15T10:00:00.000Z',
      status: 'pending',
      visibility: 'public',
      hasConflict: true,
      conflictWith: ['evt_other']
    }
  };
  const refreshed = [];
  const audits = [];
  const overlapArgs = [];
  let nextOverlaps = [{ id: 'evt_2', reason: 'Existing booking at this venue' }];

  const db = {
    collection(name) {
      assert.equal(name, 'events');
      return {
        doc(id) {
          return {
            async get() {
              return {
                exists: Boolean(stored[id]),
                data: () => ({ ...stored[id] })
              };
            },
            async update(patch) {
              stored[id] = { ...stored[id], ...patch };
            }
          };
        }
      };
    }
  };
  const FieldValue = { serverTimestamp: () => 'SERVER_TS' };
  const sanitizeVisibility = (v) => (v === 'public' || v === 'private' ? v : null);
  const statuses = ['pending', 'confirmed', 'rejected', 'cancelled'];
  const admin = { uid: 'admin_1', email: 'admin@muhammadiwelfare.org.au' };

  const findOverlaps = async (...args) => {
    overlapArgs.push(args);
    return nextOverlaps;
  };
  const refreshConflictNeighborhood = async (changes) => {
    refreshed.push(changes);
  };
  const writeAudit = async (entry) => {
    audits.push(entry);
  };

  // 1. Confirming passes audience directly, records same-venue conflict, refreshes neighborhood, and audits
  const confirmed = await applyRestEventStatusDecision({
    eventId: 'evt_1',
    status: 'confirmed',
    visibility: undefined,
    note: 'Approved after review',
    admin,
    statuses,
    db,
    FieldValue,
    HttpsError,
    findOverlaps,
    sanitizeVisibility,
    refreshConflictNeighborhood,
    writeAudit
  });
  assert.deepEqual(confirmed, { id: 'evt_1', status: 'confirmed', hasConflict: true });
  assert.equal(overlapArgs[0][0], 'main-hall');
  assert.equal(overlapArgs[0][7], 'women', 'Must pass stored booking audience to findOverlaps');
  assert.deepEqual(stored.evt_1.conflictWith, ['evt_2']);
  assert.equal(stored.evt_1.visibility, 'public', 'Existing visibility preserved when omitted');
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0][0].after.status, 'confirmed');
  assert.equal(audits[0].action, 'status_confirmed');
  assert.deepEqual(audits[0].diff, { from: 'pending', to: 'confirmed' });

  // 2. Venue/audience availability policy conflict rejects with failed-precondition -> HTTP 409
  nextOverlaps = [{ id: 'evt_3', reason: 'Ladies Hall is reserved for women-only programmes.' }];
  await assert.rejects(
    applyRestEventStatusDecision({
      eventId: 'evt_1',
      status: 'confirmed',
      admin,
      statuses,
      db,
      FieldValue,
      HttpsError,
      findOverlaps,
      sanitizeVisibility,
      refreshConflictNeighborhood,
      writeAudit
    }),
    (err) => {
      assert.equal(err instanceof HttpsError, true);
      assert.equal(mapRestHttpsErrorCode(err.code, { conflictOnPrecondition: true }), 409);
      return true;
    }
  );

  // 3. Rejecting/cancelling clears stale conflict flags on the event and refreshes neighbors
  const cancelled = await applyRestEventStatusDecision({
    eventId: 'evt_1',
    status: 'cancelled',
    visibility: 'private',
    note: 'Cancelled by organiser',
    admin,
    statuses,
    db,
    FieldValue,
    HttpsError,
    findOverlaps,
    sanitizeVisibility,
    refreshConflictNeighborhood,
    writeAudit
  });
  assert.deepEqual(cancelled, { id: 'evt_1', status: 'cancelled', hasConflict: false });
  assert.equal(stored.evt_1.hasConflict, false);
  assert.deepEqual(stored.evt_1.conflictWith, []);
  assert.equal(stored.evt_1.visibility, 'private');
  assert.equal(refreshed.length, 2);
  assert.equal(refreshed[1][0].after.status, 'cancelled');

  // 4. Error code mapping covers 400, 404, and 429
  await assert.rejects(
    applyRestEventStatusDecision({
      eventId: 'evt_1',
      status: 'pending',
      admin,
      statuses,
      db,
      FieldValue,
      HttpsError,
      findOverlaps,
      sanitizeVisibility,
      refreshConflictNeighborhood,
      writeAudit
    }),
    (err) => mapRestHttpsErrorCode(err.code, { conflictOnPrecondition: true }) === 400
  );
  await assert.rejects(
    applyRestEventStatusDecision({
      eventId: 'evt_missing',
      status: 'rejected',
      admin,
      statuses,
      db,
      FieldValue,
      HttpsError,
      findOverlaps,
      sanitizeVisibility,
      refreshConflictNeighborhood,
      writeAudit
    }),
    (err) => mapRestHttpsErrorCode(err.code, { conflictOnPrecondition: true }) === 404
  );
  assert.equal(mapRestHttpsErrorCode('resource-exhausted', { conflictOnPrecondition: true }), 429);
});

test('createCalendarOnCall enforces MWA origin allowlist on callables and overrides cors: true', async () => {
  const captured = [];
  const fakeOnCall = (opts, handler) => {
    captured.push(opts);
    return handler;
  };
  const prodOnCall = createCalendarOnCall(fakeOnCall, { env: {} });
  prodOnCall(async () => ({ ok: true }));
  prodOnCall({ cors: true, timeoutSeconds: 120 }, async () => ({ ok: true }));

  assert.equal(captured.length, 2);
  assert.deepEqual(captured[0].cors, callableCorsOrigins({}));
  assert.deepEqual(captured[1].cors, callableCorsOrigins({}));
  assert.equal(captured[1].timeoutSeconds, 120);
  const prodCorsSet = new Set(captured[0].cors);
  assert.equal(prodCorsSet.has('https://muhammadiwelfare.org.au'), true);
  assert.equal(prodCorsSet.has('http://localhost:5174'), false);

  const emuCaptured = [];
  const emuOnCall = createCalendarOnCall(
    (opts, handler) => {
      emuCaptured.push(opts);
      return handler;
    },
    { env: { FUNCTIONS_EMULATOR: 'true' } }
  );
  emuOnCall(async () => ({ ok: true }));
  assert.equal(new Set(emuCaptured[0].cors).has('http://localhost:5174'), true);

  // Real firebase-functions v2 onCall HTTP preflight test
  const realWrapped = createCalendarOnCall(rawOnCall, { env: {} })(async () => ({ ok: true }));
  await withServer(realWrapped, async (baseUrl) => {
    const okPreflight = await fetch(baseUrl, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Access-Control-Request-Method': 'POST'
      }
    });
    assert.equal(
      okPreflight.headers.get('access-control-allow-origin'),
      'https://refreshed.muhammadiwelfare.org.au'
    );

    for (const blocked of ['https://evil.example', 'http://localhost:5174']) {
      const badPreflight = await fetch(baseUrl, {
        method: 'OPTIONS',
        headers: {
          Origin: blocked,
          'Access-Control-Request-Method': 'POST'
        }
      });
      assert.equal(
        badPreflight.headers.get('access-control-allow-origin'),
        null,
        `Disallowed origin ${blocked} must not receive ACAO header`
      );
    }
  });
});

test('Calendar callable source files never configure cors: true on onCall functions', () => {
  const indexSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(indexSrc, /const onCall = createCalendarOnCall\(rawOnCall\);/);
  for (const file of [
    'index.js',
    'auditedAdmin.js',
    'teamPermissions.js',
    'bookingEmailDecision.js'
  ]) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.equal(
      /onCall\(\s*\{[^}]*cors\s*:\s*true/.test(src),
      false,
      `${file} must not pass cors: true to onCall`
    );
  }
});

test('resolveRestPostEventAuth verifies bearer ID token at most once per request', async () => {
  const { resolveAuthenticatedBookingIdentity } = require('./bookingIdentity');

  // 1. No Authorization header -> 0 verifyIdToken calls
  let calls = 0;
  const anon = await resolveRestPostEventAuth(
    { headers: {} },
    {
      verifyIdToken: async () => {
        calls += 1;
        return {};
      },
      resolveAdmin: async () => null,
      resolveAuthenticatedBookingIdentity,
      HttpsError
    }
  );
  assert.equal(calls, 0);
  assert.equal(anon.admin, null);
  assert.equal(anon.identity.authenticated, false);

  // 2. Valid admin bearer token -> strictly 1 verifyIdToken call
  calls = 0;
  const adminRes = await resolveRestPostEventAuth(
    { headers: { authorization: 'Bearer valid-admin-jwt' } },
    {
      verifyIdToken: async (jwt, checkRevoked) => {
        calls += 1;
        assert.equal(jwt, 'valid-admin-jwt');
        assert.equal(checkRevoked, true);
        return {
          uid: 'admin-1',
          email: 'admin@muhammadiwelfare.org.au',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        };
      },
      resolveAdmin: async (uid, token, moduleId) => {
        assert.equal(uid, 'admin-1');
        assert.equal(moduleId, 'events-bookings');
        return { uid, email: token.email };
      },
      resolveAuthenticatedBookingIdentity,
      HttpsError
    }
  );
  assert.equal(calls, 1);
  assert.equal(adminRes.admin.uid, 'admin-1');
  assert.equal(adminRes.identity.authenticated, true);

  // 3. Valid non-admin bearer token -> strictly 1 verifyIdToken call, admin=null
  calls = 0;
  const memberRes = await resolveRestPostEventAuth(
    { headers: { authorization: 'Bearer valid-member-jwt' } },
    {
      verifyIdToken: async () => {
        calls += 1;
        return {
          uid: 'member-1',
          email: 'member@example.org',
          email_verified: true,
          firebase: { sign_in_provider: 'password' }
        };
      },
      resolveAdmin: async () => {
        throw new HttpsError('permission-denied', 'Not an admin');
      },
      resolveAuthenticatedBookingIdentity,
      HttpsError
    }
  );
  assert.equal(calls, 1);
  assert.equal(memberRes.admin, null);
  assert.equal(memberRes.identity.authenticated, true);
  assert.equal(memberRes.identity.email, 'member@example.org');

  // 4. Expired/invalid bearer token -> strictly 1 verifyIdToken call, throws unauthenticated
  calls = 0;
  await assert.rejects(
    resolveRestPostEventAuth(
      { headers: { authorization: 'Bearer expired-jwt' } },
      {
        verifyIdToken: async () => {
          calls += 1;
          throw new Error('Token expired');
        },
        resolveAdmin: async () => null,
        resolveAuthenticatedBookingIdentity,
        HttpsError
      }
    ),
    (err) => err instanceof HttpsError && err.code === 'unauthenticated'
  );
  assert.equal(calls, 1);
});
