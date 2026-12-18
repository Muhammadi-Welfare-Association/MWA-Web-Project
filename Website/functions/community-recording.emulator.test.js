const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  R = require('./community-recording-model'),
  Rec = require('./community-recording'),
  Q = require('./community-review-queue'),
  D = require('./community-directory');
const officer = (uid) => ({
  uid,
  token: {
    uid,
    email: uid + '@example.invalid',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
});
const on = { enabled: true, now: Date.parse('2026-12-18T01:00:00Z') };
test(
  'submissions are recorded, created or queued once, and the queue respects each officer access',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-recording' }, 'recording-' + randomUUID()),
      db = getFirestore(app),
      secretary = officer('secretary'),
      helper = officer('helper');
    try {
      for (const [who, modules] of [
        [secretary, ['membership-community', 'membership-admin', 'niaz', 'enquiries']],
        [helper, ['membership-community', 'niaz']]
      ]) {
        await db.doc('users/' + who.uid).set({ role: 'admin', email: who.token.email });
        await db
          .doc('adminAllowlist/' + who.token.email)
          .set({ uid: who.uid, membershipOffice: 'secretary', modules });
      }
      const seedPerson = async (id, first, last, email, mobile = '') => {
        const profile = { firstName: first, lastName: last, email, mobile };
        await db.doc('communityPeople/' + id).set({ personId: id, profile, revision: 1 });
        for (const h of M.contactHashes(profile))
          await db.doc('_communityContactIndex/' + h).set({ personIds: [id] });
      };
      await seedPerson('sara', 'Sara', 'Khan', 'sara@example.org');
      await seedPerson('ali', 'Ali', 'Raza', 'ali@example.org');
      await seedPerson('mobile-owner', 'Zain', 'Abbas', '', '+61400000009');

      // Off by default: nothing happens.
      await db.doc('enquiries/e-edu').set({
        name: 'Fatima Hussain',
        email: 'fatima@example.org',
        topic: 'Tutoring',
        status: 'new',
        createdAt: '2026-12-01T00:00:00.000Z'
      });
      assert.equal(
        (await Rec.record(db, 'education-enquiry', 'e-edu', { enabled: false })).outcome,
        'disabled'
      );

      // No match: a new person, never verified, with the source linked.
      const created = await Rec.record(db, 'education-enquiry', 'e-edu', on);
      assert.equal(created.outcome, 'created');
      const newbie = (await db.doc('communityPeople/' + created.personId).get()).data();
      assert.deepEqual(newbie.profile, {
        firstName: 'Fatima',
        lastName: 'Hussain',
        preferredName: '',
        email: 'fatima@example.org',
        mobile: '',
        suburb: ''
      });
      assert.deepEqual(newbie.contactVerification, { email: false, mobile: false });
      const link = (
        await db.doc('_communitySourceLinks/' + R.linkKey('education-enquiry', 'e-edu')).get()
      ).data();
      assert.equal(link.personId, created.personId);
      assert.equal(link.origin, 'automatic');
      // Processing the same record again changes nothing.
      assert.equal((await Rec.record(db, 'education-enquiry', 'e-edu', on)).outcome, 'already');
      // A Tutoring enquiry is never processed as a general one.
      assert.equal((await Rec.record(db, 'enquiry', 'e-edu', on)).outcome, 'skipped');

      // Coordinator-added sponsor matching Sara exactly: recorded, profile untouched,
      // and her new mobile is only a suggestion in the queue.
      await db.doc('niazSponsors/s1').set({
        name: 'sara  KHAN',
        email: 'Sara@Example.org',
        phone: '0400 000 001',
        verification: 'coordinator-recorded',
        createdAt: '2026-11-01T00:00:00.000Z'
      });
      const sponsor = await Rec.record(db, 'niaz-sponsor', 's1', on);
      assert.deepEqual(
        [sponsor.outcome, sponsor.personId, sponsor.queued],
        ['recorded', 'sara', true]
      );
      assert.equal((await db.doc('communityPeople/sara').get()).data().profile.mobile, '');
      // A sponsor record an EOI created is left to the EOI.
      await db.doc('niazSponsors/s2').set({
        name: 'Other Person',
        email: 'other@example.org',
        verification: 'verified-contact'
      });
      assert.equal((await Rec.record(db, 'niaz-sponsor', 's2', on)).outcome, 'skipped');

      // Email belongs to Ali, mobile to Zain: queued, never guessed.
      await db.doc('niazSponsors/s3').set({
        name: 'Ali Raza',
        email: 'ali@example.org',
        phone: '0400 000 009',
        verification: 'coordinator-recorded'
      });
      assert.deepEqual(await Rec.record(db, 'niaz-sponsor', 's3', on), {
        outcome: 'queued',
        personId: null,
        queued: true
      });
      // Same name as Ali but new contacts: a new person, flagged as a possible duplicate.
      await db.doc('niazSponsors/s4').set({
        name: 'Ali Raza',
        email: 'ali.two@example.org',
        verification: 'coordinator-recorded'
      });
      const dup = await Rec.record(db, 'niaz-sponsor', 's4', on);
      assert.equal(dup.outcome, 'created');
      // A general enquiry always waits for an officer.
      await db.doc('enquiries/e-gen').set({
        name: 'Hassan Mehdi',
        email: 'hassan@example.org',
        topic: 'General enquiry',
        status: 'new',
        createdAt: '2026-12-02T00:00:00.000Z',
        lastMessagePreview: 'PRIVATE MESSAGE TEXT'
      });
      assert.equal((await Rec.record(db, 'enquiry', 'e-gen', on)).outcome, 'queued');
      assert.equal(
        (
          await db
            .collection('communityPeople')
            .where('profile.email', '==', 'hassan@example.org')
            .get()
        ).size,
        0
      );

      // The secretary sees every item; the helper sees only Niaz items and cannot act.
      const full = await Q.list(db, secretary, {}, on);
      assert.equal(full.open, 4);
      assert.equal(full.canAct, true);
      assert.equal(JSON.stringify(full).includes('PRIVATE MESSAGE TEXT'), false);
      const reasons = Object.fromEntries(full.items.map((i) => [i.reason, i]));
      assert.deepEqual(Object.keys(reasons).sort(), [
        'contact-conflict',
        'needs-confirmation',
        'new-contact',
        'possible-duplicate'
      ]);
      assert.deepEqual(reasons['possible-duplicate'].candidates, ['ali']);
      assert.deepEqual(reasons['new-contact'].suggestion, { mobile: '+61400000001' });
      const limited = await Q.list(db, helper, {}, on);
      assert.equal(limited.open, 3);
      assert.equal(limited.canAct, false);
      assert.equal(
        limited.items.some((i) => i.kind === 'enquiry'),
        false
      );
      const general = reasons['needs-confirmation'];
      await assert.rejects(
        Q.act(db, helper, { id: general.id, action: 'dismiss', reason: 'spam', revision: 1 }, on),
        { status: 403 }
      );

      // Confirm the general enquiry: a new person and a reviewed link.
      await assert.rejects(
        Q.act(db, secretary, { id: general.id, action: 'confirm', revision: 2 }, on),
        { status: 409 }
      );
      const confirmed = await Q.act(
        db,
        secretary,
        { id: general.id, action: 'confirm', revision: 1 },
        on
      );
      assert.equal(confirmed.outcome, 'confirmed');
      assert.equal(
        (await db.doc('_communitySourceLinks/' + R.linkKey('enquiry', 'e-gen')).get()).data()
          .personId,
        confirmed.personId
      );
      // Link the conflict to Ali; dismiss then reopen nothing else breaks.
      const conflict = reasons['contact-conflict'];
      assert.equal(
        (
          await Q.act(
            db,
            secretary,
            { id: conflict.id, action: 'link', personId: 'ali', revision: 1 },
            on
          )
        ).outcome,
        'linked'
      );
      const suggestion = reasons['new-contact'];
      await assert.rejects(
        Q.act(db, secretary, { id: suggestion.id, action: 'confirm', revision: 1 }, on),
        { status: 409 }
      );
      await Q.act(
        db,
        secretary,
        { id: suggestion.id, action: 'dismiss', reason: 'duplicate', revision: 1 },
        on
      );
      await Q.act(db, secretary, { id: suggestion.id, action: 'reopen', revision: 2 }, on);
      await Q.act(db, secretary, { id: suggestion.id, action: 'keep', revision: 3 }, on);
      const possible = reasons['possible-duplicate'];
      await assert.rejects(
        Q.act(db, secretary, { id: possible.id, action: 'merged', revision: 1 }, on),
        { status: 409 }
      );
      await Q.act(db, secretary, { id: possible.id, action: 'keep', revision: 1 }, on);
      assert.equal((await Q.list(db, secretary, {}, on)).open, 0);
      assert.equal((await Q.list(db, secretary, { status: 'closed' }, on)).items.length, 4);

      // Catch up: preview counts first, then records only what is new.
      await db.doc('enquiries/e-old').set({
        name: 'Maryam Naqvi',
        email: 'maryam@example.org',
        topic: 'Saturday School',
        status: 'new',
        createdAt: '2025-05-01T00:00:00.000Z'
      });
      await assert.rejects(Rec.catchUpPreview(db, helper, { kind: 'education-enquiry' }, on), {
        status: 403
      });
      await assert.rejects(
        Rec.catchUpPreview(db, secretary, { kind: 'education-enquiry' }, { ...on, enabled: false }),
        { status: 503 }
      );
      const preview = await Rec.catchUpPreview(db, secretary, { kind: 'education-enquiry' }, on);
      assert.deepEqual(preview.counts, {
        recorded: 0,
        created: 1,
        queued: 0,
        skipped: 0,
        already: 1
      });
      await assert.rejects(Rec.catchUp(db, secretary, { kind: 'education-enquiry' }, on), {
        status: 400
      });
      const run = await Rec.catchUp(
        db,
        secretary,
        { kind: 'education-enquiry', confirmed: true },
        on
      );
      assert.equal(run.counts.created, 1);
      assert.equal(run.remaining, false);

      // The Community Database shows the new tags to an officer with Enquiries access.
      const dir = await D.list(db, secretary, {}, on);
      const fatima = dir.items.find((p) => p.personId === created.personId);
      assert.deepEqual(fatima.engagement, ['education-enquirer']);
      const hassan = dir.items.find((p) => p.personId === confirmed.personId);
      assert.deepEqual(hassan.engagement, ['enquirer']);
      // The log never holds contact details or message text.
      const log = (await db.collection('auditLog').get()).docs.map((d) => JSON.stringify(d.data()));
      assert.equal(
        log.some((l) => l.includes('fatima@example.org') || l.includes('PRIVATE')),
        false
      );
    } finally {
      await deleteApp(app);
    }
  }
);
