const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  X = require('./membership-export');
test(
  'server exports use one paginated snapshot, include all statuses, require all source grants and audit without retaining files',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-export' }, 'export-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'secretary',
        token: {
          uid: 'secretary',
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: actor.token.email });
      const grant = db.doc('adminAllowlist/' + actor.token.email);
      await grant.set({
        uid: actor.uid,
        membershipOffice: 'secretary',
        modules: X.permissions('complete')
      });
      await db.doc('communityPeople/p').set({
        profile: { firstName: 'Guest', lastName: 'Example', email: 'guest@example.invalid' }
      });
      for (const [id, status] of [
        ['active', 'active'],
        ['ceased', 'ceased'],
        ['pending', 'approved']
      ])
        await db
          .doc('memberships/' + id)
          .set({ personId: 'p', membershipNumber: '000' + id, status, joinedAt: '2027-01-01' });
      let batch = db.batch();
      for (let i = 0; i < 501; i++)
        batch.set(db.doc('membershipPeriods/p' + i), {
          periodId: 'p' + i,
          membershipId: 'ceased',
          personId: 'p',
          expectedCents: 14000,
          verifiedPaidCents: 0
        });
      await batch.commit();
      for (const [id, extra] of [
        ['r1', { number: 'MWA-M-2027-000001' }],
        ['r2', { number: 'MWA-TEST-2027-000001', test: true, voidedAt: '2027-07-09T00:00:00Z' }],
        // Not issued yet, so it has no number and no row.
        ['r3', {}]
      ])
        await db.doc('_membershipReceipts/' + id).set({
          membershipId: 'active',
          personId: 'p',
          period: { startDate: '2027-07-01', endDate: '2028-06-30' },
          amountCents: 14000,
          paidOn: '2027-07-02',
          payer: { email: 'payer@example.invalid' },
          copies: { member: { state: 'sent' } },
          ...extra
        });
      const input = { scope: 'complete', confirmed: true, purpose: 'Local synthetic round-trip' };
      await assert.rejects(X.generate(db, actor, input, { enabled: false }), { status: 503 });
      const result = await X.generate(db, actor, input, { enabled: true });
      assert.equal(result.counts.Memberships, 3);
      assert.equal(result.counts['Membership Periods'], 501);
      assert.ok(result.base64.length > 100);
      assert.ok(result.asOf);
      const Excel = require('exceljs'),
        book = new Excel.Workbook();
      await book.xlsx.load(Buffer.from(result.base64, 'base64'));
      assert.equal(book.getWorksheet('Membership Periods').rowCount, 502);
      assert.equal(book.getWorksheet('Memberships').rowCount, 4);
      const receipts = book.getWorksheet('Issued Receipts'),
        cells = (n) => receipts.getRow(n).values.slice(1).map(String);
      assert.equal(result.counts['Issued Receipts'], 2);
      assert.deepEqual(cells(2), [
        'MWA-M-2027-000001',
        'Guest Example',
        '000active',
        'active',
        '2027-2028',
        '14000',
        '2027-07-02',
        'No',
        'No'
      ]);
      assert.deepEqual(cells(3).slice(-2), ['Yes', 'Yes']);
      assert.doesNotMatch(JSON.stringify(receipts.getSheetValues()), /@example|copies|sent/);
      const audit = await db
        .collection('auditLog')
        .where('action', '==', 'membership.export_generated')
        .get();
      assert.equal(audit.size, 1);
      assert.doesNotMatch(JSON.stringify(audit.docs.map((d) => d.data())), /base64|guest@example/);
      await grant.update({ modules: X.permissions('complete').filter((v) => v !== 'donations') });
      await assert.rejects(X.generate(db, actor, input, { enabled: true }), { status: 403 });
      await grant.update({ modules: ['membership-export', 'membership-community'] });
      const directory = await X.generate(
        db,
        actor,
        { ...input, scope: 'directory' },
        { enabled: true }
      );
      assert.equal(directory.counts['Community People'], 1);
      await grant.update({ membershipOffice: null });
      await assert.rejects(
        X.generate(db, actor, { ...input, scope: 'directory' }, { enabled: true }),
        { status: 403 }
      );
    } finally {
      await deleteApp(app);
    }
  }
);
