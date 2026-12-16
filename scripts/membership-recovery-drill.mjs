import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const project = 'demo-mwa-backup-drill';
export function argumentsFor(argv) {
  const options = { outputRoot: path.join(os.tmpdir(), 'mwa-synthetic-recovery') };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--help') return { help: true };
    if (!['--firebase-cli', '--output-root'].includes(key) || !argv[i + 1])
      throw Error(
        'Use only --firebase-cli and --output-root; real project/endpoint overrides are not supported.'
      );
    options[key === '--firebase-cli' ? 'cli' : 'outputRoot'] = argv[++i];
  }
  if (!options.cli || !path.isAbsolute(options.cli) || !path.isAbsolute(options.outputRoot))
    throw Error('Provide absolute Firebase CLI and output-root paths.');
  return options;
}
export function quoteShellPath(value) {
  if (!path.isAbsolute(value) || !/^[A-Za-z0-9_:\\/. -]+$/.test(value))
    throw Error('Unsupported shell path; use a simple absolute local path.');
  return '"' + value + '"';
}
async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
export async function outputRoot(input) {
  let current = path.resolve(input),
    suffix = [];
  while (!(await exists(current))) {
    suffix.unshift(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) throw Error('No existing output ancestor.');
    current = parent;
  }
  const actual = path.resolve(await fs.realpath(current), ...suffix);
  for (let cursor = actual; ; cursor = path.dirname(cursor)) {
    if (await exists(path.join(cursor, '.git')))
      throw Error('Native Auth export must remain outside every Git checkout.');
    if (path.dirname(cursor) === cursor) break;
  }
  if (actual === path.parse(actual).root) throw Error('Use a dedicated local output folder.');
  return actual;
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function filesUnder(dir) {
  const result = {};
  async function visit(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink())
        throw Error('Export contains a symbolic link; do not archive external files.');
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) {
        const bytes = await fs.readFile(full);
        result[path.relative(dir, full).replaceAll('\\', '/')] = {
          size: bytes.length,
          sha256: hash(bytes)
        };
      } else throw Error('Unexpected export file type.');
    }
  }
  await visit(dir);
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}
async function run(args, cwd, env) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env,
      stdio: 'inherit',
      shell: false,
      windowsHide: true
    });
    child.on('error', reject);
    child.on('exit', (code, signal) =>
      code === 0 ? resolve() : reject(Error('Local emulator phase failed: ' + (code ?? signal)))
    );
  });
}
export async function main(argv = process.argv.slice(2)) {
  const options = argumentsFor(argv);
  if (options.help) {
    console.log(
      'Synthetic demo-only Auth/Firestore/Storage recovery drill.\nUsage: node scripts/membership-recovery-drill.mjs --firebase-cli <absolute firebase-tools/lib/bin/firebase.js> [--output-root <absolute local folder outside Git>]\nNo live project, provider, secret or IAM actions. Native synthetic Auth exports stay outside Git.'
    );
    return;
  }
  if (Number(process.versions.node.split('.')[0]) !== 22)
    throw Error('Run this project recovery drill with Node22.');
  const cli = await fs.realpath(options.cli),
    cliPackage = JSON.parse(
      await fs.readFile(path.resolve(path.dirname(cli), '../../package.json'), 'utf8')
    );
  if (cliPackage.name !== 'firebase-tools')
    throw Error('Use the installed official firebase-tools CLI entry point.');
  const destination = await outputRoot(options.outputRoot);
  await fs.mkdir(destination, { recursive: true });
  const runDir = await fs.mkdtemp(path.join(destination, 'membership-drill-')),
    exportDir = path.join(runDir, 'native-export'),
    expected = path.join(runDir, 'expected-integrity.json'),
    configPath = path.join(runDir, 'firebase.json'),
    storageRules = path.join(runDir, 'storage.rules'),
    fixture = path.join(root, 'Website/functions/membership-recovery-fixture.js');
  await fs.writeFile(
    storageRules,
    "rules_version = '2';\nservice firebase.storage { match /b/{bucket}/o { match /{object=**} { allow read, write: if false; } } }\n",
    { flag: 'wx' }
  );
  await fs.writeFile(
    configPath,
    JSON.stringify(
      {
        firestore: { rules: path.join(root, 'Centralised Calendar/firestore.rules') },
        storage: { rules: storageRules },
        emulators: {
          auth: { host: '127.0.0.1', port: 9197 },
          firestore: { host: '127.0.0.1', port: 8187, websocketPort: 9157 },
          storage: { host: '127.0.0.1', port: 9297 },
          hub: { host: '127.0.0.1', port: 4407 },
          logging: { host: '127.0.0.1', port: 4507 },
          ui: { enabled: false },
          singleProjectMode: true
        }
      },
      null,
      2
    ),
    { flag: 'wx' }
  );
  const env = {
    ...process.env,
    GCLOUD_PROJECT: project,
    GOOGLE_CLOUD_PROJECT: project,
    STORAGE_EMULATOR_HOST: 'http://127.0.0.1:9297',
    FIREBASE_CONFIG: JSON.stringify({
      projectId: project,
      storageBucket: project + '.appspot.com'
    }),
    CI: 'true'
  };
  for (const key of Object.keys(env))
    if (
      /SECRET|TOKEN|PASSWORD|CREDENTIAL/i.test(key) ||
      /^(MWA_|VITE_MWA_|STRIPE_|AWS_|SMTP_)/.test(key)
    )
      delete env[key];
  const common = [
      cli,
      'emulators:exec',
      '--config',
      configPath,
      '--only',
      'auth,firestore,storage',
      '--project',
      project,
      '--non-interactive'
    ],
    command = (phase) =>
      quoteShellPath(process.execPath) +
      ' ' +
      quoteShellPath(fixture) +
      ' ' +
      phase +
      ' ' +
      quoteShellPath(expected);
  console.log('Starting a synthetic local native export; output stays outside Git.');
  await run([...common, '--export-on-exit=' + exportDir, command('seed')], runDir, env);
  const metadata = JSON.parse(
    await fs.readFile(path.join(exportDir, 'firebase-export-metadata.json'), 'utf8')
  );
  if (!metadata.auth || !metadata.firestore || !metadata.storage)
    throw Error('Native export must contain Auth, Firestore and Storage.');
  for (const service of ['auth', 'firestore', 'storage']) {
    const relative = metadata[service].path;
    if (
      typeof relative !== 'string' ||
      !relative ||
      path.isAbsolute(relative) ||
      path.relative(exportDir, path.resolve(exportDir, relative)).startsWith('..')
    )
      throw Error('Unsafe native export component path.');
  }
  const exported = await filesUnder(exportDir);
  let sourceCommit = null,
    dirty = null;
  try {
    sourceCommit = execFileSync(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', 'rev-parse', 'HEAD'],
      { cwd: root, encoding: 'utf8', windowsHide: true }
    ).trim();
    dirty = !!execFileSync(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', 'status', '--porcelain'],
      { cwd: root, encoding: 'utf8', windowsHide: true }
    ).trim();
  } catch {
    sourceCommit = null;
    dirty = null;
  }
  const sourceHashes = {};
  for (const relative of [
    'Centralised Calendar/firestore.rules',
    'Centralised Calendar/firestore.indexes.json',
    'Website/firebase.json',
    'Centralised Calendar/firebase.json',
    'Website/functions/membership-recovery-fixture.js',
    'scripts/membership-recovery-drill.mjs'
  ]) {
    const full = path.join(root, relative);
    if (await exists(full)) sourceHashes[relative] = hash(await fs.readFile(full));
  }
  const manifest = {
    schema: 'mwa-synthetic-native-recovery-v1',
    syntheticOnly: true,
    projectId: project,
    createdAt: new Date().toISOString(),
    firebaseToolsVersion: cliPackage.version,
    nodeVersion: process.versions.node,
    sourceCommit,
    sourceWorktreeDirty: dirty,
    sourceHashes,
    exportedFiles: exported,
    expectedIntegritySha256: hash(await fs.readFile(expected)),
    restoreVerified: false,
    limitations: [
      'No production/staging recovery or IAM validation',
      'No provider/secret/configuration recovery',
      'No post-snapshot revocation/payment reconciliation',
      'No approved live backup retention/frequency/destination'
    ]
  };
  const manifestPath = path.join(runDir, 'recovery-manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
  if (JSON.stringify(await filesUnder(exportDir)) !== JSON.stringify(exported))
    throw Error('Export changed before restore.');
  console.log('Restarting isolated emulators and importing the native snapshot without reseeding.');
  await run([...common, '--import=' + exportDir, command('verify')], runDir, env);
  if (JSON.stringify(await filesUnder(exportDir)) !== JSON.stringify(exported))
    throw Error('Native snapshot changed during restore.');
  manifest.restoreVerified = true;
  manifest.verifiedAt = new Date().toISOString();
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  console.log(
    JSON.stringify({
      nativeRecoveryPassed: true,
      syntheticOnly: true,
      manifest: manifestPath,
      exportFiles: Object.keys(exported).length,
      productionAcceptance: false
    })
  );
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
