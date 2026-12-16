const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  ExcelJS = require('exceljs');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore');
const S = require('./import-staging'),
  I = require('./import-historical'),
  A = require('./import-admission'),
  Schema = require('./membership-import-schema.json'),
  M = require('./community-identity'),
  Portal = require('./my-mwa-store');
test(
  'historical imports retain identities and history, require reviewed confirmation and separate admission from finance',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-historical' }, 'historical-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'importer',
        token: {
          uid: 'importer',
          email: 'importer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      approver = {
        uid: 'approver',
        token: {
          uid: 'approver',
          email: 'approver@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      allow = db.doc('adminAllowlist/' + actor.token.email);
    const base = {
        firstName: 'Synthetic',
        lastName: 'Member',
        email: 'own@example.invalid',
        membershipNumber: '0007',
        migrationReference: 'legacy-7',
        membershipCategory: 'ordinary',
        joinDate: '2001-03-12',
        membershipStatus: 'active',
        postcode: '0123',
        notes: 'Private historical note'
      },
      rows = [
        base,
        {
          ...base,
          membershipNumber: '0008',
          migrationReference: 'legacy-8',
          firstName: 'New',
          email: 'new@example.invalid',
          membershipId: 'original-member-id'
        },
        {
          ...base,
          membershipNumber: '0009',
          migrationReference: 'legacy-9',
          firstName: 'Former',
          email: 'former@example.invalid',
          membershipStatus: 'former'
        },
        {
          ...base,
          membershipNumber: '0010',
          migrationReference: 'legacy-10',
          firstName: 'Awarded',
          email: 'award@example.invalid',
          membershipCategory: 'honorary'
        }
      ];
    const original = {
        personId: 'existing-person',
        profile: {
          firstName: 'Synthetic',
          lastName: 'Member',
          email: base.email,
          mobile: '',
          preferredName: 'Current name',
          suburb: ''
        },
        revision: 2,
        contactVerification: { email: true, mobile: false }
      },
      who = { uid: 'original-uid', email: base.email, passwordAuthenticated: true };
    async function workbook(data = rows) {
      const b = new ExcelJS.Workbook(),
        i = b.addWorksheet('Instructions'),
        s = b.addWorksheet('Membership Import');
      i.addRow(['Historical import schema', Schema.version]);
      s.addRow(Schema.headers);
      for (const row of data) s.addRow(Schema.headers.map((k) => row[k] || ''));
      return Buffer.from(await b.xlsx.writeBuffer()).toString('base64');
    }
    async function stage(data = rows, mode = 'upsert') {
      return S.stage(
        db,
        actor,
        { requestId: randomUUID(), mode, workbookBase64: await workbook(data) },
        { enabled: true }
      );
    }
    const review = (job, row, personId = '') =>
      I.preview(db, actor, {
        jobId: job.jobId,
        migrationReference: row.migrationReference,
        personId
      });
    const body = (job, row, p, personId = '') => ({
      jobId: job.jobId,
      migrationReference: row.migrationReference,
      personId,
      reviewToken: p.reviewToken,
      identityVerified: true,
      confirmed: true,
      reason: 'Verified original membership register and the same person.',
      operationId: randomUUID()
    });
    const certify = (p, extra = {}) => ({
      historyId: p.historyId,
      reviewToken: p.reviewToken,
      category: p.category,
      joinDate: p.joinDate,
      verifiedStatus: p.recordedStatus,
      historicalAdmissionVerified: true,
      confirmed: true,
      sourceReference: 'Original MWA register page 7',
      notes: 'Independently verified original admission and standing.',
      operationId: randomUUID(),
      ...extra
    });
    try {
      for (const a of [actor, approver])
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
      await allow.set({ uid: actor.uid, modules: ['membership-community', 'membership-admin'] });
      await db
        .doc('adminAllowlist/' + approver.token.email)
        .set({ uid: approver.uid, modules: ['membership-approval'] });
      await db.doc('communityPeople/existing-person').set(original);
      await db
        .doc('_communityPersonAccounts/existing-person')
        .set({ uid: who.uid, personId: 'existing-person' });
      const originalAccount = {
        uid: who.uid,
        personId: 'existing-person',
        status: 'active',
        verifiedContacts: { email: base.email }
      };
      await db.doc('_communityAccountLinks/' + who.uid).set(originalAccount);
      await db
        .doc('_communityContactIndex/' + M.hash(['email', base.email]))
        .set({ personIds: ['existing-person'] });
      await db
        .doc('_communityLoginIdentifiers/' + M.hash(['email', base.email]))
        .set({ personId: 'existing-person', uid: who.uid });
      const financeRow = {
        ...base,
        membershipNumber: '0099',
        migrationReference: 'finance-99',
        email: 'finance@example.invalid',
        paymentStatus: 'paid',
        periodStart: '2026-07-01',
        periodEnd: '2027-06-30'
      };
      await assert.rejects(stage([financeRow]), { status: 403 });
      assert.equal((await db.collection('membershipImportJobs').get()).size, 0);
      const job = await stage();
      assert.equal(job.templateVersion, Schema.version);
      assert.equal(job.preview.items[0].historical.profile.postcode, '0123');
      assert.equal(job.preview.counts['invalid'], 0);
      const createJob = await stage([base], 'create');
      await assert.rejects(review(createJob, base), { status: 409 });
      const updateJob = await stage([rows[1]], 'update');
      await assert.rejects(review(updateJob, rows[1]), { status: 409 });
      const first = await review(job, base);
      assert.equal(first.personId, 'existing-person');
      assert.equal(first.createdPerson, false);
      assert.equal(first.proposedProfile.postcode, undefined);
      assert.equal(first.retained.includes('postcode'), true);
      const request = body(job, base, first);
      await assert.rejects(I.commit(db, actor, request, { enabled: false }), { status: 503 });
      await assert.rejects(
        I.commit(db, actor, { ...request, identityVerified: false }, { enabled: true }),
        { status: 400 }
      );
      await db.doc('communityPeople/existing-person').update({ 'profile.suburb': 'Changed' });
      await assert.rejects(I.commit(db, actor, request, { enabled: true }), { status: 409 });
      await db.doc('communityPeople/existing-person').set(original);
      const p = await review(job, base),
        r = body(job, base, p),
        pair = await Promise.all([
          I.commit(db, actor, r, { enabled: true }),
          I.commit(db, actor, r, { enabled: true })
        ]),
        imported = pair[0];
      assert.equal(pair[1].membershipId, imported.membershipId);
      assert.equal((await db.collection('_membershipImportHistory').get()).size, 1);
      assert.equal(
        (await db.doc('memberships/' + imported.membershipId).get()).data().status,
        'review-required'
      );
      assert.equal((await Portal.session(db, who)).canReadMemberDetails, false);
      assert.deepEqual((await db.doc('communityPeople/existing-person').get()).data(), original);
      assert.deepEqual(
        (await db.doc('_communityAccountLinks/' + who.uid).get()).data(),
        originalAccount
      );
      assert.equal((await db.collection('membershipPeriods').get()).size, 0);
      assert.equal((await db.collection('_membershipDecisions').get()).size, 0);
      await assert.rejects(A.preview(db, actor, { historyId: imported.historyId }), {
        status: 403
      });
      const ap = await A.preview(db, approver, { historyId: imported.historyId });
      assert.equal(JSON.stringify(ap).includes(base.email), false);
      assert.equal(JSON.stringify(ap).includes(base.notes), false);
      assert.equal(ap.paymentStatus, undefined);
      await assert.rejects(A.certify(db, approver, certify(ap), { enabled: false }), {
        status: 503
      });
      await assert.rejects(
        A.certify(db, approver, certify(ap, { joinDate: '2026-02-30' }), { enabled: true }),
        { status: 400 }
      );
      await assert.rejects(
        A.certify(db, approver, certify(ap, { joinDate: '2000-01-01' }), { enabled: true }),
        { status: 409 }
      );
      const cert = certify(ap),
        cp = await Promise.all([
          A.certify(db, approver, cert, { enabled: true }),
          A.certify(db, approver, cert, { enabled: true })
        ]);
      assert.equal(cp[0].admissionDecisionId, cp[1].admissionDecisionId);
      const own = await Portal.session(db, who);
      assert.equal(own.canReadMemberDetails, true);
      assert.equal(own.financialStatus, 'not-confirmed');
      assert.deepEqual(own.benefits, []);
      assert.notEqual(own.governance.voting.status, 'eligible');
      assert.notEqual(own.governance.officeHolding.status, 'eligible');
      assert.equal((await db.collection('membershipApplications').get()).size, 0);
      assert.equal((await db.collection('applicationReferrals').get()).size, 0);
      assert.equal((await db.collection('membershipPeriods').get()).size, 0);
      await assert.rejects(
        A.certify(
          db,
          approver,
          { ...cert, sourceReference: 'Different source evidence' },
          { enabled: true }
        ),
        { status: 409 }
      );
      await assert.rejects(A.preview(db, approver, { historyId: imported.historyId }), {
        status: 409
      });
      const results = [];
      for (const row of rows.slice(1)) {
        const p = await review(job, row),
          r = await I.commit(db, actor, body(job, row, p), { enabled: true });
        results.push(r);
        assert.equal(r.createdPerson, true);
        assert.equal(
          (await db.doc('communityPeople/' + r.personId).get()).data().contactVerification.email,
          false
        );
      }
      assert.equal(results[0].membershipId, 'original-member-id');
      const former = await A.preview(db, approver, { historyId: results[1].historyId });
      await A.certify(db, approver, certify(former), { enabled: true });
      assert.equal(
        (await db.doc('memberships/' + results[1].membershipId).get()).data().status,
        'ceased'
      );
      const honorary = await A.preview(db, approver, { historyId: results[2].historyId });
      await assert.rejects(A.certify(db, approver, certify(honorary), { enabled: true }), {
        status: 400
      });
      await A.certify(
        db,
        approver,
        certify(honorary, {
          award: {
            verified: true,
            executiveCommitteeNominationReference: 'EC minute 1',
            generalMeetingResolutionReference: 'Ordinary resolution 2',
            resolutionType: 'ordinary'
          }
        }),
        { enabled: true }
      );
      assert.equal((await S.get(db, actor, job.jobId)).committedRows, 4);
      await S.discard(db, actor, { jobId: job.jobId });
      assert.equal(
        (await db.collection('_membershipImportStaging').get()).docs.some(
          (d) => d.data().jobId === job.jobId
        ),
        false
      );
      const persisted = await A.preview(db, approver, { historyId: results[0].historyId });
      assert.equal(persisted.membershipId, 'original-member-id');
      const repeat = await stage();
      assert.equal((await review(repeat, base)).alreadyImported, true);
      assert.equal((await review(repeat, rows[1])).alreadyImported, true);
      assert.equal((await db.collection('memberships').get()).size, 4);
      const changed = await stage([
        { ...base, notes: 'Changed source under same stable reference' }
      ]);
      await assert.rejects(
        review(changed, { ...base, notes: 'Changed source under same stable reference' }),
        { status: 409 }
      );
      const dupe = await stage([
        { ...base, migrationReference: 'fresh-1' },
        { ...base, migrationReference: 'fresh-1' }
      ]);
      assert.equal(dupe.preview.counts['review-required'], 2);
      await assert.rejects(review(dupe, { ...base, migrationReference: 'fresh-1' }), {
        status: 409
      });
      await allow.update({
        modules: ['membership-community', 'membership-admin', 'membership-finance'],
        membershipOffice: 'secretary'
      });
      const financial = await stage([financeRow]);
      assert.equal(
        (await db.doc('membershipImportJobs/' + financial.jobId).get()).data().requiresFinance,
        true
      );
      await allow.update({ modules: ['membership-community', 'membership-admin'] });
      await assert.rejects(S.get(db, actor, financial.jobId), { status: 403 });
      await assert.rejects(review(financial, financeRow), { status: 403 });
      const now = Date.now();
      await db
        .doc('membershipImportJobs/' + repeat.jobId)
        .update({ expiresAt: Timestamp.fromMillis(now - 1) });
      await assert.rejects(review(repeat, base), { status: 410 });
      await db.doc('adminAllowlist/' + approver.token.email).update({ modules: [] });
      await assert.rejects(A.preview(db, approver, { historyId: results[0].historyId }), {
        status: 403
      });
      for (const log of (await db.collection('auditLog').get()).docs) {
        assert.equal(JSON.stringify(log.data()).includes(base.email), false);
        assert.equal(JSON.stringify(log.data()).includes(base.notes), false);
      }
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
