const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require('@firebase/rules-unit-testing');
const {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  where
} = require('firebase/firestore');

const emulator = process.env.FIRESTORE_EMULATOR_HOST || '';
const [host, rawPort] = emulator.split(':');
const projectId = 'demo-mwa-rules';
let environment;

test(
  'Firestore rules enforce verified UID-bound admin access and deny direct writes',
  {
    skip: !emulator
  },
  async (t) => {
    environment = await initializeTestEnvironment({
      projectId,
      firestore: {
        host,
        port: Number(rawPort),
        rules: readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8')
      }
    });
    t.after(() => environment.cleanup());

    const seed = async (documents) =>
      environment.withSecurityRulesDisabled(async (context) => {
        const firestore = context.firestore();
        await Promise.all(
          Object.entries(documents).map(([documentPath, data]) =>
            setDoc(doc(firestore, documentPath), data)
          )
        );
      });
    const context = (uid, email, verified = true, provider = 'google.com') =>
      environment
        .authenticatedContext(uid, {
          email,
          email_verified: verified,
          firebase: { sign_in_provider: provider }
        })
        .firestore();
    const ownerEmail = 'admin@muhammadiwelfare.org.au';
    const teamEmail = 'team@example.org';
    const eventPath = 'events/private-booking';
    const event = {
      title: 'Private booking',
      contactEmail: 'private@example.org',
      status: 'pending'
    };
    const grant = (uid, modules = ['events-bookings'], accessExpiresAt = null) => ({
      uid,
      modules,
      accessExpiresAt
    });

    await seed({
      'events/private-booking': event,
      'venues/hall': { name: 'Main Hall' },
      'users/owner-uid': { role: 'admin', email: ownerEmail },
      'users/team-uid': { role: 'admin', email: teamEmail },
      [`adminAllowlist/${teamEmail}`]: grant('team-uid'),
      '_insightsDetailGrants/team@example.org': { uid: 'team-uid', revision: 1 },
      '_insightsDetailJobs/synthetic': { uid: 'team-uid', status: 'running' },
      '_insightsMultiJobs/synthetic': { uid: 'team-uid', status: 'complete' },
      '_insightsMultiJobs/synthetic/members/person': { bits: 3 },
      '_insightsMultiJobs/synthetic/ledger/00': { entries: { 'events/example': 'missing' } },
      '_registrationPosterCleanup/synthetic': { formId: 'synthetic', key: 'synthetic' },
      '_hijriRecoveryRuns/synthetic': { state: 'pending' },
      '_hijriRecoveryRuns/synthetic/pages/0/tasks/task': { state: 'delivery' },
      '_hijriNotificationReview/synthetic': { resolved: false },
      '_respondents/synthetic': { createdBy: 'owner-uid' },
      '_respondentLinks/synthetic': { personId: 'synthetic' },
      '_respondentMerges/synthetic': { status: 'merged' },
      '_respondentContacts/synthetic/links/source': { personId: 'synthetic' },
      'registrationForms/synthetic/responses/response-one': {
        eventId: 'synthetic-event',
        answers: { email: 'example@example.invalid' }
      },
      'other/synthetic/responses/other-response': {
        eventId: 'synthetic-event',
        answers: { email: 'example@example.invalid' }
      },
      'calendarSettings/auth': { passwordLoginDisabled: false }
    });

    await t.test('public browsing cannot directly read bookings or write events', async () => {
      const guest = environment.unauthenticatedContext().firestore();
      await assertFails(getDoc(doc(guest, eventPath)));
      await assertSucceeds(getDoc(doc(guest, 'venues/hall')));
      await assertFails(setDoc(doc(guest, eventPath), event));
    });

    await t.test(
      'verified owner and matching active module grant can read; direct writes remain server-only',
      async () => {
        const owner = context('owner-uid', ownerEmail);
        const team = context('team-uid', teamEmail);
        assert.equal(
          (await assertSucceeds(getDoc(doc(owner, eventPath)))).data().title,
          event.title
        );
        assert.equal(
          (await assertSucceeds(getDoc(doc(team, eventPath)))).data().title,
          event.title
        );
        await assertFails(setDoc(doc(team, eventPath), { ...event, title: 'Forged change' }));
      }
    );

    await t.test(
      'detail-export grants and job metadata are server-only even for owner',
      async () => {
        for (const firestore of [
          context('owner-uid', ownerEmail),
          context('team-uid', teamEmail)
        ]) {
          for (const target of [
            '_insightsDetailGrants/team@example.org',
            '_insightsDetailJobs/synthetic',
            '_insightsMultiJobs/synthetic',
            '_insightsMultiJobs/synthetic/members/person',
            '_insightsMultiJobs/synthetic/ledger/00',
            '_registrationPosterCleanup/synthetic',
            '_hijriRecoveryRuns/synthetic',
            '_hijriRecoveryRuns/synthetic/pages/0/tasks/task',
            '_hijriNotificationReview/synthetic',
            '_respondents/synthetic',
            '_respondentLinks/synthetic',
            '_respondentMerges/synthetic',
            '_respondentContacts/synthetic/links/source',
            '_insightsState/programmeCategories/items/synthetic',
            '_insightsState/programmeAssignments/events/synthetic',
            '_responseViewers/synthetic@example.org',
            '_bookingVerificationChallenges/synthetic',
            '_stripeSandboxPrivate/synthetic',
            '_mwaAiUsage/synthetic',
            'websiteContent/main',
            'niazAnnualCarryover/synthetic',
            'reciterInvitations/synthetic',
            'reciterEOIs/synthetic',
            'reciterEvents/synthetic',
            'reciterProfiles/synthetic',
            'reciterPeople/synthetic',
            '_smsSettings/main',
            '_smsMessages/synthetic',
            '_smsUsage/2027-01',
            '_reciterLinks/synthetic',
            'volunteerCalls/synthetic',
            'volunteerSignups/synthetic',
            'volunteerLeads/synthetic',
            'volunteerProfiles/synthetic',
            'volunteerAdults/synthetic',
            '_volunteerLinks/synthetic',
            '_volunteerLimits/synthetic',
            '_volunteerServiceNotices/synthetic',
            'competitionPrizeClearances/synthetic/entries/entry/prizes/prize',
            'competitionNotificationSettings/synthetic',
            'competitionNotificationOutbox/synthetic',
            '_competitionQuizAttempts/synthetic/participants/person'
          ]) {
            await assertFails(getDoc(doc(firestore, target)));
            await assertFails(setDoc(doc(firestore, target), { forged: true }));
          }
        }
      }
    );

    await t.test(
      'response documents and collection-group queries remain denied despite overlapping paths',
      async () => {
        for (const firestore of [
          context('owner-uid', ownerEmail),
          context('team-uid', teamEmail)
        ]) {
          await assertFails(
            getDoc(doc(firestore, 'registrationForms/synthetic/responses/response-one'))
          );
          await assertFails(getDoc(doc(firestore, 'other/synthetic/responses/other-response')));
          await assertFails(
            getDocs(
              query(
                collectionGroup(firestore, 'responses'),
                where('eventId', '==', 'synthetic-event')
              )
            )
          );
        }
      }
    );

    await t.test(
      'unverified, changed-email, mismatched-UID, expired, revoked and ungranted sessions are denied',
      async () => {
        await assertFails(getDoc(doc(context('owner-uid', ownerEmail, false), eventPath)));
        await assertFails(getDoc(doc(context('team-uid', 'changed@example.org'), eventPath)));
        await assertFails(getDoc(doc(context('other-uid', teamEmail), eventPath)));

        await seed({
          'adminAllowlist/team@example.org': grant(
            'team-uid',
            ['events-bookings'],
            Timestamp.fromMillis(Date.now() - 1000)
          ),
          'adminAllowlist/limited@example.org': grant('limited-uid', ['tools-automation']),
          'users/limited-uid': { role: 'admin', email: 'limited@example.org' },
          'adminAllowlist/revoked@example.org': grant('revoked-uid'),
          'users/revoked-uid': { role: 'admin', email: 'revoked@example.org' }
        });
        await assertFails(getDoc(doc(context('team-uid', teamEmail), eventPath)));
        await assertFails(getDoc(doc(context('limited-uid', 'limited@example.org'), eventPath)));
        await environment.withSecurityRulesDisabled(async (admin) => {
          await deleteDoc(doc(admin.firestore(), 'adminAllowlist/revoked@example.org'));
        });
        await assertFails(getDoc(doc(context('revoked-uid', 'revoked@example.org'), eventPath)));
      }
    );

    await t.test('disabled password sign-in loses admin access, including for owner', async () => {
      await seed({ 'calendarSettings/auth': { passwordLoginDisabled: true } });
      await assertFails(getDoc(doc(context('team-uid', teamEmail, true, 'password'), eventPath)));
      await assertFails(getDoc(doc(context('owner-uid', ownerEmail, true, 'password'), eventPath)));
    });

    await t.test(
      'calendarSettings allows public get only for auth, hijri, websiteAppearance and events forbids client list',
      async () => {
        await seed({
          'calendarSettings/auth': { passwordLoginDisabled: false },
          'calendarSettings/hijri': { overrides: [] },
          'calendarSettings/websiteAppearance': { palette: 'garden' },
          'calendarSettings/socialModeration': { hiddenPostIds: ['abc'] }
        });
        const guest = environment.unauthenticatedContext().firestore();
        const ownerDb = context('owner-uid', ownerEmail);
        for (const id of ['auth', 'hijri', 'websiteAppearance']) {
          await assertSucceeds(getDoc(doc(guest, `calendarSettings/${id}`)));
        }
        await assertFails(getDoc(doc(guest, 'calendarSettings/socialModeration')));
        await assertFails(getDoc(doc(ownerDb, 'calendarSettings/socialModeration')));
        await assertFails(getDocs(collection(guest, 'calendarSettings')));
        await assertFails(getDocs(collection(ownerDb, 'calendarSettings')));
        await assertSucceeds(getDoc(doc(ownerDb, eventPath)));
        await assertFails(getDocs(collection(ownerDb, 'events')));
        await assertFails(getDocs(collection(guest, 'events')));
      }
    );

    await t.test(
      'all 42 UAT and production Expenses & bank collections are strictly server-only (including _expensePayeeVault for Super Admin)',
      async () => {
        const allExpensesCollections = [
          '_expensesUat_access',
          'expenseAccess',
          '_expensesUat_expenses',
          'expenses',
          '_expensesUat_lineItems',
          'expenseLineItems',
          '_expensesUat_attachments',
          'expenseAttachments',
          '_expensesUat_approvalPolicies',
          'expenseApprovalPolicies',
          '_expensesUat_approvalActions',
          'expenseApprovalActions',
          '_expensesUat_purchaseRequests',
          'expensePurchaseRequests',
          '_expensesUat_suppliers',
          'expenseSuppliers',
          '_expensesUat_payeeVault',
          '_expensePayeeVault',
          '_expensesUat_payments',
          'expensePayments',
          '_expensesUat_paymentAllocations',
          'expensePaymentAllocations',
          '_expensesUat_bankImports',
          'bankImports',
          '_expensesUat_bankTransactions',
          'bankTransactions',
          '_expensesUat_reconciliationAllocations',
          'reconciliationAllocations',
          '_expensesUat_budgets',
          'expenseBudgets',
          '_expensesUat_budgetAllocations',
          'expenseBudgetAllocations',
          '_expensesUat_financeAudit',
          'financeAudit',
          '_expensesUat_settings',
          'expenseSettings',
          '_expensesUat_exportJobs',
          'expenseExportJobs',
          '_expensesUat_outbox',
          '_expenseOutbox',
          '_expensesUat_idempotency',
          '_expenseIdempotency'
        ];
        assert.equal(allExpensesCollections.length, 42);

        const seedDocs = {
          'users/expenses-admin-uid': { role: 'admin', email: 'finance@example.org' },
          'adminAllowlist/finance@example.org': grant('expenses-admin-uid', [
            'expenses',
            'donations'
          ])
        };
        for (const colName of allExpensesCollections) {
          seedDocs[`${colName}/doc-1`] = {
            claimantUid: 'vol-uid',
            claimantEmail: 'vol@example.org',
            portfolioId: 'youth',
            status: 'submitted'
          };
        }
        await seed(seedDocs);

        const guest = environment.unauthenticatedContext().firestore();
        const ownerDb = context('owner-uid', ownerEmail);
        const financeAdminDb = context('expenses-admin-uid', 'finance@example.org');
        const volDb = context('vol-uid', 'vol@example.org');
        const otherVolDb = context('other-vol-uid', 'other-vol@example.org');

        for (const colName of allExpensesCollections) {
          const docPath = `${colName}/doc-1`;
          for (const clientDb of [guest, volDb, otherVolDb, financeAdminDb, ownerDb]) {
            await assertFails(getDoc(doc(clientDb, docPath)));
            await assertFails(getDocs(collection(clientDb, colName)));
            await assertFails(setDoc(doc(clientDb, docPath), { tampered: true }));
            await assertFails(deleteDoc(doc(clientDb, docPath)));
          }
        }
      }
    );
  }
);
