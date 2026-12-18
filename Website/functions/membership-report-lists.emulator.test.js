const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Reports = require('./membership-report-lists');
test(
  'reports show only what each officer may see, and downloads need Export, a reason and the switch',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async (t) => {
    const app = initializeApp(
        { projectId: 'demo-mwa-reports-' + randomUUID().slice(0, 8) },
        'reports-' + randomUUID()
      ),
      db = getFirestore(app);
    t.after(async () => {
      await db.terminate();
      await deleteApp(app);
    });
    const email = 'officer@example.invalid',
      actor = {
        uid: 'officer',
        token: {
          uid: 'officer',
          email,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      grant = (modules) =>
        db
          .doc('adminAllowlist/' + email)
          .set({ uid: 'officer', modules, membershipOffice: 'treasurer' });
    await db.doc('users/officer').set({ role: 'admin', email });
    const now = Date.parse('2026-12-17T01:00:00Z'),
      batch = db.batch();
    batch.set(db.doc('memberships/m1'), {
      personId: 'p1',
      membershipNumber: 'MWA-0001',
      status: 'suspended',
      category: 'ordinary',
      joinedAt: '2026-08-02'
    });
    batch.set(db.doc('communityPeople/p1'), {
      profile: {
        firstName: 'Amina',
        lastName: 'Synthetic',
        email: 'amina@example.invalid',
        mobile: '+61400000001'
      }
    });
    batch.set(db.doc('membershipPeriods/b1'), {
      membershipId: 'm1',
      personId: 'p1',
      startDate: '2026-07-01',
      paymentStatus: 'awaiting-payment',
      expectedCents: 14000,
      verifiedPaidCents: 0
    });
    batch.set(db.doc('membershipPeriods/paid'), {
      membershipId: 'm1',
      startDate: '2025-07-01',
      paymentStatus: 'verified',
      expectedCents: 14000,
      verifiedPaidCents: 14000
    });
    batch.set(db.doc('_membershipFeeCalls/c1'), {
      membershipId: 'm1',
      calledOn: '2026-09-01',
      result: 'no-answer'
    });
    batch.set(db.doc('_membershipReceipts/r1'), {
      membershipId: 'm1',
      number: 'R-0001',
      paidOn: '2026-08-02',
      kind: 'joining',
      amountCents: 16000
    });
    batch.set(db.doc('membershipApplications/a1'), {
      state: 'pending_referral_verification',
      submittedAt: '2026-12-01T01:00:00Z',
      profileSnapshot: { firstName: 'Open', lastName: 'Applicant' }
    });
    await batch.commit();
    const view = (input) => Reports.view(db, actor, input, { now }),
      download = (input, enabled = true) => Reports.download(db, actor, input, { now, enabled });

    await grant(['membership-community', 'membership-finance']);
    await assert.rejects(view({ report: 'arrears' }), { status: 403 });

    await grant(['membership-admin']);
    let r = await view({ report: 'arrears' });
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].lastCall, '2026-09-01 no answer');
    assert.ok(!r.columns.some((c) => ['feeOwedCents', 'email', 'mobile'].includes(c.key)));
    assert.ok(!JSON.stringify(r).includes('amina@example.invalid'));
    await assert.rejects(view({ report: 'receipts' }), { status: 403 });
    r = await view({ report: 'applications' });
    assert.equal(r.rows[0].name, 'Open Applicant');
    r = await view({ report: 'ec-summary', year: '2026' });
    assert.ok(r.rows.every((row) => !('valueCents' in row)));
    assert.ok(r.rows.some((row) => /year not finished/.test(row.measure)));

    await grant(['membership-admin', 'membership-finance', 'membership-community']);
    r = await view({ report: 'arrears', standing: 'suspended' });
    assert.equal(r.rows[0].feeOwedCents, 14000);
    assert.equal(r.rows[0].email, 'amina@example.invalid');
    assert.equal((await view({ report: 'arrears', standing: 'active' })).rows.length, 0);
    r = await view({ report: 'receipts' });
    assert.deepEqual(
      r.summary.find((s) => s.label === 'Total received'),
      { label: 'Total received', value: 16000, kind: 'money' }
    );
    assert.deepEqual(r.formats, ['xlsx', 'csv', 'pdf']);
    assert.equal((await view({ report: 'new-members' })).rows[0].membershipNumber, 'MWA-0001');

    const good = { report: 'receipts', format: 'csv', purpose: 'Treasurer check', confirmed: true };
    await assert.rejects(download(good), { status: 403 });
    await grant([
      'membership-admin',
      'membership-finance',
      'membership-community',
      'membership-export'
    ]);
    await assert.rejects(download(good, false), { status: 503 });
    await assert.rejects(download({ ...good, purpose: '' }), { status: 400 });
    await assert.rejects(download({ ...good, confirmed: false }), { status: 400 });
    await assert.rejects(download({ ...good, report: 'arrears', format: 'pdf' }), {
      status: 400
    });
    const file = await download(good);
    assert.equal(file.fileName, 'MWA-receipts-2026-07-01-to-2027-06-30.csv');
    assert.match(Buffer.from(file.base64, 'base64').toString('utf8'), /R-0001,2026-08-02/);
    const pdf = await download({ ...good, report: 'ec-summary', format: 'pdf' });
    assert.equal(Buffer.from(pdf.base64, 'base64').subarray(0, 5).toString(), '%PDF-');

    const logs = (await db.collection('auditLog').where('userId', '==', 'officer').get()).docs.map(
      (d) => d.data()
    );
    const downloads = logs.filter((l) => l.action === 'membership.report_downloaded');
    assert.deepEqual(downloads.map((l) => [l.report, l.format, l.purpose]).sort(), [
      ['ec-summary', 'pdf', 'Treasurer check'],
      ['receipts', 'csv', 'Treasurer check']
    ]);
    assert.ok(logs.filter((l) => l.action === 'membership.report_viewed').length >= 7);
    assert.ok(!JSON.stringify(logs).includes('amina@example.invalid'));
  }
);
