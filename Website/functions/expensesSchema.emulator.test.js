const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { OWNER_EMAIL } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { buildPrincipal } = require('./expensesRbac');
const { validateLineItemRecord, validateExpenseRecord } = require('./expensesSchema');
const {
  runFinancialMutation,
  deleteDraftRecord,
  getScopedExpense,
  listScopedExpenses
} = require('./expensesAudit');

test(
  'Firestore Emulator: concurrent mutations enforce 409 version conflicts, deterministic financeAudit, server timestamps, idempotency, and RBAC-scoped reads',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60000 },
  async () => {
    const app = initializeApp(
      { projectId: 'demo-mwa' },
      `expenses-schema-emulator-${randomUUID()}`
    );
    const db = getFirestore(app);
    const runId = randomUUID().slice(0, 8);
    const expYouthId = `exp-youth-${runId}`;
    const expWelfareId = `exp-welfare-${runId}`;

    const vol1 = buildPrincipal({
      uid: `vol1-${runId}`,
      email: `vol1-${runId}@example.org`,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    });
    const vol2 = buildPrincipal({
      uid: `vol2-${runId}`,
      email: `vol2-${runId}@example.org`,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['volunteer'] }
    });
    const pmYouth = buildPrincipal({
      uid: `pm-${runId}`,
      email: `pm-${runId}@example.org`,
      accessDoc: {
        status: 'active',
        claimantEligible: true,
        roles: ['portfolio_manager'],
        portfolioIds: [`youth-${runId}`]
      }
    });
    const treasurer = buildPrincipal({
      uid: `tr-${runId}`,
      email: `treasurer-${runId}@example.org`,
      isAdmin: true,
      accessDoc: { status: 'active', claimantEligible: true, roles: ['treasurer'] }
    });
    const superOnly = buildPrincipal({
      uid: `owner-${runId}`,
      email: OWNER_EMAIL,
      isAdmin: true,
      accessDoc: null
    });

    try {
      // 1. Atomic creation of expense + balanced line item with server timestamps.
      const lineItemId = `${expYouthId}_0`;
      const lineItem = validateLineItemRecord({
        id: lineItemId,
        expenseId: expYouthId,
        lineIndex: 0,
        category: 'Catering',
        description: 'Youth event refreshments',
        amountCents: 8800,
        gstCents: 800,
        incurredDate: '2026-12-14',
        portfolioId: `youth-${runId}`
      });

      const created = await runFinancialMutation(db, {
        actor: vol1,
        collectionKey: 'expenses',
        docId: expYouthId,
        expectedVersion: 0,
        idempotencyKey: `create-${expYouthId}`,
        payloadForHash: { id: expYouthId, totalAmountCents: 8800 },
        action: 'claim.submitted',
        note: 'Initial claim submission',
        mutate: ({ serverNow }) => ({
          record: validateExpenseRecord(
            {
              id: expYouthId,
              claimNumber: `EXP-${runId}-1`,
              claimantUid: vol1.uid,
              claimantEmail: vol1.email,
              portfolioId: `youth-${runId}`,
              settlementMode: 'personal_reimbursement',
              status: 'submitted',
              totalAmountCents: 8800,
              totalGstCents: 800,
              description: 'Youth programme catering',
              incurredDate: '2026-12-14'
            },
            { lineItems: [lineItem] }
          ),
          extraWrites: [
            {
              mode: 'create',
              ref: db.doc(`${expensesCollection('lineItems')}/${lineItemId}`),
              data: {
                ...lineItem,
                createdAt: serverNow,
                updatedAt: serverNow
              }
            }
          ]
        })
      });

      assert.equal(created.version, 1);
      const savedSnap = await db.doc(`${expensesCollection('expenses')}/${expYouthId}`).get();
      assert.equal(savedSnap.exists, true);
      assert.ok(savedSnap.data().createdAt instanceof Timestamp);
      assert.ok(savedSnap.data().updatedAt instanceof Timestamp);

      // Seed a second volunteer's claim in a different portfolio for scoped read checks.
      await runFinancialMutation(db, {
        actor: vol2,
        collectionKey: 'expenses',
        docId: expWelfareId,
        expectedVersion: 0,
        idempotencyKey: `create-${expWelfareId}`,
        payloadForHash: { id: expWelfareId, totalAmountCents: 12500 },
        action: 'claim.submitted',
        mutate: () => ({
          record: validateExpenseRecord({
            id: expWelfareId,
            claimNumber: `EXP-${runId}-2`,
            claimantUid: vol2.uid,
            claimantEmail: vol2.email,
            portfolioId: `welfare-${runId}`,
            settlementMode: 'direct_supplier_invoice',
            status: 'submitted',
            totalAmountCents: 12500,
            totalGstCents: 0,
            description: 'Welfare emergency parcel',
            incurredDate: '2026-12-14',
            lineItemCount: 1
          })
        })
      });

      // 2. Race two concurrent conflicting updates at expectedVersion: 1.
      const results = await Promise.allSettled([
        runFinancialMutation(db, {
          actor: treasurer,
          collectionKey: 'expenses',
          docId: expYouthId,
          expectedVersion: 1,
          idempotencyKey: `approve-a-${runId}`,
          payloadForHash: { decision: 'approved', actor: 'A' },
          action: 'claim.approved',
          note: 'Approved by officer pass A',
          mutate: ({ before, nextVersion }) => ({
            record: validateExpenseRecord({
              ...before,
              status: 'approved',
              version: nextVersion
            })
          })
        }),
        runFinancialMutation(db, {
          actor: treasurer,
          collectionKey: 'expenses',
          docId: expYouthId,
          expectedVersion: 1,
          idempotencyKey: `return-b-${runId}`,
          payloadForHash: { decision: 'returned_for_correction', actor: 'B' },
          action: 'claim.returned',
          note: 'Returned by officer pass B',
          mutate: ({ before, nextVersion }) => ({
            record: validateExpenseRecord({
              ...before,
              status: 'returned_for_correction',
              version: nextVersion
            })
          })
        })
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 1, 'Exactly one concurrent mutation must win');
      assert.equal(rejected.length, 1, 'Conflicting mutation must fail cleanly');
      assert.equal(fulfilled[0].value.version, 2);
      assert.equal(rejected[0].reason.status, 409);
      assert.equal(rejected[0].reason.code, 'version-conflict');

      // 3. Verify deterministic financeAudit entries (1 for v1 create + 1 for v2 winner = 2).
      const auditSnap = await db
        .collection(expensesCollection('financeAudit'))
        .where('entityType', '==', 'expenses')
        .where('entityId', '==', expYouthId)
        .get();
      assert.equal(auditSnap.size, 2);
      const versions = auditSnap.docs.map((d) => d.data().entityVersion).sort();
      assert.deepEqual(versions, [1, 2]);
      assert.ok(auditSnap.docs.every((d) => d.data().timestamp instanceof Timestamp));

      // 4. Destructive delete on submitted/approved claim fails 409; void succeeds cleanly to v3.
      await assert.rejects(
        () =>
          deleteDraftRecord(db, {
            actor: vol1,
            collectionKey: 'expenses',
            docId: expYouthId,
            expectedVersion: 2,
            idempotencyKey: `del-blocked-${runId}`
          }),
        (err) => err.status === 409 && err.code === 'destructive-delete-prohibited'
      );

      const voided = await runFinancialMutation(db, {
        actor: treasurer,
        collectionKey: 'expenses',
        docId: expYouthId,
        expectedVersion: 2,
        idempotencyKey: `void-${runId}`,
        payloadForHash: { status: 'voided', voidReason: 'Duplicate UAT test claim' },
        action: 'claim.voided',
        note: 'Voided duplicate test claim',
        mutate: ({ before, nextVersion }) => ({
          record: validateExpenseRecord({
            ...before,
            status: 'voided',
            voidReason: 'Duplicate UAT test claim',
            version: nextVersion
          })
        })
      });
      assert.equal(voided.version, 3);

      // 5. Verify scoped read queries against real Firestore Emulator.
      const vol1Own = await getScopedExpense(db, vol1, expYouthId);
      assert.equal(vol1Own.id, expYouthId);
      await assert.rejects(
        () => getScopedExpense(db, vol1, expWelfareId),
        (err) => err.status === 403 && err.code === 'other-claimant-record'
      );

      const pmReadAllowed = await getScopedExpense(db, pmYouth, expYouthId);
      assert.equal(pmReadAllowed.id, expYouthId);
      await assert.rejects(
        () => getScopedExpense(db, pmYouth, expWelfareId),
        (err) => err.status === 403 && err.code === 'portfolio-out-of-scope'
      );

      await assert.rejects(
        () => getScopedExpense(db, superOnly, expYouthId),
        (err) => err.status === 403 && err.code === 'missing-capability'
      );

      const vol1List = await listScopedExpenses(db, vol1);
      assert.deepEqual(
        vol1List.map((e) => e.id),
        [expYouthId]
      );

      const pmList = await listScopedExpenses(db, pmYouth);
      assert.deepEqual(
        pmList.map((e) => e.id),
        [expYouthId]
      );

      const treasurerYouthList = await listScopedExpenses(db, treasurer, {
        portfolioId: `youth-${runId}`
      });
      assert.deepEqual(
        treasurerYouthList.map((e) => e.id),
        [expYouthId]
      );
    } finally {
      await deleteApp(app);
    }
  }
);
