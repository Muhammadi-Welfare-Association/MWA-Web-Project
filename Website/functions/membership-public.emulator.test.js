const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  B = require('./membership-benefits'),
  P = require('./membership-public');
test(
  'the public membership information shows promoted benefits and fees only, and survives bad data',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-public' }, 'public-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-02-02T01:00:00Z'),
      actor = {
        uid: 'treasurer',
        token: {
          uid: 'treasurer',
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    try {
      await db.doc('users/treasurer').set({ role: 'admin', email: actor.token.email });
      await db.doc('adminAllowlist/' + actor.token.email).set({
        uid: actor.uid,
        membershipOffice: 'treasurer',
        modules: ['membership-finance']
      });
      const base = {
        id: 'hall',
        title: 'Hall hire discount',
        description: 'Members pay less to hire the hall.',
        module: 'documents',
        eligibility: 'paid-current',
        categories: ['ordinary'],
        effectiveFrom: '2027-01-01',
        effectiveUntil: null,
        displayOrder: 1,
        enabled: true,
        promotion: true,
        url: '/PRIVATE-LINK',
        discountRule: { kind: 'percentage', value: 1000 }
      };
      await B.save(
        db,
        actor,
        {
          operationId: 'public1',
          revision: 0,
          approved: true,
          approvalReference: 'PRIVATE EC REF',
          items: [
            base,
            { ...base, id: 'vote', title: 'Vote at meetings', displayOrder: 0 },
            { ...base, id: 'quiet', title: 'PRIVATE NOT PROMOTED', promotion: false },
            { ...base, id: 'off', title: 'PRIVATE DISABLED', enabled: false }
          ]
        },
        { now, enabled: true }
      );
      const result = await P.info(db, { now, enabled: true });
      assert.deepEqual(result, {
        benefits: [
          { title: 'Vote at meetings', description: base.description },
          { title: 'Hall hire discount', description: base.description }
        ],
        fees: {
          annualFeeCents: 14000,
          joiningFeeCents: 0,
          yearStart: '2026-07-01',
          yearEnd: '2027-06-30'
        },
        // The consent box (#282) stays hidden unless its switch is on.
        consentPrompt: process.env.MWA_MEMBERSHIP_CONSENT_ENABLED === 'true'
      });
      assert.doesNotMatch(
        JSON.stringify(result),
        /PRIVATE|discountRule|percentage|approval|"url"|"module"|treasurer|categories|eligibility/
      );
      assert.deepEqual((await P.info(db, { now, enabled: false })).benefits, []);
      // Fee settings that do not match their evidence leave the fees out, not the page.
      await db
        .doc('membershipFeeSchedules/2026')
        .set({ effectiveFromYear: 2026, versionId: 'missing' });
      const noFees = await P.info(db, { now, enabled: true });
      assert.equal(noFees.fees, null);
      assert.equal(noFees.benefits.length, 2);
      // A benefit configuration changed outside the approved route is not published.
      await db.doc('membershipBenefits/config').update({ revision: 99 });
      assert.deepEqual((await P.info(db, { now, enabled: true })).benefits, []);
      // Nothing about the reader is recorded: the page is anonymous.
      const audits = await db
        .collection('auditLog')
        .where('action', '==', 'membership.benefits_viewed')
        .get();
      assert.equal(audits.size, 0);
    } finally {
      await deleteApp(app);
    }
  }
);
