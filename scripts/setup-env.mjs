#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

export const CANONICAL_PROJECT_ID = 'project-7a4fb531-414f-4ade-88e';
export const CANONICAL_WEB_APP_NAME = 'central-cal';
export const TARGET_NODE_MAJOR = 22;
export const MIN_JAVA_MAJOR = 21;
export const FIREBASE_TOOLS_VERSION = 'v15.38.1';

export const FIREBASE_CLI_RELEASES = Object.freeze({
  win32: Object.freeze({
    asset: 'firebase-tools-win.exe',
    sha256: '4cb75573ba9baefd25fe3f90aedd52ca8f6a9b8dac76b67448c39bb5d3bb9320'
  }),
  linux: Object.freeze({
    asset: 'firebase-tools-linux',
    sha256: '46852e021161ae0207cd880c08b21cb312747522643b14fee4126b5810803428'
  }),
  darwin: Object.freeze({
    asset: 'firebase-tools-macos',
    sha256: '26f8ec5957dc7a6704f0971d9e3bf308b6057b479d6461453aab7743a45775a3'
  })
});

export const REQUIRED_VITE_KEYS = Object.freeze([
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'VITE_FIREBASE_APPCHECK_SITE_KEY',
  'VITE_ORG_TIMEZONE',
  'VITE_FUNCTIONS_REGION'
]);

const NON_SECRET_PLAIN_KEYS = new Set(['VITE_ORG_TIMEZONE', 'VITE_FUNCTIONS_REGION']);

const PLACEHOLDER_VALUES = new Set([
  '',
  'your-firebase-web-api-key',
  'your-firebase-storage-bucket',
  'your-firebase-sender-id',
  'your-firebase-web-app-id',
  'your-appcheck-site-key'
]);

export const SYNTHETIC_TEST_ENV = Object.freeze({
  VITE_FIREBASE_API_KEY: 'demo-mwa-test-api-key-0000000000000',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-mwa.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-mwa',
  VITE_FIREBASE_STORAGE_BUCKET: 'demo-mwa.appspot.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '000000000000',
  VITE_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000',
  VITE_FIREBASE_APPCHECK_SITE_KEY: '',
  VITE_ORG_TIMEZONE: 'Australia/Sydney',
  VITE_FUNCTIONS_REGION: 'australia-southeast1'
});

const PACKAGE_DIRS = Object.freeze([
  'Website',
  'Website/functions',
  'Centralised Calendar',
  'Centralised Calendar/functions'
]);

