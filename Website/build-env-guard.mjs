// Fails a production build that would silently ship without an explicit feature-flag decision.
// A build is "production" when it targets the canonical Firebase project; synthetic demo-mwa
// (CI/test) and other builds only warn.
export const CANONICAL_PROJECT_ID = 'project-7a4fb531-414f-4ade-88e';
export const EXPLICIT_FLAGS = Object.freeze(['VITE_MWA_AI_ENABLED']);

export function checkBuildEnv(env = {}) {
  const production = String(env.VITE_FIREBASE_PROJECT_ID || '').trim() === CANONICAL_PROJECT_ID;
  const errors = [],
    warnings = [];
  for (const key of EXPLICIT_FLAGS) {
    const value = String(env[key] ?? '').trim();
    if (value === 'true' || value === 'false') continue;
    const message =
      `${key} must be set to "true" or "false" (found ${value ? `"${value}"` : 'nothing'}). ` +
      'Add it to Website/.env.local — see Website/.env.example; scripts/setup-env.mjs preserves it.';
    (production ? errors : warnings).push(message);
  }
  return { production, errors, warnings };
}
