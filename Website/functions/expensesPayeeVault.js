// Key-versioned AES-256-GCM Payee Bank Vault & Dual-Control Verification (#175 / VS-2).
// Encrypts account holder name, Australian BSB, and account number at rest in
// `_expensesUat_payeeVault` / `_expensePayeeVault` using `MWA_EXPENSES_PAYEE_KEY`.
// Never stores, logs, or returns plaintext bank details in Firestore, financeAudit, or JSON APIs.

const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const { SCHEMA_VERSION, validatePayeeVaultEnvelope } = require('./expensesSchema');
const { writeFinanceAuditInTx } = require('./expensesAudit');

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const LOCAL_EMULATOR_FALLBACK_SEED = 'mwa-local-emulator-only-payee-vault-key-v1';

function decodeKeyMaterial(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  const b64 = Buffer.from(value, 'base64');
  if (b64.length === KEY_BYTES) return b64;
  return null;
}

function parseKeyRing(rawSecret, env = process.env) {
  const raw = typeof rawSecret === 'string' ? rawSecret.trim() : '';
  if (!raw) {
    if (env?.FUNCTIONS_EMULATOR === 'true') {
      const devKey = createHash('sha256').update(LOCAL_EMULATOR_FALLBACK_SEED).digest();
      return { activeVersion: 1, keys: new Map([[1, devKey]]) };
    }
    throw httpError(503, 'Payee vault encryption key is not configured.', 'payee-key-unavailable');
  }

  const keys = new Map();
  let activeVersion = null;
  const entries = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const entry of entries) {
    const versioned = /^v(\d+):(.+)$/i.exec(entry);
    const version = versioned ? Number.parseInt(versioned[1], 10) : 1;
    const material = versioned ? versioned[2].trim() : entry;
    if (!Number.isInteger(version) || version < 1) {
      throw httpError(503, 'Invalid payee vault key version.', 'payee-key-invalid');
    }
    const buf = decodeKeyMaterial(material);
    if (!buf || buf.length !== KEY_BYTES) {
      throw httpError(
        503,
        'Payee vault key must be 32 bytes (64 hex chars or base64).',
        'payee-key-invalid'
      );
    }
    if (activeVersion === null) activeVersion = version;
    keys.set(version, buf);
  }

  if (activeVersion === null || keys.size === 0) {
    throw httpError(503, 'Payee vault encryption key is invalid.', 'payee-key-invalid');
  }

  return { activeVersion, keys };
}

function buildAad({ payeeId, ownerType, ownerId, keyVersion }) {
  return Buffer.from(`mwa-payee-vault|${payeeId}|${ownerType}|${ownerId}|v${keyVersion}`, 'utf8');
}

function normalizeAustralianBsb(raw) {
  const digits = String(raw || '').replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(digits)) {
    throw httpError(400, 'Enter a valid 6-digit Australian BSB (e.g. 062-000).', 'invalid-bsb');
  }
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

function normalizeAustralianAccountNumber(raw) {
  const digits = String(raw || '').replace(/[\s-]+/g, '');
  if (!/^\d{5,10}$/.test(digits)) {
    throw httpError(
      400,
      'Enter a valid Australian bank account number (5 to 10 digits).',
      'invalid-account-number'
    );
  }
  return digits;
}

function normalizeAccountHolder(raw) {
  const clean = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < 2 || clean.length > 120) {
    throw httpError(
      400,
      'Account holder name must be between 2 and 120 characters.',
      'invalid-account-holder'
    );
  }
  return clean;
}

function maskBsb(normalizedBsb) {
  return `***-${normalizedBsb.slice(-3)}`;
}

function maskAccountNumber(normalizedAccountNumber) {
  const len = normalizedAccountNumber.length;
  const visible = len >= 8 ? 4 : 3;
  const starCount = Math.max(4, len - visible);
  return `${'*'.repeat(starCount)}${normalizedAccountNumber.slice(-visible)}`;
}

function maskAccountHolder(normalizedHolder) {
  return normalizedHolder
    .split(' ')
    .map((word) => {
      if (word.length <= 2) return `${word[0]}*`;
      return `${word.slice(0, 2)}${'*'.repeat(Math.min(word.length - 2, 6))}`;
    })
    .join(' ');
}

function volunteerPayeeId(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw httpError(400, 'Valid volunteer email is required.', 'invalid-email');
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 24);
  return `vol_${hash}`;
}

function supplierPayeeId(supplierId) {
  const clean = typeof supplierId === 'string' ? supplierId.trim() : '';
  if (!clean || !/^[a-zA-Z0-9._:-]+$/.test(clean) || clean.length > 100) {
    throw httpError(400, 'Valid supplierId is required.', 'invalid-supplier-id');
  }
  return `sup_${clean}`;
}

