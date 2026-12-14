'use strict';
// Staged Firebase App Check for public Calendar callables (Issue #58).
// MWA_APPCHECK_CALENDAR_PUBLIC_MODE: off | monitor (default) | enforce.
// Callable App Check is verified by the Functions SDK: request.app is present only for a valid
// token, so monitor logs "pass" or "missing" (absent or invalid). Logs carry no request data.
const { HttpsError } = require('firebase-functions/v2/https');
const MODES = new Set(['off', 'monitor', 'enforce']);
const MESSAGE = 'Refresh the page and try again with the MWA security check enabled.';

function calendarPublicMode(env = process.env) {
  const value = String(env.MWA_APPCHECK_CALENDAR_PUBLIC_MODE || 'monitor')
    .trim()
    .toLowerCase();
  return MODES.has(value) ? value : 'monitor';
}

function checkPublicCallableAppCheck(request, endpoint, { env = process.env, log } = {}) {
  const mode = calendarPublicMode(env);
  if (mode === 'off') return { allowed: true, mode, outcome: 'skipped' };
  const outcome = request?.app?.appId ? 'pass' : 'missing';
  const allowed = outcome === 'pass' || mode === 'monitor';
  (log || ((entry) => require('firebase-functions/logger').info('app-check', entry)))({
    area: 'CALENDAR_PUBLIC',
    endpoint,
    mode,
    outcome,
    allowed
  });
  if (!allowed) throw new HttpsError('failed-precondition', MESSAGE);
  return { allowed, mode, outcome };
}

module.exports = { MESSAGE, calendarPublicMode, checkPublicCallableAppCheck };
