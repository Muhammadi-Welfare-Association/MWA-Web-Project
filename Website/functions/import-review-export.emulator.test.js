const test = require('node:test'),
  assert = require('node:assert/strict'),
  ExcelJS = require('exceljs'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  Stage = require('./import-staging'),
  W = require('./import-workbook'),
  R = require('./import-review-export');
test(
  'review downloads stay uploader/office/export scoped and refuse expiry, discard or grant revocation after real XLSX encoding',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-import-review' }, 'review-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'secretary',
        token: {
          uid: 'secretary',
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      other = {
        uid: 'other',
        token: {
          uid: 'other',
          email: 'other@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      full = [
        'membership-community',
        'membership-admin',
        'membership-export',
        'membership-finance'
      ],
      grant = db.doc('adminAllowlist/' + actor.token.email);
    try {
      for (const a of [actor, other]) {
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
        await db
          .doc('adminAllowlist/' + a.token.email)
          .set({ uid: a.uid, membershipOffice: 'secretary', modules: full });
      }
      const book = new ExcelJS.Workbook();
      book
        .addWorksheet('Instructions')
        .addRow(['Foundation preview schema', 'membership-preview-v1']);
      const sheet = book.addWorksheet('Membership Import');
      sheet.addRow(W.HEADERS);
      sheet.getRow(7).values = [
        '',
        '0007',
        'PRIVATE-SOURCE-NAME',
        'PRIVATE-SOURCE-LAST',
        '',
        'PRIVATE-invalid-email',
        '',
        '',
        'legacy-7'
      ];
      const staged = await Stage.stage(
          db,
          actor,
          {
            requestId: randomUUID(),
            mode: 'upsert',
            workbookBase64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64')
          },
          { enabled: true }
        ),
        value = { jobId: staged.jobId, confirmed: true, purpose: 'Resolve staged row validation' },
        jobRef = db.doc('membershipImportJobs/' + staged.jobId),
        original = (await jobRef.get()).data();
      await assert.rejects(() => R.generate(db, actor, value, { enabled: false }), { status: 503 });
      await assert.rejects(() => R.generate(db, other, value, { enabled: true }), { status: 404 });
      await grant.update({ modules: full.filter((v) => v !== 'membership-export') });
      await assert.rejects(() => R.generate(db, actor, value, { enabled: true }), { status: 403 });
      await grant.update({ modules: full, membershipOffice: null });
      await assert.rejects(() => R.generate(db, actor, value, { enabled: true }), { status: 403 });
      await grant.update({ membershipOffice: 'secretary' });
      const result = await R.generate(db, actor, value, { enabled: true }),
        roundTrip = new ExcelJS.Workbook();
      await roundTrip.xlsx.load(Buffer.from(result.base64, 'base64'));
      assert.equal(result.schema, 'mwa-import-review-v1');
      assert.equal(result.sourceRows, 1);
      assert.equal(result.issueCount, 1);
      assert.equal(roundTrip.getWorksheet('Row Issues').getCell('A2').value, 7);
      assert.equal(roundTrip.getWorksheet('Row Issues').getCell('B2').value, 'email');
      assert.doesNotMatch(
        JSON.stringify(roundTrip.model),
        /PRIVATE-SOURCE|PRIVATE-invalid-email|legacy-7/
      );
      await jobRef.update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) });
      await assert.rejects(() => R.generate(db, actor, value, { enabled: true }), { status: 410 });
      await jobRef.update({ expiresAt: original.expiresAt });
      await assert.rejects(
        () =>
          R.generate(db, actor, value, {
            enabled: true,
            encode: async (data) => {
              const bytes = await R.workbook(data);
              await jobRef.update({ status: 'discarded' });
              return bytes;
            }
          }),
        { status: 410 }
      );
      await jobRef.update({ status: 'staged' });
      await assert.rejects(
        () =>
          R.generate(db, actor, value, {
            enabled: true,
            encode: async (data) => {
              const bytes = await R.workbook(data);
              await grant.update({ modules: full.filter((v) => v !== 'membership-export') });
              return bytes;
            }
          }),
        { status: 403 }
      );
      await grant.update({ modules: full });
      await jobRef.update({ requiresFinance: true });
      await assert.rejects(
        () =>
          R.generate(db, actor, value, {
            enabled: true,
            encode: async (data) => {
              const bytes = await R.workbook(data);
              await grant.update({ modules: full.filter((v) => v !== 'membership-finance') });
              return bytes;
            }
          }),
        { status: 403 }
      );
      const exports = await db
        .collection('_communityRequests')
        .where('kind', '==', 'import-review-export')
        .get();
      assert.equal(exports.size, 1);
      assert.doesNotMatch(
        JSON.stringify(exports.docs.map((d) => d.data())),
        /base64|PRIVATE-SOURCE|PRIVATE-invalid-email|legacy-7/
      );
      const audits = await db
        .collection('auditLog')
        .where('action', '==', 'membership.import_review_exported')
        .get();
      assert.equal(audits.size, 1);
      assert.doesNotMatch(
        JSON.stringify(audits.docs.map((d) => d.data())),
        /PRIVATE|base64|Resolve staged/
      );
      assert.equal((await db.collection('communityPeople').get()).size, 0);
      assert.equal((await db.collection('memberships').get()).size, 0);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