function encryptPayeeBankDetails(
  { accountHolder, bsb, accountNumber },
  { payeeId, ownerType, ownerId, rawSecret, env = process.env }
) {
  const cleanHolder = normalizeAccountHolder(accountHolder);
  const cleanBsb = normalizeAustralianBsb(bsb);
  const cleanAccount = normalizeAustralianAccountNumber(accountNumber);

  const ring = parseKeyRing(rawSecret, env);
  const key = ring.keys.get(ring.activeVersion);
  const iv = randomBytes(IV_BYTES);
  const aad = buildAad({ payeeId, ownerType, ownerId, keyVersion: ring.activeVersion });

  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(
    JSON.stringify({
      accountHolder: cleanHolder,
      bsb: cleanBsb,
      accountNumber: cleanAccount
    }),
    'utf8'
  );
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    maskedAccountHolder: maskAccountHolder(cleanHolder),
    maskedBsb: maskBsb(cleanBsb),
    maskedAccountNumber: maskAccountNumber(cleanAccount),
    encryptedPayload: {
      algorithm: ALGORITHM,
      keyVersion: ring.activeVersion,
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      ciphertext: ciphertext.toString('base64')
    }
  };
}

// Server-only in-memory decryption for restricted Bank Transfer Statements (VS-9).
// Never expose decrypted output in standard JSON API responses or logs.
function decryptPayeeBankDetails(
  encryptedPayload,
  { payeeId, ownerType, ownerId, rawSecret, env = process.env }
) {
  if (!encryptedPayload || encryptedPayload.algorithm !== ALGORITHM) {
    throw httpError(500, 'Unsupported encrypted payee payload.', 'invalid-payee-envelope');
  }
  const ring = parseKeyRing(rawSecret, env);
  const key = ring.keys.get(Number(encryptedPayload.keyVersion));
  if (!key) {
    throw httpError(
      503,
      `Payee vault key version v${encryptedPayload.keyVersion} is not available.`,
      'payee-key-version-missing'
    );
  }
  const iv = Buffer.from(encryptedPayload.iv, 'base64');
  const authTag = Buffer.from(encryptedPayload.authTag, 'base64');
  const ciphertext = Buffer.from(encryptedPayload.ciphertext, 'base64');
  const aad = buildAad({
    payeeId,
    ownerType,
    ownerId,
    keyVersion: Number(encryptedPayload.keyVersion)
  });

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext);
}

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

