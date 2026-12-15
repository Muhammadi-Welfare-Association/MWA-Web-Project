// Configurable Approval Policy & Two-Step Constitutional Gate Engine (#180 / VS-7).
// Manages immutable versioned snapshots in `_expensesUat_approvalPolicies` / `expenseApprovalPolicies`
// with active pointer in `settings/approvalPolicy`, validates contiguous 4-band integer-cents matrices,
// enforces single Office-Bearer initial approval (Treasurer | President | Secretary, anti-self-approval,
// Super Admin SoD 403), and evaluates the Two-Step Constitutional Payability Gate across all 3 settlement modes.

const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, OFFICE_BEARER_ROLES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const { assertAudCents, formatAudCents } = require('./expensesMoney');
const { validateApprovalPolicyRecord } = require('./expensesSchema');
const { writeFinanceAuditInTx } = require('./expensesAudit');

const DEFAULT_POLICY_ID = 'default-v1';
const SETTINGS_POLICY_POINTER_ID = 'approvalPolicy';

const DEFAULT_APPROVAL_POLICY = Object.freeze({
  id: DEFAULT_POLICY_ID,
  policyVersion: 1,
  active: true,
  twoOfficeBearerThresholdCents: 50_000, // <= $500.00 -> Two Office Bearers
  ecResolutionThresholdCents: 50_000, // > $500.00 -> EC resolution / minutes
  dualSignatoryThresholdCents: 20_000, // > $200.00 -> Dual-signatory / electronic payment authority
  bands: Object.freeze([
    Object.freeze({
      id: 'band_1',
      label: 'Minor Operational (<= $100)',
      minCents: 0,
      maxCents: 10_000,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: true,
      requiresEcResolution: false,
      requiresDualPaymentAuthority: false
    }),
    Object.freeze({
      id: 'band_2',
      label: 'Standard Operational ($100.01 - $500)',
      minCents: 10_001,
      maxCents: 50_000,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: true,
      requiresEcResolution: false,
      requiresDualPaymentAuthority: true
    }),
    Object.freeze({
      id: 'band_3',
      label: 'Executive Committee ($500.01 - $2,000)',
      minCents: 50_001,
      maxCents: 200_000,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: false,
      requiresEcResolution: true,
      requiresDualPaymentAuthority: true
    }),
    Object.freeze({
      id: 'band_4',
      label: 'Major Expenditure (> $2,000)',
      minCents: 200_001,
      maxCents: null,
      initialApproversRequired: 1,
      requiresTwoOfficeBearers: false,
      requiresEcResolution: true,
      requiresDualPaymentAuthority: true
    })
  ]),
  version: 1
});

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function formatBandRangeLabel(band) {
  const minStr = formatAudCents(Number(band.minCents ?? 0));
  if (band.maxCents === null || band.maxCents === undefined) {
    return `> ${formatAudCents(Math.max(0, Number(band.minCents ?? 1) - 1))}`;
  }
  if (Number(band.minCents) === 0) {
    return `<= ${formatAudCents(Number(band.maxCents))}`;
  }
  return `${minStr} - ${formatAudCents(Number(band.maxCents))}`;
}

