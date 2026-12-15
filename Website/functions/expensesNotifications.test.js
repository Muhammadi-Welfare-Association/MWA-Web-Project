const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  NOTIFICATION_TEMPLATES,
  MAX_DELIVERY_ATTEMPTS,
  buildOutboxDocId,
  computeNextBackoffMs,
  assertSafeEmailContent,
  renderExpenseEmail,
  enqueueClaimNotificationInTx,
  resolveSubmitReviewerRecipients,
  resolveDeliveryTarget,
  deliverOutboxJob,
  runExpensesWorker,
  serializeOutboxNotification
} = require('./expensesNotifications');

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
      },
      async delete() {
        store.delete(docPath);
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
          if (f.op === '<=')
            rows = rows.filter((r) => String(r.data[f.field] || '') <= String(f.value));
        }
        if (order) {
          rows.sort((a, b) => {
            const as = String(a.data[order.field] || '');
            const bs = String(b.data[order.field] || '');
            return order.dir === 'desc' ? bs.localeCompare(as) : as.localeCompare(bs);
          });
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
      return {
        ...makeQuery(colPath),
        doc(id) {
          return makeDocRef(`${colPath}/${id}`);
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

test('buildOutboxDocId is deterministic and idempotent across retries', () => {
  const a = buildOutboxDocId({
    template: NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED,
    entityId: 'exp_1234',
    entityVersion: 2,
    audience: 'claimant',
    recipientEmail: 'Volunteer@MuhammadiWelfare.org.au'
  });
  const b = buildOutboxDocId({
    template: NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED,
    entityId: 'exp_1234',
    entityVersion: 2,
    audience: 'claimant',
    recipientEmail: 'volunteer@muhammadiwelfare.org.au'
  });
  const c = buildOutboxDocId({
    template: NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED,
    entityId: 'exp_1234',
    entityVersion: 2,
    audience: 'reviewer',
    recipientEmail: 'volunteer@muhammadiwelfare.org.au'
  });

  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^out_[a-f0-9]{24}$/);
});

test('renderExpenseEmail supports all 6 lifecycle templates and enforces [UAT TEST] labelling', () => {
  const payload = {
    claimId: 'exp_abc',
    claimNumber: 'EXP-FY2026-27-0001',
    claimantEmail: 'vol@muhammadiwelfare.org.au',
    claimantDisplayName: 'Fatima Zahra',
    portfolioId: 'dept-events',
    portfolioName: 'Events & Programs',
    settlementMode: 'personal_reimbursement',
    totalAmountCents: 12550,
    description: 'Community dinner catering',
    note: 'Please attach clearer receipt photo'
  };

  for (const template of Object.values(NOTIFICATION_TEMPLATES)) {
    const uat = renderExpenseEmail({ template, audience: 'claimant', payload, isUat: true });
    assert.ok(uat.subject.startsWith('[UAT TEST] '), `${template} should prefix [UAT TEST]`);
    assert.match(uat.body, /UAT TEST ENVIRONMENT/);
    assert.match(uat.body, /EXP-FY2026-27-0001/);
    assert.match(uat.body, /\$125\.50/);

    const prod = renderExpenseEmail({ template, audience: 'claimant', payload, isUat: false });
    assert.ok(
      !prod.subject.startsWith('[UAT TEST] '),
      `${template} prod should not prefix [UAT TEST]`
    );
    assert.doesNotMatch(prod.body, /UAT TEST ENVIRONMENT/);
  }

  const reviewer = renderExpenseEmail({
    template: NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED,
    audience: 'reviewer',
    payload,
    isUat: true
  });
  assert.match(reviewer.subject, /New claim submitted for review/);
  assert.match(reviewer.body, /admin-login\?module=expenses/);
});

test('assertSafeEmailContent blocks plaintext bank secrets and private R2 URLs', () => {
  assert.throws(
    () =>
      assertSafeEmailContent({
        subject: 'Claim paid',
        body: 'Paid to BSB: 062-000 Account Number: 12345678'
      }),
    /forbidden plaintext BSB label/i
  );

  assert.throws(
    () =>
      assertSafeEmailContent({
        subject: 'Receipt link',
        body: 'Download at https://acct.r2.cloudflarestorage.com/expense-documents-uat/file.pdf'
      }),
    /forbidden private R2 URL/i
  );

  assert.throws(
    () =>
      assertSafeEmailContent({
        subject: 'Internal path',
        body: 'See /api/expenses/documents/att_123/content'
      }),
    /forbidden internal R2 API path/i
  );

  assert.throws(
    () =>
      assertSafeEmailContent({
        subject: 'Safe subject',
        body: 'Safe body',
        payload: { bsb: '062000' }
      }),
    /Plaintext bank field/i
  );
});

test('resolveDeliveryTarget enforces UAT domain allowlist, optional uatSinkEmail redirect, and external suppression', () => {
  const settingsNoSink = {
    enabled: true,
    uatAllowedDomains: ['muhammadiwelfare.org.au'],
    uatSinkEmail: null
  };
  const mwaTarget = resolveDeliveryTarget('treasurer@muhammadiwelfare.org.au', {
    isUat: true,
    settings: settingsNoSink
  });
  assert.deepEqual(mwaTarget, {
    action: 'send',
    targetEmail: 'treasurer@muhammadiwelfare.org.au',
    redirected: false
  });

  const suppressed = resolveDeliveryTarget('volunteer@gmail.com', {
    isUat: true,
    settings: settingsNoSink
  });
  assert.equal(suppressed.action, 'suppress');
  assert.match(suppressed.reason, /Suppressed in UAT/);

  const redirected = resolveDeliveryTarget('volunteer@gmail.com', {
    isUat: true,
    settings: { ...settingsNoSink, uatSinkEmail: 'developer@muhammadiwelfare.org.au' }
  });
  assert.deepEqual(redirected, {
    action: 'send',
    targetEmail: 'developer@muhammadiwelfare.org.au',
    redirected: true
  });

  const prod = resolveDeliveryTarget('volunteer@gmail.com', {
    isUat: false,
    settings: settingsNoSink
  });
  assert.deepEqual(prod, {
    action: 'send',
    targetEmail: 'volunteer@gmail.com',
    redirected: false
  });
});

test('runExpensesWorker delivers allowed UAT emails, suppresses external UAT emails, and enforces exponential backoff -> failed', async () => {
  const nowMs = Date.parse('2026-12-16T05:00:00.000Z');
  const db = createMockDb({
    '_expensesUat_settings/notifications': {
      enabled: true,
      uatAllowedDomains: ['muhammadiwelfare.org.au'],
      uatSinkEmail: null
    }
  });

  const claim = {
    id: 'exp_1001',
    claimNumber: 'EXP-FY2026-27-0001',
    claimantEmail: 'volunteer@muhammadiwelfare.org.au',
    claimantDisplayName: 'Ali',
    portfolioId: 'dept-events',
    settlementMode: 'personal_reimbursement',
    status: 'submitted',
    totalAmountCents: 4500,
    description: 'Hall supplies',
    version: 1
  };

  let mwaDoc;
  let extDoc;
  await db.runTransaction(async (tx) => {
    mwaDoc = enqueueClaimNotificationInTx(tx, db, {
      template: NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED,
      claim,
      recipientEmail: 'volunteer@muhammadiwelfare.org.au',
      audience: 'claimant',
      portfolioName: 'Events & Programs',
      now: new Date(nowMs)
    });
    extDoc = enqueueClaimNotificationInTx(tx, db, {
      template: NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED,
      claim,
      recipientEmail: 'external.volunteer@gmail.com',
      audience: 'claimant',
      portfolioName: 'Events & Programs',
      now: new Date(nowMs)
    });
  });

  const sentCalls = [];
  const stats = await runExpensesWorker(db, {
    nowMs,
    sendEmail: async (_db, msg) => {
      sentCalls.push(msg);
      return { gmailId: 'gm_msg_001', reconciled: false };
    }
  });

  assert.equal(stats.processed, 2);
  assert.equal(stats.sent, 1);
  assert.equal(stats.suppressed, 1);
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].to, 'volunteer@muhammadiwelfare.org.au');
  assert.ok(sentCalls[0].subject.startsWith('[UAT TEST] '));

  const storedMwa = (await db.doc(`_expensesUat_outbox/${mwaDoc.id}`).get()).data();
  assert.equal(storedMwa.state, 'sent');
  assert.equal(storedMwa.gmailId, 'gm_msg_001');
  assert.equal(serializeOutboxNotification(storedMwa).deliveryLabel, 'Sent');

  const storedExt = (await db.doc(`_expensesUat_outbox/${extDoc.id}`).get()).data();
  assert.equal(storedExt.state, 'cancelled');
  assert.equal(storedExt.suppressedInUat, true);
  assert.equal(serializeOutboxNotification(storedExt).deliveryLabel, 'Suppressed');

  // Test exponential backoff and terminal failure after MAX_DELIVERY_ATTEMPTS.
  let failDoc;
  await db.runTransaction(async (tx) => {
    failDoc = enqueueClaimNotificationInTx(tx, db, {
      template: NOTIFICATION_TEMPLATES.CLAIM_RETURNED,
      claim: { ...claim, id: 'exp_fail_1' },
      recipientEmail: 'treasurer@muhammadiwelfare.org.au',
      audience: 'claimant',
      now: new Date(nowMs)
    });
  });

  const failRef = db.doc(`_expensesUat_outbox/${failDoc.id}`);
  let cursorMs = nowMs;
  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    const res = await deliverOutboxJob(db, failRef, {
      nowMs: cursorMs,
      sendEmail: async () => {
        throw new Error('Transient Gmail 503');
      }
    });
    const after = (await failRef.get()).data();
    if (attempt < MAX_DELIVERY_ATTEMPTS) {
      assert.equal(res.status, 'retry');
      assert.equal(after.state, 'pending');
      assert.equal(after.attempts, attempt);
      assert.equal(serializeOutboxNotification(after).deliveryLabel, 'Queued');
      cursorMs += computeNextBackoffMs(attempt);
    } else {
      assert.equal(res.status, 'failed');
      assert.equal(after.state, 'failed');
      assert.equal(after.attempts, MAX_DELIVERY_ATTEMPTS);
      assert.equal(serializeOutboxNotification(after).deliveryStatus, 'action_required');
      assert.equal(serializeOutboxNotification(after).deliveryLabel, 'Action required');
    }
  }
});

