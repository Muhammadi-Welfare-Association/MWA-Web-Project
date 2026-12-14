import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CANONICAL_PROJECT_ID,
  buildEnvFileContent,
  collectOptionalViteFlags,
  parseArgs,
  parseEnvFile,
  redactStatus,
  resolveEnvMode,
  runSetupEnv,
  validateEnvValues
} from './setup-env.mjs';

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mwa-setup-env-test-'));
  fs.writeFileSync(path.join(root, '.nvmrc'), '22\n', 'utf8');
  for (const rel of [
    'Website',
    'Website/functions',
    'Centralised Calendar',
    'Centralised Calendar/functions'
  ]) {
    fs.mkdirSync(path.join(root, rel, 'node_modules'), { recursive: true });
  }
  fs.mkdirSync(path.join(root, 'Website', 'functions', 'generated'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'Website', 'functions', 'generated', 'calendar-runtime.cjs'),
    '// stub\n',
    'utf8'
  );
  return root;
}

test('resolveEnvMode defaults to local interactively and test under CI=true', () => {
  assert.equal(resolveEnvMode(null, {}), 'local');
  assert.equal(resolveEnvMode(null, { CI: 'true' }), 'test');
  assert.equal(resolveEnvMode(null, { CI: '1' }), 'test');
  assert.equal(resolveEnvMode('prod', { CI: 'true' }), 'prod');
  assert.equal(resolveEnvMode(null, { MWA_ENV: 'prod', CI: 'true' }), 'prod');
  assert.throws(() => resolveEnvMode('staging', {}), /Invalid --env mode/);
});

test('parseArgs parses flags cleanly and rejects unknown flags', () => {
  assert.deepEqual(
    parseArgs(['--env=prod', '--force', '--check-only', '--skip-install', '--skip-firebase-cli']),
    {
      env: 'prod',
      force: true,
      checkOnly: true,
      skipInstall: true,
      withFirebaseCli: false
    }
  );
  assert.throws(() => parseArgs(['--bogus']), /Unknown argument/);
});

test('redactStatus never exposes Firebase or App Check key contents', () => {
  const fakeKey = 'FAKE_SECRET_VALUE_SHOULD_NEVER_APPEAR_12345';
  const status = redactStatus('VITE_FIREBASE_API_KEY', fakeKey);
  assert.equal(status.includes(fakeKey), false);
  assert.equal(status, `[SET, ${fakeKey.length} chars]`);
  assert.equal(redactStatus('VITE_FIREBASE_PROJECT_ID', 'demo-mwa'), '[SYNTHETIC demo-mwa]');
  assert.equal(redactStatus('VITE_ORG_TIMEZONE', 'Australia/Sydney'), 'Australia/Sydney');
  assert.equal(redactStatus('VITE_FIREBASE_APPCHECK_SITE_KEY', ''), '[EMPTY]');
});