function serializeApprovalPolicy(docData = {}) {
  const rawBands = Array.isArray(docData.bands) ? docData.bands : DEFAULT_APPROVAL_POLICY.bands;
  const bands = rawBands.map((b, idx) => ({
    id: b.id || `band_${idx + 1}`,
    label:
      typeof b.label === 'string' && b.label.trim()
        ? b.label.trim().slice(0, 80)
        : formatBandRangeLabel(b),
    minCents: Number(b.minCents ?? 0),
    maxCents: b.maxCents === null || b.maxCents === undefined ? null : Number(b.maxCents),
    initialApproversRequired: Number(b.initialApproversRequired ?? 1),
    requiresTwoOfficeBearers: Boolean(b.requiresTwoOfficeBearers),
    requiresEcResolution: Boolean(b.requiresEcResolution),
    requiresDualPaymentAuthority: Boolean(b.requiresDualPaymentAuthority)
  }));

  return {
    id: docData.id || DEFAULT_POLICY_ID,
    policyVersion: Number(docData.policyVersion ?? 1),
    active: Boolean(docData.active),
    twoOfficeBearerThresholdCents: Number(docData.twoOfficeBearerThresholdCents ?? 50_000),
    ecResolutionThresholdCents: Number(docData.ecResolutionThresholdCents ?? 50_000),
    dualSignatoryThresholdCents: Number(docData.dualSignatoryThresholdCents ?? 20_000),
    bands,
    note: typeof docData.note === 'string' ? docData.note : '',
    version: Number(docData.version ?? 1),
    createdByEmail: docData.createdByEmail || null,
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

function validateContiguousApprovalPolicy(input) {
  const validated = validateApprovalPolicyRecord(input);
  if (validated.bands.length < 1 || validated.bands.length > 8) {
    throw httpError(
      400,
      'Approval policy must define between 1 and 8 contiguous amount bands.',
      'invalid-policy-bands'
    );
  }

  const rawLabels = Array.isArray(input?.bands) ? input.bands.map((b) => b?.label) : [];
  const seenIds = new Set();

  for (let i = 0; i < validated.bands.length; i += 1) {
    const band = validated.bands[i];
    if (seenIds.has(band.id)) {
      throw httpError(400, `Duplicate band id "${band.id}".`, 'duplicate-band-id');
    }
    seenIds.add(band.id);

    if (band.initialApproversRequired < 1 || band.initialApproversRequired > 3) {
      throw httpError(
        400,
        `Band "${band.id}" initialApproversRequired must be between 1 and 3.`,
        'invalid-initial-approvers'
      );
    }

    if (i === 0 && band.minCents !== 0) {
      throw httpError(
        400,
        'The first approval band must start at $0.00 (0 cents).',
        'non-zero-start'
      );
    }

    if (i > 0) {
      const prev = validated.bands[i - 1];
      if (prev.maxCents === null) {
        throw httpError(
          400,
          'Only the final approval band may be unbounded (maxCents: null).',
          'unbounded-non-final-band'
        );
      }
      if (band.minCents !== prev.maxCents + 1) {
        throw httpError(
          400,
          `Approval bands must be contiguous with no gaps or overlaps (expected band ${i + 1} to start at ${formatAudCents(prev.maxCents + 1)}).`,
          'non-contiguous-bands'
        );
      }
    }

    if (i === validated.bands.length - 1 && band.maxCents !== null) {
      throw httpError(
        400,
        'The final approval band must be unbounded (maxCents: null) so all claim amounts match.',
        'bounded-final-band'
      );
    }

    const rawLabel = typeof rawLabels[i] === 'string' ? rawLabels[i].trim().slice(0, 80) : '';
    band.label = rawLabel || formatBandRangeLabel(band);
  }

  return validated;
}

function matchApprovalBand(amountCents, policy = DEFAULT_APPROVAL_POLICY) {
  const validAmount = assertAudCents(Number(amountCents ?? 0), {
    field: 'totalAmountCents',
    allowZero: true,
    allowNegative: false
  });
  const bands =
    Array.isArray(policy?.bands) && policy.bands.length > 0
      ? policy.bands
      : DEFAULT_APPROVAL_POLICY.bands;

  for (const band of bands) {
    const min = Number(band.minCents ?? 0);
    const max =
      band.maxCents === null || band.maxCents === undefined ? Infinity : Number(band.maxCents);
    if (validAmount >= min && validAmount <= max) {
      return {
        ...band,
        label: band.label || formatBandRangeLabel(band)
      };
    }
  }
  const fallback = bands[bands.length - 1];
  return {
    ...fallback,
    label: fallback.label || formatBandRangeLabel(fallback)
  };
}

function assertCanApproveClaim(principal, claim) {
  if (!principal || !principal.email) {
    throw httpError(403, 'Forbidden: unauthenticated', 'unauthenticated');
  }
  const decision = canPerform(principal, CAPABILITIES.CLAIMS_APPROVE, { claim });
  if (!decision.allowed) {
    throw httpError(403, `Forbidden: ${decision.reason}`, decision.reason);
  }
  // Defense-in-depth: verify explicit office-bearer role and anti-self-approval.
  const roles = Array.isArray(principal.roles) ? principal.roles : [];
  const isOfficeBearer = roles.some((r) => OFFICE_BEARER_ROLES.includes(r));
  if (!isOfficeBearer) {
    throw httpError(403, 'Forbidden: super-admin-sod-blocked', 'super-admin-sod-blocked');
  }
  const actorEmail = normalizeEmail(principal.email);
  const claimantEmail = normalizeEmail(claim?.claimantEmail || '');
  if (
    (claim?.claimantUid && principal.uid && claim.claimantUid === principal.uid) ||
    (claimantEmail && actorEmail && claimantEmail === actorEmail)
  ) {
    throw httpError(403, 'Forbidden: self-approval-blocked', 'self-approval-blocked');
  }
  return true;
}

function evaluateClaimPolicyGate(
  {
    totalAmountCents = 0,
    settlementMode = 'personal_reimbursement',
    constitutionalGate = null,
    payeeStatus = null
  } = {},
  policy = DEFAULT_APPROVAL_POLICY
) {
  const safePolicy = serializeApprovalPolicy(policy);
  const amountCents = assertAudCents(Number(totalAmountCents ?? 0), {
    field: 'totalAmountCents',
    allowZero: true,
    allowNegative: false
  });
  const matchedBand = matchApprovalBand(amountCents, safePolicy);
  const requiresPayout = settlementMode !== 'already_paid_acquittal';

  const gateState = constitutionalGate || {};
  const ecMinutesRef =
    typeof gateState.ecMinutesRef === 'string' && gateState.ecMinutesRef.trim()
      ? gateState.ecMinutesRef.trim()
      : null;

  // 1. Payee Bank Verification Gate (payout modes only; acquittal is exempt).
  const payeeVerifiedSatisfied = !requiresPayout
    ? true
    : payeeStatus === 'verified' || Boolean(gateState.payeeVerified);
  const payeeVerifiedReason = !requiresPayout
    ? 'Not required — already paid by MWA (acquittal mode).'
    : payeeVerifiedSatisfied
      ? 'Payee bank details independently verified by an Office Bearer.'
      : payeeStatus === 'suspended'
        ? 'Payee bank details were rejected/suspended and require resubmission and verification.'
        : payeeStatus === 'pending_verification'
          ? 'Payee bank details are pending independent Office Bearer verification.'
          : 'Verified payee bank details are required before payout.';

  // 2. Constitutional Expenditure Authorisation Gate:
  //    > ecResolutionThresholdCents (or band.requiresEcResolution) -> EC Resolution & Minutes ref
  //    otherwise (<= twoOfficeBearerThresholdCents) -> Two Office Bearers
  const requiresEcResolution =
    amountCents > safePolicy.ecResolutionThresholdCents ||
    Boolean(matchedBand.requiresEcResolution);
  const expenditureType = requiresEcResolution ? 'ec_resolution' : 'two_office_bearers';
  const expenditureSatisfied = requiresEcResolution
    ? Boolean(gateState.expenditureAuthorised) && Boolean(ecMinutesRef)
    : Boolean(gateState.expenditureAuthorised);
  const expenditureReason = requiresEcResolution
    ? expenditureSatisfied
      ? `Executive Committee resolution recorded (${ecMinutesRef}).`
      : `Claims above ${formatAudCents(safePolicy.ecResolutionThresholdCents)} require an Executive Committee (EC) resolution and minutes reference before payout.`
    : expenditureSatisfied
      ? 'Two Office Bearers constitutional expenditure authorisation recorded.'
      : `Claims up to ${formatAudCents(safePolicy.twoOfficeBearerThresholdCents)} require Two Office Bearers constitutional expenditure authorisation before payout.`;

  // 3. Payment Authority Gate (dual-signatory / electronic payment authority above threshold, payout modes only).
  const requiresDualPayment =
    requiresPayout &&
    (amountCents > safePolicy.dualSignatoryThresholdCents ||
      Boolean(matchedBand.requiresDualPaymentAuthority));
  const paymentSatisfied = !requiresDualPayment || Boolean(gateState.paymentAuthorised);
  const paymentReason = !requiresPayout
    ? 'Not required — already paid by MWA (acquittal mode).'
    : !requiresDualPayment
      ? `Single payment authority permitted up to ${formatAudCents(safePolicy.dualSignatoryThresholdCents)}.`
      : paymentSatisfied
        ? 'Dual-signatory / electronic payment authority recorded.'
        : `Payouts above ${formatAudCents(safePolicy.dualSignatoryThresholdCents)} require dual-signatory / electronic payment authority before payment initiation.`;

  const missingRequirements = [];
  if (requiresPayout && !payeeVerifiedSatisfied) {
    missingRequirements.push('Independent payee bank verification pending');
  }
  if (!expenditureSatisfied) {
    missingRequirements.push(
      requiresEcResolution
        ? 'Executive Committee (EC) resolution & minutes reference required'
        : 'Two Office Bearers constitutional expenditure authorisation required'
    );
  }
  if (requiresDualPayment && !paymentSatisfied) {
    missingRequirements.push('Dual-signatory / electronic payment authority required');
  }

  return {
    policyId: safePolicy.id,
    policyVersion: safePolicy.policyVersion,
    amountCents,
    settlementMode,
    matchedBand,
    initialApproval: {
      requiredApprovers: matchedBand.initialApproversRequired,
      eligibleRoles: [...OFFICE_BEARER_ROLES],
      superAdminBlocked: true,
      antiSelfApprovalEnforced: true
    },
    payabilityGate: {
      requiresPayout,
      payableReady: missingRequirements.length === 0,
      missingRequirements,
      payeeVerified: {
        required: requiresPayout,
        satisfied: payeeVerifiedSatisfied,
        status: !requiresPayout
          ? 'not_required'
          : payeeVerifiedSatisfied
            ? 'verified'
            : payeeStatus || 'missing',
        reason: payeeVerifiedReason
      },
      expenditureAuthorisation: {
        type: expenditureType,
        required: true,
        satisfied: expenditureSatisfied,
        thresholdCents: requiresEcResolution
          ? safePolicy.ecResolutionThresholdCents
          : safePolicy.twoOfficeBearerThresholdCents,
        ecMinutesRef,
        reason: expenditureReason
      },
      paymentAuthorisation: {
        required: requiresDualPayment,
        satisfied: paymentSatisfied,
        thresholdCents: safePolicy.dualSignatoryThresholdCents,
        reason: paymentReason
      }
    }
  };
}

async function loadActiveApprovalPolicy(db, { env = process.env, autoSeed = true } = {}) {
  const policiesCol = expensesCollection('approvalPolicies', env);
  const settingsCol = expensesCollection('settings', env);

  const pointerSnap = await db.doc(`${settingsCol}/${SETTINGS_POLICY_POINTER_ID}`).get();
  if (pointerSnap.exists && pointerSnap.data()?.activePolicyId) {
    const activeId = pointerSnap.data().activePolicyId;
    const snap = await db.doc(`${policiesCol}/${activeId}`).get();
    if (snap.exists) {
      return serializeApprovalPolicy({ id: snap.id, ...snap.data() });
    }
  }

  const allSnap = await db.collection(policiesCol).get();
  const docs = [];
  allSnap.forEach((d) => docs.push({ id: d.id, ...d.data() }));
  const active = docs.find((d) => d.active === true);
  if (active) {
    return serializeApprovalPolicy(active);
  }
  if (docs.length > 0) {
    docs.sort((a, b) => Number(b.policyVersion ?? 0) - Number(a.policyVersion ?? 0));
    return serializeApprovalPolicy(docs[0]);
  }

  if (autoSeed) {
    const serverNow = FieldValue.serverTimestamp();
    const seedRecord = {
      ...validateContiguousApprovalPolicy(DEFAULT_APPROVAL_POLICY),
      note: 'Default MWA 4-band constitutional approval policy (v1).',
      createdByEmail: 'system',
      createdAt: serverNow,
      updatedAt: serverNow
    };
    await db.doc(`${policiesCol}/${DEFAULT_POLICY_ID}`).set(seedRecord);
    await db.doc(`${settingsCol}/${SETTINGS_POLICY_POINTER_ID}`).set({
      id: SETTINGS_POLICY_POINTER_ID,
      activePolicyId: DEFAULT_POLICY_ID,
      activePolicyVersion: 1,
      updatedAt: serverNow
    });
    return serializeApprovalPolicy(seedRecord);
  }

  return serializeApprovalPolicy(DEFAULT_APPROVAL_POLICY);
}

async function listApprovalPolicies(db, { env = process.env, autoSeed = true } = {}) {
  const activePolicy = await loadActiveApprovalPolicy(db, { env, autoSeed });
  const policiesCol = expensesCollection('approvalPolicies', env);
  const snap = await db.collection(policiesCol).get();
  const history = [];
  snap.forEach((docSnap) => {
    history.push(serializeApprovalPolicy({ id: docSnap.id, ...docSnap.data() }));
  });
  history.sort((a, b) => b.policyVersion - a.policyVersion);
  return {
    activePolicy,
    history
  };
}

async function saveApprovalPolicyVersion(
  db,
  {
    actor,
    twoOfficeBearerThresholdCents,
    ecResolutionThresholdCents,
    dualSignatoryThresholdCents,
    bands,
    expectedVersion = null,
    note = '',
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.SETTINGS_MANAGE);

  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  const policiesCol = expensesCollection('approvalPolicies', env);
  const settingsCol = expensesCollection('settings', env);
  const pointerRef = db.doc(`${settingsCol}/${SETTINGS_POLICY_POINTER_ID}`);

  // Pre-seed default-v1 outside the transaction if nothing exists yet.
  await loadActiveApprovalPolicy(db, { env, autoSeed: true });

  return db.runTransaction(async (tx) => {
    const pointerSnap = await tx.get(pointerRef);
    const prevActiveId = pointerSnap.exists
      ? pointerSnap.data()?.activePolicyId || DEFAULT_POLICY_ID
      : DEFAULT_POLICY_ID;
    const prevRef = db.doc(`${policiesCol}/${prevActiveId}`);
    const prevSnap = await tx.get(prevRef);
    const prevPolicy = prevSnap.exists
      ? serializeApprovalPolicy({ id: prevSnap.id, ...prevSnap.data() })
      : serializeApprovalPolicy(DEFAULT_APPROVAL_POLICY);

    if (expectedVersion !== null && Number(expectedVersion) !== prevPolicy.policyVersion) {
      throw httpError(
        409,
        `Approval policy changed since you loaded it (active is v${prevPolicy.policyVersion}). Refresh and retry.`,
        'version-conflict'
      );
    }

    const nextPolicyVersion = prevPolicy.policyVersion + 1;
    const nextPolicyId = `policy-v${nextPolicyVersion}`;
    const validated = validateContiguousApprovalPolicy({
      id: nextPolicyId,
      policyVersion: nextPolicyVersion,
      active: true,
      twoOfficeBearerThresholdCents,
      ecResolutionThresholdCents,
      dualSignatoryThresholdCents,
      bands,
      version: nextPolicyVersion
    });

    const serverNow = FieldValue.serverTimestamp();
    const newRecord = {
      ...validated,
      note: cleanNote || `Updated approval policy to v${nextPolicyVersion}`,
      createdByUid: actor.uid || null,
      createdByEmail: normalizeEmail(actor.email),
      createdAt: serverNow,
      updatedAt: serverNow
    };

    if (prevSnap.exists) {
      tx.update(prevRef, {
        active: false,
        supersededByPolicyId: nextPolicyId,
        updatedAt: serverNow
      });
    }

    tx.set(db.doc(`${policiesCol}/${nextPolicyId}`), newRecord);
    tx.set(pointerRef, {
      id: SETTINGS_POLICY_POINTER_ID,
      activePolicyId: nextPolicyId,
      activePolicyVersion: nextPolicyVersion,
      updatedByUid: actor.uid || null,
      updatedByEmail: normalizeEmail(actor.email),
      updatedAt: serverNow
    });

    writeFinanceAuditInTx(
      tx,
      db,
      {
        entityType: 'approvalPolicies',
        entityId: nextPolicyId,
        entityVersion: nextPolicyVersion,
        action: 'approvalPolicy.updated',
        actor,
        note: newRecord.note,
        before: {
          id: prevPolicy.id,
          policyVersion: prevPolicy.policyVersion,
          twoOfficeBearerThresholdCents: prevPolicy.twoOfficeBearerThresholdCents,
          ecResolutionThresholdCents: prevPolicy.ecResolutionThresholdCents,
          dualSignatoryThresholdCents: prevPolicy.dualSignatoryThresholdCents,
          bandCount: prevPolicy.bands.length
        },
        after: {
          id: newRecord.id,
          policyVersion: newRecord.policyVersion,
          twoOfficeBearerThresholdCents: newRecord.twoOfficeBearerThresholdCents,
          ecResolutionThresholdCents: newRecord.ecResolutionThresholdCents,
          dualSignatoryThresholdCents: newRecord.dualSignatoryThresholdCents,
          bandCount: newRecord.bands.length
        },
        timestamp: serverNow
      },
      env
    );

    return serializeApprovalPolicy(newRecord);
  });
}

module.exports = {
  DEFAULT_POLICY_ID,
  SETTINGS_POLICY_POINTER_ID,
  DEFAULT_APPROVAL_POLICY,
  formatBandRangeLabel,
  serializeApprovalPolicy,
  validateContiguousApprovalPolicy,
  matchApprovalBand,
  assertCanApproveClaim,
  evaluateClaimPolicyGate,
  loadActiveApprovalPolicy,
  listApprovalPolicies,
  saveApprovalPolicyVersion
};