export function parseArgs(argv = []) {
  const options = {
    env: null,
    force: false,
    checkOnly: false,
    skipInstall: false,
    withFirebaseCli: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--env=')) {
      options.env = arg.slice('--env='.length).trim().toLowerCase();
    } else if (arg === '--env' && argv[i + 1]) {
      options.env = String(argv[i + 1])
        .trim()
        .toLowerCase();
      i += 1;
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--check-only') {
      options.checkOnly = true;
    } else if (arg === '--skip-install') {
      options.skipInstall = true;
    } else if (arg === '--with-firebase-cli') {
      options.withFirebaseCli = true;
    } else if (arg === '--skip-firebase-cli') {
      options.withFirebaseCli = false;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

export function resolveEnvMode(explicitMode, env = process.env) {
  const candidate = (explicitMode || env.MWA_ENV || env.npm_config_env || '').trim().toLowerCase();
  if (candidate) {
    if (!['local', 'test', 'prod'].includes(candidate)) {
      throw new Error(`Invalid --env mode "${candidate}". Expected one of: local, test, prod.`);
    }
    return candidate;
  }
  if (env.CI === 'true' || env.CI === '1') return 'test';
  return 'local';
}

export function isPlaceholderOrEmpty(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  return PLACEHOLDER_VALUES.has(trimmed);
}

export function isSyntheticDemoValue(key, value) {
  if (NON_SECRET_PLAIN_KEYS.has(key)) return false;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (key === 'VITE_FIREBASE_PROJECT_ID') return trimmed === 'demo-mwa';
  return trimmed.startsWith('demo-mwa') || trimmed === SYNTHETIC_TEST_ENV[key];
}

export function redactStatus(key, value) {
  if (typeof value !== 'string' || !value.trim()) return '[EMPTY]';
  const trimmed = value.trim();
  if (NON_SECRET_PLAIN_KEYS.has(key)) return trimmed;
  if (isSyntheticDemoValue(key, trimmed)) return '[SYNTHETIC demo-mwa]';
  return `[SET, ${trimmed.length} chars]`;
}

export function parseEnvFile(content = '') {
  const result = {};
  for (const rawLine of String(content).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      result[key] = value;
    }
  }
  return result;
}

// Optional VITE_ feature flags documented in Website/.env.example. Any other optional
// VITE_ key already present in .env.local is preserved too, so regenerating the
// Firebase keys never silently drops a feature switch (e.g. MWA Khadim).
export const DOCUMENTED_OPTIONAL_VITE_FLAGS = Object.freeze(['VITE_MWA_AI_ENABLED']);

const OPTIONAL_VALUE = /^[A-Za-z0-9._:/@+,-]*$/;

export function isOptionalViteKey(key) {
  return (
    typeof key === 'string' && /^VITE_[A-Z0-9_]+$/.test(key) && !REQUIRED_VITE_KEYS.includes(key)
  );
}

// Explicit process.env values win over existing files; unsafe values are skipped.
export function collectOptionalViteFlags(existing = {}, env = {}) {
  const result = {};
  for (const source of [existing, env]) {
    for (const [key, value] of Object.entries(source || {})) {
      if (!isOptionalViteKey(key) || typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (!OPTIONAL_VALUE.test(trimmed)) continue;
      result[key] = trimmed;
    }
  }
  return result;
}

export function buildEnvFileContent(values, mode, optional = {}) {
  const lines = [
    `# Auto-generated by scripts/setup-env.mjs (--env=${mode}).`,
    '# Git-ignored local configuration — NEVER commit this file.',
    ''
  ];
  for (const key of REQUIRED_VITE_KEYS) {
    const raw = values[key] !== undefined && values[key] !== null ? String(values[key]).trim() : '';
    lines.push(`${key}=${raw}`);
  }
  const optionalKeys = Object.keys(optional).filter(isOptionalViteKey).sort();
  if (optionalKeys.length) {
    lines.push('', '# Optional feature flags (preserved by setup-env; see Website/.env.example).');
    for (const key of optionalKeys) lines.push(`${key}=${String(optional[key]).trim()}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function validateEnvValues(values, mode) {
  const errors = [];
  for (const key of REQUIRED_VITE_KEYS) {
    const val = typeof values[key] === 'string' ? values[key].trim() : '';
    if (mode === 'test') {
      if (key === 'VITE_FIREBASE_APPCHECK_SITE_KEY') continue;
      if (isPlaceholderOrEmpty(val)) {
        errors.push(`${key} is missing in test mode.`);
      }
      continue;
    }
    // Both 'local' and 'prod' require real non-placeholder, non-demo values (including App Check site key)
    if (isPlaceholderOrEmpty(val)) {
      errors.push(`${key} is missing or uses an unconfigured placeholder.`);
    } else if (isSyntheticDemoValue(key, val)) {
      errors.push(
        `${key} contains a synthetic demo-mwa test value, which is not valid for --env=${mode}.`
      );
    }
  }
  if (
    (mode === 'local' || mode === 'prod') &&
    values.VITE_FIREBASE_PROJECT_ID &&
    values.VITE_FIREBASE_PROJECT_ID.trim() !== CANONICAL_PROJECT_ID
  ) {
    errors.push(
      `VITE_FIREBASE_PROJECT_ID does not match canonical project (${CANONICAL_PROJECT_ID}).`
    );
  }
  return errors;
}

function writeAtomicPrivateFile(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
}

function commandOnPath(cmd, env = process.env) {
  if (process.platform === 'win32') {
    const res = spawnSync('where.exe', [`${cmd}.cmd`], { encoding: 'utf8', env });
    if (res.status === 0) {
      const firstCmd = (res.stdout || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (firstCmd) return firstCmd;
    }
    const resExe = spawnSync('where.exe', [`${cmd}.exe`], { encoding: 'utf8', env });
    if (resExe.status === 0) {
      const firstExe = (resExe.stdout || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (firstExe) return firstExe;
    }
    return null;
  }
  const res = spawnSync('which', [cmd], { encoding: 'utf8', env });
  if (res.status !== 0) return null;
  const first = (res.stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return first || null;
}

function registerWindowsUserPath(binDir, log) {
  if (process.platform !== 'win32') return;
  const ps = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$target = $env:MWA_ADD_BIN_DIR; $cur = [Environment]::GetEnvironmentVariable('Path', 'User'); $parts = @(); if ($cur) { $parts = $cur -split ';' | Where-Object { $_ -ne '' } }; if ($parts -notcontains $target) { $next = (@($target) + $parts) -join ';'; [Environment]::SetEnvironmentVariable('Path', $next, 'User'); Write-Output 'ADDED' } else { Write-Output 'PRESENT' }`
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, MWA_ADD_BIN_DIR: binDir }
    }
  );
  if (ps.status === 0 && (ps.stdout || '').includes('ADDED')) {
    log(`[firebase-cli] Added ${binDir} to Windows User PATH.`);
  }
}

export async function ensureStandaloneFirebaseCli({
  platform = process.platform,
  homeDir = os.homedir(),
  fetcher = globalThis.fetch,
  log = console.log
} = {}) {
  const spec = FIREBASE_CLI_RELEASES[platform];
  if (!spec) {
    log(`[firebase-cli] No standalone binary mapping for platform "${platform}"; skipping.`);
    return null;
  }
  const cacheDir = path.join(homeDir, '.cache', 'firebase-tools');
  const rawBinPath = path.join(cacheDir, spec.asset);
  const binDir = path.join(homeDir, '.local', 'bin');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  let verified = false;
  if (fs.existsSync(rawBinPath)) {
    const digest = await computeFileSha256(rawBinPath);
    verified = digest === spec.sha256;
  }

  if (!verified) {
    const url = `https://github.com/firebase/firebase-tools/releases/download/${FIREBASE_TOOLS_VERSION}/${spec.asset}`;
    log(
      `[firebase-cli] Downloading standalone firebase-tools ${FIREBASE_TOOLS_VERSION} (${spec.asset})...`
    );
    const response = await fetcher(url, { redirect: 'follow' });
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download standalone firebase-tools (HTTP ${response.status}).`);
    }
    const tmpPath = `${rawBinPath}.tmp-${process.pid}`;
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tmpPath, { mode: 0o755 }));
    const digest = await computeFileSha256(tmpPath);
    if (digest !== spec.sha256) {
      fs.rmSync(tmpPath, { force: true });
      throw new Error('SHA-256 checksum mismatch on downloaded standalone firebase-tools binary.');
    }
    fs.renameSync(tmpPath, rawBinPath);
  }
  if (platform !== 'win32') {
    fs.chmodSync(rawBinPath, 0o755);
  }

  // Cross-platform shim that prevents @yao-pkg/pkg from hijacking "node --test" in emulators:exec
  const shimMjsPath = path.join(binDir, 'firebase-shim.mjs');
  const shimSource = [
    '#!/usr/bin/env node',
    "import { spawnSync } from 'node:child_process';",
    `const rawBin = ${JSON.stringify(rawBinPath)};`,
    'const args = process.argv.slice(2);',
    "const rewritten = args[0] === 'emulators:exec'",
    '  ? args.map(a => a.startsWith(\'node \') ? `"${process.execPath}" ${a.slice(5)}` : a)',
    '  : args;',
    "const res = spawnSync(rawBin, rewritten, { stdio: 'inherit' });",
    'if (res.error) { console.error(res.error.message); process.exit(1); }',
    'process.exit(res.status ?? 1);',
    ''
  ].join('\n');
  writeAtomicPrivateFile(shimMjsPath, shimSource);

  const posixWrapperPath = path.join(binDir, 'firebase');
  const posixSource = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'exec node "$DIR/firebase-shim.mjs" "$@"',
    ''
  ].join('\n');
  writeAtomicPrivateFile(posixWrapperPath, posixSource);
  try {
    fs.chmodSync(posixWrapperPath, 0o755);
  } catch {
    // Windows NTFS ignores POSIX chmod
  }

  let cliEntry = posixWrapperPath;
  if (platform === 'win32') {
    const cmdWrapperPath = path.join(binDir, 'firebase.cmd');
    writeAtomicPrivateFile(cmdWrapperPath, '@node "%~dp0firebase-shim.mjs" %*\r\n');
    registerWindowsUserPath(binDir, log);
    cliEntry = cmdWrapperPath;
  }

  const pathSep = platform === 'win32' ? ';' : ':';
  const currentEntries = (process.env.PATH || '').split(pathSep);
  if (!currentEntries.includes(binDir)) {
    process.env.PATH = `${binDir}${pathSep}${process.env.PATH || ''}`;
  }

  log(
    `[firebase-cli] Verified standalone firebase-tools ${FIREBASE_TOOLS_VERSION} (SHA-256 OK) at ${cliEntry}`
  );
  return rawBinPath;
}

function runFirebaseJsonCommand(firebaseBinary, args) {
  let res;
  if (firebaseBinary && process.platform === 'win32' && /\.cmd$/i.test(firebaseBinary)) {
    res = spawnSync(
      process.env.ComSpec || 'cmd.exe',
      // With /s, cmd strips the outermost quote pair, so wrap the whole command
      // line once more. Verbatim arguments stop Node escaping the quotes as \".
      ['/d', '/s', '/c', `""${firebaseBinary}" ${args.join(' ')} --json --non-interactive"`],
      { encoding: 'utf8', windowsVerbatimArguments: true }
    );
  } else if (firebaseBinary) {
    res = spawnSync(firebaseBinary, [...args, '--json', '--non-interactive'], {
      encoding: 'utf8'
    });
  } else if (process.platform === 'win32') {
    res = spawnSync(
      process.env.ComSpec || 'cmd.exe',
      [
        '/d',
        '/s',
        '/c',
        `npx firebase-tools@${FIREBASE_TOOLS_VERSION.slice(1)} ${args.join(' ')} --json --non-interactive`
      ],
      { encoding: 'utf8', windowsVerbatimArguments: true }
    );
  } else {
    res = spawnSync(
      'npx',
      [`firebase-tools@${FIREBASE_TOOLS_VERSION.slice(1)}`, ...args, '--json', '--non-interactive'],
      { encoding: 'utf8' }
    );
  }

  const out = res.stdout || '';
  const jsonStart = out.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(out.slice(jsonStart));
      if (parsed && parsed.status === 'success') {
        return parsed.result;
      }
    } catch {
      // Fall through to structured error below
    }
  }
  throw new Error(
    `Firebase CLI query (${args[0]}) failed (exit ${res.status ?? 'unknown'}). Ensure you are signed in via "firebase login".`
  );
}

function readLocalFirebaseAccessToken(homeDir = os.homedir(), env = process.env) {
  if (env.GOOGLE_OAUTH_ACCESS_TOKEN && env.GOOGLE_OAUTH_ACCESS_TOKEN.trim()) {
    return env.GOOGLE_OAUTH_ACCESS_TOKEN.trim();
  }
  const candidates = [
    path.join(homeDir, '.config', 'configstore', 'firebase-tools.json'),
    env.XDG_CONFIG_HOME
      ? path.join(env.XDG_CONFIG_HOME, 'configstore', 'firebase-tools.json')
      : null
  ].filter(Boolean);

  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const token = parsed?.tokens?.access_token;
      if (typeof token === 'string' && token.trim()) {
        return token.trim();
      }
    } catch {
      // Ignore malformed configstore file
    }
  }
  return null;
}

export async function fetchCanonicalFirebaseWebConfig({
  firebaseBinary = null,
  homeDir = os.homedir(),
  env = process.env,
  fetcher = globalThis.fetch
} = {}) {
  const apps = runFirebaseJsonCommand(firebaseBinary, [
    'apps:list',
    'WEB',
    '--project',
    CANONICAL_PROJECT_ID
  ]);
  if (!Array.isArray(apps) || !apps.length) {
    throw new Error(`No Firebase Web Apps found in project ${CANONICAL_PROJECT_ID}.`);
  }
  const targetApp = apps.find((app) => app.displayName === CANONICAL_WEB_APP_NAME) || apps[0];

  const sdkResult = runFirebaseJsonCommand(firebaseBinary, [
    'apps:sdkconfig',
    'WEB',
    targetApp.appId,
    '--project',
    CANONICAL_PROJECT_ID
  ]);
  const sdk = sdkResult?.sdkConfig || sdkResult;
  if (!sdk || !sdk.apiKey || !sdk.appId) {
    throw new Error('Firebase SDK config response was incomplete.');
  }

  let appCheckSiteKey = '';
  const accessToken = readLocalFirebaseAccessToken(homeDir, env);
  if (accessToken) {
    const appCheckUrl = `https://firebaseappcheck.googleapis.com/v1/projects/${CANONICAL_PROJECT_ID}/apps/${encodeURIComponent(sdk.appId)}/recaptchaEnterpriseConfig`;
    const response = await fetcher(appCheckUrl, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (response.ok) {
      const payload = await response.json();
      if (typeof payload?.siteKey === 'string') {
        appCheckSiteKey = payload.siteKey.trim();
      }
    }
  }

  return {
    VITE_FIREBASE_API_KEY: String(sdk.apiKey).trim(),
    VITE_FIREBASE_AUTH_DOMAIN: String(
      sdk.authDomain || `${CANONICAL_PROJECT_ID}.firebaseapp.com`
    ).trim(),
    VITE_FIREBASE_PROJECT_ID: String(sdk.projectId || CANONICAL_PROJECT_ID).trim(),
    VITE_FIREBASE_STORAGE_BUCKET: String(sdk.storageBucket || '').trim(),
    VITE_FIREBASE_MESSAGING_SENDER_ID: String(sdk.messagingSenderId || '').trim(),
    VITE_FIREBASE_APP_ID: String(sdk.appId).trim(),
    VITE_FIREBASE_APPCHECK_SITE_KEY: appCheckSiteKey,
    VITE_ORG_TIMEZONE: 'Australia/Sydney',
    VITE_FUNCTIONS_REGION: 'australia-southeast1'
  };
}

function checkRuntimeVersions({ repoRoot, log }) {
  const nvmrcPath = path.join(repoRoot, '.nvmrc');
  const expectedMajor = fs.existsSync(nvmrcPath)
    ? Number.parseInt(fs.readFileSync(nvmrcPath, 'utf8').trim(), 10) || TARGET_NODE_MAJOR
    : TARGET_NODE_MAJOR;
  const currentMajor = Number.parseInt(process.versions.node.split('.')[0], 10);

  if (currentMajor !== expectedMajor) {
    log(
      `[warn] Running Node v${process.versions.node}, whereas .nvmrc / Cloud Functions target Node ${expectedMajor}. ` +
        `To align locally, run: nvm install ${expectedMajor} && nvm use ${expectedMajor}`
    );
  } else {
    log(`[runtime] Node v${process.versions.node} matches target Node ${expectedMajor}.`);
  }

  const javaCheck = spawnSync('java', ['-version'], { encoding: 'utf8' });
  const javaOut = `${javaCheck.stdout || ''}\n${javaCheck.stderr || ''}`;
  const versionMatch = javaOut.match(/version "(\d+)/i);
  if (javaCheck.status !== 0 || !versionMatch) {
    log(
      `[warn] Java runtime not detected on PATH (Java ${MIN_JAVA_MAJOR}+ is required only for local Firebase Firestore/Auth emulators).`
    );
  } else {
    const javaMajor = Number.parseInt(versionMatch[1], 10);
    if (javaMajor < MIN_JAVA_MAJOR) {
      log(`[warn] Java ${javaMajor} detected; Firebase Emulators require Java ${MIN_JAVA_MAJOR}+.`);
    } else {
      log(
        `[runtime] Java ${javaMajor} detected (satisfies Java ${MIN_JAVA_MAJOR}+ emulator requirement).`
      );
    }
  }
}

function ensurePackagesAndGeneratedRuntime({ repoRoot, skipInstall, log }) {
  for (const relDir of PACKAGE_DIRS) {
    const pkgDir = path.join(repoRoot, relDir);
    const nmDir = path.join(pkgDir, 'node_modules');
    if (fs.existsSync(nmDir)) {
      log(`[deps] ${relDir}/node_modules present.`);
      continue;
    }
    if (skipInstall) {
      log(`[deps] ${relDir}/node_modules not present (--skip-install set).`);
      continue;
    }
    log(`[deps] Installing missing dependencies in ${relDir} via npm ci...`);
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = spawnSync(npmCmd, ['ci'], {
      cwd: pkgDir,
      stdio: 'inherit',
      shell: process.platform === 'win32'
    });
    if (res.status !== 0) {
      throw new Error(`npm ci failed in ${relDir} (exit ${res.status ?? 1}).`);
    }
  }

  const generatedRuntime = path.join(
    repoRoot,
    'Website',
    'functions',
    'generated',
    'calendar-runtime.cjs'
  );
  const syncScript = path.join(repoRoot, 'Website', 'sync-ai-calendar.mjs');
  const websiteNm = path.join(repoRoot, 'Website', 'node_modules');
  if (
    !fs.existsSync(generatedRuntime) &&
    fs.existsSync(syncScript) &&
    fs.existsSync(websiteNm) &&
    !skipInstall
  ) {
    log('[deps] Generating Website/functions/generated/calendar-runtime.cjs...');
    const res = spawnSync(process.execPath, [syncScript], {
      cwd: path.join(repoRoot, 'Website'),
      stdio: 'inherit'
    });
    if (res.status !== 0) {
      throw new Error('Failed to generate Website/functions/generated/calendar-runtime.cjs.');
    }
  }
}

function readExistingEnvValues(repoRoot, { includePlaceholders = false } = {}) {
  const paths = [
    path.join(repoRoot, 'Website', '.env.local'),
    path.join(repoRoot, 'Centralised Calendar', '.env.local'),
    path.join(repoRoot, 'Website', '.env'),
    path.join(repoRoot, 'Centralised Calendar', '.env')
  ];
  const merged = {};
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    const parsed = parseEnvFile(fs.readFileSync(p, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (merged[k] === undefined && (includePlaceholders || !isPlaceholderOrEmpty(v))) {
        merged[k] = v;
      }
    }
  }
  return merged;
}

export async function runSetupEnv({
  argv = process.argv.slice(2),
  repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  fetchRemoteConfig = fetchCanonicalFirebaseWebConfig,
  installFirebaseCli = ensureStandaloneFirebaseCli,
  log = console.log
} = {}) {
  const options = parseArgs(argv);
  if (options.help) {
    log(
      'Usage: npm run setup-env -- [--env=local|test|prod] [--force] [--check-only] [--skip-install] [--with-firebase-cli|--skip-firebase-cli]'
    );
    return { mode: 'help' };
  }

  const mode = resolveEnvMode(options.env, env);
  log(`[setup-env] Running environment setup/verification in --env=${mode} mode...`);

  checkRuntimeVersions({ repoRoot, log });
  if (!options.checkOnly) {
    ensurePackagesAndGeneratedRuntime({ repoRoot, skipInstall: options.skipInstall, log });
  }

  let firebaseBinary = null;
  const cachedSpec = FIREBASE_CLI_RELEASES[platform];
  const cachedRawBin = cachedSpec
    ? path.join(homeDir, '.cache', 'firebase-tools', cachedSpec.asset)
    : null;
  const existingFirebasePath = commandOnPath('firebase', env);
  const shouldEnsureFirebase =
    options.withFirebaseCli === true ||
    (options.withFirebaseCli === null &&
      mode === 'local' &&
      !options.skipInstall &&
      !options.checkOnly &&
      !existingFirebasePath);

  if (existingFirebasePath) {
    log(`[firebase-cli] Found firebase on PATH (${existingFirebasePath}).`);
    firebaseBinary =
      cachedRawBin && fs.existsSync(cachedRawBin) ? cachedRawBin : existingFirebasePath;
  } else if (shouldEnsureFirebase) {
    firebaseBinary = await installFirebaseCli({ platform, homeDir, log });
  }

  // Merge configuration values by priority:
  // 1. Explicit process.env VITE_* variables
  // 2. Existing .env.local / .env values (unless --force, and ignoring synthetic demo-mwa in local/prod)
  // 3. Remote Firebase SDK + App Check API (in local/prod when keys are still missing)
  // 4. Synthetic demo-mwa defaults (in test mode only)
  const existingFileValues = options.force ? {} : readExistingEnvValues(repoRoot);
  // Optional feature flags are always preserved (even with --force, which only refreshes Firebase keys).
  const optionalFlags = collectOptionalViteFlags(
    readExistingEnvValues(repoRoot, { includePlaceholders: true }),
    env
  );
  const resolved = {
    VITE_ORG_TIMEZONE: 'Australia/Sydney',
    VITE_FUNCTIONS_REGION: 'australia-southeast1'
  };

  for (const key of REQUIRED_VITE_KEYS) {
    const fromEnv = typeof env[key] === 'string' ? env[key].trim() : '';
    if (
      !isPlaceholderOrEmpty(fromEnv) &&
      !(mode !== 'test' && isSyntheticDemoValue(key, fromEnv))
    ) {
      resolved[key] = fromEnv;
      continue;
    }
    const fromFile =
      typeof existingFileValues[key] === 'string' ? existingFileValues[key].trim() : '';
    if (
      !isPlaceholderOrEmpty(fromFile) &&
      !(mode !== 'test' && isSyntheticDemoValue(key, fromFile))
    ) {
      resolved[key] = fromFile;
    }
  }

  const missingKeysBeforeFetch = REQUIRED_VITE_KEYS.filter((key) => {
    if (mode === 'test' && key === 'VITE_FIREBASE_APPCHECK_SITE_KEY') return false;
    return isPlaceholderOrEmpty(resolved[key]);
  });

  if (
    missingKeysBeforeFetch.length > 0 &&
    (mode === 'local' || mode === 'prod') &&
    !options.checkOnly
  ) {
    log(
      `[setup-env] Fetching missing public Firebase Web SDK & App Check keys for "${CANONICAL_WEB_APP_NAME}" (${CANONICAL_PROJECT_ID})...`
    );
    const remote = await fetchRemoteConfig({ firebaseBinary, homeDir, env });
    for (const key of REQUIRED_VITE_KEYS) {
      if (isPlaceholderOrEmpty(resolved[key]) && !isPlaceholderOrEmpty(remote[key])) {
        resolved[key] = remote[key];
      }
    }
  } else if (mode === 'test') {
    for (const key of REQUIRED_VITE_KEYS) {
      if (
        resolved[key] === undefined ||
        (key !== 'VITE_FIREBASE_APPCHECK_SITE_KEY' && isPlaceholderOrEmpty(resolved[key]))
      ) {
        resolved[key] = SYNTHETIC_TEST_ENV[key];
      }
    }
  }

  const validationErrors = validateEnvValues(resolved, mode);
  if (validationErrors.length > 0) {
    const hint =
      mode === 'local'
        ? 'Ensure you are signed in with "firebase login" (or use "--env=test" for offline demo-mwa setup).'
        : mode === 'prod'
          ? 'Production builds require all real VITE_FIREBASE_* and VITE_FIREBASE_APPCHECK_SITE_KEY variables.'
          : 'Check your test environment variables.';
    throw new Error(
      `Environment validation failed (--env=${mode}):\n  - ${validationErrors.join('\n  - ')}\n  ${hint}`
    );
  }

  const targets = [
    path.join(repoRoot, 'Website', '.env.local'),
    path.join(repoRoot, 'Centralised Calendar', '.env.local')
  ];

  if (!options.checkOnly) {
    const rendered = buildEnvFileContent(resolved, mode, optionalFlags);
    for (const target of targets) {
      writeAtomicPrivateFile(target, rendered);
      log(`[setup-env] Wrote ${path.relative(repoRoot, target)} (git-ignored, values redacted):`);
    }
  } else {
    log(`[setup-env] Check-only passed (--env=${mode}):`);
  }

  for (const key of REQUIRED_VITE_KEYS) {
    log(`  ${key}=${redactStatus(key, resolved[key])}`);
  }
  for (const key of Object.keys(optionalFlags).sort()) {
    const value = optionalFlags[key];
    log(
      `  ${key}=${value === 'true' || value === 'false' ? value : '[SET]'} (optional, preserved)`
    );
  }
  for (const key of DOCUMENTED_OPTIONAL_VITE_FLAGS) {
    if (!(key in optionalFlags))
      log(
        `[setup-env] Warning: ${key} is not set. Production builds require it to be "true" or "false" (see Website/.env.example).`
      );
  }

  return {
    mode,
    targets,
    redactedSummary: Object.fromEntries(
      REQUIRED_VITE_KEYS.map((k) => [k, redactStatus(k, resolved[k])])
    ),
    optionalFlags: Object.keys(optionalFlags).sort()
  };
}

const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectExecution) {
  runSetupEnv().catch((err) => {
    console.error(`[setup-env] ERROR: ${err.message}`);
    process.exit(1);
  });
}
