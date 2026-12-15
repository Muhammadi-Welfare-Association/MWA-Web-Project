const { test } = require('node:test');
const assert = require('node:assert/strict');
const { OWNER_EMAIL } = require('./adminAccess');
const { buildPrincipal } = require('./expensesRbac');
const { handle } = require('./expenses-api');
const {
  DEFAULT_APPROVAL_POLICY,
  validateContiguousApprovalPolicy,
  assertCanApproveClaim,
  evaluateClaimPolicyGate
} = require('./expensesApprovalPolicies');

const ORIGINS = new Set(['https://refreshed.muhammadiwelfare.org.au']);

function createMockDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));

  function makeSnap(id, docPath, data) {
    return {
      id,
      ref: makeDocRef(docPath),
      exists: data !== undefined,
      data: () => (data !== undefined ? { ...data } : undefined)
    };
  }

  function makeDocRef(docPath) {
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      id,
      path: docPath,
      async get() {
        return makeSnap(id, docPath, store.get(docPath));
      },
      async set(data) {
        store.set(docPath, { ...data });
      },
      async update(patch) {
        const cur = store.get(docPath) || {};
        store.set(docPath, { ...cur, ...patch });
      }
    };
  }

  function makeQuery(colPath, filters = [], order = null, max = null) {
    return {
      where(field, op, value) {
        return makeQuery(colPath, [...filters, { field, op, value }], order, max);
      },
      orderBy(field, dir = 'asc') {
        return makeQuery(colPath, filters, { field, dir }, max);
      },
      limit(n) {
        return makeQuery(colPath, filters, order, n);
      },
      async get() {
        const prefix = colPath + '/';
        let rows = [];
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          rows.push({ id: rest, path: key, data: { ...val } });
        }
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data[f.field] === f.value);
        }
        if (typeof max === 'number') rows = rows.slice(0, max);
        const docs = rows.map((r) => makeSnap(r.id, r.path, r.data));
        return {
          docs,
          forEach(cb) {
            for (const d of docs) cb(d);
          }
        };
      }
    };
  }

  return {
    store,
    doc(docPath) {
      return makeDocRef(docPath);
    },
    collection(colPath) {
      let autoCounter = 0;
      return {
        ...makeQuery(colPath),
        doc(id) {
          return makeDocRef(`${colPath}/${id || `auto_${++autoCounter}`}`);
        }
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data) {
          writes.push(() => store.set(ref.path, { ...data }));
        },
        update(ref, patch) {
          writes.push(() => {
            const cur = store.get(ref.path) || {};
            store.set(ref.path, { ...cur, ...patch });
          });
        }
      };
      const result = await fn(tx);
      for (const w of writes) w();
      return result;
    }
  };
}

function createMockAuth(tokens = {}) {
  return () => ({
    async verifyIdToken(token) {
      if (!tokens[token]) throw new Error('invalid token');
      return tokens[token];
    }
  });
}

function createReq({
  method = 'GET',
  path = '/api/expenses/approval-policies',
  headers = {},
  body = null
} = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    path,
    body,
    query: {},
    get(name) {
      return lower[name.toLowerCase()] || '';
    },
    is(type) {
      return (lower['content-type'] || '').includes(type);
    }
  };
}

function createRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    set(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    }
  };
}

