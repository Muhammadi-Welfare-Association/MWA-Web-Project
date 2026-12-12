const test = require('node:test'),
  assert = require('node:assert/strict'),
  ExcelJS = require('exceljs');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const S = require('./import-staging'),
  W = require('./import-workbook');
test(
  'seven-day staging is private, idempotent, expiring and never mutates master records',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-import' }, 'import-' + randomUUID()),
      db = getFirestore(app);
    const actor = {
        uid: 'importer',
        token: {
          uid: 'importer',
          email: 'importer@example.invalid',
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
      };
    async function input(mode = 'upsert') {
      const book = new ExcelJS.Workbook(),
        info = book.addWorksheet('Instructions'),
        sheet = book.addWorksheet('Membership Import');
      info.addRow(['Foundation preview schema', 'membership-preview-v1']);
      sheet.addRow(W.HEADERS);
      sheet.addRow([
        '',
        '0007',
        'Synthetic',
        'Person',
        '',
        'synthetic@example.invalid',
        '',
        '',
        'legacy-7'
      ]);
      return {
        requestId: randomUUID(),
        mode,
        workbookBase64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64')
      };
    }
    const stage = (value, options = {}) => S.stage(db, actor, value, { enabled: true, ...options });
    try {
      for (const a of [actor, other]) {
        await db.doc('users/' + a.uid).set({ role: 'admin', email: a.token.email });
        await db
          .doc('adminAllowlist/' + a.token.email)
          .set({ uid: a.uid, modules: ['membership-community', 'membership-admin'] });
      }
      const original = {
        personId: 'historic',
        profile: {
          firstName: 'Synthetic',
          lastName: 'Person',
          email: 'synthetic@example.invalid',
          mobile: ''
        },
        revision: 1,
        source: 'original'
      };
      await db.doc('communityPeople/historic').set(original);
      await db
        .doc('memberships/original')
        .set({ personId: 'historic', membershipNumber: '0007', status: 'review-required' });
      const value = await input(),
        now = Date.now(),
        pair = await Promise.all([stage(value, { now }), stage(value, { now })]);
      assert.equal(pair[0].jobId, pair[1].jobId);
      const job = pair[0],
        id = job.jobId;
      assert.equal(new Date(job.expiresAt) - new Date(job.createdAt), S.RETENTION_MS);
      assert.equal(job.preview.items[0].input.membershipNumber, '0007');
      assert.equal(job.preview.items[0].proposedAction, 'propose-update');
      assert.equal((await db.collection('membershipImportJobs').get()).size, 1);
      await assert.rejects(stage({ ...value, mode: 'create' }), { status: 409 });
      await assert.rejects(S.get(db, other, id), { status: 404 });
      assert.equal((await S.list(db, other)).items.length, 0);
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-community'] });
      await assert.rejects(S.get(db, actor, id), { status: 403 });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-community', 'membership-admin'] });
      await assert.rejects(S.get(db, actor, id, { now: now + S.RETENTION_MS }), { status: 410 });
      await assert.rejects(stage(value, { now: now + S.RETENTION_MS }), { status: 410 });
      assert.equal(
        (await S.list(db, actor, '', { now: now + S.RETENTION_MS })).items[0].status,
        'expired'
      );
      const chunksBefore = (await db.collection('_membershipImportStaging').get()).size;
      assert.ok(chunksBefore >= 2);
      assert.equal((await S.cleanup(db, { now: now + S.RETENTION_MS - 1 })).deleted, 0);
      assert.equal((await S.cleanup(db, { now: now + S.RETENTION_MS })).deleted, chunksBefore);
      assert.equal((await db.doc('membershipImportJobs/' + id).get()).exists, true);
      const next = await stage(await input('create'));
      assert.equal(next.preview.items[0].proposedAction, 'skip-existing');
      await S.discard(db, actor, { jobId: next.jobId });
      await S.discard(db, actor, { jobId: next.jobId });
      await assert.rejects(S.get(db, actor, next.jobId), { status: 410 });
      assert.equal((await db.collection('_membershipImportStaging').get()).size, 0);
      const corrupt = await stage(await input());
      await db.doc('_membershipImportStaging/' + corrupt.jobId + '-rows-0').delete();
      await assert.rejects(S.get(db, actor, corrupt.jobId), { status: 410 });
      await S.discard(db, actor, { jobId: corrupt.jobId });
      const tamper = await stage(await input());
      await db
        .doc('_membershipImportStaging/' + tamper.jobId + '-rows-0')
        .update({ data: Buffer.from('tampered') });
      await assert.rejects(S.get(db, actor, tamper.jobId), { status: 409 });
      await S.discard(db, actor, { jobId: tamper.jobId });
      await db
        .doc('_membershipImportLimits/' + actor.uid)
        .set({ windowStart: Date.now(), count: 10 });
      await assert.rejects(stage(await input()), { status: 429 });
      assert.deepEqual((await db.doc('communityPeople/historic').get()).data(), original);
      assert.equal((await db.collection('memberships').get()).size, 1);
      assert.equal((await db.collection('_communityAccountLinks').get()).size, 0);
      const metadata = (await db.doc('membershipImportJobs/' + id).get()).data();
      assert.equal(JSON.stringify(metadata).includes('synthetic@example.invalid'), false);
      for (const log of (await db.collection('auditLog').get()).docs)
        assert.equal(JSON.stringify(log.data()).includes('synthetic@example.invalid'), false);
      await db
        .doc('_membershipImportStaging/orphan')
        .set({ expiresAt: Timestamp.fromMillis(now - 1), data: Buffer.from('orphan') });
      assert.equal((await S.cleanup(db, { now })).deleted, 1);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
