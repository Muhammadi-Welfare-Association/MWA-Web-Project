const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const L = require('./membership-application-lifecycle'),
  A = require('./membership-application'),
  S = require('./my-mwa-store');
const DAY = 86400000;
const form = {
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
};
async function person(db, uid, mobile) {
  const who = {
    uid,
    email: uid + '@example.invalid',
    mobile,
    passwordAuthenticated: true
  };
  await S.activate(db, who, {
    privacyAccepted: true,
    profile: {
      firstName: 'Synthetic',
      lastName: uid,
      email: who.email,
      mobile,
      suburb: 'Kemps Creek'
    }
  });
  return who;
}
test(
  'applicants save a draft, withdraw before the decision, and apply again within the limits',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-application-lifecycle' }, randomUUID()),
      db = getFirestore(app),
      before = process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED;
    process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED = 'true';
    try {
      const who = await person(db, 'applicant', '+61491570156'),
        other = await person(db, 'neighbour', '+61491570157'),
        submit = () =>
          A.submit(db, who, {
            pathway: 'assistance_needed',
            referrerMembershipIds: [],
            form,
            privacy: { version: 1, accepted: true }
          }),
        session = () => S.session(db, who),
        personId = (await session()).personId;

      // Drafts: saved only on request, private to the person, and deleted after 90 days.
      assert.deepEqual(await L.getDraft(db, who), { draft: null });
      const saved = await L.saveDraft(db, who, {
        pathway: 'one_known',
        fields: { street: '1 Example St', age: 30, signedName: '' },
        previousMember: true,
        referees: [{ membershipId: 'synthetic-member', label: 'Referee · 0001' }],
        declarations: ['adult', 'not-a-declaration'],
        organisations: [{ name: 'Club' }]
      });
      const { draft } = await L.getDraft(db, who);
      assert.equal(draft.pathway, 'one_known');
      assert.equal(draft.fields.street, '1 Example St');
      assert.equal(draft.fields.age, '30');
      assert.deepEqual(draft.declarations, ['adult']);
      assert.equal(draft.referees[0].label, 'Referee · 0001');
      assert.equal(draft.expiresOn, saved.expiresOn);
      assert.equal(draft.uid, undefined);
      assert.deepEqual(await L.getDraft(db, other), { draft: null });
      assert.deepEqual(await L.getDraft(db, who, { now: Date.now() + 91 * DAY }), { draft: null });
      for (const bad of [
        { fields: { street: 'x'.repeat(161) } },
        { referees: [{ membershipId: '../bad' }] },
        { organisations: [{}, {}, {}, {}] }
      ])
        await assert.rejects(L.saveDraft(db, who, bad), { status: 400 });

      // Applying removes the draft; only the applicant can withdraw, and only once it is open.
      const first = await submit();
      assert.equal((await L.draftRef(db, personId).get()).exists, false);
      let mine = await session();
      assert.equal(mine.application.canWithdraw, true);
      assert.equal(mine.application.applicationId, first.applicationId);
      await assert.rejects(L.saveDraft(db, who, {}), { status: 409 });
      await assert.rejects(L.withdraw(db, other, { applicationId: first.applicationId }), {
        status: 404
      });
      await assert.rejects(
        L.withdraw(db, who, { applicationId: first.applicationId, reason: 'x'.repeat(501) }),
        { status: 400 }
      );
      assert.equal((await submit()).replayed, true);
      assert.deepEqual(
        await L.withdraw(db, who, { applicationId: first.applicationId, reason: 'Moving away' }),
        { applicationId: first.applicationId, state: 'withdrawn', replayed: false }
      );
      assert.equal(
        (await L.withdraw(db, who, { applicationId: first.applicationId })).replayed,
        true
      );
      const stored = (await db.doc('membershipApplications/' + first.applicationId).get()).data();
      assert.equal(stored.state, 'withdrawn');
      assert.equal(stored.withdrawal.reason, 'Moving away');
      const emails = await db
        .collection('_membershipApplicantEmails')
        .where('applicationId', '==', first.applicationId)
        .get();
      assert.ok(emails.docs.some((d) => d.data().kind === 'withdrawn'));
      mine = await session();
      assert.equal(mine.action, 'apply');
      assert.equal(mine.application.state, 'withdrawn');
      assert.equal(mine.application.reapply.allowed, true);
      assert.equal(mine.application.canWithdraw, false);

      // Applying again keeps the earlier application as history.
      const second = await submit();
      assert.notEqual(second.applicationId, first.applicationId);
      assert.deepEqual(
        (await db.doc('membershipApplications/' + second.applicationId).get())
          .data()
          .earlier.map((e) => [e.applicationId, e.state]),
        [[first.applicationId, 'withdrawn']]
      );
      await L.withdraw(db, who, { applicationId: second.applicationId });
      const third = await submit();
      await L.withdraw(db, who, { applicationId: third.applicationId });
      // A third withdrawal within 12 months: the next application needs the Secretary.
      await assert.rejects(submit(), { status: 409, message: /Membership Secretary/ });
      mine = await session();
      assert.equal(mine.action, 'track-application');
      assert.equal(mine.application.reapply.reason, 'withdrawal-limit');
      await assert.rejects(L.saveDraft(db, who, {}), { status: 409 });

      // A refusal: apply again 12 months after the EC decision, not before.
      const refused = await person(db, 'refused', '+61491570158'),
        refusedSubmit = () =>
          A.submit(db, refused, {
            pathway: 'assistance_needed',
            referrerMembershipIds: [],
            form,
            privacy: { version: 1, accepted: true }
          }),
        r = await refusedSubmit(),
        refusedPerson = (await S.session(db, refused)).personId,
        today = require('./membership-meeting').sydneyToday();
      await db.doc('membershipApplications/' + r.applicationId).update({ state: 'rejected' });
      await db
        .doc('_membershipApplicantIndex/' + refusedPerson)
        .set({ applicationId: r.applicationId, state: 'rejected', decidedOn: today });
      await assert.rejects(L.withdraw(db, refused, { applicationId: r.applicationId }), {
        status: 409,
        message: /already been decided/
      });
      await assert.rejects(refusedSubmit(), {
        status: 409,
        message: new RegExp('apply again from ' + L.oneYearAfter(today))
      });
      const waiting = await S.session(db, refused);
      assert.equal(waiting.application.reapply.from, L.oneYearAfter(today));
      await db
        .doc('_membershipApplicantIndex/' + refusedPerson)
        .update({ decidedOn: '2025-01-01' });
      assert.equal((await refusedSubmit()).replayed, false);

      // Withdrawn applications are deleted two years later; newer ones stay.
      await db
        .doc('membershipApplications/' + first.applicationId)
        .update({ withdrawnAt: new Date(Date.now() - 731 * DAY).toISOString() });
      assert.equal((await L.cleanup(db)).deleted, 1);
      assert.equal(
        (await db.doc('membershipApplications/' + first.applicationId).get()).exists,
        false
      );
      assert.equal(
        (await db.doc('membershipApplications/' + second.applicationId).get()).exists,
        true
      );
      assert.equal(
        (
          await db
            .collection('_membershipApplicantEmails')
            .where('applicationId', '==', first.applicationId)
            .get()
        ).size,
        0
      );
    } finally {
      if (before === undefined) delete process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED;
      else process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED = before;
      await deleteApp(app);
    }
  }
);