test('evaluateClaimPolicyGate evaluates all 4 bands and settlement modes accurately', () => {
  // Band 1: <= $100 ($75)
  const b1 = evaluateClaimPolicyGate({
    totalAmountCents: 7500,
    settlementMode: 'personal_reimbursement',
    payeeStatus: 'pending_verification'
  });
  assert.equal(b1.matchedBand.id, 'band_1');
  assert.equal(b1.payabilityGate.payableReady, false);
  assert.equal(b1.payabilityGate.payeeVerified.required, true);
  assert.equal(b1.payabilityGate.payeeVerified.satisfied, false);
  assert.equal(b1.payabilityGate.expenditureAuthorisation.type, 'two_office_bearers');
  assert.equal(b1.payabilityGate.paymentAuthorisation.required, false);

  // Band 2: $100.01 - $500 ($250 -> > $200 dual payment auth required)
  const b2 = evaluateClaimPolicyGate({
    totalAmountCents: 25000,
    settlementMode: 'direct_supplier_invoice',
    payeeStatus: 'verified',
    constitutionalGate: {
      payeeVerified: true,
      expenditureAuthorised: true,
      paymentAuthorised: false
    }
  });
  assert.equal(b2.matchedBand.id, 'band_2');
  assert.equal(b2.payabilityGate.expenditureAuthorisation.type, 'two_office_bearers');
  assert.equal(b2.payabilityGate.paymentAuthorisation.required, true);
  assert.equal(b2.payabilityGate.payableReady, false);

  // Band 3: $500.01 - $2,000 ($750 -> EC resolution + minutes ref required)
  const b3MissingMinutes = evaluateClaimPolicyGate({
    totalAmountCents: 75000,
    settlementMode: 'personal_reimbursement',
    payeeStatus: 'verified',
    constitutionalGate: {
      payeeVerified: true,
      expenditureAuthorised: true,
      paymentAuthorised: true,
      ecMinutesRef: null
    }
  });
  assert.equal(b3MissingMinutes.matchedBand.id, 'band_3');
  assert.equal(b3MissingMinutes.payabilityGate.expenditureAuthorisation.type, 'ec_resolution');
  assert.equal(b3MissingMinutes.payabilityGate.expenditureAuthorisation.satisfied, false);
  assert.equal(b3MissingMinutes.payabilityGate.payableReady, false);

  const b3Ready = evaluateClaimPolicyGate({
    totalAmountCents: 75000,
    settlementMode: 'personal_reimbursement',
    payeeStatus: 'verified',
    constitutionalGate: {
      payeeVerified: true,
      expenditureAuthorised: true,
      paymentAuthorised: true,
      ecMinutesRef: 'EC-2026-12-10-Item4'
    }
  });
  assert.equal(b3Ready.payabilityGate.payableReady, true);
  assert.deepEqual(b3Ready.payabilityGate.missingRequirements, []);

  // Band 4: > $2,000 ($2,500) in already_paid_acquittal mode -> payee & payment auth exempt
  const b4Acquittal = evaluateClaimPolicyGate({
    totalAmountCents: 250000,
    settlementMode: 'already_paid_acquittal',
    constitutionalGate: {
      expenditureAuthorised: true,
      ecMinutesRef: 'EC-2026-12-15-Item2'
    }
  });
  assert.equal(b4Acquittal.matchedBand.id, 'band_4');
  assert.equal(b4Acquittal.payabilityGate.requiresPayout, false);
  assert.equal(b4Acquittal.payabilityGate.payeeVerified.required, false);
  assert.equal(b4Acquittal.payabilityGate.paymentAuthorisation.required, false);
  assert.equal(b4Acquittal.payabilityGate.payableReady, true);
});

test('assertCanApproveClaim blocks Super Admin SoD (403) and self-approval across all roles', () => {
  const claim = {
    id: 'exp_1',
    claimantUid: 'uid-treas',
    claimantEmail: 'treasurer@muhammadiwelfare.org.au'
  };
  const superAdmin = buildPrincipal({
    uid: 'uid-owner',
    email: OWNER_EMAIL,
    isAdmin: true,
    accessDoc: null
  });
  const treasurer = buildPrincipal({
    uid: 'uid-treas',
    email: 'treasurer@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['treasurer'], claimantEligible: true }
  });
  const president = buildPrincipal({
    uid: 'uid-pres',
    email: 'president@muhammadiwelfare.org.au',
    isAdmin: true,
    accessDoc: { status: 'active', roles: ['president'], claimantEligible: true }
  });

  // Super Admin without office-bearer role -> hard 403 SoD block
  assert.throws(
    () => assertCanApproveClaim(superAdmin, claim),
    (err) => err.status === 403 && err.code === 'super-admin-sod-blocked'
  );

  // Treasurer approving own claim -> hard 403 anti-self-approval block
  assert.throws(
    () => assertCanApproveClaim(treasurer, claim),
    (err) => err.status === 403 && err.code === 'self-approval-blocked'
  );

  // Independent Office Bearer (President) -> allowed
  assert.equal(assertCanApproveClaim(president, claim), true);
});

test('validateContiguousApprovalPolicy rejects gaps, overlaps, non-zero start, and bounded top band', () => {
  assert.throws(
    () =>
      validateContiguousApprovalPolicy({
        ...DEFAULT_APPROVAL_POLICY,
        bands: [{ ...DEFAULT_APPROVAL_POLICY.bands[0], minCents: 100, maxCents: null }]
      }),
    /start at \$0\.00/
  );

  assert.throws(
    () =>
      validateContiguousApprovalPolicy({
        ...DEFAULT_APPROVAL_POLICY,
        bands: [
          { ...DEFAULT_APPROVAL_POLICY.bands[0], minCents: 0, maxCents: 10000 },
          { ...DEFAULT_APPROVAL_POLICY.bands[1], minCents: 10005, maxCents: null }
        ]
      }),
    /contiguous/i
  );

  assert.throws(
    () =>
      validateContiguousApprovalPolicy({
        ...DEFAULT_APPROVAL_POLICY,
        bands: [{ ...DEFAULT_APPROVAL_POLICY.bands[0], minCents: 0, maxCents: 10000 }]
      }),
    /unbounded/i
  );
});

