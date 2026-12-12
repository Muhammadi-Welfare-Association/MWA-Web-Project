const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  ExcelJS = require('exceljs'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore');
const Stage = require('./import-staging'),
  Batch = require('./import-historical-batch'),
  Store = require('./community-store'),
  Schema = require('./membership-import-schema.json');
test(
  'reviewed batches cap selection, retain partial successes and resume without duplicates',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-historical-batch' }, 'batch-' + randomUUID()),
      db = getFirestore(app),
      actor = {
        uid: 'batch-reviewer',
        token: {
          uid: 'batch-reviewer',
          email: 'batch@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-community', 'membership-admin'] });
      const rows = Array.from({ length: 26 }, (_, i) => ({
          membershipNumber: String(i + 1).padStart(4, '0'),
          migrationReference: 'old-' + i,
          firstName: 'Synthetic ' + i,
          lastName: 'Batch',
          email: 'batch-' + i + '@example.invalid',
          membershipCategory: 'ordinary',
          joinDate: '2001-01-01',
          membershipStatus: 'active'
        })),
        book = new ExcelJS.Workbook(),
        info = book.addWorksheet('Instructions'),
        sheet = book.addWorksheet('Membership Import');
      info.addRow(['Historical import schema', Schema.version]);
      sheet.addRow(Schema.headers);
      for (const row of rows) sheet.addRow(Schema.headers.map((k) => row[k] || ''));
      const job = await Stage.stage(
          db,
          actor,
          {
            requestId: randomUUID(),
            mode: 'upsert',
            workbookBase64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64')
          },
          { enabled: true }
        ),
        preview = await Batch.preview(db, actor, { jobId: job.jobId });
      assert.equal(preview.items.length, 25);
      assert.equal(preview.remainingClearRows, 26);
      const items = preview.items.slice(0, 3).map((i) => ({
          migrationReference: i.migrationReference,
          personId: i.createdPerson ? '' : i.personId,
          reviewToken: i.reviewToken
        })),
        body = {
          jobId: job.jobId,
          items,
          identityVerified: true,
          confirmed: true,
          reason: 'Independently reviewed every original register identity.',
          operationId: randomUUID()
        };
      await assert.rejects(Batch.commit(db, actor, body, { enabled: false }), { status: 503 });
      await assert.rejects(
        Batch.commit(db, actor, { ...body, items: Array(26).fill(items[0]) }, { enabled: true }),
        { status: 400 }
      );
      const newPerson = await Store.createPerson(db, actor, {
        requestId: randomUUID(),
        profile: rows[0]
      });
      const partial = await Batch.commit(db, actor, body, { enabled: true });
      assert.equal(partial.imported, 2);
      assert.equal(partial.failed, 1);
      assert.equal(partial.pending, 0);
      assert.equal((await db.collection('memberships').get()).size, 2);
      assert.equal(
        (await db.doc('membershipImportJobs/' + job.jobId).get()).data().committedRows,
        2
      );
      const again = await Batch.commit(db, actor, body, { enabled: true });
      assert.equal(again.imported, 2);
      assert.equal((await db.collection('memberships').get()).size, 2);
      await assert.rejects(
        Batch.commit(
          db,
          actor,
          { ...body, reason: 'Changed batch evidence cannot reuse the same ID.' },
          { enabled: true }
        ),
        { status: 409 }
      );
      const fresh = await Batch.preview(db, actor, { jobId: job.jobId }),
        first = fresh.items.find((i) => i.migrationReference === rows[0].migrationReference);
      assert.equal(first.personId, newPerson.personId);
      const recovered = await Batch.commit(
        db,
        actor,
        {
          ...body,
          operationId: randomUUID(),
          items: [
            {
              migrationReference: first.migrationReference,
              personId: first.personId,
              reviewToken: first.reviewToken
            }
          ]
        },
        { enabled: true }
      );
      assert.equal(recovered.imported, 1);
      const completed = await Batch.commit(db, actor, body, { enabled: true });
      assert.equal(completed.imported, 3);
      assert.equal((await Batch.commit(db, actor, body, { enabled: true })).replayed, true);
      assert.equal((await db.collection('memberships').get()).size, 3);
      assert.equal((await db.collection('_membershipImportHistory').get()).size, 3);
      assert.equal(
        (await db.doc('membershipImportJobs/' + job.jobId).get()).data().committedRows,
        3
      );
      const next = await Batch.preview(db, actor, { jobId: job.jobId });
      assert.equal(next.remainingClearRows, 23);
      assert.equal(next.items.length, 23);
      await db
        .doc('membershipImportJobs/' + job.jobId)
        .update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) });
      await assert.rejects(
        Batch.commit(
          db,
          actor,
          {
            ...body,
            operationId: randomUUID(),
            items: [
              {
                migrationReference: next.items[0].migrationReference,
                personId: '',
                reviewToken: next.items[0].reviewToken
              }
            ]
          },
          { enabled: true }
        ),
        { status: 410 }
      );
      for (const data of (await db.collection('_membershipImportBatches').get()).docs) {
        const text = JSON.stringify(data.data());
        assert.equal(text.includes('Synthetic'), false);
        assert.equal(text.includes('@example.invalid'), false);
        assert.equal(text.includes('Independently reviewed'), false);
      }
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