// Strictly masked projection — NEVER includes encryptedPayload or plaintext bank fields.
function serializePayeeSummary(docData = {}) {
  const version = Number(docData.version ?? 1);
  return {
    id: docData.id || '',
    ownerType: docData.ownerType || 'volunteer',
    ownerId: docData.ownerId || '',
    ownerEmail: docData.ownerEmail || '',
    ownerDisplayName: docData.ownerDisplayName || '',
    verificationStatus: docData.verificationStatus || 'pending_verification',
    maskedAccountHolder: docData.maskedAccountHolder || '',
    maskedBsb: docData.maskedBsb || '',
    maskedAccountNumber: docData.maskedAccountNumber || '',
    keyVersion: Number(docData.encryptedPayload?.keyVersion ?? docData.keyVersion ?? 1),
    editedByUid: docData.editedByUid || null,
    editedByEmail: docData.editedByEmail || null,
    verifiedByUid: docData.verifiedByUid || null,
    verifiedByEmail: docData.verifiedByEmail || null,
    verifiedAt: serializeTimestamp(docData.verifiedAt),
    verificationNote: docData.verificationNote || '',
    rejectedByEmail: docData.rejectedByEmail || null,
    rejectedAt: serializeTimestamp(docData.rejectedAt),
    rejectionReason: docData.rejectionReason || '',
    version,
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

async function getOwnVolunteerPayee(db, actor, { env = process.env } = {}) {
  if (!actor?.email) return null;
  const payeeId = volunteerPayeeId(actor.email);
  const vaultCol = expensesCollection('payeeVault', env);
  const snap = await db.doc(`${vaultCol}/${payeeId}`).get();
  if (!snap.exists) return null;
  return serializePayeeSummary({ id: snap.id, ...snap.data() });
}

async function upsertOwnVolunteerPayee(
  db,
  {
    actor,
    accountHolder,
    bsb,
    accountNumber,
    displayName = '',
    expectedVersion = null,
    idempotencyKey = null,
    rawSecret,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  const email = normalizeEmail(actor.email);
  const payeeId = volunteerPayeeId(email);
  const ownerType = 'volunteer';
  const ownerId = email;

  const encrypted = encryptPayeeBankDetails(
    { accountHolder, bsb, accountNumber },
    { payeeId, ownerType, ownerId, rawSecret, env }
  );

  const vaultCol = expensesCollection('payeeVault', env);
  const ref = db.doc(`${vaultCol}/${payeeId}`);
  const cleanDisplayName = typeof displayName === 'string' ? displayName.trim().slice(0, 120) : '';

  return db
    .runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const before = snap.exists ? snap.data() : null;
      const currentVersion = Number(before?.version ?? 0);
      if (expectedVersion !== null && expectedVersion !== currentVersion) {
        throw httpError(
          409,
          'Bank details changed since you loaded them. Refresh and retry.',
          'version-conflict'
        );
      }

      const nextVersion = currentVersion + 1;
      const serverNow = FieldValue.serverTimestamp();

      const envelope = validatePayeeVaultEnvelope({
        schemaVersion: SCHEMA_VERSION,
        id: payeeId,
        ownerType,
        ownerId,
        verificationStatus: 'pending_verification',
        maskedBsb: encrypted.maskedBsb,
        maskedAccountNumber: encrypted.maskedAccountNumber,
        encryptedPayload: encrypted.encryptedPayload,
        editedByUid: actor.uid,
        editedByEmail: email,
        verifiedByUid: null,
        verifiedByEmail: null,
        version: nextVersion
      });

      const record = {
        ...envelope,
        ownerEmail: email,
        ownerDisplayName: cleanDisplayName || before?.ownerDisplayName || '',
        maskedAccountHolder: encrypted.maskedAccountHolder,
        verifiedAt: null,
        verificationNote: '',
        rejectedByUid: null,
        rejectedByEmail: null,
        rejectedAt: null,
        rejectionReason: '',
        createdAt: before?.createdAt || serverNow,
        updatedAt: serverNow
      };

      tx.set(ref, record);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'payeeVault',
          entityId: payeeId,
          entityVersion: nextVersion,
          action: before ? 'payee.updated' : 'payee.created',
          actor,
          idempotencyKey,
          note: 'Volunteer updated bank details (verification reset to pending_verification)',
          before: before
            ? {
                verificationStatus: before.verificationStatus,
                maskedBsb: before.maskedBsb,
                maskedAccountNumber: before.maskedAccountNumber,
                keyVersion: before.encryptedPayload?.keyVersion ?? null,
                version: currentVersion
              }
            : null,
          after: {
            verificationStatus: record.verificationStatus,
            maskedBsb: record.maskedBsb,
            maskedAccountNumber: record.maskedAccountNumber,
            keyVersion: record.encryptedPayload.keyVersion,
            version: nextVersion
          },
          timestamp: serverNow
        },
        env
      );

      return serializePayeeSummary(record);
    })
    .then(async (summary) => {
      try {
        const { syncPayeeVerificationClaims } = require('./expensesApprovals');
        await syncPayeeVerificationClaims(db, {
          actor,
          payeeId: summary.id,
          ownerEmail: summary.ownerEmail,
          verificationStatus: summary.verificationStatus,
          env
        });
      } catch {
        // Non-fatal if expenses collection is unavailable in isolated unit mocks.
      }
      return summary;
    });
}

async function listPayeeVaultRecords(db, actor, { env = process.env } = {}) {
  const vaultCol = expensesCollection('payeeVault', env);
  const snap = await db.collection(vaultCol).get();
  const items = [];
  snap.forEach((docSnap) => {
    const summary = serializePayeeSummary({ id: docSnap.id, ...docSnap.data() });
    const sameActor =
      (summary.editedByUid && actor?.uid && summary.editedByUid === actor.uid) ||
      (summary.editedByEmail &&
        actor?.email &&
        normalizeEmail(summary.editedByEmail) === normalizeEmail(actor.email));
    items.push({
      ...summary,
      canVerifyByActor: !sameActor
    });
  });

  const statusOrder = { pending_verification: 0, suspended: 1, verified: 2 };
  items.sort((a, b) => {
    const sa = statusOrder[a.verificationStatus] ?? 9;
    const sb = statusOrder[b.verificationStatus] ?? 9;
    if (sa !== sb) return sa - sb;
    return (a.ownerEmail || a.ownerId).localeCompare(b.ownerEmail || b.ownerId, 'en-AU');
  });
  return items;
}