test('GET/POST /api/expenses/approval-policies enforces RBAC, creates immutable v2 snapshot, logs financeAudit, and blocks stale 409', async () => {
  const db = createMockDb({
    'calendarSettings/auth': { passwordLoginDisabled: false },
    'users/uid-treas': { role: 'admin', email: 'treasurer@muhammadiwelfare.org.au' },
    'users/uid-aud': { role: 'admin', email: 'auditor@muhammadiwelfare.org.au' },
    '_expensesUat_access/treasurer@muhammadiwelfare.org.au': {
      uid: 'uid-treas',
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['treasurer'],
      claimantEligible: true
    },
    '_expensesUat_access/auditor@muhammadiwelfare.org.au': {
      uid: 'uid-aud',
      email: 'auditor@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['auditor'],
      claimantEligible: false
    },
    '_expensesUat_access/vol@muhammadiwelfare.org.au': {
      uid: 'uid-vol',
      email: 'vol@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['volunteer'],
      claimantEligible: true
    }
  });

  const getAuth = createMockAuth({
    treasTok: {
      uid: 'uid-treas',
      email: 'treasurer@muhammadiwelfare.org.au',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    audTok: {
      uid: 'uid-aud',
      email: 'auditor@muhammadiwelfare.org.au',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    },
    volTok: {
      uid: 'uid-vol',
      email: 'vol@muhammadiwelfare.org.au',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  });

  // Volunteer blocked from reading approval policies (403)
  const volRes = createRes();
  await handle(createReq({ headers: { Authorization: 'Bearer volTok' } }), volRes, {
    db,
    getAuth,
    origins: ORIGINS
  });
  assert.equal(volRes.statusCode, 403);

  // Auditor can read (auto-seeds default-v1), canManage = false
  const audGet = createRes();
  await handle(createReq({ headers: { Authorization: 'Bearer audTok' } }), audGet, {
    db,
    getAuth,
    origins: ORIGINS
  });
  assert.equal(audGet.statusCode, 200);
  assert.equal(audGet.body.canManage, false);
  assert.equal(audGet.body.activePolicy.id, 'default-v1');
  assert.equal(audGet.body.activePolicy.policyVersion, 1);

  // Auditor blocked from POST (403)
  const audPost = createRes();
  await handle(
    createReq({
      method: 'POST',
      headers: {
        Authorization: 'Bearer audTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        twoOfficeBearerThresholdCents: 60000,
        ecResolutionThresholdCents: 60000,
        dualSignatoryThresholdCents: 25000,
        bands: DEFAULT_APPROVAL_POLICY.bands,
        expectedVersion: 1
      }
    }),
    audPost,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(audPost.statusCode, 403);

  // Treasurer saves immutable v2 snapshot
  const treasPost = createRes();
  await handle(
    createReq({
      method: 'POST',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        twoOfficeBearerThresholdCents: 50000,
        ecResolutionThresholdCents: 50000,
        dualSignatoryThresholdCents: 25000,
        bands: DEFAULT_APPROVAL_POLICY.bands,
        expectedVersion: 1,
        note: 'Raised dual-signatory threshold to $250'
      }
    }),
    treasPost,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(treasPost.statusCode, 200);
  assert.equal(treasPost.body.activePolicy.id, 'policy-v2');
  assert.equal(treasPost.body.activePolicy.policyVersion, 2);
  assert.equal(treasPost.body.activePolicy.dualSignatoryThresholdCents, 25000);
  assert.equal(treasPost.body.history.length, 2);

  // Prior default-v1 snapshot is preserved and deactivated
  const v1Doc = (await db.doc('_expensesUat_approvalPolicies/default-v1').get()).data();
  assert.equal(v1Doc.active, false);
  assert.equal(v1Doc.supersededByPolicyId, 'policy-v2');

  // Audit log entry recorded
  const auditEntries = [...db.store.entries()].filter(([k]) =>
    k.startsWith('_expensesUat_financeAudit/')
  );
  assert.ok(
    auditEntries.some(
      ([, v]) => v.action === 'approvalPolicy.updated' && v.entityId === 'policy-v2'
    )
  );

  // Stale expectedVersion: 1 returns 409 version-conflict
  const staleRes = createRes();
  await handle(
    createReq({
      method: 'POST',
      headers: {
        Authorization: 'Bearer treasTok',
        Origin: 'https://refreshed.muhammadiwelfare.org.au',
        'Content-Type': 'application/json'
      },
      body: {
        twoOfficeBearerThresholdCents: 50000,
        ecResolutionThresholdCents: 50000,
        dualSignatoryThresholdCents: 30000,
        bands: DEFAULT_APPROVAL_POLICY.bands,
        expectedVersion: 1
      }
    }),
    staleRes,
    { db, getAuth, origins: ORIGINS }
  );
  assert.equal(staleRes.statusCode, 409);
});
