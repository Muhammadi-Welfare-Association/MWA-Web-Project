const test = require('node:test'),
  assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const Secretary = require('./membership-secretary'),
  Review = require('./membership-review'),
  Meeting = require('./membership-meeting'),
  { OWNER_EMAIL } = require('./adminAccess');
test(
  'only a current protected office plus explicit admin grant can verify; module-only and forged offices stay read-only',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-secretary' }, 'secretary-' + randomUUID()),
      db = getFirestore(app);
    const actor = {
      uid: 'synthetic-secretary',
      token: {
        email: 'secretary@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
        membershipOffice: 'secretary'
      }
    };
    const ref = db.doc('adminAllowlist/' + actor.token.email),
      appRef = db.doc('membershipApplications/synthetic-app');
    const meeting = {
      applicationId: 'synthetic-app',
      revision: 1,
      action: 'record',
      attested: true,
      meetingDate: Meeting.sydneyToday(),
      notes: 'Met synthetic applicant personally at MWA.'
    };
    try {
      await db
        .doc('users/' + actor.uid)
        .set({ role: 'admin', email: actor.token.email, membershipOffice: 'secretary' });
      await appRef.set({
        state: 'in_person_review_required',
        revision: 1,
        applicantPersonId: 'synthetic-person',
        profileSnapshot: { firstName: 'Synthetic', email: 'private@example.invalid' },
        referrals: [1, 2].map((slot) => ({ slot, verificationStatus: 'assistance_requested' }))
      });
      for (const entry of [
        { modules: ['membership-admin'] },
        { modules: ['membership-admin'], membershipOffice: 'chairman' },
        { modules: ['membership-approval'], membershipOffice: 'secretary' },
        { membershipOffice: 'secretary' },
        { modules: ['members'], membershipOffice: 'secretary' },
        {
          modules: ['membership-admin'],
          membershipOffice: 'secretary',
          accessExpiresAt: '2000-01-01T00:00:00Z'
        },
        { modules: ['membership-admin'], membershipOffice: 'secretary', uid: 'different-account' }
      ]) {
        await ref.set({ uid: actor.uid, ...entry });
        assert.equal(await Secretary.allowed(db, actor), false);
        await assert.rejects(Review.meeting(db, actor, meeting), { status: 403 });
        await assert.rejects(
          Review.referral(db, actor, {
            applicationId: 'synthetic-app',
            revision: 1,
            slot: 1,
            status: 'assistance_requested',
            notes: 'Arrange assistance.'
          }),
          { status: 403 }
        );
        await assert.rejects(
          Review.findReferees(db, actor, { applicationId: 'synthetic-app', query: 'Synthetic' }),
          { status: 403 }
        );
        if (entry.modules?.includes('membership-admin') && !entry.accessExpiresAt && !entry.uid) {
          const result = await Review.list(db, actor);
          assert.equal(result.secretaryActionsAllowed, false);
          assert.equal(result.items[0].email, 'private@example.invalid');
        }
      }
      await ref.set({
        uid: actor.uid,
        modules: ['membership-admin'],
        membershipOffice: 'secretary'
      });
      assert.equal((await Review.list(db, actor)).secretaryActionsAllowed, true);
      await Review.meeting(db, actor, meeting);
      assert.equal((await appRef.get()).data().secretaryMeeting.recordedAuthority, 'secretary');
      await ref.update({ membershipOffice: '' });
      await assert.rejects(Review.meeting(db, actor, { ...meeting, revision: 2 }), { status: 403 });
      assert.equal((await appRef.get()).data().revision, 2);
      let revision = 2;
      for (const office of ['president', 'treasurer']) {
        await ref.update({ membershipOffice: office });
        assert.equal((await Review.list(db, actor)).secretaryActionsAllowed, true);
        await Review.meeting(db, actor, { ...meeting, revision: revision++ });
        assert.equal((await appRef.get()).data().secretaryMeeting.recordedAuthority, office);
      }
      const owner = {
        uid: 'synthetic-owner',
        token: {
          email: OWNER_EMAIL,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
      await db.doc('users/' + owner.uid).set({ role: 'admin', email: OWNER_EMAIL });
      assert.equal(await Secretary.authority(db, owner), 'super-admin');
      await Review.meeting(db, owner, { ...meeting, revision });
      assert.equal((await appRef.get()).data().secretaryMeeting.recordedAuthority, 'super-admin');
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
