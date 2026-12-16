const test = require('node:test'),
  assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  { HttpsError } = require('firebase-functions/v2/https');
const { resolveAdmin } = require('./moduleAccess'),
  Store = require('./community-store');
test(
  'protected financial office assignment and live revocation preserve ordinary membership access',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-office' }, 'office-' + randomUUID()),
      db = getFirestore(app),
      owner = 'admin@muhammadiwelfare.org.au',
      email = 'office@example.invalid';
    const token = (uid, address) => ({
        uid,
        email: address,
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }),
      ownerAuth = { uid: 'owner', token: token('owner', owner) },
      memberAuth = { uid: 'office', token: token('office', email) };
    const requireAdmin = async (auth, module) => {
      const actor = await resolveAdmin(db, auth.uid, auth.token, module);
      if (!actor) throw new HttpsError('permission-denied', 'Denied');
      return actor;
    };
    const f = require('../../Centralised Calendar/functions/teamPermissions').register({
      db,
      HttpsError,
      onCall: (opts, fn) => fn,
      requireAdmin
    });
    try {
      await db.doc('users/owner').set({ role: 'admin', email: owner });
      await db.doc('users/office').set({ role: 'admin', email, membershipOffice: 'president' });
      await db.doc('adminAllowlist/' + email).set({
        uid: 'office',
        email,
        displayName: 'President',
        modules: [
          'membership-admin',
          'membership-community',
          'tools-automation',
          'membership-finance',
          'membership-export'
        ],
        permissionsRevision: 1
      });
      assert.equal(await resolveAdmin(db, 'office', memberAuth.token, 'membership-finance'), null);
      assert.ok(await resolveAdmin(db, 'office', memberAuth.token, 'membership-admin'));
      const change = {
        email,
        modules: [
          'membership-admin',
          'membership-community',
          'membership-finance',
          'membership-export'
        ],
        expiryDate: null,
        membershipOffice: 'president',
        revision: 1
      };
      await assert.rejects(f.setAdminModules({ auth: memberAuth, data: change }), {
        code: 'permission-denied'
      });
      await f.setAdminModules({ auth: ownerAuth, data: change });
      let actor = {
        ...(await resolveAdmin(db, 'office', memberAuth.token)),
        token: memberAuth.token
      };
      await Store.requireAccess(db, actor, ['membership-finance', 'membership-export']);
      for (const office of ['secretary', 'treasurer']) {
        const data = (await db.doc('adminAllowlist/' + email).get()).data();
        await f.setAdminModules({
          auth: ownerAuth,
          data: { ...change, membershipOffice: office, revision: data.permissionsRevision }
        });
        assert.ok(await resolveAdmin(db, 'office', memberAuth.token, 'membership-finance'));
      }
      const data = (await db.doc('adminAllowlist/' + email).get()).data();
      await f.setAdminModules({
        auth: ownerAuth,
        data: {
          ...change,
          membershipOffice: '',
          modules: ['membership-admin', 'membership-community'],
          revision: data.permissionsRevision
        }
      });
      await assert.rejects(
        db.runTransaction((tx) =>
          Store.requireAccess(db, actor, ['membership-finance', 'membership-export'], tx)
        ),
        { status: 403 }
      );
      assert.ok(await resolveAdmin(db, 'office', memberAuth.token, 'membership-admin'));
      assert.ok(await resolveAdmin(db, 'office', memberAuth.token, 'membership-community'));
      assert.ok(await resolveAdmin(db, 'owner', ownerAuth.token, 'membership-finance'));
      assert.ok(await resolveAdmin(db, 'owner', ownerAuth.token, 'membership-export'));
      const logs = await db
        .collection('auditLog')
        .where('action', '==', 'admin.permissions_changed')
        .get();
      assert.equal(logs.size, 4);
      assert.ok(logs.docs.every((row) => row.data().diff.membershipOffice));
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
