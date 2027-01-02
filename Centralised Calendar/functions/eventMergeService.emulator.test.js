const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const Merge = require('./eventMergeService');

class HttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const actor = {
  uid: 'synthetic-merge-admin',
  email: 'admin@muhammadiwelfare.org.au',
  modules: ['events-bookings', 'niaz', 'niaz-finance', 'donations', 'form-builder']
};
const dateKey = (iso) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(iso));

test(
  'atomic merge moves selected operational links and retains financial and response history',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-merge' }, `merge-${randomUUID()}`),
      db = getFirestore(app),
      prefix = randomUUID();
    const keepId = `${prefix}-keep`,
      removeId = `${prefix}-remove`,
      startAt = '2027-06-14T08:00:00.000Z',
      endAt = '2027-06-14T10:00:00.000Z';
    const keep = {
      title: 'First occasion',
      status: 'confirmed',
      visibility: 'public',
      departmentName: 'MWA Programs',
      venueId: 'main',
      startAt,
      endAt,
      audience: 'family',
      volunteers: [{ id: 'v1', name: 'A' }]
    };
    const remove = {
      ...keep,
      title: 'Second occasion',
      status: 'pending',
      volunteers: [
        { id: 'v2', name: 'B' },
        { id: 'vol_signup', name: 'C', duty: 'Ladies: Kitchen' }
      ]
    };
    const sponsorId = `${prefix}-sponsor`,
      assignmentId = Merge.mergeKey(sponsorId, removeId, 'coordinator'),
      donationId = `${prefix}-donation`,
      discardedId = `${prefix}-discarded`,
      otherSponsorId = `${prefix}-other`,
      formId = `${prefix}-form`,
      responseId = `${prefix}-response`;
    try {
      const batch = db.batch();
      batch.set(db.doc(`events/${keepId}`), keep);
      batch.set(db.doc(`events/${removeId}`), remove);
      batch.set(db.doc(`niazSponsors/${sponsorId}`), {
        name: 'Synthetic sponsor',
        active: true,
        publicConsent: true
      });
      batch.set(db.doc(`niazSponsorships/${assignmentId}`), {
        sponsorId,
        eventId: removeId,
        origin: 'coordinator',
        status: 'approved',
        role: 'sole',
        revision: 1
      });
      batch.set(db.doc(`niazEOIs/${prefix}`), {
        eventIds: [removeId],
        events: [{ eventId: removeId, status: 'approved' }],
        status: 'approved',
        revision: 1
      });
      batch.set(db.doc(`_stripeSandboxDonations/${donationId}`), {
        name: 'Synthetic donor',
        email: 'synthetic@example.invalid',
        amount: 2000,
        status: 'paid',
        fulfillmentPending: false,
        niaz: { scope: 'event', eventId: removeId, date: '2027-06-14', title: 'Second occasion' }
      });
      batch.set(db.doc(`_stripeSandboxDonations/${discardedId}`), {
        name: 'Other donor',
        email: 'other@example.invalid',
        amount: 500,
        status: 'paid',
        fulfillmentPending: false,
        niaz: { scope: 'event', eventId: removeId, date: '2027-06-14', title: 'Second occasion' }
      });
      batch.set(db.doc(`_niazSandboxLedger/${prefix}`), {
        eventId: removeId,
        sponsorId,
        entry: { transactionId: donationId, eventId: removeId, netCents: 2000 }
      });
      batch.set(db.doc(`_niazSandboxLedger/${prefix}-other`), {
        eventId: removeId,
        sponsorId: otherSponsorId,
        entry: { transactionId: discardedId, eventId: removeId, netCents: 500 }
      });
      batch.set(db.doc(`_niazSandboxAssociations/${Merge.associationKey(sponsorId, removeId)}`), {
        eventId: removeId,
        sponsorId,
        netCents: 2000
      });
      batch.set(
        db.doc(`_niazSandboxAssociations/${Merge.associationKey(otherSponsorId, removeId)}`),
        { eventId: removeId, sponsorId: otherSponsorId, netCents: 500 }
      );
      batch.set(db.doc(`registrationForms/${formId}`), {
        eventId: removeId,
        revision: 1,
        title: 'Registration'
      });
      batch.set(db.doc(`registrationForms/${formId}/responses/${responseId}`), {
        eventId: removeId,
        answers: { name: 'Synthetic respondent' }
      });
      batch.set(db.doc(`_registrationInsights/${prefix}`), {
        eventId: removeId,
        formId,
        responseId
      });
      batch.set(db.doc('_responseViewers/synthetic@example.invalid'), {
        eventId: removeId,
        formIds: [formId],
        revision: 1
      });
      batch.set(db.doc(`niazEventCoverage/${removeId}`), {
        targetCents: 2000,
        arrangementConfirmed: true,
        revision: 1
      });
      await batch.commit();
      const review = await Merge.preview(db, actor, keepId, removeId, HttpsError);
      assert.equal(review.counts.responses, 1);
      await assert.rejects(
        Merge.preview(db, { ...actor, modules: ['events-bookings'] }, keepId, removeId, HttpsError),
        { code: 'permission-denied' }
      );
      assert.equal(review.sponsorships[0].name, 'Synthetic sponsor');
      const input = {
        keepId,
        removeId,
        version: review.version,
        title: 'Combined programme',
        extras: {
          volunteers: ['keep:v1', 'remove:v2', 'remove:vol_signup'],
          reciters: [],
          expenses: []
        },
        sponsorIds: [assignmentId],
        donationIds: [donationId],
        coverageSource: 'remove',
        fields: { startAt, endAt, audience: 'family' },
        confirmDelete: true
      };
      await assert.rejects(
        Merge.execute(db, actor, { ...input, version: 'stale' }, HttpsError, {
          findOverlaps: async () => [],
          refreshConflicts: async () => {},
          dateKey
        }),
        { code: 'failed-precondition' }
      );
      await assert.rejects(
        Merge.execute(db, actor, input, HttpsError, {
          findOverlaps: async () => [{ id: 'third-party' }],
          refreshConflicts: async () => {},
          dateKey
        }),
        { code: 'failed-precondition' }
      );
      const result = await Merge.execute(db, actor, input, HttpsError, {
        findOverlaps: async () => [{ id: removeId }],
        refreshConflicts: async () => {},
        dateKey
      });
      assert.equal(result.keptId, keepId);
      assert.equal((await db.doc(`events/${removeId}`).get()).exists, false);
      const saved = (await db.doc(`events/${keepId}`).get()).data();
      assert.equal(saved.title, 'Combined programme');
      assert.equal(saved.status, 'confirmed');
      assert.equal(saved.volunteers.length, 3);
      // A sign-up keeps its id, so its volunteer call still updates it (#482).
      assert.equal(saved.volunteers[2].id, 'vol_signup');
      assert.match(saved.volunteers[1].id, /^merged_/);
      assert.equal(
        (await db.doc(`_stripeSandboxDonations/${donationId}`).get()).data().niaz.eventId,
        keepId
      );
      assert.equal((await db.doc(`_niazSandboxLedger/${prefix}`).get()).data().eventId, keepId);
      assert.equal(
        (await db.doc(`_stripeSandboxDonations/${discardedId}`).get()).data().niaz.scope,
        'historical_event'
      );
      assert.equal((await db.doc(`_niazSandboxLedger/${prefix}-other`).get()).exists, false);
      assert.equal(
        (
          await db
            .doc(`_niazSandboxAssociations/${Merge.associationKey(otherSponsorId, removeId)}`)
            .get()
        ).exists,
        false
      );
      assert.equal(
        (await db.doc(`registrationForms/${formId}/responses/${responseId}`).get()).data().eventId,
        keepId
      );
      assert.equal((await db.doc(`_registrationInsights/${prefix}`).get()).data().eventId, keepId);
      assert.equal(
        (await db.doc(`_responseViewers/synthetic@example.invalid`).get()).data().eventId,
        keepId
      );
      assert.equal((await db.doc(`niazEOIs/${prefix}`).get()).data().eventIds[0], keepId);
      assert.equal((await db.doc(`niazSponsorships/${assignmentId}`).get()).exists, false);
      assert.equal(
        (await db.doc(`niazSponsorships/${Merge.mergeKey(sponsorId, keepId, 'coordinator')}`).get())
          .exists,
        true
      );
      assert.equal((await db.doc(`_eventMerges/${removeId}`).get()).data().keptId, keepId);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);

test(
  'VS-19 (#192): atomic event merge enforces expenses access, re-links claims/lineItems/PRs/budgets, closes duplicate same-FY active budget, and logs financeAudit',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-merge' }, `merge-exp-${randomUUID()}`);
    const db = getFirestore(app);
    const prefix = randomUUID().slice(0, 8);
    const keepId = `exp-keep-${prefix}`;
    const removeId = `exp-remove-${prefix}`;
    const startAt = '2027-07-14T08:00:00.000Z';
    const endAt = '2027-07-14T10:00:00.000Z';
    const env = { MWA_EXPENSES_ENV: 'uat' };
    const cols = Merge.expensesCollectionsForMerge(env);

    const baseEvent = {
      title: 'Muharram Programme A',
      status: 'confirmed',
      visibility: 'public',
      departmentName: 'MWA Programs',
      venueId: 'main',
      startAt,
      endAt,
      audience: 'family'
    };

    const actorWithoutExpenses = {
      uid: 'admin-no-exp',
      email: 'events-only@muhammadiwelfare.org.au',
      modules: ['events-bookings', 'niaz', 'donations', 'form-builder']
    };
    const actorWithExpenses = {
      uid: 'admin-with-exp',
      email: 'treasurer@muhammadiwelfare.org.au',
      modules: ['events-bookings', 'expenses', 'niaz', 'donations', 'form-builder']
    };

    try {
      const batch = db.batch();
      batch.set(db.doc(`events/${keepId}`), baseEvent);
      batch.set(db.doc(`events/${removeId}`), { ...baseEvent, title: 'Muharram Programme B' });
      batch.set(db.doc(`${cols.expenses}/claim-${prefix}`), {
        id: `claim-${prefix}`,
        eventId: removeId,
        portfolioId: 'mwayg',
        status: 'approved',
        totalAmountCents: 25000,
        version: 2
      });
      batch.set(db.doc(`${cols.lineItems}/li-${prefix}`), {
        id: `li-${prefix}`,
        expenseId: `claim-${prefix}`,
        eventId: removeId,
        amountCents: 25000,
        version: 1
      });
      batch.set(db.doc(`${cols.purchaseRequests}/pr-${prefix}`), {
        id: `pr-${prefix}`,
        eventId: removeId,
        status: 'approved',
        estimatedAmountCents: 15000,
        version: 1
      });
      // Both keepId and removeId have an active FY2027-28 event budget (collision!), plus removeId has a non-conflicting FY2026-27 budget
      batch.set(db.doc(`${cols.budgets}/bdg-keep-${prefix}`), {
        id: `bdg-keep-${prefix}`,
        scope: 'event',
        financialYear: 'FY2027-28',
        eventId: keepId,
        eventTitle: 'Muharram Programme A',
        status: 'active',
        allocatedAmountCents: 50000,
        version: 1
      });
      batch.set(db.doc(`${cols.budgets}/bdg-rem-dup-${prefix}`), {
        id: `bdg-rem-dup-${prefix}`,
        scope: 'event',
        financialYear: 'FY2027-28',
        eventId: removeId,
        eventTitle: 'Muharram Programme B',
        status: 'active',
        allocatedAmountCents: 30000,
        version: 1
      });
      batch.set(db.doc(`${cols.budgets}/bdg-rem-ok-${prefix}`), {
        id: `bdg-rem-ok-${prefix}`,
        scope: 'event',
        financialYear: 'FY2026-27',
        eventId: removeId,
        eventTitle: 'Muharram Programme B',
        status: 'active',
        allocatedAmountCents: 20000,
        version: 1
      });
      await batch.commit();

      // 1. Admin without `expenses` module is blocked from merging linked Expenses records
      await assert.rejects(
        Merge.preview(db, actorWithoutExpenses, keepId, removeId, HttpsError, { env }),
        { code: 'permission-denied' }
      );

      // 2. Preview with `expenses` module reports linked counts & duplicate budget warning
      const rev = await Merge.preview(db, actorWithExpenses, keepId, removeId, HttpsError, { env });
      assert.equal(rev.counts.expenseClaims, 1);
      assert.equal(rev.counts.expenseLineItems, 1);
      assert.equal(rev.counts.expensePurchaseRequests, 1);
      assert.equal(rev.counts.expenseBudgets, 3);
      assert.ok(rev.warnings.some((w) => /duplicate active Event budget/i.test(w)));

      // 3. Execute atomic merge
      await Merge.execute(
        db,
        actorWithExpenses,
        {
          keepId,
          removeId,
          version: rev.version,
          title: 'Combined Muharram Programme',
          fields: { startAt, endAt, audience: 'family' },
          extras: { volunteers: [], reciters: [], expenses: [] },
          sponsorIds: [],
          donationIds: [],
          coverageSource: 'clear',
          confirmDelete: true
        },
        HttpsError,
        {
          findOverlaps: async () => [],
          refreshConflicts: async () => {},
          dateKey,
          env
        }
      );

      const relinkedClaim = (await db.doc(`${cols.expenses}/claim-${prefix}`).get()).data();
      assert.equal(relinkedClaim.eventId, keepId);
      assert.equal(relinkedClaim.mergedFromEventId, removeId);
      assert.equal(relinkedClaim.version, 3);

      const relinkedLi = (await db.doc(`${cols.lineItems}/li-${prefix}`).get()).data();
      assert.equal(relinkedLi.eventId, keepId);

      const relinkedPr = (await db.doc(`${cols.purchaseRequests}/pr-${prefix}`).get()).data();
      assert.equal(relinkedPr.eventId, keepId);

      // Surviving active FY2027-28 budget stays active with updated title
      const keepBdg = (await db.doc(`${cols.budgets}/bdg-keep-${prefix}`).get()).data();
      assert.equal(keepBdg.status, 'active');
      assert.equal(keepBdg.eventTitle, 'Combined Muharram Programme');

      // Duplicate active FY2027-28 budget from removeId is transitioned to closed with merge note
      const dupBdg = (await db.doc(`${cols.budgets}/bdg-rem-dup-${prefix}`).get()).data();
      assert.equal(dupBdg.status, 'closed');
      assert.equal(dupBdg.eventId, keepId);
      assert.match(dupBdg.notes, /Closed on event merge/);

      // Non-conflicting FY2026-27 budget from removeId remains active on keepId
      const okBdg = (await db.doc(`${cols.budgets}/bdg-rem-ok-${prefix}`).get()).data();
      assert.equal(okBdg.status, 'active');
      assert.equal(okBdg.eventId, keepId);

      // Verify financeAudit recorded `event.merged_relinked`
      const auditSnap = await db
        .collection(cols.financeAudit)
        .where('entityId', '==', keepId)
        .where('action', '==', 'event.merged_relinked')
        .get();
      assert.equal(auditSnap.size, 1);
      const audit = auditSnap.docs[0].data();
      assert.equal(audit.after.relinkedClaims, 1);
      assert.equal(audit.after.relinkedLineItems, 1);
      assert.equal(audit.after.relinkedPurchaseRequests, 1);
      assert.equal(audit.after.relinkedBudgets, 1);
      assert.equal(audit.after.closedDuplicateBudgets, 1);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
