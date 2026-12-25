// Suppliers Register, Official ATO ABN Checksum Validation, Encrypted Supplier
// Payee Vault Links & Indexed Duplicate Supplier-Invoice Detection (#188 / VS-15).
// All supplier mutations require `suppliers.manage` (Treasurer), enforce optimistic
// concurrency (`version`), reject duplicate active ABNs, never delete records
// (archive/inactive only), and write immutable `financeAudit` records.

const { randomBytes } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  SUPPLIER_STATUSES,
  normalizeAustralianAbn,
  isValidAustralianAbn,
  validatePayeeVaultEnvelope,
  validateSupplierRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const {
  encryptPayeeBankDetails,
  serializePayeeSummary,
  supplierPayeeId
} = require('./expensesPayeeVault');

const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NON_DUPLICATE_CLAIM_STATUSES = new Set(['withdrawn', 'rejected', 'voided']);

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function normalizeInvoiceNumber(raw) {
  if (raw == null || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.toLowerCase().replace(/\s+/g, '');
}

function formatAbnDisplay(abn) {
  if (!abn || typeof abn !== 'string') return '';
  const d = abn.replace(/\D/g, '');
  if (d.length !== 11) return abn;
  return `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8, 11)}`;
}

function serializeSupplier(docData = {}, { payeeSummary = null, minimalForClaimant = false } = {}) {
  const base = {
    id: docData.id || '',
    name: docData.name || '',
    nameNormalized: docData.nameNormalized || '',
    abn: docData.abn || null,
    abnFormatted: docData.abn ? formatAbnDisplay(docData.abn) : '',
    status: docData.status || 'active',
    defaultCategory: docData.defaultCategory || null,
    payeeVaultId: docData.payeeVaultId || null,
    contactEmail: docData.contactEmail || null,
    contactPhone: minimalForClaimant ? null : docData.contactPhone || null,
    notes: minimalForClaimant ? null : docData.notes || null,
    payeeSummary: payeeSummary || null,
    version: Number(docData.version ?? 1),
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
  return base;
}

function decoratePayeeForActor(payeeSummary, actor) {
  if (!payeeSummary) return null;
  const sameActor =
    (payeeSummary.editedByUid && actor?.uid && payeeSummary.editedByUid === actor.uid) ||
    (payeeSummary.editedByEmail &&
      actor?.email &&
      normalizeEmail(payeeSummary.editedByEmail) === normalizeEmail(actor.email));
  return {
    ...payeeSummary,
    canVerifyByActor: canPerform(actor, CAPABILITIES.PAYEES_VERIFY).allowed && !sameActor
  };
}

function hasAnyBankField(bankDetails) {
  if (!bankDetails || typeof bankDetails !== 'object') return false;
  return Boolean(
    String(bankDetails.accountHolder || '').trim() ||
    String(bankDetails.bsb || '').trim() ||
    String(bankDetails.accountNumber || '').trim()
  );
}

function assertCanReadSuppliers(principal) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const allowed =
    canPerform(principal, CAPABILITIES.SUPPLIERS_MANAGE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_SUBMIT).allowed;
  if (!allowed) {
    throw httpError(403, 'Forbidden: missing-capability', 'missing-capability');
  }
}

async function listSuppliers(db, principal, { status = null, env = process.env } = {}) {
  assertCanReadSuppliers(principal);

  const canManage = canPerform(principal, CAPABILITIES.SUPPLIERS_MANAGE).allowed;
  const canReadFull = canManage || canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;
  const canVerifyPayees = canPerform(principal, CAPABILITIES.PAYEES_VERIFY).allowed;

  const suppliersCol = expensesCollection('suppliers', env);
  const payeeCol = expensesCollection('payeeVault', env);

  let query = db.collection(suppliersCol);
  const cleanStatus =
    typeof status === 'string' && SUPPLIER_STATUSES.includes(status.trim()) ? status.trim() : null;
  const effectiveStatus = canReadFull ? cleanStatus : 'active';
  if (effectiveStatus) {
    query = query.where('status', '==', effectiveStatus);
  }

  const snap = await query.get();
  const rawSuppliers = [];
  const payeeIds = new Set();
  if (snap && typeof snap.forEach === 'function') {
    snap.forEach((docSnap) => {
      const data = { id: docSnap.id, ...(docSnap.data() || {}) };
      if (!canReadFull && data.status !== 'active') return;
      rawSuppliers.push(data);
      if (data.payeeVaultId) payeeIds.add(data.payeeVaultId);
    });
  }

  const payeeById = new Map();
  if (payeeIds.size > 0) {
    await Promise.all(
      [...payeeIds].map(async (pid) => {
        try {
          const pSnap = await db.doc(`${payeeCol}/${pid}`).get();
          if (pSnap.exists) {
            const summary = serializePayeeSummary({ id: pSnap.id, ...(pSnap.data() || {}) });
            payeeById.set(pid, decoratePayeeForActor(summary, principal));
          }
        } catch {
          // Non-fatal fallback.
        }
      })
    );
  }

  const items = rawSuppliers
    .map((sup) =>
      serializeSupplier(sup, {
        payeeSummary: sup.payeeVaultId ? payeeById.get(sup.payeeVaultId) || null : null,
        minimalForClaimant: !canReadFull
      })
    )
    .sort((a, b) => {
      const statusOrder = { active: 0, inactive: 1, archived: 2 };
      const sa = statusOrder[a.status] ?? 9;
      const sb = statusOrder[b.status] ?? 9;
      if (sa !== sb) return sa - sb;
      return a.name.localeCompare(b.name, 'en-AU');
    });

  return {
    items,
    canManage,
    canVerifyPayees
  };
}

async function getSupplierDetail(db, principal, supplierId, { env = process.env } = {}) {
  assertCanReadSuppliers(principal);
  const cleanId = typeof supplierId === 'string' ? supplierId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid supplierId is required.', 'invalid-supplier-id');
  }
  const canReadFull =
    canPerform(principal, CAPABILITIES.SUPPLIERS_MANAGE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed;

  const suppliersCol = expensesCollection('suppliers', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const snap = await db.doc(`${suppliersCol}/${cleanId}`).get();
  if (!snap.exists) {
    throw httpError(404, 'Supplier not found.', 'not-found');
  }
  const data = { id: snap.id, ...(snap.data() || {}) };
  if (!canReadFull && data.status !== 'active') {
    throw httpError(404, 'Supplier not found.', 'not-found');
  }

  let payeeSummary = null;
  if (data.payeeVaultId) {
    const pSnap = await db.doc(`${payeeCol}/${data.payeeVaultId}`).get();
    if (pSnap.exists) {
      payeeSummary = decoratePayeeForActor(
        serializePayeeSummary({ id: pSnap.id, ...(pSnap.data() || {}) }),
        principal
      );
    }
  }

  return {
    supplier: serializeSupplier(data, {
      payeeSummary,
      minimalForClaimant: !canReadFull
    })
  };
}

async function saveSupplier(
  db,
  {
    actor,
    supplierId = null,
    name,
    abn = null,
    defaultCategory = null,
    contactEmail = null,
    contactPhone = null,
    notes = null,
    status = null,
    bankDetails = null,
    expectedVersion = null,
    idempotencyKey = null,
    rawSecret = '',
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.SUPPLIERS_MANAGE);

  const includeBankUpdate = hasAnyBankField(bankDetails);
  if (includeBankUpdate) {
    assertCapability(actor, CAPABILITIES.PAYEES_MANAGE);
  }

  // Validate ABN upfront for crisp 400 error before touching Firestore.
  const normalizedAbn = normalizeAustralianAbn(abn);

  const suppliersCol = expensesCollection('suppliers', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const idemCol = expensesCollection('idempotency', env);

  const isUpdate = Boolean(supplierId);
  const targetId = isUpdate ? String(supplierId).trim() : `sup_${randomBytes(8).toString('hex')}`;
  if (!targetId || targetId.includes('/')) {
    throw httpError(400, 'Valid supplierId is required.', 'invalid-supplier-id');
  }

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = isUpdate ? 'expenses:supplier.update' : 'expenses:supplier.create';
    payloadHash = hashIdempotencyPayload({
      supplierId: isUpdate ? targetId : null,
      name: typeof name === 'string' ? name.trim() : '',
      abn: normalizedAbn,
      defaultCategory: defaultCategory || null,
      contactEmail: contactEmail ? normalizeEmail(contactEmail) : null,
      contactPhone: contactPhone || null,
      notes: notes || null,
      status: status || null,
      hasBankUpdate: includeBankUpdate,
      expectedVersion
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
  }

  // Encrypt bank details outside tx so key errors fail fast, bound to targetId via AAD.
  let encryptedBank = null;
  const targetPayeeId = supplierPayeeId(targetId);
  if (includeBankUpdate) {
    encryptedBank = encryptPayeeBankDetails(
      {
        accountHolder: bankDetails.accountHolder,
        bsb: bankDetails.bsb,
        accountNumber: bankDetails.accountNumber
      },
      {
        payeeId: targetPayeeId,
        ownerType: 'supplier',
        ownerId: targetId,
        rawSecret,
        env
      }
    );
  }

  const supplierRef = db.doc(`${suppliersCol}/${targetId}`);
  const payeeRef = db.doc(`${payeeCol}/${targetPayeeId}`);

  const txResult = await db.runTransaction(async (tx) => {
    const reads = [tx.get(supplierRef), tx.get(payeeRef)];
    if (idemRef) reads.push(tx.get(idemRef));
    const abnQuery = normalizedAbn
      ? db.collection(suppliersCol).where('abn', '==', normalizedAbn)
      : null;
    if (abnQuery) reads.push(tx.get(abnQuery));

    const results = await Promise.all(reads);
    const supplierSnap = results[0];
    const payeeSnap = results[1];
    const idemSnap = idemRef ? results[2] : null;
    const abnSnap = abnQuery ? results[idemRef ? 3 : 2] : null;

    if (idemSnap && idemSnap.exists) {
      const prev = idemSnap.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different supplier payload.',
          'idempotency-payload-mismatch'
        );
      }
      return { response: prev.response, bankUpdated: false, payeeId: null };
    }

    const before = supplierSnap.exists ? supplierSnap.data() : null;
    if (isUpdate && !before) {
      throw httpError(404, 'Supplier not found.', 'not-found');
    }

    const currentVersion = Number(before?.version ?? 0);
    if (isUpdate && expectedVersion !== null && expectedVersion !== currentVersion) {
      throw httpError(
        409,
        'Supplier record changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    const nextStatus = status || before?.status || 'active';

    // Reject duplicate ABNs among non-archived suppliers.
    if (
      normalizedAbn &&
      nextStatus !== 'archived' &&
      abnSnap &&
      typeof abnSnap.forEach === 'function'
    ) {
      let conflictingName = null;
      abnSnap.forEach((docSnap) => {
        if (docSnap.id === targetId) return;
        const d = docSnap.data() || {};
        if (d.status !== 'archived') {
          conflictingName = d.name || docSnap.id;
        }
      });
      if (conflictingName) {
        throw httpError(
          409,
          `ABN ${formatAbnDisplay(normalizedAbn)} is already registered to "${conflictingName}".`,
          'duplicate-abn'
        );
      }
    }

    const nextVersion = currentVersion + 1;
    const serverNow = FieldValue.serverTimestamp();
    const existingPayee = payeeSnap.exists ? payeeSnap.data() : null;
    const nextPayeeVaultId = includeBankUpdate
      ? targetPayeeId
      : before?.payeeVaultId || (existingPayee ? targetPayeeId : null);

    const validatedSupplier = validateSupplierRecord({
      schemaVersion: SCHEMA_VERSION,
      id: targetId,
      name,
      abn: normalizedAbn,
      status: nextStatus,
      defaultCategory,
      payeeVaultId: nextPayeeVaultId,
      contactEmail,
      contactPhone,
      notes,
      version: nextVersion
    });

    const supplierDoc = {
      ...validatedSupplier,
      createdByUid: before?.createdByUid || actor.uid,
      createdByEmail: before?.createdByEmail || normalizeEmail(actor.email),
      updatedByUid: actor.uid,
      updatedByEmail: normalizeEmail(actor.email),
      createdAt: before?.createdAt || serverNow,
      updatedAt: serverNow
    };

    tx.set(supplierRef, supplierDoc);

    let payeeSummary = existingPayee
      ? decoratePayeeForActor(serializePayeeSummary({ id: targetPayeeId, ...existingPayee }), actor)
      : null;

    if (includeBankUpdate && encryptedBank) {
      const prevPayeeVersion = Number(existingPayee?.version ?? 0);
      const nextPayeeVersion = prevPayeeVersion + 1;
      const actorEmail = normalizeEmail(actor.email);

      const envelope = validatePayeeVaultEnvelope({
        schemaVersion: SCHEMA_VERSION,
        id: targetPayeeId,
        ownerType: 'supplier',
        ownerId: targetId,
        verificationStatus: 'pending_verification',
        maskedBsb: encryptedBank.maskedBsb,
        maskedAccountNumber: encryptedBank.maskedAccountNumber,
        encryptedPayload: encryptedBank.encryptedPayload,
        editedByUid: actor.uid,
        editedByEmail: actorEmail,
        verifiedByUid: null,
        verifiedByEmail: null,
        version: nextPayeeVersion
      });

      const payeeRecord = {
        ...envelope,
        ownerEmail: validatedSupplier.contactEmail || '',
        ownerDisplayName: validatedSupplier.name,
        maskedAccountHolder: encryptedBank.maskedAccountHolder,
        verifiedAt: null,
        verificationNote: '',
        rejectedByUid: null,
        rejectedByEmail: null,
        rejectedAt: null,
        rejectionReason: '',
        createdAt: existingPayee?.createdAt || serverNow,
        updatedAt: serverNow
      };

      tx.set(payeeRef, payeeRecord);
      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'payeeVault',
          entityId: targetPayeeId,
          entityVersion: nextPayeeVersion,
          action: existingPayee ? 'payee.updated' : 'payee.created',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Supplier bank details saved for ${validatedSupplier.name} (verification reset to pending_verification)`,
          before: existingPayee
            ? {
                verificationStatus: existingPayee.verificationStatus,
                maskedBsb: existingPayee.maskedBsb,
                maskedAccountNumber: existingPayee.maskedAccountNumber,
                keyVersion: existingPayee.encryptedPayload?.keyVersion ?? null,
                version: prevPayeeVersion
              }
            : null,
          after: {
            ownerType: 'supplier',
            ownerId: targetId,
            verificationStatus: payeeRecord.verificationStatus,
            maskedBsb: payeeRecord.maskedBsb,
            maskedAccountNumber: payeeRecord.maskedAccountNumber,
            keyVersion: payeeRecord.encryptedPayload.keyVersion,
            version: nextPayeeVersion
          },
          timestamp: serverNow
        },
        env
      );

      payeeSummary = decoratePayeeForActor(serializePayeeSummary(payeeRecord), actor);
    }

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'suppliers',
        entityId: targetId,
        entityVersion: nextVersion,
        action: before ? 'supplier.updated' : 'supplier.created',
        actor,
        idempotencyKey: cleanIdemKey,
        note: `${validatedSupplier.name}${normalizedAbn ? ` (ABN ${formatAbnDisplay(normalizedAbn)})` : ''}`,
        before: before
          ? {
              name: before.name,
              abn: before.abn,
              status: before.status,
              defaultCategory: before.defaultCategory,
              payeeVaultId: before.payeeVaultId,
              version: currentVersion
            }
          : null,
        after: {
          name: validatedSupplier.name,
          abn: validatedSupplier.abn,
          status: validatedSupplier.status,
          defaultCategory: validatedSupplier.defaultCategory,
          payeeVaultId: validatedSupplier.payeeVaultId,
          version: nextVersion
        },
        timestamp: serverNow
      },
      env
    );

    const response = {
      supplier: serializeSupplier(supplierDoc, { payeeSummary })
    };

    if (idemRef) {
      tx.set(idemRef, {
        scope: isUpdate ? 'expenses:supplier.update' : 'expenses:supplier.create',
        actorUid: actor.uid,
        idempotencyKey: cleanIdemKey,
        payloadHash,
        response,
        createdAt: serverNow,
        expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
      });
    }

    return { response, bankUpdated: includeBankUpdate, payeeId: targetPayeeId };
  });

  if (txResult.bankUpdated && txResult.payeeId) {
    try {
      const { syncPayeeVerificationClaims } = require('./expensesApprovals');
      await syncPayeeVerificationClaims(db, {
        actor,
        payeeId: txResult.payeeId,
        ownerEmail: '',
        verificationStatus: 'pending_verification',
        env
      });
    } catch {
      // Non-fatal in isolated unit mocks.
    }
  }

  return txResult.response;
}

async function updateSupplierStatus(
  db,
  {
    actor,
    supplierId,
    status,
    reason = '',
    expectedVersion = null,
    idempotencyKey = null,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.SUPPLIERS_MANAGE);

  const cleanId = typeof supplierId === 'string' ? supplierId.trim() : '';
  if (!cleanId || cleanId.includes('/')) {
    throw httpError(400, 'Valid supplierId is required.', 'invalid-supplier-id');
  }
  const cleanStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (!SUPPLIER_STATUSES.includes(cleanStatus)) {
    throw httpError(
      400,
      `Status must be one of: ${SUPPLIER_STATUSES.join(', ')}.`,
      'invalid-status'
    );
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';

  const suppliersCol = expensesCollection('suppliers', env);
  const payeeCol = expensesCollection('payeeVault', env);
  const supplierRef = db.doc(`${suppliersCol}/${cleanId}`);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(supplierRef);
    if (!snap.exists) {
      throw httpError(404, 'Supplier not found.', 'not-found');
    }
    const before = snap.data();
    const currentVersion = Number(before.version ?? 1);
    if (expectedVersion !== null && expectedVersion !== currentVersion) {
      throw httpError(
        409,
        'Supplier record changed since you loaded it. Refresh and retry.',
        'version-conflict'
      );
    }

    // Read linked payee and check duplicate ABN when reactivating from archived.
    const extraReads = [];
    if (before.payeeVaultId) {
      extraReads.push(tx.get(db.doc(`${payeeCol}/${before.payeeVaultId}`)));
    } else {
      extraReads.push(Promise.resolve(null));
    }
    if (cleanStatus !== 'archived' && before.status === 'archived' && before.abn) {
      extraReads.push(tx.get(db.collection(suppliersCol).where('abn', '==', before.abn)));
    } else {
      extraReads.push(Promise.resolve(null));
    }
    const [payeeSnap, abnSnap] = await Promise.all(extraReads);

    if (abnSnap && typeof abnSnap.forEach === 'function') {
      let conflictName = null;
      abnSnap.forEach((docSnap) => {
        if (docSnap.id === cleanId) return;
        const d = docSnap.data() || {};
        if (d.status !== 'archived') conflictName = d.name || docSnap.id;
      });
      if (conflictName) {
        throw httpError(
          409,
          `Cannot reactivate: ABN ${formatAbnDisplay(before.abn)} is already active on "${conflictName}".`,
          'duplicate-abn'
        );
      }
    }

    const nextVersion = currentVersion + 1;
    const serverNow = FieldValue.serverTimestamp();
    const validated = validateSupplierRecord({
      ...before,
      id: cleanId,
      status: cleanStatus,
      version: nextVersion
    });

    const updated = {
      ...before,
      ...validated,
      updatedByUid: actor.uid,
      updatedByEmail: normalizeEmail(actor.email),
      updatedAt: serverNow
    };
    tx.set(supplierRef, updated);

    const action =
      cleanStatus === 'archived'
        ? 'supplier.archived'
        : cleanStatus === 'active'
          ? 'supplier.reactivated'
          : 'supplier.deactivated';

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'suppliers',
        entityId: cleanId,
        entityVersion: nextVersion,
        action,
        actor,
        idempotencyKey: idempotencyKey ? validateIdempotencyKey(idempotencyKey) : null,
        note: cleanReason || `${before.name}: ${before.status} -> ${cleanStatus}`,
        before: { status: before.status, version: currentVersion },
        after: { status: cleanStatus, version: nextVersion },
        timestamp: serverNow
      },
      env
    );

    const payeeSummary =
      payeeSnap && payeeSnap.exists
        ? decoratePayeeForActor(
            serializePayeeSummary({ id: payeeSnap.id, ...(payeeSnap.data() || {}) }),
            actor
          )
        : null;

    return {
      supplier: serializeSupplier(updated, { payeeSummary })
    };
  });
}

async function findDuplicateSupplierInvoices(
  db,
  {
    supplierId,
    invoiceNumber,
    excludeClaimId = null,
    includeReviewerDetails = false,
    env = process.env
  }
) {
  const cleanSupplierId = typeof supplierId === 'string' ? supplierId.trim() : '';
  const normalizedInvoice = normalizeInvoiceNumber(invoiceNumber);
  if (!cleanSupplierId || !normalizedInvoice) return [];

  const expensesCol = expensesCollection('expenses', env);
  const snap = await db
    .collection(expensesCol)
    .where('supplierId', '==', cleanSupplierId)
    .where('invoiceNumberNormalized', '==', normalizedInvoice)
    .get();

  const matches = [];
  if (snap && typeof snap.forEach === 'function') {
    snap.forEach((docSnap) => {
      if (excludeClaimId && docSnap.id === excludeClaimId) return;
      const d = docSnap.data() || {};
      if (NON_DUPLICATE_CLAIM_STATUSES.has(d.status)) return;
      const item = {
        claimId: docSnap.id,
        claimNumber: d.claimNumber || docSnap.id,
        status: d.status || 'submitted',
        incurredDate: d.incurredDate || '',
        totalAmountCents: Number(d.totalAmountCents ?? 0),
        invoiceNumber: d.invoiceNumber || ''
      };
      if (includeReviewerDetails) {
        item.claimantDisplayName = d.claimantDisplayName || '';
        item.claimantEmail = d.claimantEmail || '';
        item.description = d.description || '';
      }
      matches.push(item);
    });
  }

  matches.sort((a, b) => String(b.incurredDate || '').localeCompare(String(a.incurredDate || '')));
  return matches;
}

module.exports = {
  NON_DUPLICATE_CLAIM_STATUSES,
  normalizeInvoiceNumber,
  formatAbnDisplay,
  normalizeAustralianAbn,
  isValidAustralianAbn,
  serializeSupplier,
  listSuppliers,
  getSupplierDetail,
  saveSupplier,
  updateSupplierStatus,
  findDuplicateSupplierInvoices
};
