// Server-side Expenses access registry & principal resolution (#67 / #68).
// Reads/writes the unified UAT-namespaced Expenses access collection
// (`_expensesUat_access/{email}` -> `expenseAccess/{email}` at cutover)
// and enforces #55 sessionAllowed guardrails, Google-only volunteer auth,
// sticky-UID reset on re-activation, and canonical immutable financeAudit logging.

const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail, sessionAllowed } = require('./adminAccess');
const { resolveAdmin } = require('./moduleAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { buildPrincipal, canPerform, validateRoleAssignment } = require('./expensesRbac');
const { writeFinanceAuditInTx } = require('./expensesAudit');

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

async function resolveExpensesPrincipal(db, uid, token, options = {}) {
  const env = options.env || process.env;
  const email = normalizeEmail(token?.email);
  if (!uid || !email || token?.email_verified !== true) return null;

  const provider = token.firebase?.sign_in_provider || '';
  const accessCol = expensesCollection('access', env);
  const environment = expensesEnvironment(env);

  const [adminActor, settingsSnap] = await Promise.all([
    resolveAdmin(db, uid, token, null),
    db.doc('calendarSettings/auth').get()
  ]);

  const passwordLoginDisabled =
    settingsSnap.exists && settingsSnap.data()?.passwordLoginDisabled === true;

  if (!sessionAllowed({ provider, passwordLoginDisabled })) return null;

  // Non-admin Volunteers MUST sign in with verified Google Auth.
  if (!adminActor && provider !== 'google.com') return null;

  const ref = db.doc(`${accessCol}/${email}`);
  const accessDoc = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data();
    if (data.status === 'active') {
      if (data.uid && data.uid !== uid) return { __identityMismatch: true };
      if (!data.uid) {
        const boundAt = FieldValue.serverTimestamp();
        tx.update(ref, { uid, boundAt });
        return { ...data, uid, boundAt };
      }
    }
    return data;
  });

  if (accessDoc?.__identityMismatch) return null;

  // Non-admins without an active Expenses access record are denied.
  if (!adminActor && (!accessDoc || accessDoc.status !== 'active')) return null;

  return buildPrincipal({
    uid,
    email,
    isAdmin: !!adminActor,
    accessDoc,
    environment
  });
}

async function upsertExpensesAccess(
  db,
  {
    actor,
    email,
    displayName = '',
    status = 'active',
    claimantEligible = false,
    roles = [],
    portfolioIds = [],
    expectedRevision = null,
    idempotencyKey = null,
    note = '',
    env = process.env
  }
) {
  const check = validateRoleAssignment({
    actor,
    targetEmail: email,
    nextRoles: roles,
    nextStatus: status,
    nextClaimantEligible: claimantEligible,
    nextPortfolioIds: portfolioIds
  });
  if (!check.allowed) {
    throw httpError(check.status, `Expenses access update denied: ${check.reason}`, check.reason);
  }

  const { normalized } = check;
  const cleanName = typeof displayName === 'string' ? displayName.trim().slice(0, 120) : '';
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  const accessCol = expensesCollection('access', env);
  const ref = db.doc(`${accessCol}/${normalized.email}`);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const before = snap.exists ? snap.data() : null;
    const currentRev = Number(before?.revision ?? before?.version ?? 0);
    if (expectedRevision !== null && expectedRevision !== currentRev) {
      throw httpError(
        409,
        'Access record changed since you loaded it. Refresh and retry.',
        'revision-conflict'
      );
    }

    const nextRevision = currentRev + 1;
    // Reset sticky uid whenever re-activating a previously suspended/inactive record
    // so a recreated volunteer account can re-bind cleanly on next Google sign-in (#55/#67).
    const reactivating = before && before.status !== 'active' && normalized.status === 'active';
    const nextUid = reactivating ? null : before?.uid || null;
    const serverNow = FieldValue.serverTimestamp();

    const record = {
      email: normalized.email,
      uid: nextUid,
      displayName: cleanName || before?.displayName || '',
      status: normalized.status,
      claimantEligible: normalized.claimantEligible,
      roles: normalized.roles,
      portfolioIds: normalized.portfolioIds,
      revision: nextRevision,
      version: nextRevision,
      createdAt: before?.createdAt || serverNow,
      createdBy: before?.createdBy || actor.email,
      updatedAt: serverNow,
      updatedBy: actor.email
    };

    tx.set(ref, record);
    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'expenseAccess',
        entityId: normalized.email,
        entityVersion: nextRevision,
        action: before ? 'access.updated' : 'access.created',
        actor,
        idempotencyKey,
        note: cleanNote,
        before: before
          ? {
              status: before.status,
              claimantEligible: before.claimantEligible,
              roles: before.roles || [],
              portfolioIds: before.portfolioIds || [],
              revision: currentRev,
              version: currentRev
            }
          : null,
        after: {
          status: record.status,
          claimantEligible: record.claimantEligible,
          roles: record.roles,
          portfolioIds: record.portfolioIds,
          revision: nextRevision,
          version: nextRevision
        },
        timestamp: serverNow
      },
      env
    );

    return record;
  });
}

function assertCapability(principal, capability, context = {}) {
  const result = canPerform(principal, capability, context);
  if (!result.allowed) {
    throw httpError(result.status, `Forbidden: ${result.reason}`, result.reason);
  }
  return true;
}

module.exports = {
  resolveExpensesPrincipal,
  upsertExpensesAccess,
  assertCapability,
  httpError
};