test('runSetupEnv --env=test writes synthetic demo-mwa .env.local files with zero cloud calls', async () => {
  const repoRoot = makeTempRepo();
  try {
    let remoteCalled = false;
    let cliInstalled = false;
    const logs = [];

    const result = await runSetupEnv({
      argv: ['--env=test', '--skip-install'],
      repoRoot,
      env: { CI: 'true' },
      fetchRemoteConfig: async () => {
        remoteCalled = true;
        return {};
      },
      installFirebaseCli: async () => {
        cliInstalled = true;
        return null;
      },
      log: (msg) => logs.push(msg)
    });

    assert.equal(result.mode, 'test');
    assert.equal(remoteCalled, false);
    assert.equal(cliInstalled, false);

    for (const rel of ['Website/.env.local', 'Centralised Calendar/.env.local']) {
      const parsed = parseEnvFile(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
      assert.equal(parsed.VITE_FIREBASE_PROJECT_ID, 'demo-mwa');
      assert.equal(parsed.VITE_ORG_TIMEZONE, 'Australia/Sydney');
      assert.equal(parsed.VITE_FUNCTIONS_REGION, 'australia-southeast1');
    }
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('runSetupEnv --env=local populates .env.local from remote config, redacts logs, and reuses existing files unless --force', async () => {
  const repoRoot = makeTempRepo();
  try {
    const sentinelApiKey = 'SYNTH_TEST_REAL_API_KEY_998877665544332211';
    const sentinelAppCheck = 'SYNTH_TEST_APPCHECK_SITE_KEY_112233445566';
    let fetchCalls = 0;
    const logs = [];

    await runSetupEnv({
      argv: ['--env=local', '--skip-install', '--skip-firebase-cli'],
      repoRoot,
      env: {},
      fetchRemoteConfig: async () => {
        fetchCalls += 1;
        return {
          VITE_FIREBASE_API_KEY: sentinelApiKey,
          VITE_FIREBASE_AUTH_DOMAIN: `${CANONICAL_PROJECT_ID}.firebaseapp.com`,
          VITE_FIREBASE_PROJECT_ID: CANONICAL_PROJECT_ID,
          VITE_FIREBASE_STORAGE_BUCKET: `${CANONICAL_PROJECT_ID}.firebasestorage.app`,
          VITE_FIREBASE_MESSAGING_SENDER_ID: '178942309467',
          VITE_FIREBASE_APP_ID: '1:178942309467:web:abcdef1234567890',
          VITE_FIREBASE_APPCHECK_SITE_KEY: sentinelAppCheck,
          VITE_ORG_TIMEZONE: 'Australia/Sydney',
          VITE_FUNCTIONS_REGION: 'australia-southeast1'
        };
      },
      log: (msg) => logs.push(msg)
    });

    assert.equal(fetchCalls, 1);
    const joinedLogs = logs.join('\n');
    assert.equal(
      joinedLogs.includes(sentinelApiKey),
      false,
      'Logs must never contain API key value'
    );
    assert.equal(
      joinedLogs.includes(sentinelAppCheck),
      false,
      'Logs must never contain App Check site key value'
    );

    const websiteEnv = parseEnvFile(
      fs.readFileSync(path.join(repoRoot, 'Website/.env.local'), 'utf8')
    );
    assert.equal(websiteEnv.VITE_FIREBASE_API_KEY, sentinelApiKey);
    assert.equal(websiteEnv.VITE_FIREBASE_APPCHECK_SITE_KEY, sentinelAppCheck);

    // Second run without --force reuses existing .env.local without calling remote fetch again
    await runSetupEnv({
      argv: ['--env=local', '--skip-install', '--skip-firebase-cli'],
      repoRoot,
      env: {},
      fetchRemoteConfig: async () => {
        fetchCalls += 1;
        return {};
      },
      log: () => {}
    });
    assert.equal(fetchCalls, 1);
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('runSetupEnv --env=prod fails closed on demo-mwa or missing App Check key and passes with complete production config', async () => {
  const repoRoot = makeTempRepo();
  try {
    // First populate synthetic test .env.local
    await runSetupEnv({
      argv: ['--env=test', '--skip-install'],
      repoRoot,
      env: { CI: 'true' },
      log: () => {}
    });

    // --env=prod --check-only must reject synthetic demo-mwa config!
    await assert.rejects(
      runSetupEnv({
        argv: ['--env=prod', '--check-only', '--skip-install'],
        repoRoot,
        env: {},
        log: () => {}
      }),
      /Environment validation failed \(--env=prod\)/
    );

    // validateEnvValues rejects missing VITE_FIREBASE_APPCHECK_SITE_KEY in prod
    const missingAppCheckErrors = validateEnvValues(
      {
        VITE_FIREBASE_API_KEY: 'real-api-key-value-1234567890',
        VITE_FIREBASE_AUTH_DOMAIN: `${CANONICAL_PROJECT_ID}.firebaseapp.com`,
        VITE_FIREBASE_PROJECT_ID: CANONICAL_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: `${CANONICAL_PROJECT_ID}.firebasestorage.app`,
        VITE_FIREBASE_MESSAGING_SENDER_ID: '178942309467',
        VITE_FIREBASE_APP_ID: '1:178942309467:web:abcdef1234567890',
        VITE_FIREBASE_APPCHECK_SITE_KEY: '',
        VITE_ORG_TIMEZONE: 'Australia/Sydney',
        VITE_FUNCTIONS_REGION: 'australia-southeast1'
      },
      'prod'
    );
    assert.equal(
      missingAppCheckErrors.some((e) => e.includes('VITE_FIREBASE_APPCHECK_SITE_KEY')),
      true
    );

    // Passes when complete real production config is injected
    const prodRes = await runSetupEnv({
      argv: ['--env=prod', '--skip-install'],
      repoRoot,
      env: {
        VITE_FIREBASE_API_KEY: 'real-api-key-value-1234567890',
        VITE_FIREBASE_AUTH_DOMAIN: `${CANONICAL_PROJECT_ID}.firebaseapp.com`,
        VITE_FIREBASE_PROJECT_ID: CANONICAL_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: `${CANONICAL_PROJECT_ID}.firebasestorage.app`,
        VITE_FIREBASE_MESSAGING_SENDER_ID: '178942309467',
        VITE_FIREBASE_APP_ID: '1:178942309467:web:abcdef1234567890',
        VITE_FIREBASE_APPCHECK_SITE_KEY: '6Lc_synthetic_valid_prod_check_key_123456'
      },
      log: () => {}
    });
    assert.equal(prodRes.mode, 'prod');
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('optional VITE_ flags are collected safely; env overrides files; required keys are excluded', () => {
  const flags = collectOptionalViteFlags(
    {
      VITE_MWA_AI_ENABLED: 'true',
      VITE_FIREBASE_API_KEY: 'not-optional',
      VITE_BAD: 'line1\nINJECTED=1',
      NOT_VITE: 'x'
    },
    { VITE_MWA_AI_ENABLED: 'false', VITE_EXTRA_FLAG: 'on' }
  );
  assert.deepEqual(flags, { VITE_MWA_AI_ENABLED: 'false', VITE_EXTRA_FLAG: 'on' });
  const content = buildEnvFileContent({}, 'test', flags);
  assert.match(content, /\nVITE_EXTRA_FLAG=on\nVITE_MWA_AI_ENABLED=false\n/);
  assert.doesNotMatch(content, /INJECTED/);
});

test('regenerating .env.local (including --force) preserves VITE_MWA_AI_ENABLED and other optional flags', async () => {
  const repoRoot = makeTempRepo();
  try {
    const run = (argv) =>
      runSetupEnv({
        argv: ['--env=test', '--skip-install', '--skip-firebase-cli', ...argv],
        repoRoot,
        env: {},
        fetchRemoteConfig: async () => {
          throw new Error('no cloud calls in test mode');
        },
        log: () => {}
      });
    await run([]);
    const file = path.join(repoRoot, 'Website/.env.local');
    fs.appendFileSync(
      file,
      'VITE_MWA_AI_ENABLED=true\nVITE_MWA_MOBILE_REGISTRATION_ENABLED=true\n'
    );
    const logs = [];
    await runSetupEnv({
      argv: ['--env=test', '--skip-install', '--skip-firebase-cli', '--force'],
      repoRoot,
      env: {},
      fetchRemoteConfig: async () => ({}),
      log: (m) => logs.push(m)
    });
    for (const target of ['Website/.env.local', 'Centralised Calendar/.env.local']) {
      const parsed = parseEnvFile(fs.readFileSync(path.join(repoRoot, target), 'utf8'));
      assert.equal(parsed.VITE_MWA_AI_ENABLED, 'true', target);
      assert.equal(parsed.VITE_MWA_MOBILE_REGISTRATION_ENABLED, 'true', target);
      assert.equal(parsed.VITE_FIREBASE_PROJECT_ID, 'demo-mwa', target);
    }
    assert.match(logs.join('\n'), /VITE_MWA_AI_ENABLED=true \(optional, preserved\)/);
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('setup-env warns when VITE_MWA_AI_ENABLED is absent', async () => {
  const repoRoot = makeTempRepo();
  try {
    const logs = [];
    await runSetupEnv({
      argv: ['--env=test', '--skip-install', '--skip-firebase-cli'],
      repoRoot,
      env: {},
      fetchRemoteConfig: async () => ({}),
      log: (m) => logs.push(m)
    });
    assert.match(logs.join('\n'), /Warning: VITE_MWA_AI_ENABLED is not set/);
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});