async function verifyOrRejectPayee(
  db,
  {
    actor,
    payeeId,
    decision,
    note = '',
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  const cleanDecision = typeof decision === 'string' ? decision.trim().toLowerCase() : '';
  if (cleanDecision !== 'verify' && cleanDecision !== 'reject') {
    throw httpError(400, 'Decision must be "verify" or "reject".', 'invalid-decision');
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  if (cleanDecision === 'reject' && !cleanNote) {
    throw httpError(
      400,
      'A rejection reason is required when rejecting bank details.',
      'reason-required'
    );
  }

  const cleanId = typeof payeeId === 'string' ? payeeId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid payeeId is required.', 'invalid-payee-id');
  }

  const vaultCol = expensesCollection('payeeVault', env);
  const ref = db.doc(`${vaultCol}/${cleanId}`);

  return db
    .runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw httpError(404, 'Payee bank record not found.', 'payee-not-found');
      }
      const before = snap.data();

      // Enforces Office Bearer capability AND dual-control (403 self-payee-verification-blocked).
      assertCapability(actor, CAPABILITIES.PAYEES_VERIFY, { payee: before });

      const currentVersion = Number(before.version ?? 1);
      if (expectedVersion !== null && expectedVersion !== currentVersion) {
        throw httpError(
          409,
          'Payee record changed since you loaded it. Refresh and retry.',
          'version-conflict'
        );
      }

      if (cleanDecision === 'verify' && before.verificationStatus !== 'pending_verification') {
        throw httpError(
          400,
          'Only pending_verification payee records can be verified.',
          'invalid-state-transition'
        );
      }

      const nextVersion = currentVersion + 1;
      const serverNow = FieldValue.serverTimestamp();
      const isVerify = cleanDecision === 'verify';

      const envelope = validatePayeeVaultEnvelope({
        schemaVersion: SCHEMA_VERSION,
        id: before.id || cleanId,
        ownerType: before.ownerType,
        ownerId: before.ownerId,
        verificationStatus: isVerify ? 'verified' : 'suspended',
        maskedBsb: before.maskedBsb,
        maskedAccountNumber: before.maskedAccountNumber,
        encryptedPayload: before.encryptedPayload,
        editedByUid: before.editedByUid,
        editedByEmail: before.editedByEmail,
        verifiedByUid: isVerify ? actor.uid : null,
        verifiedByEmail: isVerify ? normalizeEmail(actor.email) : null,
        version: nextVersion
      });

      const record = {
        ...before,
        ...envelope,
        verifiedAt: isVerify ? serverNow : null,
        verificationNote: isVerify ? cleanNote : '',
        rejectedByUid: isVerify ? null : actor.uid,
        rejectedByEmail: isVerify ? null : normalizeEmail(actor.email),
        rejectedAt: isVerify ? null : serverNow,
        rejectionReason: isVerify ? '' : cleanNote,
        updatedAt: serverNow
      };

      tx.set(ref, record);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'payeeVault',
          entityId: cleanId,
          entityVersion: nextVersion,
          action: isVerify ? 'payee.verified' : 'payee.rejected',
          actor,
          idempotencyKey,
          note: cleanNote,
          before: {
            verificationStatus: before.verificationStatus,
            maskedBsb: before.maskedBsb,
            maskedAccountNumber: before.maskedAccountNumber,
            version: currentVersion
          },
          after: {
            verificationStatus: record.verificationStatus,
            maskedBsb: record.maskedBsb,
            maskedAccountNumber: record.maskedAccountNumber,
            verifiedByEmail: record.verifiedByEmail,
            version: nextVersion
          },
          timestamp: serverNow
        },
        env
      );

      return serializePayeeSummary(record);
    })
    .then(async (summary) => {
      try {
        const { syncPayeeVerificationClaims } = require('./expensesApprovals');
        await syncPayeeVerificationClaims(db, {
          actor,
          payeeId: summary.id,
          ownerEmail: summary.ownerEmail,
          verificationStatus: summary.verificationStatus,
          env
        });
      } catch {
        // Non-fatal if expenses collection is unavailable in isolated unit mocks.
      }
      return summary;
    });
}

module.exports = {
  ALGORITHM,
  parseKeyRing,
  normalizeAustralianBsb,
  normalizeAustralianAccountNumber,
  normalizeAccountHolder,
  maskBsb,
  maskAccountNumber,
  maskAccountHolder,
  volunteerPayeeId,
  supplierPayeeId,
  encryptPayeeBankDetails,
  decryptPayeeBankDetails,
  serializePayeeSummary,
  getOwnVolunteerPayee,
  upsertOwnVolunteerPayee,
  listPayeeVaultRecords,
  verifyOrRejectPayee
};
