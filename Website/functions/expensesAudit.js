// Immutable financeAudit writer, optimistic concurrency (`version`), SHA-256
// idempotency ledger, non-destructive delete guardrails, and RBAC-scoped read
// helpers for Expenses Management (#68).

const { createHash } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { SCHEMA_VERSION, isUnderStatutoryRetention } = require('./expensesSchema');

const DEFAULT_IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const SCRUBBED_AUDIT_KEYS = new Set([
  'encryptedpayload',
  'ciphertext',
  'iv',
  'authtag',
  'bsb',
  'rawbsb',
  'unmaskedbsb',
  'accountnumber',
  'rawaccountnumber',
  'unmaskedaccountnumber',
  'accountholder',
  'accountholdername',
  'bankaccountnumber'
]);

// Collections where records may NEVER be deleted (even in draft; voids/reversals only).
const NEVER_DELETABLE_COLLECTIONS = new Set([
  'financeAudit',
  'access',
  'suppliers',
  'payeeVault',
  'payments',
  'paymentAllocations',
  'bankImports',
  'bankTransactions',
  'reconciliationAllocations',
  'approvalPolicies',
  'approvalActions',
  'settings',
  'exportJobs',
  'outbox',
  'idempotency'
]);

// Collections where ONLY unsubmitted `status === 'draft'` records may be discarded.
const DRAFT_ONLY_DELETABLE_COLLECTIONS = new Set(['expenses', 'purchaseRequests', 'budgets']);

function auditError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function hashIdempotencyPayload(payload) {
  return createHash('sha256')
    .update(canonicalJson(payload ?? null))
    .digest('hex');
}

function validateIdempotencyKey(key) {
  if (typeof key !== 'string') {
    throw auditError(
      400,
      'idempotencyKey is required and must be a string.',
      'invalid-idempotency-key'
    );
  }
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(trimmed)) {
    throw auditError(
      400,
      'idempotencyKey must be 1..128 characters ([a-zA-Z0-9._:-]).',
      'invalid-idempotency-key'
    );
  }
  return trimmed;
}

function buildIdempotencyDocId({ scope, actorUid, idempotencyKey }) {
  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const cleanScope = String(scope || 'mutation').trim();
  const cleanActor = String(actorUid || 'system').trim();
  return createHash('sha256').update(`${cleanScope}|${cleanActor}|${cleanKey}`).digest('hex');
}

