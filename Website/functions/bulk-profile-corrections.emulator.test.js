const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore, Timestamp } = require('firebase-admin/firestore'),
  Stage = require('./import-staging'),
  Bulk = require('./bulk-profile-corrections'),
  Profile = require('./community-profile'),
  M = require('./community-identity'),
  { row, workbook } = require('./profile-correction-test.fixture');
test(
  'staged profile-only batches are atomic, scoped, collision-safe, seven-day bound and replay completed receipts without retained rows',
  { timeout: 180000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-bulk-correction' },
        'bulk-correction-' + randomUUID()
      ),
      db = getFirestore(app),
      actor = {
        uid: 'reviewer',
        token: {
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      grant = db.doc('adminAllowlist/' + actor.token.email),
      all = ['membership-community', 'membership-admin'];
    const beforeFlags = [
      process.env.MWA_MEMBERSHIP_BULK_PROFILE_CORRECTIONS_ENABLED,
      process.env.MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED
    ];
    const stage = async (rows, id = randomUUID()) =>
      Stage.stage(
        db,
        actor,
        {
          requestId: id,
          mode: 'correct',
          workbookBase64: (await workbook(rows)).toString('base64')
        },
        { enabled: true }
      );
    const refs = Array.from({ length: 22 }, (_, i) => String(i).padStart(4, '0')),
      person = (i) => 'person-' + i;
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await grant.set({ uid: actor.uid, modules: all });
      await db.doc('_communityState/identity').set({ generation: 0 });
      const seed = db.batch();
      for (let i = 0; i < 22; i++) {
        seed.set(db.doc('communityPeople/' + person(i)), {
          personId: person(i),
          revision: 1,
          profile: {
            firstName: 'Synthetic',
            lastName: 'Original',
            preferredName: 'Keep',
            email: 'person-' + i + '@example.invalid',
            mobile: '',
            postcode: '2000'
          },
          contactVerification: { email: false, mobile: false }
        });
        seed.set(
          db.doc('_communityContactIndex/' + M.hash(['email', 'person-' + i + '@example.invalid'])),
          { personIds: [person(i)] }
        );
      }
      await seed.commit();
      const member = {
        personId: person(0),
        membershipNumber: '0007',
        status: 'active',
        category: 'ordinary',
        annualFeeCents: 14000,
        source: 'PRIVATE original finance'
      };
      await db.doc('memberships/original-member').set(member);
      const rows = [];
      for (let i = 0; i < 22; i++) {
        rows.push(
          row({
            correctionReference: refs[i],
            personId: person(i),
            field: 'lastName',
            value: 'Reviewed',
            worksheetRow: 2 + i * 2
          })
        );
        rows.push(
          row({
            correctionReference: refs[i],
            personId: person(i),
            field: 'postcode',
            value: '0800',
            worksheetRow: 3 + i * 2
          })
        );
      }
      const job = await stage(rows);
      assert.equal(job.preview.sourceRows, 44);
      assert.equal(job.preview.items.length, 22);
      assert.equal(job.preview.counts['proposed-correction'], 22);
      const expires = (await db.doc('membershipImportJobs/' + job.jobId).get())
        .data()
        .expiresAt.toMillis();
      delete process.env.MWA_MEMBERSHIP_BULK_PROFILE_CORRECTIONS_ENABLED;
      delete process.env.MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED;
      await assert.rejects(Bulk.commit(db, actor, { jobId: job.jobId }), { status: 503 });
      process.env.MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED = 'true';
      await assert.rejects(Bulk.commit(db, actor, { jobId: job.jobId }), { status: 503 });
      process.env.MWA_MEMBERSHIP_BULK_PROFILE_CORRECTIONS_ENABLED = 'true';
      const selected = refs.slice(0, 20),
        preview = await Bulk.preview(db, actor, { jobId: job.jobId, references: selected });
      assert.equal(preview.canApply, true);
      assert.equal(preview.enabled, true);
      assert.equal(preview.items.length, 20);
      const body = {
        jobId: job.jobId,
        references: selected,
        reviewToken: preview.reviewToken,
        operationId: randomUUID(),
        confirmed: true
      };
      const result = await Bulk.commit(db, actor, body);
      assert.equal(result.count, 20);
      assert.equal(result.replayed, false);
      assert.equal((await db.doc('_communityState/identity').get()).data().generation, 1);
      const repeated = await Bulk.commit(db, actor, {
        ...body,
        references: [...selected].reverse()
      });
      assert.equal(repeated.replayed, true);
      assert.deepEqual(repeated.items, result.items);
      assert.equal(JSON.stringify(repeated).includes('@example.invalid'), false);
      await assert.rejects(Bulk.commit(db, actor, { ...body, references: selected.slice(1) }), {
        status: 409
      });
      assert.equal(
        (await db.doc('communityPeople/' + person(0)).get()).data().profile.postcode,
        '0800'
      );
      assert.deepEqual((await db.doc('memberships/original-member').get()).data(), member);
      const partial = await Stage.get(db, actor, job.jobId);
      assert.equal(partial.committedCorrections, 20);
      assert.equal(partial.preview.counts.applied, 20);
      assert.equal(new Date(partial.expiresAt).getTime(), expires);
      const rest = await Bulk.preview(db, actor, { jobId: job.jobId, references: refs.slice(20) });
      const restBody = {
        jobId: job.jobId,
        references: refs.slice(20),
        reviewToken: rest.reviewToken,
        operationId: randomUUID(),
        confirmed: true
      };
      await db
        .doc('communityPeople/' + person(21))
        .update({ 'profile.preferredName': 'Changed concurrently' });
      await assert.rejects(Bulk.commit(db, actor, restBody), { status: 409 });
      assert.equal((await db.doc('communityPeople/' + person(20)).get()).data().revision, 1);
      await db.doc('communityPeople/' + person(21)).update({ 'profile.preferredName': 'Keep' });
      await grant.update({ modules: ['membership-community'] });
      await assert.rejects(Bulk.commit(db, actor, restBody), { status: 403 });
      await grant.update({ modules: all });
      const restored = await Bulk.preview(db, actor, {
        jobId: job.jobId,
        references: refs.slice(20)
      });
      await Bulk.commit(db, actor, { ...restBody, reviewToken: restored.reviewToken });
      assert.equal((await Stage.get(db, actor, job.jobId)).committedCorrections, 22);
      assert.equal(
        (await db.collection('_communityRequests').where('kind', '==', 'profile-correction').get())
          .size,
        22
      );
      assert.equal((await db.collection('communityPeople').get()).size, 22);
      const again = await stage(rows);
      const againPreview = await Bulk.preview(db, actor, {
        jobId: again.jobId,
        references: [refs[0]]
      });
      assert.equal(againPreview.canApply, false);
      assert.equal(againPreview.reviewToken, null);
      // Both old profiles are private unowned contacts. Proposing one NEW shared address must hold atomically.
      const collision = await stage([
        row({
          correctionReference: 'a',
          personId: person(0),
          expectedRevision: '2',
          field: 'email',
          value: 'new-shared@example.invalid'
        }),
        row({
          correctionReference: 'b',
          personId: person(1),
          expectedRevision: '2',
          field: 'email',
          value: 'new-shared@example.invalid',
          worksheetRow: 3
        })
      ]);
      const clash = await Bulk.preview(db, actor, {
        jobId: collision.jobId,
        references: ['a', 'b']
      });
      assert.equal(clash.canApply, false);
      assert.ok(clash.items.every((i) => i.issues.length));
      assert.equal(
        (
          await db
            .doc('_communityContactIndex/' + M.hash(['email', 'new-shared@example.invalid']))
            .get()
        ).exists,
        false
      );
      await assert.rejects(
        Bulk.commit(db, actor, {
          jobId: collision.jobId,
          references: ['a', 'b'],
          reviewToken: '0'.repeat(64),
          operationId: randomUUID(),
          confirmed: true
        }),
        { status: 409 }
      );
      await db.doc('_communityPersonAccounts/' + person(0)).set({ uid: 'owned-user' });
      const locked = await stage([
        row({
          correctionReference: 'locked',
          personId: person(0),
          expectedRevision: '2',
          field: 'email',
          value: 'new@example.invalid'
        })
      ]);
      assert.equal(
        (await Bulk.preview(db, actor, { jobId: locked.jobId, references: ['locked'] })).canApply,
        false
      );
      await db.doc('_communityPersonAccounts/' + person(0)).delete();
      const disposable = await stage([
        row({
          correctionReference: 'disposable',
          personId: person(20),
          expectedRevision: '2',
          field: 'preferredName',
          value: 'New preferred name'
        })
      ]);
      const dp = await Bulk.preview(db, actor, {
        jobId: disposable.jobId,
        references: ['disposable']
      });
      await Stage.discard(db, actor, { jobId: disposable.jobId });
      await assert.rejects(
        Bulk.commit(db, actor, {
          jobId: disposable.jobId,
          references: ['disposable'],
          reviewToken: dp.reviewToken,
          operationId: randomUUID(),
          confirmed: true
        }),
        { status: 410 }
      );
      assert.equal(
        (await db.doc('communityPeople/' + person(20)).get()).data().profile.preferredName,
        'Keep'
      );
      const expiring = await stage([
        row({
          correctionReference: 'expiring',
          personId: person(20),
          expectedRevision: '2',
          field: 'preferredName',
          value: 'New preferred name'
        })
      ]);
      const ep = await Bulk.preview(db, actor, { jobId: expiring.jobId, references: ['expiring'] });
      await db
        .doc('membershipImportJobs/' + expiring.jobId)
        .update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) });
      await assert.rejects(
        Bulk.commit(db, actor, {
          jobId: expiring.jobId,
          references: ['expiring'],
          reviewToken: ep.reviewToken,
          operationId: randomUUID(),
          confirmed: true
        }),
        { status: 410 }
      );
      // An unindexed legacy profile must still prevent introduction of a shared contact.
      await db.doc('communityPeople/unindexed-legacy').set({
        personId: 'unindexed-legacy',
        revision: 1,
        profile: {
          firstName: 'Other',
          lastName: 'Person',
          email: 'hidden-shared@example.invalid'
        }
      });
      const hidden = await stage([
        row({
          correctionReference: 'hidden',
          personId: person(20),
          expectedRevision: '2',
          field: 'email',
          value: 'hidden-shared@example.invalid'
        })
      ]);
      assert.equal(
        (await Bulk.preview(db, actor, { jobId: hidden.jobId, references: ['hidden'] })).canApply,
        false
      );
      // Completed retries return minimal audit metadata even after file/row deletion; they never reapply changes.
      await Stage.discard(db, actor, { jobId: job.jobId });
      const receipt = await Bulk.commit(db, actor, body);
      assert.equal(receipt.replayed, true);
      assert.equal(receipt.count, 20);
      assert.equal((await db.doc('communityPeople/' + person(0)).get()).data().revision, 2);
      const foreign = {
        uid: 'other-reviewer',
        token: {
          email: 'other@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
      await db.doc('users/' + foreign.uid).set({ role: 'admin', email: foreign.token.email });
      await db.doc('adminAllowlist/' + foreign.token.email).set({ uid: foreign.uid, modules: all });
      await assert.rejects(
        Bulk.preview(db, foreign, { jobId: again.jobId, references: [refs[0]] }),
        { status: 404 }
      );
      for (const audit of (await db.collection('auditLog').get()).docs) {
        const json = JSON.stringify(audit.data());
        assert.equal(json.includes('@example.invalid'), false);
        assert.equal(json.includes('Independent source review'), false);
      }
      const manual = await Profile.preview(db, actor, {
        personId: person(0),
        changes: [{ field: 'preferredName', action: 'set', value: 'Manual still works' }]
      });
      await Profile.commit(db, actor, {
        personId: person(0),
        changes: [{ field: 'preferredName', action: 'set', value: 'Manual still works' }],
        reason: 'Reviewed manual source',
        sourceReference: 'manual-register',
        proposalHash: manual.proposalHash,
        operationId: randomUUID(),
        confirmed: true
      });
      assert.equal(
        (await db.doc('communityPeople/' + person(0)).get()).data().profile.preferredName,
        'Manual still works'
      );
    } finally {
      for (const [key, value] of [
        ['MWA_MEMBERSHIP_BULK_PROFILE_CORRECTIONS_ENABLED', beforeFlags[0]],
        ['MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED', beforeFlags[1]]
      ]) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await db.terminate();
      await deleteApp(app);
    }
  }
);