test('resolveSubmitReviewerRecipients prefers active portfolio managers and falls back to treasurers', async () => {
  const db = createMockDb({
    '_expensesUat_access/pm@muhammadiwelfare.org.au': {
      email: 'pm@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-events']
    },
    '_expensesUat_access/treasurer@muhammadiwelfare.org.au': {
      email: 'treasurer@muhammadiwelfare.org.au',
      status: 'active',
      roles: ['treasurer'],
      portfolioIds: []
    },
    '_expensesUat_access/suspended@muhammadiwelfare.org.au': {
      email: 'suspended@muhammadiwelfare.org.au',
      status: 'suspended',
      roles: ['portfolio_manager'],
      portfolioIds: ['dept-events']
    }
  });

  const eventsReviewers = await resolveSubmitReviewerRecipients(db, {
    portfolioId: 'dept-events',
    excludeEmail: 'vol@muhammadiwelfare.org.au'
  });
  assert.deepEqual(eventsReviewers, ['pm@muhammadiwelfare.org.au']);

  // Fallback to treasurer when no PM manages dept-youth (or when the PM is the claimant).
  const youthReviewers = await resolveSubmitReviewerRecipients(db, {
    portfolioId: 'dept-youth',
    excludeEmail: 'vol@muhammadiwelfare.org.au'
  });
  assert.deepEqual(youthReviewers, ['treasurer@muhammadiwelfare.org.au']);

  const selfPmReviewers = await resolveSubmitReviewerRecipients(db, {
    portfolioId: 'dept-events',
    excludeEmail: 'pm@muhammadiwelfare.org.au'
  });
  assert.deepEqual(selfPmReviewers, ['treasurer@muhammadiwelfare.org.au']);
});

test('Website/functions/index.js isolates expensesWorker with mailSecrets only (no R2 or payee secrets)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const match = src.match(/exports\.expensesWorker\s*=\s*[\s\S]*?\n\);/);
  assert.ok(match, 'exports.expensesWorker must be defined in Website/functions/index.js');
  const block = match[0];
  assert.match(block, /schedule:\s*'every 2 minutes'/);
  assert.match(block, /region:\s*'australia-southeast1'/);
  assert.match(block, /secrets:\s*mailSecrets/);
  assert.doesNotMatch(block, /MWA_EXPENSES_R2|MWA_EXPENSES_PAYEE_KEY|expensesR2|expensesPayeeKey/);
});