function sanitizeAuditSnapshot(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  if (value instanceof Timestamp) return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeAuditSnapshot(item));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    const norm = k.replace(/[_-]/g, '').toLowerCase();
    if (SCRUBBED_AUDIT_KEYS.has(norm)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && v.constructor === Object) {
      out[k] = sanitizeAuditSnapshot(v);
    } else if (Array.isArray(v)) {
      out[k] = sanitizeAuditSnapshot(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function buildFinanceAuditEntry({
  environment = 'uat',
  entityType,
  entityId,
  entityVersion = 1,
  action,
  actor,
  idempotencyKey = null,
  note = '',
  before = null,
  after = null,
  timestamp = FieldValue.serverTimestamp()
}) {
  if (!entityType || typeof entityType !== 'string') {
    throw auditError(400, 'financeAudit entityType is required.', 'invalid-audit-entry');
  }
  if (!entityId || typeof entityId !== 'string') {
    throw auditError(400, 'financeAudit entityId is required.', 'invalid-audit-entry');
  }
  if (!action || typeof action !== 'string') {
    throw auditError(400, 'financeAudit action is required.', 'invalid-audit-entry');
  }
  const actorEmail = normalizeEmail(actor?.email) || 'system@muhammadiwelfare.org.au';
  const actorUid = actor?.uid || 'system';
  const actorRoles = Array.isArray(actor?.roles) ? [...actor.roles] : [];
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  return {
    schemaVersion: SCHEMA_VERSION,
    environment: environment === 'production' ? 'production' : 'uat',
    entityType,
    entityId,
    entityVersion: Number.isSafeInteger(entityVersion) && entityVersion >= 1 ? entityVersion : 1,
    action,
    actorUid,
    actorEmail,
    actorRoles,
    idempotencyKey: idempotencyKey ? String(idempotencyKey) : null,
    note: cleanNote,
    before: sanitizeAuditSnapshot(before),
    after: sanitizeAuditSnapshot(after),
    timestamp
  };
}

function writeFinanceAuditInTx(tx, db, entryInput, env = process.env) {
  const auditCol = expensesCollection('financeAudit', env);
  const environment = expensesEnvironment(env);
  const ref = db.collection(auditCol).doc();
  const entry = buildFinanceAuditEntry({
    ...entryInput,
    environment
  });
  if (typeof tx.create === 'function') {
    tx.create(ref, entry);
  } else {
    tx.set(ref, entry);
  }
  return { auditRef: ref, auditId: ref.id || ref.path.split('/').pop(), entry };
}

function assertNonDestructiveDeleteAllowed(collectionKey, record, asOfDate = new Date()) {
  if (NEVER_DELETABLE_COLLECTIONS.has(collectionKey)) {
    throw auditError(
      409,
      `Destructive deletion is prohibited on "${collectionKey}"; use a void or reversal mutation.`,
      'destructive-delete-prohibited'
    );
  }
  if (!record) {
    throw auditError(404, 'Record not found.', 'not-found');
  }
  if (DRAFT_ONLY_DELETABLE_COLLECTIONS.has(collectionKey)) {
    if (record.status !== 'draft') {
      throw auditError(
        409,
        `Submitted or finalised "${collectionKey}" records (status="${record.status}") cannot be deleted; void or reverse instead.`,
        'destructive-delete-prohibited'
      );
    }
    return true;
  }
  if (isUnderStatutoryRetention(record, asOfDate)) {
    throw auditError(
      409,
      `Record is under 7-year statutory retention until ${record.retentionUntil} and cannot be deleted.`,
      'statutory-retention-locked'
    );
  }
  throw auditError(
    409,
    `Destructive deletion is prohibited on "${collectionKey}".`,
    'destructive-delete-prohibited'
  );
}

async function runFinancialMutation(
  db,
  {
    actor,
    capability = null,
    capabilityContext = {},
    collectionKey,
    docId,
    expectedVersion,
    idempotencyKey,
    idempotencyScope = null,
    payloadForHash = null,
    action,
    note = '',
    extraReadRefs = [],
    idempotencyTtlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
    env = process.env,
    mutate
  }
) {
  if (!actor || !actor.email || !actor.uid) {
    throw auditError(
      403,
      'Authenticated principal required for financial mutation.',
      'unauthenticated'
    );
  }
  if (capability) {
    const check = canPerform(actor, capability, capabilityContext);
    if (!check.allowed) {
      throw auditError(check.status, `Forbidden: ${check.reason}`, check.reason);
    }
  }
  if (
    typeof expectedVersion !== 'number' ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0
  ) {
    throw auditError(
      400,
      'expectedVersion must be a non-negative integer (0 for create, >=1 for update).',
      'invalid-expected-version'
    );
  }
  if (!docId || typeof docId !== 'string') {
    throw auditError(400, 'Target docId is required.', 'invalid-doc-id');
  }
  if (typeof mutate !== 'function') {
    throw auditError(500, 'mutate callback is required.', 'missing-mutate-handler');
  }

  const cleanIdemKey = validateIdempotencyKey(idempotencyKey);
  const scope = idempotencyScope || `${collectionKey}:${action}`;
  const payloadHash = hashIdempotencyPayload(payloadForHash ?? { collectionKey, docId, action });
  const idemDocId = buildIdempotencyDocId({
    scope,
    actorUid: actor.uid,
    idempotencyKey: cleanIdemKey
  });

  const targetCol = expensesCollection(collectionKey, env);
  const idemCol = expensesCollection('idempotency', env);
  const targetRef = db.doc(`${targetCol}/${docId}`);
  const idemRef = db.doc(`${idemCol}/${idemDocId}`);

  return db.runTransaction(async (tx) => {
    // Firestore rule: perform ALL reads before ANY writes.
    const [idemSnap, targetSnap, ...extraSnapshots] = await Promise.all([
      tx.get(idemRef),
      tx.get(targetRef),
      ...extraReadRefs.map((r) => tx.get(r))
    ]);

    if (idemSnap.exists) {
      const existing = idemSnap.data();
      if (existing.payloadHash !== payloadHash) {
        throw auditError(
          409,
          'Idempotency key has already been used with a different mutation payload.',
          'idempotency-payload-mismatch'
        );
      }
      return {
        replayed: true,
        version: existing.resultVersion,
        auditId: existing.auditId,
        record: targetSnap.exists ? targetSnap.data() : null
      };
    }

    const before = targetSnap.exists ? targetSnap.data() : null;
    const currentVersion = before ? Number(before.version ?? before.revision ?? 0) : 0;

    if (expectedVersion === 0) {
      if (targetSnap.exists) {
        throw auditError(
          409,
          `Record ${collectionKey}/${docId} already exists at version ${currentVersion}.`,
          'version-conflict'
        );
      }
    } else {
      if (!targetSnap.exists) {
        throw auditError(404, `Record ${collectionKey}/${docId} does not exist.`, 'not-found');
      }
      if (currentVersion !== expectedVersion) {
        throw auditError(
          409,
          `Version conflict on ${collectionKey}/${docId}: expected version ${expectedVersion}, found ${currentVersion}.`,
          'version-conflict'
        );
      }
    }

    const nextVersion = currentVersion + 1;
    const serverNow = FieldValue.serverTimestamp();

    const mutationResult = await mutate({
      tx,
      before,
      nextVersion,
      serverNow,
      extraSnapshots
    });

    if (!mutationResult || !mutationResult.record || typeof mutationResult.record !== 'object') {
      throw auditError(
        500,
        'Financial mutations cannot delete records; return an updated record (or void/reverse).',
        'destructive-delete-prohibited'
      );
    }

    const finalRecord = {
      ...mutationResult.record,
      version: nextVersion,
      createdAt: before?.createdAt ?? serverNow,
      createdBy: before?.createdBy ?? actor.email,
      updatedAt: serverNow,
      updatedBy: actor.email
    };

    if (expectedVersion === 0 && typeof tx.create === 'function') {
      tx.create(targetRef, finalRecord);
    } else {
      tx.set(targetRef, finalRecord);
    }

    for (const extra of mutationResult.extraWrites || []) {
      const mode = extra.mode || 'set';
      if (mode === 'delete') {
        assertNonDestructiveDeleteAllowed(extra.collectionKey || collectionKey, extra.before);
        if (typeof tx.delete === 'function') tx.delete(extra.ref);
      } else if (mode === 'create' && typeof tx.create === 'function') {
        tx.create(extra.ref, extra.data);
      } else if (mode === 'update' && typeof tx.update === 'function') {
        tx.update(extra.ref, extra.data);
      } else {
        tx.set(extra.ref, extra.data);
      }
    }

    const { auditId } = writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: collectionKey,
        entityId: docId,
        entityVersion: nextVersion,
        action,
        actor,
        idempotencyKey: cleanIdemKey,
        note,
        before: mutationResult.auditBefore !== undefined ? mutationResult.auditBefore : before,
        after: mutationResult.auditAfter !== undefined ? mutationResult.auditAfter : finalRecord,
        timestamp: serverNow
      },
      env
    );

    const idemRecord = {
      schemaVersion: SCHEMA_VERSION,
      scope,
      actorUid: actor.uid,
      actorEmail: normalizeEmail(actor.email),
      idempotencyKey: cleanIdemKey,
      payloadHash,
      entityType: collectionKey,
      entityId: docId,
      resultVersion: nextVersion,
      auditId,
      createdAt: serverNow,
      expiresAt: Timestamp.fromMillis(Date.now() + idempotencyTtlMs)
    };
    if (typeof tx.create === 'function') {
      tx.create(idemRef, idemRecord);
    } else {
      tx.set(idemRef, idemRecord);
    }

    return {
      replayed: false,
      version: nextVersion,
      auditId,
      record: finalRecord
    };
  });
}

