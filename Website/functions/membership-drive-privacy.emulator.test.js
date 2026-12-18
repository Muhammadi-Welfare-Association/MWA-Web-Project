'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  D = require('./membership-drive'),
  X = require('./membership-export'),
  M = require('./community-identity');
test(
  'recruitment suppresses community-only shared/protected/foreign contacts and refuses changed recipients after real XLSX encoding',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 180000 },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-drive-privacy' },
        'drive-privacy-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-01-01T01:00:00Z'),
      email = 'prospect@example.invalid',
      actor = {
        uid: 'secretary',
        token: {
          email: 'secretary@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      grants = ['membership-drive', 'membership-export'],
      grant = db.doc('adminAllowlist/' + actor.token.email),
      person = db.doc('communityPeople/p'),
      head = db.doc('membershipRecruitment/p'),
      consent = {
        personId: 'p',
        revision: 0,
        operationId: 'initial-consent',
        action: 'consent',
        consentStatus: 'consented',
        consentOn: '2027-01-01',
        sourceReference: 'PRIVATE CONSENT EVIDENCE',
        adultVerified: true,
        channels: ['email']
      },
      exportInput = {
        scope: 'outreach',
        confirmed: true,
        purpose: 'Approved private recruitment review'
      },
      opts = { now, enabled: true },
      list = () => D.list(db, actor, '', { now }),
      outreach = () => D.outreach(db, actor, { now }),
      profile = { firstName: '=Literal Name', lastName: 'Prospect', email },
      shared = db.doc('communityPeople/outside-case');
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await grant.set({ uid: actor.uid, membershipOffice: 'secretary', modules: grants });
      await person.set({ personId: 'p', revision: 1, profile });
      await D.save(db, actor, consent, opts);
      assert.equal((await list()).items[0].contactAllowed, true);
      await shared.set({ profile: { email } });
      assert.equal((await list()).items[0].contactAllowed, false);
      assert.doesNotMatch(JSON.stringify(await list()), /prospect@example/);
      assert.equal((await outreach()).items.length, 0);
      assert.equal((await D.report(db, actor, { now })).reviewRequired, 1);
      await assert.rejects(
        D.save(
          db,
          actor,
          {
            personId: 'p',
            revision: 1,
            operationId: 'blocked-progress',
            action: 'progress',
            stage: 'interested',
            notes: 'No contact should occur'
          },
          opts
        ),
        { status: 409 }
      );
      await shared.delete();
      const hash = M.hash(['email', email]),
        index = db.doc('_communityContactIndex/' + hash),
        login = db.doc('_communityLoginIdentifiers/' + hash);
      for (const bad of [
        { personIds: ['p', 'foreign'] },
        { personIds: ['foreign'] },
        { personIds: 'p' },
        { personIds: ['p', 'p'] }
      ]) {
        await index.set(bad);
        assert.equal((await list()).items[0].contactAllowed, false);
        assert.equal((await outreach()).items.length, 0);
      }
      await index.set({ personIds: ['p'] });
      assert.equal((await list()).items[0].contactAllowed, true);
      await login.set({ uid: 'foreign', personId: 'p' });
      assert.equal((await list()).items[0].contactAllowed, false);
      await login.delete();
      const protectedRef = db.doc('adminAllowlist/' + email);
      await protectedRef.set({ uid: 'protected' });
      assert.equal((await list()).items[0].contactAllowed, false);
      await protectedRef.delete();
      const good = await X.generate(db, actor, exportInput, opts),
        Excel = require('exceljs'),
        book = new Excel.Workbook();
      await book.xlsx.load(Buffer.from(good.base64, 'base64'));
      const sheet = book.getWorksheet('Consenting Outreach');
      assert.equal(sheet.getCell('B2').value, '=Literal Name');
      assert.equal(sheet.getCell('D2').value, email);
      assert.equal(sheet.getCell('B2').type, Excel.ValueType.String);
      assert.doesNotMatch(JSON.stringify(good.counts), /PRIVATE|prospect@example/);
      const originalHead = (await head.get()).data();
      async function rejectedAfterEncode(change, restore, status = 409) {
        let encoded = false;
        await assert.rejects(
          X.generate(db, actor, exportInput, {
            ...opts,
            encode: async (...args) => {
              const result = await X.workbook(...args);
              encoded = true;
              await change();
              return result;
            }
          }),
          { status }
        );
        assert.equal(encoded, true);
        await restore();
      }
      await rejectedAfterEncode(
        () =>
          D.save(
            db,
            actor,
            {
              ...consent,
              revision: 1,
              operationId: 'race-optout',
              consentStatus: 'opted-out',
              channels: [],
              adultVerified: false
            },
            opts
          ),
        () => head.set(originalHead)
      );
      await rejectedAfterEncode(
        () => person.update({ 'profile.email': 'changed@example.invalid' }),
        () => person.set({ personId: 'p', revision: 1, profile })
      );
      await rejectedAfterEncode(
        () => shared.set({ profile: { email } }),
        () => shared.delete()
      );
      await rejectedAfterEncode(
        () => login.set({ personId: 'foreign', uid: 'foreign' }),
        () => login.delete()
      );
      await rejectedAfterEncode(
        () => protectedRef.set({ uid: 'protected' }),
        () => protectedRef.delete()
      );
      await rejectedAfterEncode(
        () =>
          db.doc('memberships/member').set({
            personId: 'p',
            category: 'ordinary',
            status: 'active',
            admissionDecisionId: 'unreviewed'
          }),
        () => db.doc('memberships/member').delete()
      );
      await rejectedAfterEncode(
        () => grant.update({ modules: ['membership-drive'] }),
        () => grant.update({ modules: grants }),
        403
      );
      const audit = await db
        .collection('auditLog')
        .where('action', '==', 'membership.export_generated')
        .get();
      assert.equal(audit.size, 1);
      assert.doesNotMatch(
        JSON.stringify(audit.docs.map((d) => d.data())),
        /PRIVATE|prospect@example|base64/
      );
      // Never return a partial canonical contact review; opt-out still records beyond the bound.
      for (let offset = 0; offset < 5000; offset += 400) {
        const batch = db.batch();
        for (let n = offset; n < Math.min(offset + 400, 5000); n++)
          batch.set(db.doc('communityPeople/extra-' + String(n).padStart(4, '0')), {
            profile: { firstName: 'Synthetic' }
          });
        await batch.commit();
      }
      await assert.rejects(list(), { status: 422 });
      await assert.rejects(outreach(), { status: 422 });
      await D.save(
        db,
        actor,
        {
          ...consent,
          revision: 1,
          operationId: 'large-inventory-optout',
          consentStatus: 'opted-out',
          channels: [],
          adultVerified: false
        },
        opts
      );
      assert.equal((await head.get()).data().consentStatus, 'opted-out');
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
