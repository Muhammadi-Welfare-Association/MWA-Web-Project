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
