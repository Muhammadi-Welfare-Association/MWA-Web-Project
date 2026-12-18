'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Drive = require('./membership-drive'),
  C = require('./membership-campaigns'),
  U = require('./membership-unsubscribe'),
  Consent = require('./membership-consent');
const DAY = 86400000;
function officer(uid) {
  return {
    uid,
    token: {
      uid,
      email: uid + '@example.invalid',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    }
  };
}
function response() {
  return {
    headers: {},
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
    status(code) {
      this.code = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    }
  };
}
test(
  'campaigns invite only agreed non-members once, after officer confirmation, and one click stops them',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-campaigns' }, 'camp-' + randomUUID()),
      db = getFirestore(app),
      t0 = Date.parse('2027-01-10T01:00:00Z'),
      at = (days) => ({ now: t0 + days * DAY }),
      secretary = officer('secretary'),
      president = officer('president'),
      viewer = officer('viewer'),
      env = ['MWA_MEMBERSHIP_DRIVE_ENABLED', 'MWA_MEMBERSHIP_DRIVE_SENDING_ENABLED'],
      before = env.map((k) => process.env[k]),
      mail = [],
      send = async (_db, m) => {
        mail.push(m);
      };
    try {
      process.env.MWA_MEMBERSHIP_DRIVE_ENABLED = 'true';
      delete process.env.MWA_MEMBERSHIP_DRIVE_SENDING_ENABLED;
      for (const [o, office, modules] of [
        [secretary, 'secretary', ['membership-drive', 'membership-admin', 'niaz']],
        [president, 'president', ['membership-drive', 'membership-admin']],
        [viewer, null, ['membership-drive']]
      ]) {
        await db.doc('users/' + o.uid).set({ role: 'admin', email: o.token.email });
        await db
          .doc('adminAllowlist/' + o.token.email)
          .set({ uid: o.uid, modules, ...(office ? { membershipOffice: office } : {}) });
      }
      const person = async (id, consent, email = id + '@example.org') => {
        const profile = {
          firstName: id,
          lastName: 'Synthetic',
          email,
          mobile: '',
          suburb: 'Austral'
        };
        await db.doc('communityPeople/' + id).set({ personId: id, profile, revision: 1 });
        if (consent)
          await db.runTransaction(async (tx) => {
            const pre = await Drive.consentReads(db, tx, id, t0);
            Drive.applyConsent(db, tx, id, pre, {
              profile,
              email,
              kind: 'niaz-eoi',
              sourceId: id,
              consent: { version: Consent.version, at: new Date(t0 - DAY).toISOString() },
              label: 'Niaz application'
            });
          });
      };
      for (const id of ['amina', 'bilal', 'changed', 'applicant', 'twin']) await person(id, true);
      await person('quiet', false);
      await person('othertwin', false, 'twin@example.org');
      await db.doc('communityPeople/changed').update({ 'profile.email': 'new@example.org' });
      await db.doc('membershipApplications/open').set({
        applicantPersonId: 'applicant',
        state: 'submitted',
        submittedAt: new Date(t0 - DAY).toISOString()
      });

      // Preview: the applicant is not in the audience; everyone else is counted with a reason.
      const filters = { suburb: 'Austral' };
      assert.deepEqual(
        (({ matched, leftOut, willReceive }) => ({ matched, leftOut, willReceive }))(
          await C.preview(db, secretary, { filters }, at(0))
        ),
        {
          matched: 6,
          leftOut: { 'no-consent': 2, 'contact-changed': 1, 'shared-email': 1 },
          willReceive: 2
        }
      );
      await assert.rejects(C.preview(db, president, { filters }, at(0)), { status: 403 });
      await assert.rejects(C.preview(db, viewer, { filters }, at(0)), { status: 403 });

      const input = { name: 'First campaign', filters, requestId: 'r1' },
        made = await C.prepare(db, secretary, input, at(0));
      assert.equal(made.willReceive, 2);
      assert.equal((await C.prepare(db, secretary, input, at(0))).replayed, true);
      await assert.rejects(C.prepare(db, secretary, { ...input, name: 'Other' }, at(0)), {
        status: 409
      });
      let shown = (await C.list(db, president, at(0))).items[0];
      assert.equal(shown.invite.names.length, 2);
      const seenByViewer = await C.list(db, viewer, at(0));
      assert.equal(seenByViewer.canSend, false);
      assert.doesNotMatch(JSON.stringify(seenByViewer), /Synthetic|example\.org|recipients/);

      const go = {
        campaignId: made.id,
        round: 'invite',
        count: 2,
        preparedAt: shown.invite.preparedAt,
        confirmed: true
      };
      // Switched off: no confirmation and no sending.
      await assert.rejects(C.confirm(db, president, go, at(0)), { status: 503 });
      assert.deepEqual(await C.run(db, { ...at(0), send }), { disabled: true });
      process.env.MWA_MEMBERSHIP_DRIVE_SENDING_ENABLED = 'true';
      await assert.rejects(C.confirm(db, viewer, go, at(0)), { status: 403 });
      await assert.rejects(C.confirm(db, president, { ...go, count: 3 }, at(0)), { status: 409 });
      await assert.rejects(C.confirm(db, president, go, at(8)), { status: 409 });
      assert.deepEqual(await C.confirm(db, president, go, at(0)), { queued: 2, replayed: false });
      assert.equal((await C.confirm(db, president, go, at(0))).replayed, true);

      await C.run(db, { ...at(0), send });
      await C.run(db, { ...at(0), send });
      assert.deepEqual(mail.map((m) => m.to).sort(), ['amina@example.org', 'bilal@example.org']);
      const stage = async (id) =>
        (await Drive.list(db, secretary, '', at(100))).items.find((i) => i.personId === id).stage;
      assert.equal(await stage('amina'), 'invitation-sent');
      // Only a fingerprint of the private link is stored.
      const token = new URL(
        mail.find((m) => m.to.startsWith('amina')).unsubscribeUrl
      ).searchParams.get('t');
      const links = await db.collection('_membershipUnsubscribe').get();
      assert.equal(links.size, 2);
      assert.doesNotMatch(
        JSON.stringify(links.docs.map((d) => [d.id, d.data()])),
        new RegExp(token)
      );

      // No second campaign within 90 days; the reminder waits 14 days.
      await assert.rejects(
        C.prepare(db, secretary, { name: 'Too soon', filters, requestId: 'r2' }, at(30)),
        { status: 409 }
      );
      await assert.rejects(C.reminder(db, secretary, { campaignId: made.id }, at(13)), {
        status: 409
      });

      // Opening the link shows a page that completes it; a plain fetch changes nothing.
      let res = await U.serve(db, { method: 'GET', query: { t: token } }, response(), at(2));
      assert.equal(res.code, 200);
      assert.equal(await stage('amina'), 'invitation-sent');
      res = await U.serve(db, { method: 'POST', query: { t: token } }, response(), at(2));
      assert.equal(res.code, 200);
      assert.match(res.body, /been unsubscribed/);
      assert.equal(await stage('amina'), 'do-not-contact');
      res = await U.serve(db, { method: 'POST', query: { t: token } }, response(), at(3));
      assert.equal(res.code, 200);
      res = await U.serve(db, { method: 'POST', query: { t: 'x'.repeat(43) } }, response(), at(3));
      assert.equal(res.code, 404);

      const again = await C.reminder(db, secretary, { campaignId: made.id }, at(14));
      assert.deepEqual([again.willReceive, again.leftOut], [1, { 'do-not-contact': 1 }]);
      shown = (await C.list(db, secretary, at(14))).items[0];
      await C.confirm(
        db,
        secretary,
        { ...go, round: 'reminder', count: 1, preparedAt: shown.reminder.preparedAt },
        at(14)
      );
      await C.run(db, { ...at(14), send });
      assert.equal(mail.length, 3);
      assert.match(mail[2].subject, /^Reminder/);
      await assert.rejects(C.reminder(db, secretary, { campaignId: made.id }, at(30)), {
        status: 409
      });

      await db.doc('membershipApplications/b').set({
        applicantPersonId: 'bilal',
        state: 'approved',
        submittedAt: new Date(t0 + 20 * DAY).toISOString()
      });
      const report = await C.report(db, viewer, at(21));
      const [c] = report.campaigns;
      assert.deepEqual(
        [c.sent, c.reminders, c.unsubscribed, c.applied, c.admitted, c.appliedRate],
        [2, 1, 1, 1, 1, 0.5]
      );
      assert.equal(report.notFromCampaign.applied, 1);
      assert.equal(report.consentSources['niaz-eoi'].consented > 0, true);
      assert.doesNotMatch(JSON.stringify(report), /Synthetic|example\.org|personId/);

      // Someone who opts out after confirmation is skipped at sending time.
      await person('late', true);
      const second = await C.prepare(
        db,
        secretary,
        { name: 'Second campaign', filters, requestId: 'r3' },
        at(95)
      );
      const list2 = (await C.list(db, secretary, at(95))).items[0];
      await C.confirm(
        db,
        secretary,
        {
          ...go,
          campaignId: second.id,
          count: second.willReceive,
          preparedAt: list2.invite.preparedAt
        },
        at(95)
      );
      await db.runTransaction(async (tx) => {
        const r = (await tx.get(db.doc('membershipRecruitment/late'))).data();
        Drive.applyUnsubscribe(db, tx, 'late', r, { key: 'k', ...at(95) });
      });
      await C.run(db, { ...at(95), send });
      assert.equal(
        mail.some((m) => m.to === 'late@example.org'),
        false
      );
      const skipped = await db
        .doc('_membershipDriveSends/' + M.hash([second.id, 'late', 'invite']))
        .get();
      assert.deepEqual(
        [skipped.data().state, skipped.data().reason],
        ['not-sent', 'do-not-contact']
      );
      const audit = await db.collection('auditLog').get();
      assert.doesNotMatch(JSON.stringify(audit.docs.map((d) => d.data())), /@example\.org/);
    } finally {
      env.forEach((k, i) => {
        if (before[i] === undefined) delete process.env[k];
        else process.env[k] = before[i];
      });
      await db.terminate();
      await deleteApp(app);
    }
  }
);
