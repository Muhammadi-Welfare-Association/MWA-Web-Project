import './sync-ai-calendar.mjs';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkBuildEnv } from './build-env-guard.mjs';
const root = path.dirname(fileURLToPath(import.meta.url));
const calendar = existsSync(path.join(root, 'calendar-app/src'))
  ? path.join(root, 'calendar-app')
  : path.resolve(root, '../Centralised Calendar');
const vite = path.join(root, 'node_modules/vite/bin/vite.js');
// Same env files Vite reads for both bundles (envDir is the Website folder).
const { loadEnv } = await import('vite');
const guard = checkBuildEnv({ ...loadEnv('production', root, 'VITE_'), ...pickVite(process.env) });
for (const warning of guard.warnings) console.warn(`[build] Warning: ${warning}`);
if (guard.errors.length) {
  for (const error of guard.errors) console.error(`[build] Error: ${error}`);
  process.exit(1);
}
function pickVite(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('VITE_')));
}
const calendarConfig = path.join(root, 'calendar.vite.config.js');
for (const [cwd, args] of [
  [root, ['build']],
  [
    root,
    [
      'build',
      '--config',
      calendarConfig,
      '--base=/calendar-app/',
      '--outDir',
      path.join(root, 'dist/calendar-app')
    ]
  ]
]) {
  const result = spawnSync(process.execPath, [vite, ...args], {
    cwd,
    stdio: 'inherit',
    env: process.env
  });
  if (result.status !== 0) process.exit(result.status || 1);
}

// Parse actual output as well as trusting the bundler: catch minifier/hoisting collisions.
for (const file of readdirSync(path.join(root, 'dist'), { recursive: true }).filter((f) =>
  f.endsWith('.js')
)) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, 'dist', file)], {
    cwd: root,
    stdio: 'inherit'
  });
  if (result.status !== 0) process.exit(result.status || 1);
}
