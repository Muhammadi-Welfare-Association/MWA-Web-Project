const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const T = require('./membership-test-activation'),
  C = require('./membership-payment-config'),
  S = require('./membership-stripe'),
  F = require('./membership-fees-model'),
  M = require('./community-identity'),
  Evidence = require('./membership-payment-evidence');
test(
  'canonical-ID emulator only activates an exact authorised synthetic checkout and keeps test proof out of benefits/governance',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):[0-9]+$/);
    const app = initializeApp({ projectId: C.PRODUCTION_PROJECT }, 'prelaunch-' + randomUUID()),
      db = getFirestore(app),
      now = Date.now(),
      date = F.sydneyDate(now),
      feeSnapshot = F.quote('ordinary', F.currentYear(now), 'new-member', []);
    async function seed(id) {
      const personId = 'person-' + id,
        uid = 'uid-' + id,
        memberId = 'member-' + id,
        decisionId = 'ec-' + id,
        meeting = {
          status: 'completed',
          method: 'in-person',
          attested: true,
          meetingDate: date,
          notes: 'Secretary knows applicant personally.',
          recordedBy: 'secretary',
          recordedAt: new Date(now).toISOString(),
          revision: 1
        },
        referrals = [1, 2].map((n) => ({
          slot: n,
          referrerMembershipId: 'ref-' + n,
          referrerPersonId: 'refperson-' + n,
          referrerNameSnapshot: 'Referee ' + n,
          referrerCategorySnapshot: 'ordinary',
          verificationStatus: 'verified',
          eligibilityAttested: true,
          verificationNotes: 'Checked constitutional eligibility.',
          verifiedBy: 'secretary',
          verifiedAt: new Date(now).toISOString(),
          meetingRevision: 1
        }));
      const a = {
        category: 'ordinary',
        state: 'approved_pending_payment',
        revision: 5,
        applicantPersonId: personId,
        applicantUid: uid,
        membershipId: memberId,
        feeSnapshot,
        secretaryMeeting: meeting,
        referrals,
        profileSnapshot: { firstName: id, lastName: 'Synthetic' }
      };
      await db.doc('membershipApplications/' + id).set(a);
      await db
        .doc('communityPeople/' + personId)
        .set({ profile: { firstName: id, lastName: 'Synthetic' } });
      await db.doc('memberships/' + memberId).set({
        personId,
        membershipNumber: '000-' + id,
        membershipId: memberId,
        category: 'ordinary',
        status: 'approved_pending_payment',
        applicationId: id,
        admissionDecisionId: decisionId,
        feeSnapshot
      });
      await db.doc('_membershipDecisions/' + decisionId).set({
        state: a.state,
        category: 'ordinary',
        admissionType: 'ordinary-ec-approval',
        personId,
        membershipId: memberId,
        applicationId: id,
        feeSnapshot,
        createdAt: new Date(now).toISOString(),
        secretaryMeeting: Object.fromEntries(
          ['method', 'meetingDate', 'recordedBy', 'recordedAt', 'revision'].map((k) => [
            k,
            meeting[k]
          ])
        ),
        referees: referrals.map((r) => ({
          membershipId: r.referrerMembershipId,
          personId: r.referrerPersonId,
          category: r.referrerCategorySnapshot,
          name: r.referrerNameSnapshot,
          verifiedBy: r.verifiedBy,
          verifiedAt: r.verifiedAt
        }))
      });
      await db.doc('_communityAccountLinks/' + uid).set({
        status: 'active',
        personId,
        uid,
        verifiedContacts: { email: uid + '@example.invalid' }
      });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId: memberId });
      await db.doc('_membershipNumbers/' + M.hash('000-' + id)).set({ membershipId: memberId });
      await db
        .doc('_membershipApplicantIndex/' + personId)
        .set({ applicationId: id, state: a.state });
      return {
        a,
        uid,
        personId,
        memberId,
        who: { uid, email: uid + '@example.invalid', passwordAuthenticated: true }
      };
    }
    function provider(id, attempt, overrides = {}) {
      const metadata = {
          integration: S.TAG,
          applicationId: id,
          attemptId: attempt,
          feeHash: Evidence.hash(feeSnapshot)
        },
        pi = 'pi_' + id;
      return {
        id: 'cs_' + id,
        livemode: false,
        mode: 'payment',
        metadata,
        client_reference_id: id,
        currency: 'aud',
        amount_total: 14000,
        amount_subtotal: 14000,
        status: 'complete',
        payment_status: 'paid',
        payment_intent: {
          id: pi,
          livemode: false,
          status: 'succeeded',
          currency: 'aud',
          amount: 14000,
          amount_received: 14000,
          metadata,
          latest_charge: {
            id: 'ch_' + id,
            livemode: false,
            paid: true,
            captured: true,
            currency: 'aud',
            amount: 14000,
            payment_intent: pi
          }
        },
        ...overrides
      };
    }
    async function stripeSeed(id) {
      const person = await seed(id),
        checkout = {
          applicationId: id,
          uid: person.uid,
          attemptId: 'attempt-' + id,
          feeHash: Evidence.hash(feeSnapshot),
          totalCents: 14000,
          sessionId: 'cs_' + id,
          status: 'open',
          mode: 'test'
        };
      await db.doc('_membershipStripeCheckouts/' + id).set(checkout);
      return { ...person, checkout, session: provider(id, checkout.attemptId) };
    }

    async function authorise(row) {
      const uid = row.uid,
        personId = row.personId,
        membershipId = row.memberId,
        checkout = row.checkout;
      const fixture = {
        schema: 'mwa-synthetic-membership-fixture-v1',
        projectId: C.PRODUCTION_PROJECT,
        active: true,
        synthetic: true,
        uid,
        personId,
        membershipId,
        approvedBy: 'fixture-operator',
        approvedAt: new Date(now - 1000).toISOString(),
        expiresAt: new Date(now + 3600000).toISOString(),
        identityHash: T.identityHash(
          (await db.doc('communityPeople/' + personId).get()).data(),
          (await db.doc('_communityAccountLinks/' + uid).get()).data()
        )
      };
      const fid = T.fixtureId(uid),
        pid = T.permitId(checkout),
        permit = {
          schema: 'mwa-synthetic-membership-permit-v1',
          projectId: C.PRODUCTION_PROJECT,
          active: true,
          uid,
          personId,
          membershipId,
          fixtureId: fid,
          approvedBy: 'fixture-operator',
          approvedAt: fixture.approvedAt,
          expiresAt: fixture.expiresAt,
          target: checkout.target || 'application',
          applicationId: checkout.applicationId,
          attemptId: checkout.attemptId,
          sessionId: checkout.sessionId,
          feeHash: checkout.feeHash,
          totalCents: checkout.totalCents
        };
      await db.doc('_membershipTestFixtures/' + fid).set(fixture);
      await db.doc('_membershipTestActivationPermits/' + pid).set(permit);
      await db.doc('_membershipTestActivationHistory/' + pid).set({ fixture, permit });
      return {
        mode: 'test',
        now,
        prelaunchTestActivation: { projectId: C.PRODUCTION_PROJECT, uids: [uid] }
      };
    }
    try {
      const ordinary = await stripeSeed('prelaunch-ordinary');
      assert.equal(
        (
          await S.fulfill(
            db,
            ordinary.checkout.applicationId,
            ordinary.session,
            ordinary.checkout,
            { mode: 'test', allowTestActivation: true, now }
          )
        ).activated,
        false
      );
      assert.equal(
        (await db.doc('memberships/' + ordinary.memberId).get()).data().status,
        'approved_pending_payment'
      );
      const race = await stripeSeed('prelaunch-race'),
        raceOptions = await authorise(race);
      const runTransaction = db.runTransaction.bind(db);
      let calls = 0;
      db.runTransaction = async (...args) => {
        const result = await runTransaction(...args);
        if (++calls === 1)
          await db
            .doc('_membershipTestActivationPermits/' + T.permitId(race.checkout))
            .update({ active: false });
        return result;
      };
      try {
        assert.equal(
          (
            await S.fulfill(
              db,
              race.checkout.applicationId,
              race.session,
              race.checkout,
              raceOptions
            )
          ).activated,
          false
        );
        assert.equal(
          (
            await db
              .collection('_membershipPaymentAllocations')
              .where('membershipId', '==', race.memberId)
              .get()
          ).size,
          0
        );
      } finally {
        db.runTransaction = runTransaction;
      }
      const row = await stripeSeed('prelaunch-permitted'),
        options = await authorise(row);
      const result = await Promise.all([
        S.fulfill(db, row.checkout.applicationId, row.session, row.checkout, options),
        S.fulfill(db, row.checkout.applicationId, row.session, row.checkout, options)
      ]);
      assert.ok(result.every((v) => v.activated));
      const member = {
        ...(await db.doc('memberships/' + row.memberId).get()).data(),
        id: row.memberId
      };
      assert.equal(member.syntheticTestActivation.testOnly, true);
      await db.runTransaction((tx) =>
        T.recheck(db, tx, member, row.checkout.applicationId, now, options)
      );
      await assert.rejects(
        db.runTransaction((tx) =>
          T.recheck(db, tx, member, row.checkout.applicationId, now + 3600001, options)
        ),
        { status: 409 }
      );
      const ref = (
        await db
          .doc(
            '_membershipPaymentReferences/' +
              Evidence.hash(['stripe', 'test', row.session.payment_intent.id])
          )
          .get()
      ).data();
      assert.equal(ref.syntheticTestActivation.testOnly, true);
      const period = (await db.doc('membershipPeriods/' + member.currentPeriodId).get()).data(),
        decision = (
          await db.doc('_membershipDecisions/' + member.admissionDecisionId).get()
        ).data();
      assert.equal(
        require('./my-mwa-model').membershipProjection(member, decision, row.personId, period, now)
          .financialStatus,
        'test-payment-only'
      );
      assert.equal(
        await require('./membership-benefits').principal(null, null, { record: member }, now),
        false
      );
      assert.deepEqual(
        await require('./membership-benefits').own(db, member, {
          enabled: true,
          who: row.who,
          now
        }),
        []
      );
      const benefits = await db
        .collection('_membershipPaymentAllocations')
        .where('membershipId', '==', row.memberId)
        .get();
      assert.equal(benefits.size, 1);
      const permit = db.doc('_membershipTestActivationPermits/' + T.permitId(row.checkout));
      await permit.update({ active: false });
      // Redelivery after the window closes is a replay of the verified payment: no exception,
      // no review flag on the checkout or the verified period (hosted finding, 14 Dec 2026).
      const replay = await S.fulfill(
        db,
        row.checkout.applicationId,
        row.session,
        row.checkout,
        options
      );
      assert.equal(replay.replayed, true);
      assert.equal(
        (
          await db
            .collection('_membershipPaymentExceptions')
            .where('applicationId', '==', row.checkout.applicationId)
            .get()
        ).size,
        0
      );
      assert.notEqual(
        (await db.doc('_membershipStripeCheckouts/' + row.checkout.applicationId).get()).data()
          .financialReviewRequired,
        true
      );
      assert.notEqual(
        (await db.doc('membershipPeriods/' + member.currentPeriodId).get()).data()
          .financialReviewRequired,
        true
      );
      assert.equal(
        (
          await db
            .collection('_membershipPaymentAllocations')
            .where('membershipId', '==', row.memberId)
            .get()
        ).size,
        1
      );
      // Exercise native source bindings for the other two routes, including wrong-member/target holds.
      for (const target of ['renewal', 'reinstatement']) {
        const r = await stripeSeed('prelaunch-' + target);
        r.checkout.target = target;
        r.checkout.applicationId = (target === 'renewal' ? 'rn_' : 'ri_') + Evidence.hash(target);
        r.checkout.periodId = Evidence.hash('period-' + target);
        await db
          .doc(
            target === 'renewal'
              ? 'membershipPeriods/' + r.checkout.periodId
              : 'membershipReinstatements/' + r.checkout.applicationId.slice(3)
          )
          .set(
            target === 'renewal'
              ? { personId: r.personId, membershipId: r.memberId }
              : { applicantPersonId: r.personId, applicantUid: r.uid, membershipId: r.memberId }
          );
        await db.doc('_membershipStripeCheckouts/' + r.checkout.applicationId).set(r.checkout);
        const o = await authorise(r);
        assert.equal(
          (await db.runTransaction((tx) => T.check(db, tx, r.checkout, o))).testOnly,
          true
        );
        await db.doc('_communityPersonAccounts/' + r.personId).update({ uid: 'other' });
        await assert.rejects(
          db.runTransaction((tx) => T.check(db, tx, r.checkout, o)),
          { status: 409 }
        );
      }
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
