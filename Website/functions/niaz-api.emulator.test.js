const { test } = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { randomUUID } = require('node:crypto');
const A = require('./niaz-api'),
  L = require('./niaz-lifecycle'),
  M = require('./niaz-model');
test(
  'Real emulator transactions import 251 rows, protect consent and replay payment projection safely',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 300000 },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-niaz' }, 'niaz-emulator-' + randomUUID()),
      db = getFirestore(app),
      prefix = randomUUID(),
      eventId = prefix + '-event';
    const actor = { uid: 'synthetic-admin', email: 'coordinator@example.org' };
    try {
      await db.doc('events/' + eventId).set({
        title: 'Synthetic programme',
        status: 'confirmed',
        visibility: 'public',
        departmentName: 'MWA Programs',
        startAt: '2027-01-11T08:00:00.000Z',
        endAt: '2027-01-11T10:00:00.000Z',
        seriesId: prefix + '-series'
      });
      const rows = Array.from({ length: 251 }, (_, i) => ({
        name: 'Synthetic ' + i,
        email: prefix + '-' + i + '@example.org',
        eventId,
        eventDate: '2027-01-11',
        type: 'annual',
        role: 'joint',
        publicConsent: false
      }));
      const started = performance.now();
      const preview = await A.previewImport(db, rows, actor);
      assert.equal(preview.rows.filter((row) => row.error).length, 0);
      const previewMs = performance.now() - started;
      let progress = { offset: 0 };
      while (progress.state !== 'complete')
        progress = await A.importStep(db, preview.jobId, progress.offset, actor);
      assert.equal(progress.offset, 251);
      const imported = performance.now(),
        second = await A.previewImport(db, rows, actor);
      assert.equal(
        second.rows.every((row) => row.duplicate),
        true
      );
      console.log('Niaz 251-row timing (local emulator only)', {
        previewMs: Math.round(previewMs),
        importMs: Math.round(imported - started - previewMs),
        replayPreviewMs: Math.round(performance.now() - imported)
      });
      const sponsors = await db.collection('niazSponsors').get();
      assert.equal(sponsors.size, 251);
      const assignments = await db
        .collection('niazSponsorships')
        .where('eventId', '==', eventId)
        .get();
      assert.equal(assignments.size, 251);
      const assignment = assignments.docs[0];
      await L.reviewAssignment(
        db,
        { id: assignment.id, revision: 1, status: 'approved', reason: 'Synthetic annual review' },
        actor
      );
      const publicSponsors = (await A.eventDetail(db, eventId, { publicOnly: true })).sponsors;
      assert.equal(publicSponsors.length, 251);
      assert.ok(
        publicSponsors.every(
          (row) => row.name === 'Private sponsor' && row.type === 'annual' && row.role === 'joint'
        )
      );
      const sourceId = prefix + '-donation',
        donation = {
          fund: 'Niaz Contribution',
          niaz: { scope: 'event', eventId },
          email: prefix + '-donor@example.org',
          amount: 2000,
          status: 'paid'
        };
      await db.doc('_stripeSandboxDonations/' + sourceId).set(donation);
      await L.projectSandboxDonation(db, sourceId, donation);
      assert.equal((await L.projectSandboxDonation(db, sourceId, donation)).replayed, true);
      assert.equal((await db.doc('niazEventCoverage/' + eventId).get()).exists, false);
      const sessionId = 'a'.repeat(32),
        challengeId = 'b'.repeat(43),
        contact = prefix + '-verified@example.org';
      await db.doc('_bookingVerificationChallenges/' + challengeId).set({
        purpose: 'public-booking',
        scope: 'contact',
        method: 'email',
        contact,
        status: 'verified',
        sessionIdHash: M.hash(sessionId),
        expiresAt: Timestamp.fromMillis(Date.now() + 60000)
      });
      await db.doc('_bookingVerificationSessions/' + M.hash(sessionId)).set({ challengeId });
      const identity = await A.identity(
        { body: { verification: { sessionId, challengeId } }, get: () => '' },
        db,
        () => null
      );
      assert.equal(identity.email, contact);
      const sponsorRef = sponsors.docs[0].ref,
        sponsor = { id: sponsors.docs[0].id, ...sponsors.docs[0].data() };
      await sponsorRef.update({
        consentVersion: 'historical-v1',
        consentAt: '2025-01-01T00:00:00Z'
      });
      const saved = await A.saveSponsor(db, { ...sponsor, notes: 'Synthetic polish edit' }, actor);
      assert.equal(saved.consentVersion, 'historical-v1');
      assert.equal(saved.consentAt, '2025-01-01T00:00:00Z');
      await db.doc('niazEOIs/' + prefix).set({ events: [{ eventId, status: 'pending' }] });
      assert.equal((await A.eoiList(db)).items[0].events[0].eventTitle, 'Synthetic programme');
      const conflictRef = db.doc('_niazOutbox/' + prefix);
      await conflictRef.set({
        state: 'attention',
        kind: 'integration-conflict',
        lastError: 'Synthetic reconciliation required',
        nextAttempt: 123
      });
      await A.acknowledgeAttention(db, { id: prefix }, actor);
      await A.acknowledgeAttention(db, { id: prefix }, actor);
      const conflict = (await conflictRef.get()).data();
      assert.equal(conflict.state, 'attention');
      assert.equal(conflict.nextAttempt, 123);
      assert.equal(conflict.lastError, 'Synthetic reconciliation required');
      assert.equal(conflict.acknowledgment.by, actor.uid);
      assert.equal(
        (
          await db
            .collection('auditLog')
            .where('entityId', '==', prefix)
            .where('action', '==', 'niaz.attention_acknowledged')
            .get()
        ).size,
        1
      );
      const failure = M.fault(409, 'Synthetic recurrent conflict'),
        conflictId = M.hash('event:' + eventId + ':' + failure.message);
      await L.triggerAction(db, 'event', eventId, async () => {
        throw failure;
      });
      await A.acknowledgeAttention(db, { id: conflictId }, actor);
      await L.triggerAction(db, 'event', eventId, async () => {
        throw failure;
      });
      const recurring = (await db.doc('_niazOutbox/' + conflictId).get()).data();
      assert.equal(recurring.acknowledgment, null);
      assert.equal(recurring.state, 'attention');
      await A.acknowledgeAttention(db, { id: conflictId }, actor);
      assert.equal(
        (
          await db
            .collection('auditLog')
            .where('entityId', '==', conflictId)
            .where('action', '==', 'niaz.attention_acknowledged')
            .get()
        ).size,
        2
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