async function deleteDraftRecord(
  db,
  { actor, collectionKey, docId, expectedVersion, idempotencyKey, note = '', env = process.env }
) {
  if (!actor || !actor.email || !actor.uid) {
    throw auditError(403, 'Authenticated principal required.', 'unauthenticated');
  }
  const cleanIdemKey = validateIdempotencyKey(idempotencyKey);
  const scope = `${collectionKey}:draft.discarded`;
  const payloadHash = hashIdempotencyPayload({ collectionKey, docId, expectedVersion });
  const idemDocId = buildIdempotencyDocId({
    scope,
    actorUid: actor.uid,
    idempotencyKey: cleanIdemKey
  });

  const targetCol = expensesCollection(collectionKey, env);
  const idemCol = expensesCollection('idempotency', env);
  const targetRef = db.doc(`${targetCol}/${docId}`);
  const idemRef = db.doc(`${idemCol}/${idemDocId}`);

  return db.runTransaction(async (tx) => {
    const [idemSnap, targetSnap] = await Promise.all([tx.get(idemRef), tx.get(targetRef)]);
    if (idemSnap.exists) {
      const existing = idemSnap.data();
      if (existing.payloadHash !== payloadHash) {
        throw auditError(
          409,
          'Idempotency key has already been used with a different payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { replayed: true, deleted: true, auditId: existing.auditId };
    }

    const before = targetSnap.exists ? targetSnap.data() : null;
    assertNonDestructiveDeleteAllowed(collectionKey, before);

    const currentVersion = Number(before.version ?? 0);
    if (currentVersion !== expectedVersion) {
      throw auditError(
        409,
        `Version conflict on ${collectionKey}/${docId}: expected version ${expectedVersion}, found ${currentVersion}.`,
        'version-conflict'
      );
    }

    if (collectionKey === 'expenses') {
      const ownCheck = canPerform(actor, CAPABILITIES.CLAIMS_WITHDRAW_OWN, { claim: before });
      if (!ownCheck.allowed) {
        throw auditError(ownCheck.status, `Forbidden: ${ownCheck.reason}`, ownCheck.reason);
      }
    }

    if (typeof tx.delete === 'function') {
      tx.delete(targetRef);
    }

    const serverNow = FieldValue.serverTimestamp();
    const { auditId } = writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: collectionKey,
        entityId: docId,
        entityVersion: currentVersion,
        action: 'draft.discarded',
        actor,
        idempotencyKey: cleanIdemKey,
        note,
        before,
        after: null,
        timestamp: serverNow
      },
      env
    );

    const idemRecord = {
      schemaVersion: SCHEMA_VERSION,
      scope,
      actorUid: actor.uid,
      actorEmail: normalizeEmail(actor.email),
      idempotencyKey: cleanIdemKey,
      payloadHash,
      entityType: collectionKey,
      entityId: docId,
      resultVersion: currentVersion,
      auditId,
      createdAt: serverNow,
      expiresAt: Timestamp.fromMillis(Date.now() + DEFAULT_IDEMPOTENCY_TTL_MS)
    };
    if (typeof tx.create === 'function') {
      tx.create(idemRef, idemRecord);
    } else {
      tx.set(idemRef, idemRecord);
    }

    return { replayed: false, deleted: true, auditId };
  });
}

