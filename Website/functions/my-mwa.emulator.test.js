const test = require('node:test'),
  assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const S = require('./my-mwa-store'),
  A = require('./membership-application'),
  R = require('./membership-review');
const Meeting = require('./membership-meeting');
const profile = (name = 'Test') => ({ firstName: name, lastName: 'Synthetic', suburb: 'Test' });
test(
  'verified registration, assisted collisions, three referral pathways and approval preserve one account',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-portal' }, 'portal-' + randomUUID()),
      db = getFirestore(app);
    const who = (n) => ({
        uid: 'user-' + n,
        email: `user-${n}@example.invalid`,
        // Distinct synthetic mobile per name: both contacts are needed before applying.
        mobile:
          '+6149' +
          String(parseInt(require('./community-identity').hash(n).slice(0, 10), 16) % 1e7).padStart(
            7,
            '0'
          ),
        passwordAuthenticated: true
      }),
      activate = (n) => S.activate(db, who(n), { privacyAccepted: true, profile: profile(n) });
    const actor = {
      uid: 'secretary',
      token: {
        uid: 'secretary',
        email: 'secretary@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }
    };
    const approver = {
      uid: 'approver',
      token: {
        uid: 'approver',
        email: 'approver@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }
    };
    async function seedMember(name) {
      const w = who(name);
      await activate(name);
      const person = (await db.doc('_communityAccountLinks/' + w.uid).get()).data().personId,
        id = 'member-' + name,
        decision = 'admit-' + name,
        record = {
          category: 'ordinary',
          personId: person,
          membershipNumber: 'M-' + name,
          status: 'approved',
          admissionDecisionId: decision
        };
      await db.doc('memberships/' + id).set(record);
      await db
        .doc('_membershipDecisions/' + decision)
        .set({ state: 'approved', category: 'ordinary', personId: person, membershipId: id });
      await db.doc('_membershipReferrerSearch/' + id).set({
        personId: person,
        tokens: A.searchTokens(record, { ...profile(name), email: w.email })
      });
      return id;
    }
    const form = {
      address: { street: '1 PRIVATE-STREET', suburb: 'Kemps Creek', postcode: '2178' },
      age: 40,
      nswResidentSince: '2010-01-01',
      previousMember: false,
      expelled: true,
      expulsionReason: 'PRIVATE-EXPULSION',
      organisations: [],
      declarations: Object.fromEntries(
        require('./membership-application-form').DECLARATIONS.map((key) => [key, true])
      ),
      signedName: 'Synthetic Person'
    };
    const ec = { ecResolutionDate: Meeting.sydneyToday(), ecResolutionReference: 'EC-TEST-1' };
    async function current(id) {
      return (await db.doc('membershipApplications/' + id).get()).data();
    }
    async function change(id, slot, ref, status, attested = false) {
      const a = await current(id);
      return R.referral(db, actor, {
        applicationId: id,
        revision: a.revision,
        slot,
        referrerMembershipId: ref,
        status,
        notes: 'Secretary checked the nomination under MWA rules.',
        eligibilityAttested: attested
      });
    }
    async function meet(id, action = 'record') {
      const a = await current(id);
      return R.meeting(db, actor, {
        applicationId: id,
        revision: a.revision,
        action,
        attested: true,
        meetingDate: Meeting.sydneyToday(),
        notes: 'Secretary met applicant personally at MWA.'
      });
    }
    try {
      await db.doc('users/secretary').set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, membershipOffice: 'secretary', modules: ['membership-admin'] });
      await db.doc('users/approver').set({ role: 'admin', email: approver.token.email });
      await db
        .doc('adminAllowlist/' + approver.token.email)
        .set({ uid: approver.uid, modules: ['membership-approval'] });
      const same = await Promise.all([activate('new'), activate('new')]);
      assert.equal(
        same.every((r) => r.accountStatus === 'active'),
        true
      );
      const originalLink = (await db.doc('_communityAccountLinks/user-new').get()).data();
      assert.equal((await db.collection('communityPeople').get()).size, 1);
      const initial = await S.session(db, who('new'));
      assert.equal(initial.kind, 'non-member');
      assert.equal(initial.membership, undefined);
      assert.deepEqual(initial.benefits, []);
      const collision = await S.activate(
        db,
        { uid: 'different', email: who('new').email, mobile: '' },
        { privacyAccepted: true, profile: profile('Other') }
      );
      assert.equal(collision.accountStatus, 'assisted-review');
      assert.equal(
        (await S.session(db, { uid: 'different', email: who('new').email, mobile: '' })).profile,
        undefined
      );
      assert.equal((await db.collection('communityPeople').get()).size, 1);
      const refs = [await seedMember('one'), await seedMember('two'), await seedMember('three')];
      await assert.rejects(
        A.submit(db, who('new'), {
          privacy: { version: 1, accepted: true },
          category: 'honorary',
          pathway: 'assistance_needed',
          referrerMembershipIds: [],
          form
        }),
        { status: 400 }
      );
      await assert.rejects(
        A.submit(db, who('new'), {
          privacy: { version: 1, accepted: true },
          pathway: 'assistance_needed',
          referrerMembershipIds: [],
          form: { ...form, age: 17 }
        }),
        { status: 400 }
      );
      assert.equal((await db.collection('membershipApplications').get()).size, 0);
      const unverifiedLink = db.doc('_communityAccountLinks/user-new');
      for (const missing of ['email', 'mobile']) {
        await unverifiedLink.update({ ['verifiedContacts.' + missing]: '' });
        await assert.rejects(
          A.submit(db, who('new'), {
            privacy: { version: 1, accepted: true },
            pathway: 'assistance_needed',
            referrerMembershipIds: [],
            form
          }),
          { status: 409, message: /both your email and your mobile/ }
        );
        await unverifiedLink.update({ ['verifiedContacts.' + missing]: who('new')[missing] });
      }
      assert.equal((await db.collection('membershipApplications').get()).size, 0);
      const zero = await A.submit(db, who('new'), {
        privacy: { version: 1, accepted: true },
        pathway: 'assistance_needed',
        referrerMembershipIds: [],
        form
      });
      assert.equal(zero.state, 'referral_assistance_required');
      const again = await A.submit(db, who('new'), {
        privacy: { version: 1, accepted: true },
        pathway: 'assistance_needed',
        referrerMembershipIds: [],
        form
      });
      assert.equal(again.applicationId, zero.applicationId);
      const first = await current(zero.applicationId);
      await assert.rejects(
        R.decide(db, actor, {
          ...ec,
          applicationId: zero.applicationId,
          revision: first.revision,
          decision: 'approve',
          membershipNumber: '0007',
          reason: 'Approved'
        }),
        { status: 409 }
      );
      await assert.rejects(
        R.referral(db, approver, {
          applicationId: zero.applicationId,
          revision: first.revision,
          slot: 1,
          referrerMembershipId: refs[0],
          status: 'pending',
          notes: 'Not Secretary'
        }),
        { status: 403 }
      );
      await assert.rejects(change(zero.applicationId, 1, refs[0], 'pending'), { status: 409 });
      await assert.rejects(
        R.meeting(db, approver, {
          applicationId: zero.applicationId,
          revision: first.revision,
          action: 'record',
          attested: true,
          meetingDate: Meeting.sydneyToday(),
          notes: 'Not Secretary'
        }),
        { status: 403 }
      );
      await assert.rejects(
        R.meeting(db, actor, {
          applicationId: zero.applicationId,
          revision: first.revision,
          action: 'record',
          attested: false,
          meetingDate: Meeting.sydneyToday(),
          notes: 'Not attested'
        }),
        { status: 400 }
      );
      assert.equal((await S.session(db, who('new'))).application.inPersonReviewRequired, true);
      await meet(zero.applicationId);
      assert.equal((await S.session(db, who('new'))).application.inPersonReviewRequired, false);
      assert.equal((await S.session(db, who('new'))).application.secretaryMeeting, undefined);
      const refereeSearch = await R.findReferees(db, actor, {
        applicationId: zero.applicationId,
        query: 'one'
      });
      assert.equal(refereeSearch.items.length, 1);
      assert.match(refereeSearch.items[0].label, /one Synthetic/);
      assert.equal(refereeSearch.items[0].email, undefined);
      await change(zero.applicationId, 1, refs[0], 'pending');
      await change(zero.applicationId, 1, refs[0], 'verified', true);
      await change(zero.applicationId, 2, refs[1], 'pending');
      await assert.rejects(change(zero.applicationId, 2, refs[1], 'verified', false), {
        status: 400
      });
      await change(zero.applicationId, 2, refs[1], 'verified', true);
      assert.equal((await current(zero.applicationId)).state, 'ready_for_approval');
      await assert.rejects(change(zero.applicationId, 1, refs[2], 'verified', true), {
        status: 409
      });
      await change(zero.applicationId, 1, refs[2], 'pending');
      assert.notEqual((await current(zero.applicationId)).state, 'ready_for_approval');
      await change(zero.applicationId, 1, refs[2], 'verified', true);
      await meet(zero.applicationId, 'invalidate');
      assert.equal((await current(zero.applicationId)).state, 'in_person_review_required');
      assert.equal(
        (await current(zero.applicationId)).referrals.every(
          (r) => r.verificationStatus === 'pending'
        ),
        true
      );
      await assert.rejects(change(zero.applicationId, 1, refs[2], 'verified', true), {
        status: 409
      });
      await meet(zero.applicationId);
      await change(zero.applicationId, 1, refs[2], 'verified', true);
      const incomplete = await current(zero.applicationId);
      await assert.rejects(
        R.decide(db, actor, {
          ...ec,
          applicationId: zero.applicationId,
          revision: incomplete.revision,
          decision: 'approve',
          membershipNumber: '0007',
          reason: 'One referee still pending'
        }),
        { status: 409 }
      );
      await change(zero.applicationId, 2, refs[1], 'verified', true);
      const savedMeeting = (await current(zero.applicationId)).secretaryMeeting;
      await db
        .doc('membershipApplications/' + zero.applicationId)
        .update({ secretaryMeeting: null });
      const missingMeeting = await current(zero.applicationId);
      await assert.rejects(
        R.decide(db, actor, {
          ...ec,
          applicationId: zero.applicationId,
          revision: missingMeeting.revision,
          decision: 'approve',
          membershipNumber: '0007',
          reason: 'Must not bypass meeting'
        }),
        { status: 409 }
      );
      await db
        .doc('membershipApplications/' + zero.applicationId)
        .update({ secretaryMeeting: savedMeeting });
      // A legacy/untrusted authority label cannot authorise final admission.
      for (const field of ['meeting', 'referee']) {
        const saved = await current(zero.applicationId);
        const broken =
          field === 'meeting'
            ? {
                secretaryMeeting: {
                  ...saved.secretaryMeeting,
                  recordedAuthority: 'membership-admin'
                }
              }
            : { referrals: saved.referrals.map((r) => ({ ...r, verifiedAuthority: null })) };
        await db.doc('membershipApplications/' + zero.applicationId).update(broken);
        await assert.rejects(
          R.decide(db, actor, {
            ...ec,
            applicationId: zero.applicationId,
            revision: saved.revision,
            decision: 'approve',
            membershipNumber: '0007',
            reason: 'Untrusted authority must hold'
          }),
          { status: 409 }
        );
        await db
          .doc('membershipApplications/' + zero.applicationId)
          .update({ secretaryMeeting: saved.secretaryMeeting, referrals: saved.referrals });
      }
      const meetingHistory = await db
        .doc('membershipApplications/' + zero.applicationId)
        .collection('history')
        .where('action', '==', 'secretary-meeting-reviewed')
        .get();
      assert.ok(
        meetingHistory.docs.some((d) =>
          d.data().previousReferrals?.every((r) => r.verificationStatus === 'verified')
        )
      );
      const ready = await current(zero.applicationId),
        decision = {
          ...ec,
          applicationId: zero.applicationId,
          revision: ready.revision,
          decision: 'approve',
          membershipNumber: '0007',
          reason: 'Authorised admission; no financial eligibility asserted.'
        };
      // The approval module alone is not an office: it can read the queue but not record EC decisions.
      await assert.rejects(R.decide(db, approver, decision), { status: 403 });
      for (const missing of [
        { ecResolutionDate: '2999-01-01' },
        { ecResolutionDate: '' },
        { ecResolutionReference: ' ' },
        { ecResolutionReference: 'x'.repeat(121) }
      ])
        await assert.rejects(R.decide(db, actor, { ...decision, ...missing }), { status: 400 });
      const result = await R.decide(db, actor, decision);
      assert.equal((await R.decide(db, actor, decision)).membershipId, result.membershipId);
      const member = await S.session(db, who('new'));
      assert.equal(member.kind, 'non-member');
      assert.equal(member.membership, undefined);
      assert.equal(member.application.state, 'approved_pending_payment');
      assert.equal(member.application.paymentDue.totalCents, 14000);
      assert.equal(
        (await db.doc('memberships/' + result.membershipId).get()).data().membershipNumber,
        'MWA-0001'
      );
      assert.equal(
        (await db.doc('_membershipReferrerSearch/' + result.membershipId).get()).exists,
        false
      );
      assert.deepEqual(member.benefits, []);
      assert.equal(member.personId, originalLink.personId);
      assert.deepEqual(
        (await db.doc('_communityAccountLinks/user-new').get()).data(),
        originalLink
      );
      assert.equal(
        (await db.collection('_communityAccountLinks').where('uid', '==', 'user-new').get()).size,
        1
      );
      await activate('one-path');
      await activate('two-path');
      assert.equal(
        (
          await A.submit(db, who('one-path'), {
            privacy: { version: 1, accepted: true },
            pathway: 'one_known',
            referrerMembershipIds: [refs[0]],
            form
          })
        ).state,
        'referral_assistance_required'
      );
      assert.equal(
        (
          await A.submit(db, who('two-path'), {
            privacy: { version: 1, accepted: true },
            pathway: 'two_known',
            referrerMembershipIds: refs.slice(0, 2),
            form
          })
        ).state,
        'pending_referral_verification'
      );
      const indexed = async (name) =>
        (
          await db
            .doc('_membershipApplicantIndex/' + (await S.session(db, who(name))).personId)
            .get()
        ).data();
      const twoPath = (await indexed('two-path')).applicationId;
      assert.equal(
        (await S.session(db, who('two-path'))).application.inPersonReviewRequired,
        false
      );
      // A different nominee cannot be arranged without a meeting.
      await assert.rejects(change(twoPath, 1, refs[2], 'pending'), { status: 409 });
      await change(twoPath, 1, refs[0], 'verified', true);
      const half = await current(twoPath);
      assert.equal(half.state, 'pending_referral_verification');
      await assert.rejects(
        R.decide(db, actor, {
          ...ec,
          applicationId: twoPath,
          revision: half.revision,
          decision: 'approve',
          membershipNumber: '0021',
          reason: 'Only one verified'
        }),
        { status: 409 }
      );
      await change(twoPath, 2, refs[1], 'verified', true);
      const noMeeting = await current(twoPath);
      assert.equal(noMeeting.state, 'ready_for_approval');
      assert.equal(noMeeting.secretaryMeeting, undefined);
      const approveTwo = {
        ...ec,
        applicationId: twoPath,
        revision: noMeeting.revision,
        decision: 'approve',
        membershipNumber: '0021',
        reason: 'EC approved without a meeting'
      };
      // A tampered flag cannot turn an unmet meeting requirement into an approval.
      await db.doc('membershipApplications/' + twoPath).update({ meetingRequired: true });
      await assert.rejects(R.decide(db, actor, approveTwo), { status: 409 });
      await db.doc('membershipApplications/' + twoPath).update({ meetingRequired: false });
      const admitted = await R.decide(db, actor, approveTwo),
        record = (await db.doc('memberships/' + admitted.membershipId).get()).data(),
        ecDecision = (
          await db.doc('_membershipDecisions/' + record.admissionDecisionId).get()
        ).data();
      assert.equal(ecDecision.secretaryMeeting, null);
      assert.equal(ecDecision.recordedAuthority, 'secretary');
      assert.deepEqual(ecDecision.ecResolution, {
        date: ec.ecResolutionDate,
        reference: 'EC-TEST-1'
      });
      // A refusal needs a meeting, and re-verifying the refused nominee does not avoid it.
      await activate('refused-path');
      const refused = (
        await A.submit(db, who('refused-path'), {
          privacy: { version: 1, accepted: true },
          pathway: 'two_known',
          referrerMembershipIds: refs.slice(0, 2),
          form
        })
      ).applicationId;
      await change(refused, 1, refs[0], 'verified', true);
      await change(refused, 2, refs[1], 'not_verified');
      assert.equal((await current(refused)).state, 'in_person_review_required');
      assert.equal(
        (await S.session(db, who('refused-path'))).application.inPersonReviewRequired,
        true
      );
      await assert.rejects(change(refused, 2, refs[1], 'verified', true), { status: 409 });
      await change(refused, 2, refs[1], 'pending');
      assert.equal((await current(refused)).state, 'in_person_review_required');
      await meet(refused);
      await change(refused, 2, refs[2], 'pending');
      await change(refused, 1, refs[0], 'verified', true);
      await change(refused, 2, refs[2], 'verified', true);
      const replaced = await current(refused);
      assert.equal(replaced.state, 'ready_for_approval');
      const rejected = await R.decide(db, actor, {
        ...ec,
        applicationId: refused,
        revision: replaced.revision,
        decision: 'reject',
        reason: 'PRIVATE-REJECTION-NOTE'
      });
      assert.equal(rejected.state, 'rejected');
      assert.equal(
        JSON.stringify(await S.session(db, who('refused-path'))).includes('PRIVATE-REJECTION'),
        false
      );
      // Two officers deciding the same revision: exactly one decision is kept.
      await activate('race-path');
      const race = (
        await A.submit(db, who('race-path'), {
          privacy: { version: 1, accepted: true },
          pathway: 'two_known',
          referrerMembershipIds: refs.slice(0, 2),
          form
        })
      ).applicationId;
      await change(race, 1, refs[0], 'verified', true);
      await change(race, 2, refs[1], 'verified', true);
      const raced = { ...ec, applicationId: race, revision: (await current(race)).revision },
        outcomes = await Promise.allSettled([
          R.decide(db, actor, { ...raced, decision: 'reject', reason: 'First' }),
          R.decide(db, actor, {
            ...raced,
            decision: 'approve',
            membershipNumber: '0022',
            reason: 'Second'
          })
        ]);
      assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
      assert.equal(outcomes.find((o) => o.status === 'rejected').reason.status, 409);
      await activate('bad');
      await assert.rejects(
        A.submit(db, who('bad'), {
          privacy: { version: 1, accepted: true },
          pathway: 'two_known',
          referrerMembershipIds: [refs[0], refs[0]],
          form
        }),
        { status: 400 }
      );
      const found = await A.search(db, who('bad'), 'one');
      assert.equal(found.items.length, 1);
      assert.equal(found.items[0].email, undefined);
      assert.match(found.items[0].label, /number ending/);
      assert.doesNotMatch(found.items[0].label, /Synthetic/);
      const approvalList = await R.list(db, approver);
      assert.ok(approvalList.items.length > 0);
      assert.equal(
        approvalList.items.some((row) => Object.hasOwn(row, 'email')),
        false
      );
      // Form answers stay with Membership Admin officers: not approvers, the applicant view or audit.
      assert.doesNotMatch(JSON.stringify(approvalList), /PRIVATE-STREET|PRIVATE-EXPULSION/);
      assert.equal((await current(zero.applicationId)).applicationForm.age, 40);
      assert.doesNotMatch(
        JSON.stringify(await S.session(db, who('two-path'))),
        /PRIVATE-STREET|PRIVATE-EXPULSION/
      );
      const audits = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify(audits.docs.map((d) => d.data())),
        /PRIVATE-STREET|PRIVATE-EXPULSION/
      );
      assert.equal(
        approvalList.items.some((row) => row.secretaryMeeting?.notes),
        false
      );
      assert.equal(
        (await current(zero.applicationId)).referrals.every((r) => r.referrerNameSnapshot),
        true
      );
      await assert.rejects(R.claims(db, approver), { status: 403 });
      await db.doc('adminAllowlist/' + actor.token.email).set({
        uid: actor.uid,
        membershipOffice: 'secretary',
        modules: ['membership-admin', 'membership-community']
      });
      assert.ok(
        (await R.list(db, actor)).items.some(
          (row) => row.applicationForm?.expulsionReason === 'PRIVATE-EXPULSION'
        )
      );
      const claims = await R.claims(db, actor);
      assert.equal(claims.items.length, 1);
      assert.equal(claims.items[0].status, 'pending');
      const readAudits = await db
        .collection('auditLog')
        .where('action', 'in', ['membership.applications_viewed', 'membership.claim_queue_viewed'])
        .get();
      assert.equal(readAudits.size, 3);
      for (const row of readAudits.docs)
        assert.equal(JSON.stringify(row.data()).includes('@example.invalid'), false);
      const onePath = (
        await db
          .doc('_membershipApplicantIndex/' + (await S.session(db, who('one-path'))).personId)
          .get()
      ).data().applicationId;
      await meet(onePath);
      await change(onePath, 1, refs[0], 'verified', true);
      await change(onePath, 2, refs[1], 'pending');
      await change(onePath, 2, refs[1], 'verified', true);
      const assistance = await S.requestAssistance(db, who('one-path'), { mobile: '0412345099' });
      assert.equal(assistance.status, 'assisted-review');
      assert.equal((await S.session(db, who('one-path'))).identityAssistancePending, true);
      const held = await current(onePath);
      await assert.rejects(
        R.decide(db, actor, {
          ...ec,
          applicationId: onePath,
          revision: held.revision,
          decision: 'approve',
          membershipNumber: '0008',
          reason: 'Held for identity'
        }),
        { status: 409, message: 'Resolve the pending identity assistance before approval.' }
      );
      await db
        .doc('memberships/' + result.membershipId)
        .update({ status: 'active', financial: true, paymentState: 'verified' });
      assert.equal((await S.session(db, who('new'))).canReadMemberDetails, false);
      assert.equal((await S.session(db, who('new'))).application.inPersonReviewRequired, false);
      const ownIndex = db.doc('_membershipApplicantIndex/' + originalLink.personId),
        ownData = (await ownIndex.get()).data();
      await ownIndex.update({ 'paymentDue.privateBankReference': 'PRIVATE-BANK-DATA' });
      assert.equal(
        (await S.session(db, who('new'))).application.paymentDue.privateBankReference,
        undefined
      );
      await db.doc('memberships/' + result.membershipId).update({ status: 'suspended' });
      assert.equal((await S.session(db, who('new'))).canReadMemberDetails, false);
      await assert.rejects(
        S.session(db, { ...who('new'), email: 'other@example.invalid', mobile: '' }),
        {
          status: 403
        }
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
