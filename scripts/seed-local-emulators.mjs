#!/usr/bin/env node
// Local-only Firebase Emulator seed script (#153).
// Seeds 4 deterministic test personas (Super Admin, Treasurer, Active Volunteer,
// Suspended Volunteer) into the local Auth (:9099) and Firestore (:8080) emulators.
// Strictly refuses to run against any non-localhost host.

import { fileURLToPath } from 'node:url';

export const DEFAULT_PROJECT_ID = 'project-7a4fb531-414f-4ade-88e';
export const DEFAULT_AUTH_EMULATOR = '127.0.0.1:9099';
export const DEFAULT_FIRESTORE_EMULATOR = '127.0.0.1:8080';

export const LOCAL_PERSONAS = Object.freeze([
  {
    key: 'super_admin',
    uid: 'local-super-admin',
    email: 'admin@muhammadiwelfare.org.au',
    displayName: 'Local Super Admin',
    isAdmin: true,
    adminModules: null,
    expensesAccess: null
  },
  {
    key: 'treasurer',
    uid: 'local-treasurer',
    email: 'treasurer.local@mwa.test',
    displayName: 'Local Treasurer',
    isAdmin: true,
    adminModules: ['donations', 'expenses'],
    expensesAccess: {
      status: 'active',
      claimantEligible: true,
      roles: ['treasurer'],
      portfolioIds: []
    }
  },
  {
    key: 'active_volunteer',
    uid: 'local-volunteer-active',
    email: 'volunteer.local@mwa.test',
    displayName: 'Local Active Volunteer',
    isAdmin: false,
    adminModules: null,
    expensesAccess: {
      status: 'active',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    }
  },
  {
    key: 'suspended_volunteer',
    uid: 'local-volunteer-suspended',
    email: 'suspended.local@mwa.test',
    displayName: 'Local Suspended Volunteer',
    isAdmin: false,
    adminModules: null,
    expensesAccess: {
      status: 'suspended',
      claimantEligible: true,
      roles: ['volunteer'],
      portfolioIds: []
    }
  }
]);