// RBAC-scoped read evaluation for Expense claims (#67 / #68).
// - Office bearers (Treasurer, President, Secretary) & Auditor -> full read (`claims.read_all`).
// - Super Admin WITHOUT an office-bearer/auditor role -> DENIED 403 (Separation of Duties).
// - Portfolio Manager -> assigned `portfolioIds` (`claims.read_portfolio`) OR own claims.
// - Volunteer -> strictly own claims (`claims.read_own`).
function canReadExpenseRecord(principal, expense) {
  if (!principal || !principal.email) {
    return { allowed: false, status: 403, reason: 'unauthenticated' };
  }
  if (!expense || typeof expense !== 'object') {
    return { allowed: false, status: 404, reason: 'not-found' };
  }

  if (canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed) {
    return { allowed: true, status: 200, scope: 'all' };
  }

  if (
    expense.portfolioId &&
    canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO, {
      portfolioId: expense.portfolioId
    }).allowed
  ) {
    return { allowed: true, status: 200, scope: 'portfolio' };
  }

  const ownCheck = canPerform(principal, CAPABILITIES.CLAIMS_READ_OWN, { claim: expense });
  if (ownCheck.allowed) {
    return { allowed: true, status: 200, scope: 'own' };
  }

  // Distinguish cross-portfolio vs cross-claimant vs missing capability for deterministic diagnostics.
  const caps = new Set(principal.capabilities || []);
  if (caps.has(CAPABILITIES.CLAIMS_READ_PORTFOLIO)) {
    return { allowed: false, status: 403, reason: 'portfolio-out-of-scope' };
  }
  if (caps.has(CAPABILITIES.CLAIMS_READ_OWN)) {
    return { allowed: false, status: 403, reason: 'other-claimant-record' };
  }
  return { allowed: false, status: 403, reason: 'missing-capability' };
}

