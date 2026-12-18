const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  D = require('./community-directory');
const officer = (uid) => ({
  uid,
  token: {
    uid,
    email: uid + '@example.invalid',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
});
test(
  'the Community Database shows tags, dates and counts from linked records, within each officer access',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-directory' }, 'directory-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2026-12-18T01:00:00Z'),
      secretary = officer('secretary'),
      helper = officer('helper');
    try {
      for (const [who, modules] of [
        [secretary, ['membership-community', 'membership-admin', 'niaz', 'form-insights-people']],
        [helper, ['membership-community']]
      ]) {
        await db.doc('users/' + who.uid).set({ role: 'admin', email: who.token.email });
        await db
          .doc('adminAllowlist/' + who.token.email)
          .set({ uid: who.uid, membershipOffice: 'secretary', modules });
      }
      const profile = (first, suburb) => ({ firstName: first, lastName: 'Synthetic', suburb });
      await db
        .doc('communityPeople/fin')
        .set({ profile: profile('Financial', 'Austral'), revision: 1 });
      await db
        .doc('communityPeople/spon')
        .set({ profile: profile('Sponsor', 'Kemps Creek'), revision: 1 });
      await db
        .doc('communityPeople/form')
        .set({ profile: profile('Form', 'Austral'), revision: 1 });
      await db
        .doc('communityPeople/web')
        .set({ profile: profile('Website', 'Penrith'), revision: 1 });
      await db
        .doc('communityPeople/test')
        .set({ profile: profile('Test', 'Penrith'), revision: 1 });
      await db
        .doc('communityPeople/old')
        .set({ profile: profile('Old', 'Penrith'), revision: 1, mergedInto: 'fin' });
      // A financial member: verified admission and a paid current period.
      await db.doc('memberships/m-fin').set({
        personId: 'fin',
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'd-fin',
        currentPeriodId: 'per-fin',
        joinedAt: '2026-07-05T01:00:00Z'
      });
      await db.doc('_membershipDecisions/d-fin').set({
        state: 'approved',
        category: 'ordinary',
        personId: 'fin',
        membershipId: 'm-fin',
        periodId: 'per-fin',
        paymentVerified: true
      });
      await db.doc('membershipPeriods/per-fin').set({
        periodId: 'per-fin',
        membershipId: 'm-fin',
        personId: 'fin',
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        paymentStatus: 'verified',
        expectedCents: 14000,
        verifiedPaidCents: 14000
      });
      // A synthetic test membership never counts.
      await db.doc('memberships/m-test').set({
        personId: 'test',
        category: 'ordinary',
        status: 'active',
        syntheticTestActivation: true,
        joinedAt: '2026-08-01'
      });
      await db.doc('membershipApplications/a-form').set({
        applicantPersonId: 'form',
        state: 'submitted',
        submittedAt: '2026-12-01T01:00:00Z'
      });
      // Linked activity.
      await db
        .doc('niazSponsors/s1')
        .set({ name: 'Sponsor Synthetic', createdAt: '2024-05-01T01:00:00Z' });
      await db.doc('_communitySourceLinks/l1').set({
        personId: 'spon',
        sourceId: 's1',
        sourceType: 'niaz-sponsor',
        module: 'niaz',
        role: 'sponsor',
        status: 'reviewed'
      });
      await db.doc('_stripeSandboxDonations/x1').set({ amount: 500 });
      await db.doc('_communitySourceLinks/l2').set({
        personId: 'test',
        sourceId: 'x1',
        sourceType: 'sandbox-donation',
        module: 'donations',
        role: 'payer',
        status: 'reviewed'
      });
      await db.doc('_communitySourceLinks/l3').set({
        personId: 'spon',
        sourceId: 's9',
        sourceType: 'niaz-sponsor',
        module: 'niaz',
        role: 'sponsor',
        status: 'revoked'
      });
      await db.doc('_communitySourceLinks/l4').set({
        personId: 'form',
        sourceId: 'r1',
        sourceType: 'form-insights-respondent',
        module: 'form-insights',
        role: 'respondent',
        status: 'reviewed'
      });
      await db.doc('_respondentLinks/k1').set({
        personId: 'r1',
        formId: 'f1',
        responseId: 'resp1',
        status: 'linked'
      });
      await db
        .doc('registrationForms/f1/responses/resp1')
        .set({ createdAt: Timestamp.fromMillis(Date.parse('2025-02-10T01:00:00Z')) });
      // A website account counts only while its sign-in link is active.
      await db.doc('_communityPersonAccounts/web').set({ uid: 'u-web' });
      await db.doc('_communityAccountLinks/u-web').set({ personId: 'web', status: 'active' });
      await db.doc('_communityPersonAccounts/spon').set({ uid: 'u-spon' });
      await db.doc('_communityAccountLinks/u-spon').set({ personId: 'spon', status: 'disabled' });

      const full = await D.list(db, secretary, {}, { now }),
        by = Object.fromEntries(full.items.map((r) => [r.personId, r]));
      assert.equal(full.summary.total, 5, 'merged people are not counted');
      assert.equal(by.fin.membership, 'financial');
      assert.equal(by.fin.firstActivity, '2026-07-05');
      assert.deepEqual(by.spon.engagement, ['niaz-sponsor']);
      assert.equal(by.spon.lastActivity, '2024-05-01');
      assert.equal(by.spon.membership, 'never');
      assert.deepEqual(by.form.engagement, ['form-respondent']);
      assert.equal(by.form.membership, 'applicant');
      assert.equal(by.form.firstActivity, '2025-02-10');
      assert.equal(by.form.lastActivity, '2026-12-01');
      assert.deepEqual(by.web.engagement, ['website-user']);
      assert.deepEqual(by.test.engagement, [], 'test donations never count');
      assert.equal(by.test.membership, 'never');
      assert.equal(
        Object.values(full.summary.membership).reduce((a, b) => a + b, 0),
        full.summary.total
      );
      const austral = await D.list(
        db,
        secretary,
        { suburb: 'Austral', activity: '12-months' },
        { now }
      );
      assert.deepEqual(
        austral.items.map((r) => r.personId),
        ['fin', 'form']
      );
      // An officer with Community access only sees no Niaz, form or membership details.
      const limited = await D.list(db, helper, {}, { now }),
        spon = limited.items.find((r) => r.personId === 'spon');
      assert.deepEqual(spon.engagement, []);
      assert.equal(spon.membership, null);
      assert.equal(spon.lastActivity, null);
      assert.equal(limited.summary.membership, null);
      assert.doesNotMatch(JSON.stringify(limited), /niaz|form-respondent|financial|applicant/);
      await assert.rejects(D.list(db, helper, { tags: ['niaz-sponsor'] }, { now }), {
        status: 400
      });
      // Views are logged with their filters but never the words searched for.
      await D.list(db, secretary, { q: 'Sponsor' }, { now });
      const logs = (
        await db
          .collection('auditLog')
          .where('action', '==', 'membership.community_directory_viewed')
          .get()
      ).docs.map((d) => d.data());
      assert.equal(logs.length, 4);
      assert.ok(logs.some((l) => l.filters.searched === true));
      assert.doesNotMatch(JSON.stringify(logs), /Sponsor/);
      // No Community access at all is refused.
      await db.doc('adminAllowlist/' + helper.token.email).update({ modules: ['niaz'] });
      await assert.rejects(D.list(db, helper, {}, { now }), { status: 403 });
    } finally {
      await deleteApp(app);
    }
  }
);
