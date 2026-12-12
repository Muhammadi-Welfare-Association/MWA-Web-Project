const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore');
const Inventory = require('./community-source-inventory'),
  M = require('./community-identity');
test(
  'native source discovery is bounded, private, conservative and read-only with current intersected grants',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-source-inventory' },
        'inventory-' + randomUUID()
      ),
      db = getFirestore(app);
    const actor = {
        uid: 'synthetic-reviewer',
        token: {
          email: 'reviewer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      grant = db.doc('adminAllowlist/' + actor.token.email),
      all = ['membership-community', 'niaz', 'donations', 'membership-finance', 'events-bookings'];
    const list = (kind = 'niaz-sponsor', after = '') =>
      Inventory.list(db, actor, { kind, after }, { enabled: true });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await grant.set({ uid: actor.uid, membershipOffice: 'secretary', modules: all });
      await db.doc('_communityState/identity').set({ generation: 0 });
      await db.doc('communityPeople/person').set({
        profile: {
          firstName: 'Synthetic',
          lastName: 'Individual',
          email: 'same@example.invalid'
        },
        revision: 1
      });
      for (let i = 0; i < 26; i++)
        await db.doc('niazSponsors/source-' + String(i).padStart(2, '0')).set({
          name: 'Synthetic Individual',
          email: 'same@example.invalid',
          phone: '0412345000',
          notes: 'PRIVATE NOTE',
          manageToken: 'PRIVATE TOKEN'
        });
      await assert.rejects(Inventory.list(db, actor, { kind: 'niaz-sponsor' }), { status: 503 });
      for (const kind of ['__proto__', [], ['niaz-sponsor'], 'unknown'])
        await assert.rejects(Inventory.list(db, actor, { kind }, { enabled: true }), {
          status: 400
        });
      const first = await list();
      assert.equal(first.items.length, 25);
      assert.equal(first.next, 'source-24');
      assert.equal(first.items[0].candidates[0].personId, 'person');
      assert.equal(first.items[0].candidates[0].nameMatches, true);
      const encoded = JSON.stringify(first);
      assert.equal(encoded.includes('PRIVATE'), false);
      assert.equal(encoded.includes('manageToken'), false);
      const second = await list('niaz-sponsor', first.next);
      assert.equal(second.items.length, 1);
      assert.equal(second.next, null);
      assert.equal(second.items[0].sourceId, 'source-25');
      assert.equal((await db.collection('_communitySourceLinks').get()).size, 0);
      assert.equal((await db.doc('communityPeople/person').get()).data().revision, 1);
      await db
        .doc('_communitySourceLinks/' + M.hash(['niaz-sponsor', 'source-00', 'sponsor']))
        .set({ personId: 'person', status: 'revoked' });
      assert.equal((await list()).items[0].association.status, 'revoked');
      await db
        .doc('niazEOIs/eoi')
        .set({ sponsorId: 'source-00', applicantName: 'Different Person', notes: 'PRIVATE EOI' });
      const held = (await list('niaz-eoi')).items[0];
      assert.ok(held.hold);
      assert.equal(held.contact, null);
      assert.equal(held.candidates.length, 0);
      await db.doc('events/event').set({
        contactName: 'Synthetic Individual',
        contactEmail: 'different@example.invalid',
        contactPhone: '',
        description: 'PRIVATE EVENT'
      });
      assert.equal(
        (await list('event-contact')).items[0].candidates.length,
        0,
        'name alone never proposes an identity'
      );
      await db.doc('_stripeSandboxDonations/donation').set({
        name: 'Synthetic Individual',
        originalEmail: 'same@example.invalid',
        email: 'sandbox-recipient@example.invalid',
        mobile: '0412345000',
        amount: 99999,
        status: 'paid',
        stripeSessionId: 'PRIVATE SESSION'
      });
      const donation = (await list('sandbox-donation')).items[0];
      assert.equal(donation.contact.email, 'same@example.invalid');
      assert.equal(donation.sandbox, true);
      assert.equal(JSON.stringify(donation).includes('99999'), false);
      await grant.update({ modules: ['membership-community'] });
      await assert.rejects(list(), { status: 403 });
      await grant.update({ modules: ['niaz'] });
      await assert.rejects(list(), { status: 403 });
      await grant.update({ modules: all, membershipOffice: 'president' });
      await grant.update({ modules: all.filter((p) => p !== 'membership-finance') });
      await assert.rejects(list('sandbox-donation'), { status: 403 });
      await grant.update({ modules: all, membershipOffice: '' });
      await assert.rejects(list('sandbox-donation'), { status: 403 });
      await grant.update({ modules: all, membershipOffice: 'secretary' });
      // Exercise a real native query followed by grant revocation before its result is released.
      const wrapped = new Proxy(db, {
        get(target, key) {
          if (key === 'collection')
            return (name) => {
              const collection = target.collection(name);
              if (name !== 'niazSponsors') return collection;
              return { orderBy: (field) => wrap(collection.orderBy(field)) };
            };
          const value = target[key];
          return typeof value === 'function' ? value.bind(target) : value;
        }
      });
      function wrap(query) {
        return {
          startAfter: (value) => wrap(query.startAfter(value)),
          limit: (value) => wrap(query.limit(value)),
          get: async () => {
            const snap = await query.get();
            await grant.update({ modules: ['membership-community'] });
            return snap;
          }
        };
      }
      await assert.rejects(
        Inventory.list(wrapped, actor, { kind: 'niaz-sponsor' }, { enabled: true }),
        { status: 403 }
      );
      await grant.update({ modules: all });
      const batch = db.batch();
      for (let i = 0; i < 21; i++)
        batch.set(db.doc('communityPeople/shared-' + i), {
          profile: { firstName: 'Different', lastName: String(i), email: 'same@example.invalid' }
        });
      await batch.commit();
      const crowded = (await list()).items[0];
      assert.ok(crowded.hold);
      assert.equal(crowded.candidates.length, 0);
      // Above the canonical completeness limit, explicitly refuse every page.
      for (let start = 0; start < 5000; start += 500) {
        const fill = db.batch();
        for (let i = start; i < Math.min(start + 500, 5000); i++)
          fill.set(db.doc('communityPeople/bounded-' + i), {
            profile: { firstName: 'Synthetic', lastName: String(i) }
          });
        await fill.commit();
      }
      await assert.rejects(list(), { status: 422 });
      const audits = await db.collection('auditLog').get();
      assert.ok(audits.size > 0);
      assert.equal(
        JSON.stringify(audits.docs.map((d) => d.data())).includes('@example.invalid'),
        false
      );
      assert.equal(
        (await db.doc('niazSponsors/source-00').get()).data().manageToken,
        'PRIVATE TOKEN'
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