async function getScopedExpense(db, principal, expenseId, options = {}) {
  if (!principal || !principal.email) {
    throw auditError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const env = options.env || process.env;
  const col = expensesCollection('expenses', env);
  const snap = await db.doc(`${col}/${expenseId}`).get();
  if (!snap.exists) {
    throw auditError(404, 'Expense claim not found.', 'not-found');
  }
  const expense = snap.data();
  const check = canReadExpenseRecord(principal, expense);
  if (!check.allowed) {
    throw auditError(check.status, `Forbidden: ${check.reason}`, check.reason);
  }
  return expense;
}

async function listScopedExpenses(
  db,
  principal,
  { portfolioId = null, status = null, limit = 50, env = process.env } = {}
) {
  if (!principal || !principal.email) {
    throw auditError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const colRef = db.collection(expensesCollection('expenses', env));

  if (canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed) {
    let q = colRef;
    if (portfolioId) q = q.where('portfolioId', '==', portfolioId);
    if (status) q = q.where('status', '==', status);
    const snap = await q.orderBy('createdAt', 'desc').limit(safeLimit).get();
    return snap.docs.map((d) => d.data());
  }

  const caps = new Set(principal.capabilities || []);
  if (caps.has(CAPABILITIES.CLAIMS_READ_PORTFOLIO)) {
    const allowedPortfolios = (principal.portfolioIds || []).slice(0, 30);
    if (portfolioId) {
      if (!allowedPortfolios.includes(portfolioId)) {
        throw auditError(403, 'Forbidden: portfolio-out-of-scope', 'portfolio-out-of-scope');
      }
      let q = colRef.where('portfolioId', '==', portfolioId);
      if (status) q = q.where('status', '==', status);
      const snap = await q.orderBy('createdAt', 'desc').limit(safeLimit).get();
      return snap.docs.map((d) => d.data());
    }
    if (allowedPortfolios.length > 0) {
      let q = colRef.where('portfolioId', 'in', allowedPortfolios);
      if (status) q = q.where('status', '==', status);
      const snap = await q.orderBy('createdAt', 'desc').limit(safeLimit).get();
      return snap.docs.map((d) => d.data());
    }
  }

  if (caps.has(CAPABILITIES.CLAIMS_READ_OWN)) {
    if (portfolioId) {
      throw auditError(403, 'Forbidden: portfolio-out-of-scope', 'portfolio-out-of-scope');
    }
    if (!principal.uid) {
      throw auditError(403, 'Forbidden: missing-uid', 'missing-uid');
    }
    let q = colRef.where('claimantUid', '==', principal.uid);
    if (status) q = q.where('status', '==', status);
    const snap = await q.orderBy('createdAt', 'desc').limit(safeLimit).get();
    return snap.docs.map((d) => d.data());
  }

  throw auditError(403, 'Forbidden: missing-capability', 'missing-capability');
}

module.exports = {
  DEFAULT_IDEMPOTENCY_TTL_MS,
  canonicalJson,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  buildIdempotencyDocId,
  sanitizeAuditSnapshot,
  buildFinanceAuditEntry,
  writeFinanceAuditInTx,
  assertNonDestructiveDeleteAllowed,
  runFinancialMutation,
  deleteDraftRecord,
  canReadExpenseRecord,
  getScopedExpense,
  listScopedExpenses
};
