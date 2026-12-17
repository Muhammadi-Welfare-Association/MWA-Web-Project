const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  ExcelJS = require('exceljs');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore');
const S = require('./import-staging'),
  P = require('./import-people'),
  Model = require('./import-people-model'),
  I = require('./import-historical'),
  Register = require('./membership-register'),
  { OWNER_EMAIL } = require('./adminAccess');
const officer = (uid, email = uid + '@example.invalid') => ({
  uid,
  token: {
    uid,
    email,
    name: 'Officer ' + uid,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
});
async function workbook(rows, { version = Model.VERSION, dates = true } = {}) {
  const b = new ExcelJS.Workbook(),
    i = b.addWorksheet('Instructions'),
    s = b.addWorksheet(Model.SHEET);
  i.addRow(['Template version', version]);
  s.addRow(Model.COLUMNS.map(([, label]) => label));
  for (const r of rows)
    s.addRow(
      Model.COLUMNS.map(([key]) =>
        dates && ['joinDate', 'lastFeePaid'].includes(key) && r[key]
          ? new Date(r[key] + 'T00:00:00Z')
          : (r[key] ?? '')
      )
    );
  return Buffer.from(await b.xlsx.writeBuffer()).toString('base64');
}
const record = (n, extra = {}) => ({
  oldId: 'OLD-' + n,
  firstName: 'Ali',
  lastName: 'Example',
  email: 'ali@example.invalid',
  mobile: '0412 345 678',
  joinDate: '2016-01-01',
  lastFeePaid: '2019-08-15',
  ...extra
});
test(
  'old records become people with permanent numbers, officer decisions and kept old IDs',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-import-people' }, randomUUID()),
      db = getFirestore(app),
      actor = officer('importer'),
      owner = officer('owner', OWNER_EMAIL);
    try {
      for (const a of [actor, owner]) {
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
        await db
          .doc('adminAllowlist/' + a.token.email)
          .set({ uid: a.uid, modules: ['membership-community', 'membership-admin'] });
      }
      const rows = [
        record(1),
        // The same person rejoined under a new ID: all three match.
        record(2, { joinDate: '2024-03-01', lastFeePaid: '2025-07-05', mobile: '+61412345678' }),
        // Same name and email, different mobile: an officer decides.
        record(3, { mobile: '0499 999 999', joinDate: '2012-02-02', lastFeePaid: '' }),
        // Someone else, numbered first because they joined first.
        record(4, {
          firstName: 'Zara',
          lastName: 'Another',
          email: '',
          mobile: '',
          joinDate: '2010-05-05',
          lastFeePaid: '2026-07-02',
          postcode: 2178
        })
      ];
      const job = await S.stage(
        db,
        actor,
        { requestId: randomUUID(), mode: 'upsert', workbookBase64: await workbook(rows) },
        { enabled: true }
      );
      assert.equal(job.templateVersion, Model.VERSION);
      assert.equal(job.preview.counts.people, 3);
      assert.equal(job.preview.ready, false);
      const conflict = job.preview.conflicts[0];
      assert.deepEqual(conflict.oldIds, ['OLD-1', 'OLD-3']);
      // Numbers cannot be confirmed while a conflict is open, and the Super Admin cannot decide.
      await assert.rejects(P.finalise(db, actor, { jobId: job.jobId, confirmed: true, count: 3 }), {
        status: 409
      });
      await assert.rejects(
        P.decide(db, owner, { jobId: job.jobId, conflictId: conflict.id, decision: 'merge' }),
        { status: 403 }
      );
      await assert.rejects(
        P.decide(db, actor, { jobId: job.jobId, conflictId: 'OLD-1|OLD-9', decision: 'merge' }),
        { status: 404 }
      );
      const decided = await P.decide(db, actor, {
        jobId: job.jobId,
        conflictId: conflict.id,
        decision: 'separate'
      });
      // Different people sharing an email: an officer chooses who keeps it.
      assert.equal(decided.ready, false);
      assert.equal(decided.shared.length, 1);
      const share = decided.shared[0];
      assert.equal(share.field, 'email');
      await assert.rejects(
        P.keep(db, actor, { jobId: job.jobId, sharedId: share.id, keeper: 'OLD-4' }),
        { status: 400 }
      );
      const kept = await P.keep(db, actor, {
        jobId: job.jobId,
        sharedId: share.id,
        keeper: 'OLD-1'
      });
      assert.equal(kept.ready, true);
      const other = kept.people.find((p) => p.key === 'OLD-3');
      assert.equal(other.email, '');
      assert.deepEqual(other.flags, ['email-left-off']);
      assert.equal(decided.conflicts[0].decidedBy.name, 'Officer importer');
      const ali = decided.people.find((p) => p.legacyIds.includes('OLD-1'));
      assert.deepEqual(ali.legacyIds, ['OLD-1', 'OLD-2']);
      assert.equal(ali.status, 'lapsed');
      await assert.rejects(
        P.correct(db, actor, {
          jobId: job.jobId,
          personKey: ali.key,
          status: 'active',
          reason: 'x'
        }),
        { status: 400 }
      );
      const corrected = await P.correct(db, actor, {
        jobId: job.jobId,
        personKey: 'OLD-3',
        lastFeePaid: '2026-07-20',
        reason: 'Receipt book shows July 2026'
      });
      assert.equal(corrected.people.find((p) => p.key === 'OLD-3').status, 'active');
      // Confirming gives numbers in first-joined order.
      await assert.rejects(P.finalise(db, actor, { jobId: job.jobId, confirmed: true, count: 2 }), {
        status: 409
      });
      await db.doc(P.COUNTER).set({ last: 4 });
      const done = await P.finalise(db, actor, { jobId: job.jobId, confirmed: true, count: 3 });
      assert.deepEqual(
        done.people.map((p) => [p.membershipNumber, p.legacyIds]),
        [
          ['MWA-0005', ['OLD-4']],
          ['MWA-0006', ['OLD-3']],
          ['MWA-0007', ['OLD-1', 'OLD-2']]
        ]
      );
      assert.equal((await db.doc(P.COUNTER).get()).data().last, 7);
      await assert.rejects(
        P.decide(db, actor, { jobId: job.jobId, conflictId: conflict.id, decision: 'merge' }),
        { status: 409 }
      );
      // The confirmed people go through the existing reviewed import, keeping their old IDs.
      const staged = await S.get(db, actor, job.jobId);
      assert.equal(staged.preview.finalised.first, 'MWA-0005');
      assert.equal(staged.preview.identity.items.length, 3);
      const { rows: people } = await S.readRows(db, actor, job.jobId),
        target = people.find((r) => r.membershipNumber === 'MWA-0007');
      assert.equal(target.membershipStatus, 'former');
      assert.equal(target.paymentStatus, 'unknown');
      const p = await I.preview(db, actor, {
        jobId: job.jobId,
        migrationReference: target.migrationReference
      });
      const imported = await I.commit(
        db,
        actor,
        {
          jobId: job.jobId,
          migrationReference: target.migrationReference,
          reviewToken: p.reviewToken,
          identityVerified: true,
          confirmed: true,
          reason: 'Checked against the old membership register.',
          operationId: randomUUID()
        },
        { enabled: true }
      );
      const member = (await db.doc('memberships/' + imported.membershipId).get()).data();
      assert.equal(member.membershipNumber, 'MWA-0007');
      assert.deepEqual(member.legacyIds, ['OLD-1', 'OLD-2']);
      // Officers find the member by an old ID.
      const found = await Register.search(db, actor, { q: 'old-2' });
      assert.deepEqual(
        found.items.map((i) => i.membershipNumber),
        ['MWA-0007']
      );
      const detail = await Register.detail(db, actor, { membershipId: imported.membershipId });
      assert.deepEqual(detail.legacyIds, ['OLD-1', 'OLD-2']);
      // The next new member continues from the counter.
      const next = await db.runTransaction(async (tx) => {
        const n = await P.next(db, tx);
        n.write();
        return n.number;
      });
      assert.equal(next, 'MWA-0008');
      // Problems in the file are listed, and an unknown template is refused.
      const bad = await S.stage(
        db,
        actor,
        {
          requestId: randomUUID(),
          mode: 'upsert',
          workbookBase64: await workbook([
            record(9, { oldId: 'EXAMPLE-1' }),
            record(10, { joinDate: '' })
          ])
        },
        { enabled: true }
      );
      assert.equal(bad.preview.errors.length, 2);
      await assert.rejects(
        S.stage(
          db,
          actor,
          {
            requestId: randomUUID(),
            mode: 'upsert',
            workbookBase64: await workbook([record(11)], { version: 'membership-historical-v9' })
          },
          { enabled: true }
        ),
        { status: 400 }
      );
      await assert.rejects(
        S.stage(
          db,
          actor,
          {
            requestId: randomUUID(),
            mode: 'correct',
            workbookBase64: await workbook([record(12)])
          },
          { enabled: true }
        ),
        { status: 400 }
      );
    } finally {
      await deleteApp(app);
    }
  }
);