export function assertLocalEmulatorHost(hostPort, label) {
  const value = String(hostPort || '').trim();
  const match = /^(127\.0\.0\.1|localhost):(\d{2,5})$/.exec(value);
  if (!match) {
    throw new Error(
      `Refusing to run ${label} against non-local host "${value}". Only 127.0.0.1:<port> or localhost:<port> is permitted.`
    );
  }
  return value;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function buildSeedDocuments(now = new Date().toISOString()) {
  const docs = {
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'calendarSettings/hijri': { offsetDays: 0, overrides: [] },
    'calendarSettings/websiteAppearance': {
      palette: 'garden',
      mode: 'system',
      textSize: 'default'
    },
    'departments/dept-events': { name: 'Events & Programs', color: '#0f766e' },
    'departments/dept-youth': { name: 'Youth & Education', color: '#2563eb' },
    'departments/dept-facilities': { name: 'Facilities & Maintenance', color: '#b45309' },
    'events/evt-community-dinner': {
      title: 'Community Dinner & Majlis',
      startDate: '2026-12-20',
      departmentId: 'dept-events',
      visibility: 'public',
      status: 'confirmed'
    },
    'events/evt-youth-workshop': {
      title: 'Youth Leadership Workshop',
      startDate: '2026-12-27',
      departmentId: 'dept-youth',
      visibility: 'public',
      status: 'confirmed'
    },
    '_expensesUat_settings/notifications': {
      id: 'notifications',
      schemaVersion: 1,
      version: 1,
      enabled: true,
      uatAllowedDomains: ['muhammadiwelfare.org.au'],
      uatSinkEmail: null
    },
    '_expensesUat_settings/approvalPolicy': {
      id: 'approvalPolicy',
      activePolicyId: 'default-v1',
      activePolicyVersion: 1
    },
    '_expensesUat_approvalPolicies/default-v1': {
      id: 'default-v1',
      schemaVersion: 1,
      policyVersion: 1,
      active: true,
      twoOfficeBearerThresholdCents: 50000,
      ecResolutionThresholdCents: 50000,
      dualSignatoryThresholdCents: 20000,
      bands: [
        {
          id: 'band_1',
          label: 'Minor Operational (<= $100)',
          minCents: 0,
          maxCents: 10000,
          initialApproversRequired: 1,
          requiresTwoOfficeBearers: true,
          requiresEcResolution: false,
          requiresDualPaymentAuthority: false
        },
        {
          id: 'band_2',
          label: 'Standard Operational ($100.01 - $500)',
          minCents: 10001,
          maxCents: 50000,
          initialApproversRequired: 1,
          requiresTwoOfficeBearers: true,
          requiresEcResolution: false,
          requiresDualPaymentAuthority: true
        },
        {
          id: 'band_3',
          label: 'Executive Committee ($500.01 - $2,000)',
          minCents: 50001,
          maxCents: 200000,
          initialApproversRequired: 1,
          requiresTwoOfficeBearers: false,
          requiresEcResolution: true,
          requiresDualPaymentAuthority: true
        },
        {
          id: 'band_4',
          label: 'Major Expenditure (> $2,000)',
          minCents: 200001,
          maxCents: null,
          initialApproversRequired: 1,
          requiresTwoOfficeBearers: false,
          requiresEcResolution: true,
          requiresDualPaymentAuthority: true
        }
      ],
      note: 'Default MWA 4-band constitutional approval policy (v1).',
      createdByEmail: 'system',
      version: 1
    },
    '_expensesUat_settings/declarationTemplates': {
      id: 'declarationTemplates',
      schemaVersion: 1,
      version: 1,
      templateVersion: 'v1',
      variants: {
        personal_reimbursement: {
          variant: 'personal_reimbursement',
          templateVersion: 'v1',
          title: 'Certificate of Expense — Personal Reimbursement',
          shortLabel: 'Personal Reimbursement (No Receipt)',
          subtitle: 'Declaration for personal out-of-pocket expenditure without a supplier receipt',
          legalNotice:
            'I solemnly declare that I personally incurred and paid the exact Australian Dollar (AUD) expenditure detailed on this Certificate wholly and exclusively for the authorised charitable and operational activities of Muhammadi Welfare Association (MWA). I confirm that a tax invoice or supplier receipt was genuinely lost, damaged, or could not reasonably be obtained for the reason stated below, that this expense has not been and will not be claimed more than once, and that I understand making a false or misleading declaration is a serious breach of MWA governance and financial accountability policies.',
          reasonOptions: [
            'Lost or damaged receipt',
            'Supplier does not issue receipts (e.g. cash market / stall)',
            'Parking, toll, or unattended machine without receipt',
            'Small cash purchase / community incidental without receipt',
            'Other genuine circumstance'
          ],
          requireVendorName: true,
          requirePaymentMethod: true,
          paymentMethodLabel: 'How you paid personally (e.g. Personal debit card, Cash)'
        },
        direct_supplier_invoice: {
          variant: 'direct_supplier_invoice',
          templateVersion: 'v1',
          title: 'Certificate of Expense — Direct Supplier Obligation',
          shortLabel: 'Direct Supplier Obligation (No Tax Invoice)',
          subtitle: 'Declaration for an unpaid supplier obligation without a formal tax invoice',
          legalNotice:
            'I solemnly declare that the goods or services detailed on this Certificate were genuinely supplied and delivered to Muhammadi Welfare Association (MWA) by the named supplier/payee for authorised charitable or operational purposes. I confirm that a formal supplier tax invoice is unavailable for the reason stated below, that MWA has not yet paid this obligation, and that the stated AUD amount is true, accurate, and ready for independent Office Bearer review and constitutional authorisation prior to payment.',
          reasonOptions: [
            'Individual / community provider who does not issue formal tax invoices',
            'Invoice lost or unavailable (goods/services delivery independently confirmed)',
            'Small local tradesperson / casual service without formal invoice',
            'Other genuine circumstance'
          ],
          requireVendorName: true,
          requirePaymentMethod: false,
          paymentMethodLabel: 'Payment reference or delivery verification note (optional)'
        },
        already_paid_acquittal: {
          variant: 'already_paid_acquittal',
          templateVersion: 'v1',
          title: 'Certificate of Expense — MWA Paid / Petty Cash Acquittal',
          shortLabel: 'MWA Paid / Petty Cash Acquittal (No Receipt)',
          subtitle:
            'Acquittal declaration for funds already disbursed from MWA accounts or petty cash',
          legalNotice:
            'I solemnly declare that the exact Australian Dollar (AUD) amount detailed on this Certificate was disbursed directly from Muhammadi Welfare Association (MWA) funds (MWA bank card, petty cash float, or direct MWA account) wholly and exclusively for authorised charitable or operational purposes. I confirm that a supplier receipt could not reasonably be obtained or was genuinely lost for the reason stated below, that no personal reimbursement is sought, and that this acquittal accurately accounts for the MWA funds expended.',
          reasonOptions: [
            'Lost or damaged receipt after MWA card / petty cash purchase',
            'Cash market / community stall with no receipt issued',
            'Parking, toll, or petty cash incidental without receipt',
            'Other genuine circumstance'
          ],
          requireVendorName: true,
          requirePaymentMethod: true,
          paymentMethodLabel: 'MWA payment source (e.g. MWA Debit Card, Petty Cash Float)'
        }
      },
      createdAt: now,
      updatedAt: now
    }
  };

  for (const p of LOCAL_PERSONAS) {
    if (p.isAdmin) {
      docs[`users/${p.uid}`] = {
        role: 'admin',
        email: p.email,
        displayName: p.displayName,
        allowlistManaged: true
      };
      docs[`adminAllowlist/${p.email}`] = {
        email: p.email,
        uid: p.uid,
        displayName: p.displayName,
        addedBy: 'local-emulator-seed',
        addedAt: now,
        ...(p.adminModules ? { modules: p.adminModules } : {})
      };
    }
    if (p.expensesAccess) {
      docs[`_expensesUat_access/${p.email}`] = {
        email: p.email,
        uid: p.uid,
        displayName: p.displayName,
        status: p.expensesAccess.status,
        claimantEligible: p.expensesAccess.claimantEligible,
        roles: p.expensesAccess.roles,
        portfolioIds: p.expensesAccess.portfolioIds,
        revision: 1,
        createdAt: now,
        createdBy: 'local-emulator-seed',
        updatedAt: now,
        updatedBy: 'local-emulator-seed'
      };
    }
  }
  return docs;
}

export function buildAuthBatchPayload(personas = LOCAL_PERSONAS) {
  return {
    users: personas.map((persona) => ({
      localId: persona.uid,
      email: persona.email,
      displayName: persona.displayName,
      emailVerified: true,
      providerUserInfo: [
        {
          providerId: 'google.com',
          rawId: `google-${persona.uid}`,
          email: persona.email,
          displayName: persona.displayName
        }
      ]
    }))
  };
}

async function seedAuthPersonas(authHost, projectId, personas = LOCAL_PERSONAS) {
  const base = `http://${authHost}/identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer owner'
  };
  // Delete existing seeded local UIDs first so re-running seed:emulators is idempotent
  // and always refreshes providerUserInfo for the Google.com IDP picker.
  await fetch(`${base}/accounts:batchDelete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ localIds: personas.map((p) => p.uid), force: true })
  }).catch(() => {});

  const res = await fetch(`${base}/accounts:batchCreate`, {
    method: 'POST',
    headers,
    body: JSON.stringify(buildAuthBatchPayload(personas))
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Auth Emulator batchCreate failed (${res.status}): ${text}`);
  }
  const parsed = text ? JSON.parse(text) : {};
  if (Array.isArray(parsed.error) && parsed.error.length > 0) {
    throw new Error(`Auth Emulator batchCreate returned errors: ${JSON.stringify(parsed.error)}`);
  }
  return personas.length;
}

async function seedFirestoreDoc(firestoreHost, projectId, docPath, data) {
  const url = `http://${firestoreHost}/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
  const fields = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner'
    },
    body: JSON.stringify({ fields })
  });
  if (!res.ok) {
    throw new Error(
      `Firestore Emulator seed failed for ${docPath} (${res.status}): ${await res.text()}`
    );
  }
}

export async function runSeed(env = process.env) {
  const projectId = env.FIREBASE_PROJECT_ID || env.GCLOUD_PROJECT || DEFAULT_PROJECT_ID;
  const authHost = assertLocalEmulatorHost(
    env.FIREBASE_AUTH_EMULATOR_HOST || DEFAULT_AUTH_EMULATOR,
    'Auth Emulator'
  );
  const firestoreHost = assertLocalEmulatorHost(
    env.FIRESTORE_EMULATOR_HOST || DEFAULT_FIRESTORE_EMULATOR,
    'Firestore Emulator'
  );

  await seedAuthPersonas(authHost, projectId, LOCAL_PERSONAS);
  for (const persona of LOCAL_PERSONAS) {
    console.log(`[auth] ${persona.key} (${persona.email}): seeded (google.com)`);
  }

  const docs = buildSeedDocuments();
  for (const [docPath, data] of Object.entries(docs)) {
    await seedFirestoreDoc(firestoreHost, projectId, docPath, data);
    console.log(`[firestore] ${docPath}: seeded`);
  }

  console.log('\nLocal Firebase Emulators seeded successfully.');
  console.log('Open http://127.0.0.1:5174/admin-login or http://127.0.0.1:5174/expenses/');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSeed().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
