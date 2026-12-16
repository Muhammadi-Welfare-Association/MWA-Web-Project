const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  S = require('./community-source-review'),
  Activity = require('./my-mwa-activity');
test(
  'own activity requires sealed independently reviewed sources and current verified ownership; private native fields never escape',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-own-activity' }, 'activity-' + randomUUID()),
      db = getFirestore(app),
      who = { uid: 'owned-account', email: 'own@example.invalid', passwordAuthenticated: true },
      personId = 'own-person';
    const actor = {
        uid: 'reviewer',
        token: {
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      options = { enabled: true };
    const list = (v) => Activity.list(db, who, { accountUid: who.uid, ...v }, options);
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db.doc('adminAllowlist/' + actor.token.email).set({
        uid: actor.uid,
        membershipOffice: 'secretary',
        modules: [
          'membership-community',
          'niaz',
          'events-bookings',
          'donations',
          'membership-finance'
        ]
      });
      await db.doc('communityPeople/' + personId).set({
        personId,
        revision: 1,
        profile: { firstName: 'Synthetic', lastName: 'Person', email: who.email }
      });
      await db
        .doc('_communityAccountLinks/' + who.uid)
        .set({ status: 'active', personId, verifiedContacts: { email: who.email } });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid: who.uid });
      await db.doc('niazSponsors/sponsor').set({
        name: 'Synthetic Person',
        email: who.email,
        phone: '0412345000',
        notes: 'PRIVATE SPONSOR',
        manageToken: 'PRIVATE TOKEN'
      });
      await db.doc('niazEOIs/eoi').set({
        sponsorId: 'sponsor',
        applicantName: 'Synthetic Person',
        status: 'pending',
        notes: 'PRIVATE EOI'
      });
      await db.doc('events/event').set({
        createdByUid: who.uid,
        contactName: 'Synthetic Person',
        contactEmail: who.email,
        contactPhone: '0412345000',
        title: 'PRIVATE EVENT TITLE',
        healthData: 'PRIVATE HEALTH'
      });
      await db.doc('_stripeSandboxDonations/donation').set({
        name: 'Synthetic Person',
        originalEmail: who.email,
        email: 'other-sandbox-recipient@example.invalid',
        mobile: '0412345000',
        amount: 14000,
        notes: 'PRIVATE DONATION',
        customerId: 'PRIVATE CUSTOMER',
        url: 'https://private.example.invalid',
        status: 'awaiting_payment'
      });
      const saved = {};
      for (const [kind, sourceId] of [
        ['niaz-sponsor', 'sponsor'],
        ['niaz-eoi', 'eoi'],
        ['event-contact', 'event'],
        ['sandbox-donation', 'donation']
      ]) {
        const input = { kind, sourceId, personId },
          preview = await S.preview(db, actor, input);
        assert.equal(preview.canLink, true);
        const result = await S.save(
          db,
          actor,
          {
            ...input,
            reviewToken: preview.reviewToken,
            operationId: randomUUID(),
            action: 'link',
            confirmed: true,
            identityVerified: true,
            notes: 'PRIVATE independent identity evidence',
            sourceReference: 'PRIVATE reference'
          },
          options
        );
        saved[kind] = result.sourceLinkId;
      }
      const first = await list();
      assert.equal(first.items.length, 4);
      assert.equal(
        first.items.find((x) => x.kind === 'sandbox-donation').requestedAmountCents,
        14000
      );
      assert.equal(first.items.find((x) => x.kind === 'sandbox-donation').status, 'sandbox-record');
      const raw = JSON.stringify(first);
      for (const secret of [
        'PRIVATE',
        '@example.invalid',
        'customerId',
        'manageToken',
        'paymentVerifiedAt',
        'https://private'
      ])
        assert.equal(raw.includes(secret), false, secret);
      const identity = require('./community-identity'),
        contactKey = identity.hash(['email', who.email]);
      for (const [path, value] of [
        [
          '_communityContactIndex/' + contactKey,
          { personIds: [personId, 'another-family-person'] }
        ],
        [
          '_communityLoginIdentifiers/' + contactKey,
          { personId: 'another-person', uid: 'another-account' }
        ],
        ['adminAllowlist/' + who.email, { uid: 'another-account' }]
      ]) {
        await db.doc(path).set(value);
        assert.equal(
          (await list()).items.every((row) => row.status === 'requires-review'),
          true,
          'new shared/protected contacts hold original details'
        );
        await db.doc(path).delete();
      }
      const donationRoot = (
        await db.doc('_communitySourceLinks/' + saved['sandbox-donation']).get()
      ).data();
      const proofRef = db.doc('_communityRequests/' + donationRoot.reviewId),
        proof = (await proofRef.get()).data();
      await proofRef.update({ after: null });
      assert.equal(
        (await list()).items.find((row) => row.id === saved['sandbox-donation']).status,
        'requires-review'
      );
      await proofRef.set(proof);
      await db.doc('events/event').update({ status: 'updated' });
      assert.equal(
        (await list()).items.find((x) => x.kind === 'event-contact').status,
        'reviewed-source',
        'non-identity status updates retain source identity proof'
      );
      await db.doc('_stripeSandboxDonations/donation').update({ amount: 15000, status: 'paid' });
      assert.equal(
        (await list()).items.find((x) => x.kind === 'sandbox-donation').requestedAmountCents,
        15000
      );
      await db.doc('events/event').update({ contactEmail: 'foreign@example.invalid' });
      let held = (await list()).items.find((x) => x.id === saved['event-contact']);
      assert.equal(held.status, 'requires-review');
      assert.equal(held.sourceId, undefined);
      await db
        .doc('events/event')
        .update({ contactEmail: who.email, createdByUid: 'another-account' });
      held = (await list()).items.find((x) => x.id === saved['event-contact']);
      assert.equal(held.status, 'requires-review');
      await db
        .doc('_communitySourceLinks/' + saved['niaz-sponsor'])
        .update({ reviewedBy: 'tampered-reviewer' });
      held = (await list()).items.find((x) => x.id === saved['niaz-sponsor']);
      assert.equal(held.sourceId, undefined);
      await db.doc('_communitySourceLinks/' + saved['niaz-eoi']).update({ status: 'revoked' });
      held = (await list()).items.find((x) => x.id === saved['niaz-eoi']);
      assert.equal(held.status, 'revoked');
      assert.equal(held.sourceId, undefined);
      await db.doc('_communitySourceLinks/other-person').set({
        personId: 'other-person',
        sourceType: 'sandbox-donation',
        sourceId: 'PRIVATE FOREIGN'
      });
      assert.equal(
        JSON.stringify(await list({ personId: 'other-person' })).includes('PRIVATE FOREIGN'),
        false
      );
      const fill = db.batch();
      for (let i = 0; i < 21; i++)
        fill.set(db.doc('_communitySourceLinks/zz-' + String(i).padStart(2, '0')), {
          personId,
          status: 'reviewed',
          sourceType: 'form-insights-respondent',
          sourceId: 'PRIVATE UNTRUSTED'
        });
      await fill.commit();
      const page = await list();
      assert.equal(page.items.length, 20);
      assert.ok(page.next);
      const next = await list({ after: page.next });
      assert.equal(next.items.length, 5);
      assert.equal(next.next, null);
      assert.equal(JSON.stringify(next).includes('PRIVATE'), false);
      await assert.rejects(Activity.list(db, who, { accountUid: who.uid }), { status: 503 });
      await assert.rejects(list({ accountUid: 'another' }), { status: 409 });
      await assert.rejects(
        Activity.list(
          db,
          { ...who, passwordAuthenticated: false },
          { accountUid: who.uid },
          options
        ),
        { status: 403 }
      );
      await assert.rejects(
        Activity.list(
          db,
          { ...who, email: 'stale@example.invalid' },
          { accountUid: who.uid },
          options
        ),
        { status: 403 }
      );
      await db.doc('_communityAccountLinks/' + who.uid).update({ identityAssistancePending: true });
      await assert.rejects(list(), { status: 403 });
      assert.equal(
        (await db.doc('niazSponsors/sponsor').get()).data().manageToken,
        'PRIVATE TOKEN'
      );
      const audits = await db
        .collection('auditLog')
        .where('action', '==', 'membership.own_activity_viewed')
        .get();
      assert.ok(audits.size > 0);
      assert.equal(JSON.stringify(audits.docs.map((d) => d.data())).includes('PRIVATE'), false);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
