const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  D = require('./membership-drive');
test(
  'recruitment is private, explicit-consent bound, retry-safe and suppressed by opt-out, contact changes, identity holds or verified conversion',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-drive' }, 'drive-' + randomUUID()),
      db = getFirestore(app),
      now = Date.parse('2027-01-01T01:00:00Z'),
      actor = {
        uid: 'secretary',
        token: {
          uid: 'secretary',
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      consent = {
        personId: 'p',
        revision: 0,
        action: 'consent',
        consentStatus: 'consented',
        consentOn: '2027-01-01',
        sourceReference: 'PRIVATE CONSENT EVIDENCE',
        adultVerified: true,
        channels: ['email'],
        operationId: 'consent-1'
      };
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: 'secretary', membershipOffice: 'secretary', modules: ['membership-drive'] });
      await db.doc('communityPeople/p').set({
        profile: {
          firstName: 'Synthetic',
          lastName: 'Prospect',
          email: 'prospect@example.invalid'
        }
      });
      await assert.rejects(D.save(db, actor, consent, { now, enabled: false }), { status: 503 });
      const repeated = await Promise.all([
        D.save(db, actor, consent, { now, enabled: true }),
        D.save(db, actor, consent, { now, enabled: true })
      ]);
      assert.equal(
        repeated.some((v) => v.replayed),
        true
      );
      assert.equal((await db.collection('membershipRecruitment/p/history').get()).size, 1);
      let list = await D.list(db, actor, '', { now });
      assert.equal(list.items[0].email, 'prospect@example.invalid');
      assert.equal(list.items[0].contactAllowed, true);
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-drive', 'membership-export'] });
      assert.equal((await D.outreach(db, actor, { now })).items.length, 1);
      await db.doc('communityPeople/shared').set({
        profile: { firstName: 'Shared', lastName: 'Contact', email: 'prospect@example.invalid' }
      });
      await D.save(
        db,
        actor,
        {
          ...consent,
          personId: 'shared',
          operationId: 'shared-opt-out',
          consentStatus: 'opted-out',
          channels: [],
          adultVerified: false
        },
        { now, enabled: true }
      );
      assert.equal((await D.outreach(db, actor, { now })).items.length, 0);
      await db
        .doc('communityPeople/shared')
        .update({ 'profile.email': 'different@example.invalid' });
      assert.equal((await D.outreach(db, actor, { now })).items.length, 1);
      const headRef = db.doc('membershipRecruitment/p'),
        head = (await headRef.get()).data();
      await headRef.update({ sourceReference: 'Unsealed replacement' });
      assert.equal((await D.list(db, actor, '', { now })).items[0].contactAllowed, false);
      await headRef.set(head);

      assert.equal((await db.doc('membershipRecruitment/p').get()).data().startedAsNonMember, true);
      const progress = {
        personId: 'p',
        revision: 1,
        operationId: 'progress-1',
        action: 'progress',
        stage: 'interested',
        followUpOn: '2027-01-05',
        notes: 'PRIVATE FOLLOWUP NOTE'
      };
      await D.save(db, actor, progress, { now, enabled: true });
      await D.save(
        db,
        actor,
        {
          ...consent,
          revision: 2,
          operationId: 'opt-out',
          consentStatus: 'opted-out',
          channels: []
        },
        { now, enabled: true }
      );
      list = await D.list(db, actor, '', { now });
      assert.equal(list.items.find((v) => v.personId === 'p').contactAllowed, false);
      assert.equal(list.items[0].email, undefined);
      await assert.rejects(
        D.save(
          db,
          actor,
          { ...progress, revision: 3, operationId: 'suppressed' },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      // An officer cannot lift an opt-out (#282); the person's own website tick does.
      await assert.rejects(
        D.save(
          db,
          actor,
          { ...consent, revision: 3, operationId: 'reconsent' },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      await db.runTransaction(async (tx) => {
        const pre = await D.consentReads(db, tx, 'p', now),
          profile = (await tx.get(db.doc('communityPeople/p'))).data().profile;
        assert.equal(
          D.applyConsent(db, tx, 'p', pre, {
            profile,
            email: profile.email,
            kind: 'education-enquiry',
            sourceId: 'retick',
            consent: {
              version: require('./membership-consent').version,
              at: new Date(now).toISOString()
            },
            label: 'Enquiry'
          }),
          'opt-in-again'
        );
      });
      await db.doc('communityPeople/p').update({ 'profile.email': 'changed@example.invalid' });
      assert.equal((await D.list(db, actor, '', { now })).items[0].contactAllowed, false);
      await D.save(
        db,
        actor,
        { ...consent, revision: 4, operationId: 'changed-contact-consent' },
        { now, enabled: true }
      );
      await db.doc('_communityPersonAccounts/p').set({ uid: 'u' });
      await db
        .doc('_communityAccountLinks/u')
        .set({ uid: 'u', personId: 'p', status: 'active', identityAssistancePending: true });
      assert.equal((await D.list(db, actor, '', { now })).items[0].contactAllowed, false);
      await db.doc('_communityAccountLinks/u').update({ identityAssistancePending: false });
      assert.equal((await D.list(db, actor, '', { now })).items[0].contactAllowed, true);
      await db.doc('memberships/m').set({
        personId: 'p',
        category: 'ordinary',
        status: 'active',
        admissionDecisionId: 'admitted',
        financialSecret: 987654
      });
      await db
        .doc('_membershipDecisions/admitted')
        .set({ state: 'approved', category: 'ordinary', membershipId: 'm', personId: 'p' });
      list = await D.list(db, actor, '', { now });
      assert.equal(list.items[0].converted, true);
      assert.equal(list.items[0].contactAllowed, false);
      assert.doesNotMatch(
        JSON.stringify(list),
        /financialSecret|987654|PRIVATE CONSENT EVIDENCE|PRIVATE FOLLOWUP NOTE/
      );
      await assert.rejects(
        D.save(
          db,
          actor,
          { ...progress, revision: 5, operationId: 'no-member-outreach' },
          { now, enabled: true }
        ),
        { status: 409 }
      );
      const report = await D.report(db, actor, { now });
      assert.equal(report.converted, 1);
      assert.equal(report.consentedProspects, 1);
      assert.equal(report.conversionRate, 1);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|prospect@example|987654/);
      const history = await D.history(db, actor, { personId: 'p' });
      assert.ok(history.items.some((v) => v.notes === 'PRIVATE FOLLOWUP NOTE'));
      assert.doesNotMatch(JSON.stringify(history), /contactEvidence|financialSecret/);
      const audit = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify(audit.docs.map((d) => d.data())),
        /PRIVATE CONSENT EVIDENCE|PRIVATE FOLLOWUP NOTE|prospect@example/
      );
      await db.doc('adminAllowlist/' + actor.token.email).update({ modules: ['membership-admin'] });
      await assert.rejects(D.list(db, actor, '', { now }), { status: 403 });
      await assert.rejects(
        D.save(db, actor, { ...consent, operationId: 'revoked' }, { now, enabled: true }),
        { status: 403 }
      );
      assert.equal((await db.collection('donations').get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
