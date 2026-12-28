'use strict';
// Staged Firebase App Check for public Website endpoints (Issue #58).
// Each area reads MWA_APPCHECK_<AREA>_MODE: off | monitor (default) | enforce.
// monitor verifies and logs the outcome but never blocks; enforce rejects a missing or invalid token.
// Logs carry only the area, endpoint, mode and outcome — never tokens, IPs or form data.
const MODES = new Set(['off', 'monitor', 'enforce']);
const AREAS = Object.freeze([
  'ENQUIRIES',
  'REGISTRATIONS',
  'NIAZ',
  'DONATIONS',
  'RECITERS',
  'VOLUNTEERS'
]);
const REFRESH_MESSAGE = 'Refresh the page and try again with the MWA security check enabled.';

function appCheckMode(area, env = process.env) {
  const value = String(env[`MWA_APPCHECK_${area}_MODE`] || 'monitor')
    .trim()
    .toLowerCase();
  return MODES.has(value) ? value : 'monitor';
}

async function checkAppCheck(req, { area, endpoint, env = process.env, verifyToken, log } = {}) {
  const mode = appCheckMode(area, env);
  if (mode === 'off') return { allowed: true, mode, outcome: 'skipped' };
  const token = String(req.get?.('X-Firebase-AppCheck') || '').trim();
  let outcome = 'pass';
  if (!token) outcome = 'missing';
  else {
    try {
      await (
        verifyToken || ((t) => require('firebase-admin/app-check').getAppCheck().verifyToken(t))
      )(token);
    } catch {
      outcome = 'invalid';
    }
  }
  const allowed = outcome === 'pass' || mode === 'monitor';
  (log || ((entry) => require('firebase-functions/logger').info('app-check', entry)))({
    area,
    endpoint,
    mode,
    outcome,
    allowed
  });
  return { allowed, mode, outcome };
}

// Throws the caller's fault(401) when the area enforces App Check and the token fails.
async function requireAppCheck(req, area, endpoint, fault, options = {}) {
  const result = await checkAppCheck(req, { ...options, area, endpoint });
  if (!result.allowed) throw fault(401, REFRESH_MESSAGE);
  return result;
}

module.exports = { AREAS, REFRESH_MESSAGE, appCheckMode, checkAppCheck, requireAppCheck };
