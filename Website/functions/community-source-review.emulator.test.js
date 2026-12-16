const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  S = require('./community-source-review'),
  M = require('./community-identity');
test(
  'reviewed source adapters preserve originals, intersect permissions, hold identities, reject stale evidence and retain reversible history',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-source-review' }, 'sources-' + randomUUID()),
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
      all = ['membership-community', 'niaz', 'donations', 'membership-finance', 'events-bookings'],
      grant = db.doc('adminAllowlist/' + actor.token.email),
      personId = 'person',
      email = 'individual@example.invalid',
      options = { enabled: true };
    const base = { personId, sourceId: 'source', kind: 'niaz-sponsor' },
      confirm = (preview, action = 'link') => ({
        reviewToken: preview.reviewToken,
        operationId: randomUUID(),
        action,
        confirmed: true,
        identityVerified: true,
        notes: 'PRIVATE independently reviewed source/person',
        sourceReference: 'PRIVATE evidence-reference'
      });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await grant.set({ uid: actor.uid, membershipOffice: 'secretary', modules: all });
      await db.doc('communityPeople/' + personId).set({
        personId,
        profile: { firstName: 'Synthetic', lastName: 'Individual', email },
        revision: 1
      });
      const records = [
        [
          'niaz-sponsor',
          'niazSponsors/source',
          {
            name: 'Synthetic Individual',
            email,
            phone: '+61412345000',
            notes: 'PRIVATE NIAZ NOTE',
            publicConsent: false
          }
        ],
        [
          'niaz-eoi',
          'niazEOIs/source',
          {
            sponsorId: 'source',
            applicantName: 'Synthetic Individual',
            status: 'pending',
            privateNotes: 'PRIVATE EOI NOTE'
          }
        ],
        [
          'sandbox-donation',
          '_stripeSandboxDonations/source',
          {
            name: 'Synthetic Individual',
            originalEmail: email,
            email: 'sandbox-admin@example.invalid',
            mobile: '+61412345000',
            amount: 99999,
            manageToken: 'PRIVATE MANAGEMENT TOKEN',
            status: 'paid'
          }
        ],
        [
          'event-contact',
          'events/source',
          {
            contactName: 'Synthetic Individual',
            contactEmail: email,
            contactPhone: '+61412345000',
            createdByUid: null,
            title: 'PRIVATE EVENT TITLE',
            status: 'confirmed'
          }
        ]
      ];
      for (const [, path, data] of records) await db.doc(path).set(data);
      for (const [kind, path, original] of records) {
        const value = { ...base, kind },
          preview = await S.preview(db, actor, value);
        assert.doesNotMatch(
          JSON.stringify(preview),
          /PRIVATE|99999|manageToken|publicConsent|membershipNumber/
        );
        const body = { ...value, ...confirm(preview) };
        await assert.rejects(() => S.save(db, actor, body, { enabled: false }), { status: 503 });
        await assert.rejects(() => S.save(db, actor, { ...body, confirmed: false }, options), {
          status: 400
        });
        const saved = await S.save(db, actor, body, options);
        assert.equal(saved.status, 'reviewed');
        assert.equal((await S.save(db, actor, body, options)).replayed, true);
        await assert.rejects(
          () => S.save(db, actor, { ...body, notes: 'Different evidence' }, options),
          { status: 409 }
        );
        assert.deepEqual((await db.doc(path).get()).data(), original);
        const linked = (await db.doc('_communitySourceLinks/' + saved.sourceLinkId).get()).data();
        assert.equal(linked.personId, personId);
        assert.equal(linked.role, S.kinds[kind].role);
        assert.equal((await db.collection('memberships').get()).size, 0);
        assert.equal((await db.collection('_communityAccountLinks').get()).size, 0);
        const current = await S.preview(db, actor, value),
          revoked = await S.save(db, actor, { ...value, ...confirm(current, 'revoke') }, options);
        assert.equal(revoked.status, 'revoked');
        assert.equal(revoked.revision, 2);
        assert.deepEqual((await db.doc(path).get()).data(), original);
      }
      const preview = await S.preview(db, actor, base);
      await db.doc('niazSponsors/source').update({ notes: 'Native source changed' });
      await assert.rejects(() => S.save(db, actor, { ...base, ...confirm(preview) }, options), {
        status: 409
      });
      const fresh = await S.preview(db, actor, base);
      await db
        .doc('_communityContactIndex/' + M.hash(['email', email]))
        .set({ personIds: ['another-person'] });
      await assert.rejects(() => S.save(db, actor, { ...base, ...confirm(fresh) }, options), {
        status: 409
      });
      await db.doc('_communityContactIndex/' + M.hash(['email', email])).delete();
      await db.doc('adminAllowlist/' + email).set({ modules: ['events-bookings'] });
      await assert.rejects(() => S.save(db, actor, { ...base, ...confirm(fresh) }, options), {
        status: 409
      });
      await db.doc('adminAllowlist/' + email).delete();
      await grant.update({ modules: ['membership-community'] });
      await assert.rejects(() => S.preview(db, actor, base), { status: 403 });
      await grant.update({ modules: all.filter((v) => v !== 'membership-finance') });
      await assert.rejects(() => S.preview(db, actor, { ...base, kind: 'sandbox-donation' }), {
        status: 403
      });
      await grant.update({ modules: all, membershipOffice: null });
      await assert.rejects(() => S.preview(db, actor, { ...base, kind: 'sandbox-donation' }), {
        status: 403
      });
      await grant.update({ membershipOffice: 'secretary' });
      await db
        .doc('communityPeople/other')
        .set({ profile: { firstName: 'Other', lastName: 'Person' }, revision: 1 });
      await assert.rejects(() => S.preview(db, actor, { ...base, personId: 'other' }), {
        status: 409
      });
      await db.doc('events/source').update({ createdByUid: 'another-auth-uid' });
      const event = await S.preview(db, actor, { ...base, kind: 'event-contact' });
      await assert.rejects(
        () => S.save(db, actor, { ...base, kind: 'event-contact', ...confirm(event) }, options),
        { status: 409 }
      );
      await db.doc('events/source').update({ createdByUid: null });
      const eventAgain = await S.preview(db, actor, { ...base, kind: 'event-contact' });
      await S.save(db, actor, { ...base, kind: 'event-contact', ...confirm(eventAgain) }, options);
      await db.doc('events/source').delete();
      const missing = await S.preview(db, actor, { ...base, kind: 'event-contact' });
      assert.equal(missing.source.available, false);
      await assert.rejects(
        () => S.save(db, actor, { ...base, kind: 'event-contact', ...confirm(missing) }, options),
        { status: 409 }
      );
      assert.equal(
        (
          await S.save(
            db,
            actor,
            { ...base, kind: 'event-contact', ...confirm(missing, 'revoke') },
            options
          )
        ).status,
        'revoked'
      );
      const audits = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify(audits.docs.map((v) => v.data())),
        /PRIVATE|individual@example|99999|MANAGEMENT/
      );
      const histories = await db
        .collection('_communityRequests')
        .where('kind', '==', 'community-source-review')
        .get();
      assert.equal(histories.size, 10);
      assert.equal(
        histories.docs.every((v) => v.data().notes.startsWith('PRIVATE')),
        true
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
