// Runs before every hosting release. A build made without Website/.env.local still succeeds, but
// sign-in, events and bookings all fail on the live site, as happened on 27 December 2026.
import { readdirSync, readFileSync } from 'node:fs';
import console from 'node:console';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { CANONICAL_PROJECT_ID } from './build-env-guard.mjs';
export function releaseProblem(folder) {
  let scripts;
  try {
    scripts = readdirSync(folder)
      .filter((name) => name.endsWith('.js'))
      .map((name) => readFileSync(path.join(folder, name), 'utf8'));
  } catch {
    scripts = [];
  }
  if (!scripts.length) return 'There is no finished build. Run npm run build first.';
  const missing =
    !scripts.some((text) => text.includes(CANONICAL_PROJECT_ID)) ||
    scripts.some((text) => /\b(apiKey|authDomain|appId):(``|""|'')/.test(text));
  return missing
    ? 'This build has no Firebase settings. Copy .env.local into Website and Centralised Calendar, then build again.'
    : '';
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
  // The website and the calendar are two builds, and both need the settings.
  const problem =
    releaseProblem(path.join(dist, 'assets')) ||
    releaseProblem(path.join(dist, 'calendar-app', 'assets'));
  if (problem) {
    console.error('Release stopped. ' + problem);
    process.exit(1);
  }
}
