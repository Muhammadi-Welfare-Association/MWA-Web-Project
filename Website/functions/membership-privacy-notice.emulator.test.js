const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const N = require('./membership-privacy-notice'),
  A = require('./membership-application'),
  S = require('./my-mwa-store'),
  { OWNER_EMAIL } = require('./adminAccess');
const admin = (uid, email = uid + '@example.invalid') => ({
  uid,
  token: {
    uid,
    email,
    name: 'Name ' + uid,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  }
});
test(
  'office-bearers version the privacy notice and each application keeps the one accepted',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-privacy-notice' }, randomUUID()),
      db = getFirestore(app);
    try {
      const actors = {
        president: admin('president'),
        secretary: admin('secretary'),
        treasurer: admin('treasurer'),
        helper: admin('helper'),
        community: admin('community'),
        owner: admin('owner', OWNER_EMAIL)
      };
      for (const [name, office, modules] of [
        ['president', 'president', ['membership-approval']],
        ['secretary', 'secretary', ['membership-admin']],
        ['treasurer', 'treasurer', ['membership-finance']],
        ['helper', '', ['membership-admin']],
        ['community', '', ['membership-community']],
        // Even with an office recorded, the Super Admin account only views.
        ['owner', 'president', []]
      ]) {
        const { uid, token } = actors[name];
        await db.doc('users/' + uid).set({ role: 'admin', email: token.email });
        await db
          .doc('adminAllowlist/' + token.email)
          .set({ uid, membershipOffice: office, modules });
      }
      const first = await N.current(db),
        change = (extra) => ({
          notice: first.notice + '\n\nNew paragraph.',
          agreement: first.agreement,
          ecReference: 'EC meeting 10 December 2026',
          baseVersion: 1,
          ...extra
        });
      assert.equal(first.version, 1);
      assert.match(first.notice, /faith/);
      for (const name of ['helper', 'owner']) {
        assert.equal((await N.list(db, actors[name])).canPublish, false);
        await assert.rejects(N.publish(db, actors[name], change()), { status: 403 });
      }
      await assert.rejects(N.list(db, actors.community), { status: 403 });
      for (const bad of [
        { notice: '  ' },
        { agreement: '' },
        { ecReference: ' ' },
        { notice: 'x'.repeat(4001) },
        { agreement: 'bad\u0007' },
        { notice: first.notice }
      ])
        await assert.rejects(N.publish(db, actors.secretary, change(bad)), { status: 400 });
      // Two officers publishing at once: one wins, the other is told to refresh.
      const race = await Promise.allSettled([
        N.publish(db, actors.president, change()),
        N.publish(db, actors.secretary, change({ notice: 'Another wording.' }))
      ]);
      assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(race.find((r) => r.status === 'rejected').reason.status, 409);
      assert.deepEqual(
        await N.publish(
          db,
          actors.treasurer,
          change({ notice: 'Third wording.\r\n\r\nMore.', baseVersion: 2 })
        ),
        { version: 3 }
      );
      const { versions, canPublish } = await N.list(db, actors.treasurer);
      assert.equal(canPublish, true);
      assert.deepEqual(
        versions.map((v) => v.version),
        [3, 2, 1]
      );
      assert.equal(versions[0].notice, 'Third wording.\n\nMore.');
      assert.equal(versions[0].publishedByName, 'Name treasurer');
      assert.equal(versions[0].ecReference, 'EC meeting 10 December 2026');
      // Applicants receive the wording only.
      assert.deepEqual(Object.keys(await N.current(db)).sort(), ['agreement', 'notice', 'version']);
      const who = {
          uid: 'applicant',
          email: 'applicant@example.invalid',
          mobile: '+61491570156',
          passwordAuthenticated: true
        },
        form = {
          address: { street: '1 Example St', suburb: 'Kemps Creek', postcode: '2178' },
          age: 30,
          nswResidentSince: '2010-01-01',
          previousMember: false,
          expelled: false,
          organisations: [],
          declarations: Object.fromEntries(
            require('./membership-application-form').DECLARATIONS.map((k) => [k, true])
          ),
          signedName: 'Synthetic Applicant'
        },
        submit = (privacy) =>
          A.submit(db, who, {
            pathway: 'assistance_needed',
            referrerMembershipIds: [],
            form,
            privacy
          });
      await S.activate(db, who, {
        privacyAccepted: true,
        profile: {
          firstName: 'Synthetic',
          lastName: 'Applicant',
          email: who.email,
          mobile: who.mobile,
          suburb: 'Kemps Creek'
        }
      });
      for (const missing of [undefined, { version: 3 }, { version: 3, accepted: 'yes' }])
        await assert.rejects(submit(missing), { status: 400, message: /privacy notice/ });
      await assert.rejects(submit({ version: 2, accepted: true }), {
        status: 409,
        message: /notice has changed/
      });
      assert.equal((await db.collection('membershipApplications').get()).size, 0);
      const { applicationId } = await submit({ version: 3, accepted: true }),
        saved = async () =>
          (await db.doc('membershipApplications/' + applicationId).get()).data().privacy,
        before = await saved();
      assert.equal(before.version, 3);
      assert.ok(Number.isFinite(Date.parse(before.acceptedAt)));
      await N.publish(db, actors.secretary, change({ notice: 'Fourth wording.', baseVersion: 3 }));
      assert.deepEqual(await saved(), before);
    } finally {
      await deleteApp(app);
    }
  }
);
