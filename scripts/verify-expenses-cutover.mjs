#!/usr/bin/env node
// Read-only pre-flight verifier for Expenses Management UAT rehearsal and
// authorised Production cutover (#193 / VS-20).
// Never mutates files, Firestore, R2, or Firebase deployments.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

const require = createRequire(import.meta.url);

function readUtf8(relPath, root = REPO_ROOT) {
  return fs.readFileSync(path.join(root, relPath), 'utf8');
}

function readJson(relPath, root = REPO_ROOT) {
  return JSON.parse(readUtf8(relPath, root));
}

function extractFunctionBlock(source, exportName) {
  const marker = `exports.${exportName} =`;
  const start = source.indexOf(marker);
  if (start === -1) return null;
  const end = source.indexOf('\n);', start + marker.length);
  return end === -1 ? source.slice(start) : source.slice(start, end + 3);
}

export function evaluateExpensesCutoverReadiness({ target = 'uat', root = REPO_ROOT } = {}) {
  const normalizedTarget = String(target || 'uat')
    .trim()
    .toLowerCase();
  if (normalizedTarget !== 'uat' && normalizedTarget !== 'production') {
    throw new Error(`Unsupported --target "${target}". Expected "uat" or "production".`);
  }

  const checks = [];
  const record = (id, title, pass, detail) => {
    checks.push({ id, title, status: pass ? 'pass' : 'fail', detail });
  };

  // 1. Namespace & 21-collection parity
  const ns = require(path.join(root, 'Website/functions/expensesNamespace.js'));
  const uatKeys = Object.values(ns.UAT_COLLECTIONS);
  const prodKeys = Object.values(ns.PRODUCTION_COLLECTIONS);
  const allUnique = new Set([...uatKeys, ...prodKeys]).size === uatKeys.length + prodKeys.length;
  const namespacePass =
    ns.COLLECTION_KEYS.length === 21 &&
    uatKeys.every((c) => c.startsWith('_expensesUat_')) &&
    allUnique &&
    ns.expensesEnvironment({}) === 'uat' &&
    ns.expensesEnvironment({ MWA_EXPENSES_ENV: 'production' }) === 'production';
  record(
    'namespace-parity',
    '21-collection UAT/Prod namespace isolation & UAT default',
    namespacePass,
    `keys=${ns.COLLECTION_KEYS.length}, unique=${allUnique}, defaultEnv=${ns.expensesEnvironment({})}`
  );

  // 2. Firestore security rules — zero direct client access on all 42 collections
  const rulesText = readUtf8('Centralised Calendar/firestore.rules', root);
  const missingRules = ns.ALL_EXPENSES_COLLECTION_NAMES.filter((col) => {
    const escaped = col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(
      `match\\s+/${escaped}/\\{path=\\*\\*\\}\\s*\\{\\s*allow\\s+read,\\s*write:\\s*if\\s+false;\\s*\\}`
    );
    return !re.test(rulesText);
  });
  record(
    'firestore-rules-lock',
    'Firestore rules enforce server-only access across all 42 Expenses collections',
    missingRules.length === 0,
    missingRules.length === 0
      ? `42/42 collections locked (allow read, write: if false)`
      : `Missing server-only rule for: ${missingRules.join(', ')}`
  );

  // 3. Firestore composite index symmetry (UAT <-> Production)
  const indexesJson = readJson('Centralised Calendar/firestore.indexes.json', root);
  const uatToProd = Object.fromEntries(
    ns.COLLECTION_KEYS.map((k) => [ns.UAT_COLLECTIONS[k], ns.PRODUCTION_COLLECTIONS[k]])
  );
  const prodNameSet = new Set(prodKeys);
  const uatIndexes = (indexesJson.indexes || []).filter((i) =>
    String(i.collectionGroup || '').startsWith('_expensesUat_')
  );
  const prodIndexes = (indexesJson.indexes || []).filter((i) => prodNameSet.has(i.collectionGroup));
  const signature = (col, fields) => JSON.stringify({ col, fields });
  const prodSigSet = new Set(prodIndexes.map((i) => signature(i.collectionGroup, i.fields)));
  const uatMappedSigSet = new Set(
    uatIndexes.map((i) => signature(uatToProd[i.collectionGroup] || i.collectionGroup, i.fields))
  );
  const missingInProd = uatIndexes.filter(
    (i) => !prodSigSet.has(signature(uatToProd[i.collectionGroup] || i.collectionGroup, i.fields))
  );
  const missingInUat = prodIndexes.filter(
    (i) => !uatMappedSigSet.has(signature(i.collectionGroup, i.fields))
  );
  record(
    'firestore-index-symmetry',
    'Symmetrical UAT and Production Firestore composite indexes',
    uatIndexes.length > 0 &&
      uatIndexes.length === prodIndexes.length &&
      missingInProd.length === 0 &&
      missingInUat.length === 0,
    `uat=${uatIndexes.length}, prod=${prodIndexes.length}, missingInProd=${missingInProd.length}, missingInUat=${missingInUat.length}`
  );

  // 4. adminModules.json parity & live-flag gate
  const webModules = readJson('Website/functions/adminModules.json', root);
  const calModules = readJson('Centralised Calendar/functions/adminModules.json', root);
  const webExp = (webModules.modules || []).find((m) => m.id === 'expenses');
  const calExp = (calModules.modules || []).find((m) => m.id === 'expenses');
  const modulesMatch =
    Boolean(webExp && calExp) && JSON.stringify(webExp) === JSON.stringify(calExp);
  const expectedLive = normalizedTarget === 'production';
  const liveMatchesTarget = Boolean(webExp) && webExp.live === expectedLive;
  record(
    'admin-modules-gate',
    `adminModules.json parity & expenses.live === ${expectedLive} (${normalizedTarget})`,
    modulesMatch && liveMatchesTarget,
    !modulesMatch
      ? 'Website/functions/adminModules.json and Centralised Calendar/functions/adminModules.json differ for expenses'
      : liveMatchesTarget
        ? `Both Website & Calendar adminModules.json match (expenses.live=${webExp.live})`
        : `Both adminModules.json currently have expenses.live=${webExp.live}; expected ${expectedLive} for --target=${normalizedTarget}`
  );

  // 5. Firebase Hosting rewrites & precedence
  const firebaseJson = readJson('Website/firebase.json', root);
  const hostingList = Array.isArray(firebaseJson.hosting)
    ? firebaseJson.hosting
    : [firebaseJson.hosting];
  const rewrites = hostingList.flatMap((h) => h?.rewrites || []);
  const findRewriteIndex = (source, functionId) =>
    rewrites.findIndex(
      (r) =>
        r.source === source &&
        r.function?.functionId === functionId &&
        r.function?.region === 'australia-southeast1'
    );
  const idxDocsExact = findRewriteIndex('/api/expenses/documents', 'expensesDocumentsApi');
  const idxDocsWild = findRewriteIndex('/api/expenses/documents/**', 'expensesDocumentsApi');
  const idxBackupsExact = findRewriteIndex('/api/expenses/backups', 'expensesDocumentsApi');
  const idxBackupsWild = findRewriteIndex('/api/expenses/backups/**', 'expensesDocumentsApi');
  const idxApiWild = findRewriteIndex('/api/expenses/**', 'expensesApi');
  const rewritesPass =
    idxDocsExact >= 0 &&
    idxDocsWild >= 0 &&
    idxBackupsExact >= 0 &&
    idxBackupsWild >= 0 &&
    idxApiWild >= 0 &&
    idxDocsExact < idxApiWild &&
    idxDocsWild < idxApiWild &&
    idxBackupsExact < idxApiWild &&
    idxBackupsWild < idxApiWild;
  record(
    'hosting-rewrites',
    'Firebase Hosting rewrites & precedence (documents/backups -> expensesDocumentsApi before expensesApi)',
    rewritesPass,
    `docs=(${idxDocsExact},${idxDocsWild}), backups=(${idxBackupsExact},${idxBackupsWild}), api=${idxApiWild}`
  );

  // 6. Least-privilege secret isolation across the 4 Expenses Cloud Functions
  const indexJs = readUtf8('Website/functions/index.js', root);
  const apiBlock = extractFunctionBlock(indexJs, 'expensesApi') || '';
  const docsBlock = extractFunctionBlock(indexJs, 'expensesDocumentsApi') || '';
  const workerBlock = extractFunctionBlock(indexJs, 'expensesWorker') || '';
  const reminderBlock = extractFunctionBlock(indexJs, 'expensesMonthlyReminder') || '';
  const secretIsolationPass =
    /secrets:\s*\[expensesPayeeKey\]/.test(apiBlock) &&
    !/expensesR2|mailSecrets/.test(apiBlock) &&
    /memory:\s*'1GiB'/.test(docsBlock) &&
    /secrets:\s*\[expensesR2AccessKey,\s*expensesR2SecretKey\]/.test(docsBlock) &&
    !/expensesPayeeKey|mailSecrets/.test(docsBlock) &&
    /secrets:\s*mailSecrets/.test(workerBlock) &&
    !/expensesPayeeKey|expensesR2/.test(workerBlock) &&
    !/secrets\s*:/.test(reminderBlock);
  record(
    'secret-isolation',
    'Least-privilege Secret Manager bindings across all 4 Expenses Cloud Functions',
    secretIsolationPass,
    secretIsolationPass
      ? 'expensesApi=[payeeKey], expensesDocumentsApi=[r2Keys,1GiB], expensesWorker=[mailSecrets], expensesMonthlyReminder=[none]'
      : 'Secret binding mismatch detected in Website/functions/index.js'
  );

  // 7. R2 bucket isolation guardrails
  const docsMod = require(path.join(root, 'Website/functions/expensesDocuments.js'));
  const uatBucket = docsMod.resolveBucketConfig({ MWA_EXPENSES_ENV: 'uat' });
  const prodBucket = docsMod.resolveBucketConfig({ MWA_EXPENSES_ENV: 'production' });
  let rejectsProdInUat = false;
  let rejectsUatInProd = false;
  try {
    docsMod.resolveBucketConfig({
      MWA_EXPENSES_ENV: 'uat',
      MWA_EXPENSES_R2_UAT_BUCKET: 'expense-documents'
    });
  } catch {
    rejectsProdInUat = true;
  }
  try {
    docsMod.resolveBucketConfig({
      MWA_EXPENSES_ENV: 'production',
      MWA_EXPENSES_R2_PROD_BUCKET: 'expense-documents-uat'
    });
  } catch {
    rejectsUatInProd = true;
  }
  const r2Pass =
    uatBucket.r2BucketEnv === 'uat' &&
    uatBucket.bucket === 'expense-documents-uat' &&
    prodBucket.r2BucketEnv === 'production' &&
    prodBucket.bucket === 'expense-documents' &&
    rejectsProdInUat &&
    rejectsUatInProd;
  record(
    'r2-bucket-isolation',
    'Cloudflare R2 UAT vs Production bucket isolation & cross-env guardrails',
    r2Pass,
    `uat=${uatBucket.bucket}, prod=${prodBucket.bucket}, crossEnvBlocked=${rejectsProdInUat && rejectsUatInProd}`
  );

  // 8. Calendar eventMergeService Expenses namespace alignment
  const mergeJs = readUtf8('Centralised Calendar/functions/eventMergeService.js', root);
  const mergeAligned =
    mergeJs.includes('MWA_EXPENSES_ENV') &&
    mergeJs.includes('_expensesUat_') &&
    mergeJs.includes('event.merged_relinked');
  record(
    'calendar-merge-alignment',
    'Calendar eventMergeService.js respects MWA_EXPENSES_ENV & writes financeAudit',
    mergeAligned,
    mergeAligned
      ? 'eventMergeService re-links Expenses across active MWA_EXPENSES_ENV namespace'
      : 'Calendar eventMergeService.js missing Expenses namespace/audit alignment'
  );

  // 9. Required VS-20 documentation & runbook files present
  const requiredDocs = [
    'Project Documentation/3. Modules/Expenses Management/Expenses Management - Architecture and Delivery Plan.md',
    'Project Documentation/3. Modules/Expenses Management/Expenses Management - Volunteer Claimant Guide.md',
    'Project Documentation/3. Modules/Expenses Management/Expenses Management - Treasurer and Office-Bearer Guide.md',
    'Project Documentation/3. Modules/Expenses Management/Expenses Management - UAT Sign-Off and Production Cutover Runbook.md'
  ];
  const missingDocs = requiredDocs.filter((p) => !fs.existsSync(path.join(root, p)));
  record(
    'documentation-complete',
    'Required Expenses guides, architecture baseline & UAT/cutover runbook exist',
    missingDocs.length === 0,
    missingDocs.length === 0
      ? `${requiredDocs.length}/${requiredDocs.length} documents present`
      : `Missing: ${missingDocs.join(', ')}`
  );

  const failedCount = checks.filter((c) => c.status !== 'pass').length;
  return {
    target: normalizedTarget,
    ready: failedCount === 0,
    passedCount: checks.length - failedCount,
    failedCount,
    totalCount: checks.length,
    checks
  };
}

function main() {
  const args = process.argv.slice(2);
  const targetArg = args.find((a) => a.startsWith('--target='));
  const target = targetArg ? targetArg.slice('--target='.length) : 'uat';
  const jsonOutput = args.includes('--json');

  const report = evaluateExpensesCutoverReadiness({ target });

  if (jsonOutput) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(
      `Expenses Management Pre-Flight Cutover Check (target=${report.target}): ${report.passedCount}/${report.totalCount} passed`
    );
    for (const c of report.checks) {
      const icon = c.status === 'pass' ? '[PASS]' : '[FAIL]';
      console.log(`  ${icon} ${c.id}: ${c.title} — ${c.detail}`);
    }
    if (!report.ready && report.target === 'production') {
      console.log(
        '\nNote: Production cutover switches are intentionally held OFF until formal MWA UAT sign-off and explicit deployment authorisation.'
      );
    }
  }

  process.exit(report.ready ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
