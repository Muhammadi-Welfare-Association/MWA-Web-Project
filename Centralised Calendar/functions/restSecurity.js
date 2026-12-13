const { extractClientIp } = require('./clientIp');

const MWA_ALLOWED_ORIGINS = Object.freeze([
  'https://muhammadiwelfare.org.au',
  'https://www.muhammadiwelfare.org.au',
  'https://refreshed.muhammadiwelfare.org.au',
  'https://eventscalendar.muhammadiwelfare.org.au',
  'https://mwa-community-web.web.app',
  'https://mwa-community-web.firebaseapp.com',
  'https://project-7a4fb531-414f-4ade-88e.web.app',
  'https://project-7a4fb531-414f-4ade-88e.firebaseapp.com'
]);

const EMULATOR_LOCAL_ORIGINS = Object.freeze([
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174'
]);

const MUTATING_HTTP_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const REST_RATE_WINDOW_MS = 60 * 1000;
const REST_READ_LIMIT_MAX = 60;
const REST_WRITE_LIMIT_MAX = 15;

function allowedOriginsForEnv(env = process.env) {
  const origins = [...MWA_ALLOWED_ORIGINS];
  if (env && env.FUNCTIONS_EMULATOR === 'true') {
    origins.push(...EMULATOR_LOCAL_ORIGINS);
  }
  return new Set(origins);
}

function callableCorsOrigins(env = process.env) {
  return [...allowedOriginsForEnv(env)];
}

function createCalendarOnCall(baseOnCall, { env = process.env } = {}) {
  const allowedCors = callableCorsOrigins(env);
  return function calendarOnCall(optsOrHandler, maybeHandler) {
    if (typeof optsOrHandler === 'function') {
      return baseOnCall({ cors: allowedCors }, optsOrHandler);
    }
    return baseOnCall({ ...(optsOrHandler || {}), cors: allowedCors }, maybeHandler);
  };
}

async function resolveRestPostEventAuth(
  req,
  { verifyIdToken, resolveAdmin, resolveAuthenticatedBookingIdentity, HttpsError }
) {
  const header =
    typeof req?.get === 'function'
      ? req.get('Authorization') || ''
      : req?.headers?.authorization || '';
  const bearer = /^Bearer (.+)$/i.exec(header);
  if (!bearer) {
    return {
      admin: null,
      identity: { authenticated: false, method: null, uid: null, email: '', phone: '' }
    };
  }
  let token;
  try {
    token = await verifyIdToken(bearer[1], true);
  } catch {
    throw new HttpsError('unauthenticated', 'Your sign-in expired. Sign in again.');
  }
  let admin = null;
  try {
    admin = await resolveAdmin(token.uid, token, 'events-bookings');
  } catch {
    admin = null;
  }
  const identity = resolveAuthenticatedBookingIdentity({
    uid: token.uid,
    token
  });
  return { admin, identity };
}

function createRestCorsMiddleware({ env = process.env } = {}) {
  return function restCorsMiddleware(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.vary('Origin');

    const allowedList = [...allowedOriginsForEnv(env)];
    const rawOrigin = req.get('Origin');
    const matchedOrigin = rawOrigin
      ? allowedList.find((candidate) => candidate === rawOrigin) || null
      : null;

    if (matchedOrigin) {
      res.set('Access-Control-Allow-Origin', matchedOrigin);
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Firebase-AppCheck');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      if (matchedOrigin) return res.status(204).end();
      return res.status(403).json({ error: 'Request origin is not allowed.' });
    }

    if (rawOrigin && !matchedOrigin && MUTATING_HTTP_METHODS.has(req.method)) {
      return res.status(403).json({ error: 'Request origin is not allowed.' });
    }

    return next();
  };
}

function restRateLimitOptions({ limit, windowMs = REST_RATE_WINDOW_MS } = {}) {
  return {
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => extractClientIp(req),
    validate: { keyGeneratorIpFallback: false },
    message: { error: 'Too many requests. Please wait before trying again.' }
  };
}

function mapRestHttpsErrorCode(code, { conflictOnPrecondition = false } = {}) {
  if (code === 'failed-precondition') return conflictOnPrecondition ? 409 : 400;
  return (
    {
      'invalid-argument': 400,
      unauthenticated: 401,
      'permission-denied': 403,
      'not-found': 404,
      'already-exists': 409,
      aborted: 409,
      'resource-exhausted': 429
    }[code] || 500
  );
}

async function applyRestEventStatusDecision({
  eventId,
  status,
  visibility,
  note,
  admin,
  statuses,
  db,
  FieldValue,
  HttpsError,
  findOverlaps,
  sanitizeVisibility,
  refreshConflictNeighborhood,
  writeAudit
}) {
  if (!statuses.includes(status) || status === 'pending') {
    throw new HttpsError('invalid-argument', 'Invalid status.');
  }

  const ref = db.collection('events').doc(eventId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Not found');
  }
  const before = snap.data();

  let hasConflict = false;
  let conflictWith = [];
  if (status === 'confirmed') {
    const overlaps = await findOverlaps(
      before.venueId,
      before.startAt,
      before.endAt,
      eventId,
      undefined,
      undefined,
      undefined,
      before.audience
    );
    if (overlaps.some((overlap) => overlap.reason !== 'Existing booking at this venue')) {
      throw new HttpsError(
        'failed-precondition',
        'This booking conflicts with the venue availability policy.'
      );
    }
    hasConflict = overlaps.length > 0;
    conflictWith = overlaps.map((overlap) => overlap.id);
  }

  const patch = {
    status,
    hasConflict,
    conflictWith,
    decidedBy: admin.uid,
    decidedByEmail: admin.email,
    decidedAt: FieldValue.serverTimestamp(),
    decisionNote: note || '',
    updatedAt: FieldValue.serverTimestamp()
  };
  const explicitVisibility = sanitizeVisibility(visibility);
  if (explicitVisibility) patch.visibility = explicitVisibility;

  await ref.update(patch);
  await refreshConflictNeighborhood([{ id: eventId, before, after: { ...before, ...patch } }]);
  await writeAudit({
    entityType: 'event',
    entityId: eventId,
    action: `status_${status}`,
    userId: admin.uid,
    userEmail: admin.email,
    note: note || '',
    diff: { from: before.status, to: status }
  });

  return { id: eventId, status, hasConflict };
}

module.exports = {
  MWA_ALLOWED_ORIGINS,
  EMULATOR_LOCAL_ORIGINS,
  REST_RATE_WINDOW_MS,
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
};
