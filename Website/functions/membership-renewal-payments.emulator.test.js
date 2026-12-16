const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  B = require('./membership-renewal-billing'),
  R = require('./membership-renewal-payments'),
  P = require('./membership-payment-store'),
  S = require('./membership-stripe'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence'),
  Model = require('./my-mwa-model'),
  Policy = require('./membership-eligibility-model'),
  N = require('./membership-notifications'),
  Events = require('./membership-payment-events'),
  Receipts = require('./membership-receipts');
test(
  'verified annual renewal payments preserve early rights, roll over once and retain original tenure and payment history',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const previousFlag = process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED;
    process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED = 'true';
    const app = initializeApp(
        { projectId: 'demo-mwa-renewal-payments' },
        'renewal-pay-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-04-01T01:00:00Z'),
      boundary = Date.parse('2027-06-30T14:00:00Z'),
      actor = {
        uid: 'treasurer',
        token: {
          uid: 'treasurer',
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    async function seed(name, { historical = false } = {}) {
      const membershipId = 'm-' + name,
        personId = 'p-' + name,
        uid = 'u-' + name,
        priorId = E.hash([membershipId, 2026]),
        joinedAt = historical ? '2026-01-01' : '2026-07-01T02:00:00Z',
        member = {
          membershipId,
          personId,
          membershipNumber: '000-' + name,
          category: 'ordinary',
          status: 'active',
          admissionDecisionId: 'admission-' + name,
          currentPeriodId: priorId,
          joinedAt
        },
        prior = {
          periodId: priorId,
          membershipId,
          personId,
          startDate: '2026-07-01',
          endDate: '2027-06-30',
          feeSnapshot: F.quote('ordinary', 2026, 'new-member'),
          expectedCents: 14000,
          verifiedPaidCents: 14000,
          paymentStatus: 'verified'
        },
        admission = {
          state: 'approved',
          category: 'ordinary',
          admissionType: historical
            ? 'reviewed-historical-admission'
            : 'ordinary-payment-activation',
          membershipId,
          personId,
          paymentVerified: true,
          periodId: priorId,
          createdAt: historical ? '2026-12-12T02:00:00Z' : joinedAt
        };
      await db.doc('memberships/' + membershipId).set(member);
      await db.doc('membershipPeriods/' + priorId).set(prior);
      await db.doc('_membershipDecisions/' + member.admissionDecisionId).set(admission);
      await db
        .doc('communityPeople/' + personId)
        .set({ personId, profile: { firstName: 'Synthetic', lastName: name } });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId });
      await db.doc('_membershipNumbers/' + E.hash(member.membershipNumber)).set({ membershipId });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid });
      const account = {
        uid,
        personId,
        status: 'active',
        verifiedContacts: { email: uid + '@example.invalid' }
      };
      await db.doc('_communityAccountLinks/' + uid).set(account);
      const preview = await B.preview(db, actor, { membershipId }, { now }),
        bill = await B.issue(
          db,
          actor,
          {
            membershipId,
            proposalHash: preview.proposalHash,
            reviewed: true,
            notes: 'Verified annual renewal.',
            requestId: randomUUID()
          },
          { now, enabled: true }
        );
      return {
        membershipId,
        personId,
        uid,
        member,
        prior,
        admission,
        account,
        bill,
        who: { uid, email: account.verifiedContacts.email, passwordAuthenticated: true }
      };
    }
    const manual = (c, reference = 'receipt-' + c.membershipId) => ({
      applicationId: R.key(c.bill.periodId),
      requestId: randomUUID(),
      revision: 0,
      paymentVerified: true,
      receipts: [
        {
          method: 'cash',
          reference,
          receivedDate: '2027-04-01',
          sourceTotal: '140.00',
          allocation: '140.00'
        }
      ]
    });
    function session(c, checkout) {
      const metadata = {
          integration: S.TAG,
          applicationId: checkout.applicationId,
          attemptId: checkout.attemptId,
          feeHash: checkout.feeHash
        },
        pi = 'pi_' + c.uid;
      return {
        id: 'cs_' + c.uid,
        livemode: false,
        mode: 'payment',
        metadata,
        client_reference_id: checkout.applicationId,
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
            id: 'ch_' + c.uid,
            livemode: false,
            paid: true,
            captured: true,
            currency: 'aud',
            amount: 14000,
            payment_intent: pi
          }
        }
      };
    }
    async function stripe(c) {
      const fee = (await db.doc('membershipPeriods/' + c.bill.periodId).get()).data().feeSnapshot,
        checkout = {
          target: 'renewal',
          applicationId: R.key(c.bill.periodId),
          periodId: c.bill.periodId,
          uid: c.uid,
          attemptId: 'attempt-' + c.uid,
          feeHash: E.hash(fee),
          totalCents: 14000,
          annualFeeCents: 14000,
          joiningFeeCents: 0,
          periodLabel: '2027-2028',
          sessionId: 'cs_' + c.uid,
          status: 'open',
          mode: 'test',
          createdAt: new Date(now).toISOString()
        };
      await db.doc('_membershipStripeCheckouts/' + checkout.applicationId).set(checkout);
      return { checkout, session: session(c, checkout) };
    }
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-finance'], membershipOffice: 'treasurer' });
      const c = await seed('manual'),
        value = manual(c);
      assert.equal((await R.owned(db, c.who, { now })).periodId, c.bill.periodId);
      await assert.rejects(R.owned(db, { ...c.who, uid: 'someone-else' }, { now }), {
        status: 403
      });
      const queued = await N.prepare(db, { enabled: true, now });
      assert.equal(queued.queued, 1);
      process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED = 'true';
      const result = await Promise.all([
        P.verifyManual(db, actor, value, { enabled: true, now }),
        P.verifyManual(db, actor, value, { enabled: true, now })
      ]);
      delete process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED;
      // A payment an officer records twice by accident still creates one receipt, for the member only.
      const receipts = await db.collection('_membershipReceipts').get();
      assert.equal(receipts.size, 1);
      assert.equal(receipts.docs[0].data().amountCents, 14000);
      assert.equal(receipts.docs[0].data().payer, null);
      const mailed = [];
      await Receipts.deliver(db, receipts.docs[0].id, {
        now,
        send: async (_, m) => {
          mailed.push(m);
          return { gmailId: 'manual' };
        }
      });
      assert.equal(mailed.length, 1);
      assert.match(mailed[0].body, /Payment method: Cash/);
      assert.doesNotMatch(mailed[0].body, /Paid by|receipt-/);
      assert.equal(
        result.every((r) => r.paymentVerified && !r.activated && r.status === 'renewal-paid-ahead'),
        true
      );
      assert.equal(result.filter((r) => r.replayed).length, 1);
      assert.deepEqual((await db.doc('memberships/' + c.membershipId).get()).data(), c.member);
      assert.deepEqual(
        (await db.doc('membershipPeriods/' + c.prior.periodId).get()).data(),
        c.prior
      );
      assert.deepEqual((await db.doc('_communityAccountLinks/' + c.uid).get()).data(), c.account);
      assert.equal(
        (await R.status(db, c.who, { ...c.member, id: c.membershipId }, { now })).data.status,
        'paid-ahead'
      );
      assert.equal(
        Model.membershipProjection(
          { ...c.member, id: c.membershipId },
          c.admission,
          c.personId,
          c.prior,
          now
        ).financialStatus,
        'paid-current-period'
      );
      const job = (await db.collection('_membershipNotificationOutbox').get()).docs[0];
      const suppressed = await N.deliver(db, job.id, {
        enabled: true,
        now,
        send: async () => {
          throw Error('Paid renewals must not send.');
        },
        lookupUser: async () => {
          throw Error('Paid renewals need no contact lookup.');
        }
      });
      assert.equal(suppressed.reason, 'paid');
      await assert.rejects(R.rollover(db, c.bill.periodId, { now: boundary - 1 }), { status: 409 });
      const rolled = await Promise.all([
        R.rollover(db, c.bill.periodId, { now: boundary }),
        R.rollover(db, c.bill.periodId, { now: boundary })
      ]);
      assert.equal(rolled.filter((v) => v.replayed).length, 1);
      const member = (await db.doc('memberships/' + c.membershipId).get()).data(),
        period = (await db.doc('membershipPeriods/' + c.bill.periodId).get()).data(),
        decision = (
          await db.doc('_membershipDecisions/' + member.admissionDecisionId).get()
        ).data();
      assert.equal(member.currentPeriodId, c.bill.periodId);
      assert.equal(member.joinedAt, c.member.joinedAt);
      assert.equal(decision.ordinaryTenureStart, c.member.joinedAt);
      assert.equal(decision.originalAdmissionDecisionId, c.member.admissionDecisionId);
      assert.equal(
        Model.membershipProjection(
          { ...member, id: c.membershipId },
          decision,
          c.personId,
          period,
          boundary
        ).financialStatus,
        'paid-current-period'
      );
      const tags = Policy.assessment({
        record: { ...member, id: c.membershipId },
        decision,
        admitted: true,
        financialCurrent: true,
        now: boundary
      });
      assert.equal(tags.officeHolding.eligibleFrom, '2028-07-01');
      assert.notEqual(tags.voting.status, 'eligible');
      assert.equal((await R.rolloverRun(db, { enabled: true, now: boundary })).activated, 0);
      const sc = await seed('stripe'),
        sp = await stripe(sc);
      await assert.rejects(P.verifyManual(db, actor, manual(sc), { enabled: true, now }), {
        status: 409
      });
      const paid = await S.fulfill(db, sp.checkout.applicationId, sp.session, sp.checkout, {
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal(paid.paymentVerified, true);
      assert.equal(paid.activated, false);
      assert.deepEqual((await db.doc('memberships/' + sc.membershipId).get()).data(), sc.member);
      assert.equal(
        (
          await S.fulfill(db, sp.checkout.applicationId, sp.session, sp.checkout, {
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).replayed,
        true
      );
      const after = await S.fulfill(db, sp.checkout.applicationId, sp.session, sp.checkout, {
        mode: 'test',
        allowTestActivation: true,
        now: boundary
      });
      assert.equal(after.activated, true);
      assert.equal(after.status, 'active');
      sp.session.payment_intent.latest_charge.amount_refunded = 100;
      assert.equal(
        (
          await S.fulfill(db, sp.checkout.applicationId, sp.session, sp.checkout, {
            mode: 'test',
            allowTestActivation: true,
            now: boundary
          })
        ).status,
        'payment-review-required'
      );
      assert.equal(
        (await db.doc('membershipPeriods/' + sc.bill.periodId).get()).data()
          .financialReviewRequired,
        true
      );
      const created = await seed('checkout'),
        attemptKeys = [];
      let captured,
        lose = true,
        completed = null;
      const checkoutSdk = {
        checkout: {
          sessions: {
            create: async (parameters, options) => {
              attemptKeys.push(options.idempotencyKey);
              captured = parameters;
              if (lose) {
                lose = false;
                throw Error('Synthetic lost creation response.');
              }
              return {
                id: 'cs_created_' + created.uid,
                livemode: false,
                mode: 'payment',
                metadata: parameters.metadata,
                client_reference_id: parameters.client_reference_id,
                currency: 'aud',
                amount_total: 14000,
                amount_subtotal: 14000,
                status: 'open',
                payment_status: 'unpaid',
                payment_intent: null,
                url: 'https://checkout.stripe.com/c/pay/synthetic-renewal'
              };
            },
            retrieve: async () => completed
          }
        }
      };
      await assert.rejects(
        S.checkout(db, created.who, checkoutSdk, {
          enabled: true,
          renewal: true,
          mode: 'test',
          allowTestActivation: true,
          now
        }),
        /Synthetic lost/
      );
      const checkoutReady = await S.checkout(db, created.who, checkoutSdk, {
        enabled: true,
        renewal: true,
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal(checkoutReady.status, 'checkout-ready');
      assert.equal(attemptKeys.length, 2);
      assert.equal(attemptKeys[0], attemptKeys[1]);
      assert.equal(captured.line_items.length, 1);
      assert.equal(captured.line_items[0].price_data.unit_amount, 14000);
      const createdCheckout = (
        await db.doc('_membershipStripeCheckouts/' + R.key(created.bill.periodId)).get()
      ).data();
      assert.equal(createdCheckout.target, 'renewal');
      assert.equal(createdCheckout.uid, created.uid);
      completed = session(created, createdCheckout);
      completed.id = createdCheckout.sessionId;
      const sdk = new (require('stripe'))('sk_test_local_mock_only'),
        secret = 'whsec_synthetic_renewal_only',
        payload = JSON.stringify({
          id: 'evt_renewal_signed',
          type: 'checkout.session.completed',
          livemode: false,
          data: { object: { id: completed.id, email: 'PRIVATE-PAYLOAD-OMITTED@example.invalid' } }
        }),
        signature = sdk.webhooks.generateTestHeaderString({ payload, secret }),
        req = { method: 'POST', rawBody: Buffer.from(payload), get: () => signature },
        response = () => ({
          code: 200,
          set() {},
          status(n) {
            this.code = n;
            return this;
          },
          json(v) {
            this.value = v;
            return this;
          },
          end() {
            return this;
          }
        });
      for (let i = 0; i < 2; i++) {
        const res = response();
        await Events.webhook(req, res, { db, stripe: sdk, secret, enabled: true });
        assert.equal(res.code, 200);
      }
      const eventRef = db.doc('_membershipStripeEvents/evt_renewal_signed');
      assert.equal(
        JSON.stringify((await eventRef.get()).data()).includes('PRIVATE-PAYLOAD'),
        false
      );
      await Events.processEvent(db, checkoutSdk, eventRef, {
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal((await eventRef.get()).data().status, 'complete');
      assert.equal(
        (await db.doc('membershipPeriods/' + created.bill.periodId).get()).data().verifiedPaidCents,
        14000
      );
      assert.deepEqual(
        (await db.doc('memberships/' + created.membershipId).get()).data(),
        created.member
      );
      assert.equal(
        (
          await S.reconcileOwner(db, created.who, checkoutSdk, {
            renewal: true,
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).replayed,
        true
      );
      const paidSession = completed;
      completed = { ...paidSession, status: 'open', payment_status: 'unpaid' };
      const refresh = await S.checkout(db, created.who, checkoutSdk, {
        enabled: true,
        renewal: true,
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal(refresh.status, 'payment-verification-refresh-required');
      assert.equal(refresh.url, undefined);
      assert.equal(
        (await db.doc('_membershipStripeCheckouts/' + createdCheckout.applicationId).get()).data()
          .status,
        'settled'
      );
      completed = paidSession;
      const held = await seed('held'),
        hp = manual(held);
      await P.verifyManual(db, actor, hp, { enabled: true, now });
      const heldPeriod = (await db.doc('membershipPeriods/' + held.bill.periodId).get()).data(),
        allocation = (
          await db.doc('_membershipPaymentAllocations/' + heldPeriod.allocationIds[0]).get()
        ).data();
      await db
        .doc('_membershipPaymentReferences/' + allocation.referenceId)
        .update({ financialReviewRequired: true });
      await assert.rejects(R.rollover(db, held.bill.periodId, { now: boundary }), { status: 409 });
      assert.deepEqual(
        (await db.doc('memberships/' + held.membershipId).get()).data(),
        held.member
      );
      const late = await seed('lapsed');
      await assert.rejects(
        P.verifyManual(
          db,
          actor,
          {
            ...manual(late),
            receipts: [{ ...manual(late).receipts[0], receivedDate: '2027-10-01' }]
          },
          { enabled: true, now: Date.parse('2027-10-01T01:00:00Z') }
        ),
        { status: 409 }
      );
      const suspended = await seed('suspended');
      await db.doc('memberships/' + suspended.membershipId).update({ status: 'suspended' });
      await assert.rejects(
        P.verifyManual(db, actor, manual(suspended), {
          enabled: true,
          now: Date.parse('2027-08-01T01:00:00Z')
        }),
        { status: 409 }
      );
      const suspensionId = 'fee-suspension';
      await db.doc('_membershipDecisions/' + suspensionId).set({
        state: 'suspended',
        reason: 'annual-fee-nonpayment',
        category: 'ordinary',
        membershipId: suspended.membershipId,
        personId: suspended.personId,
        overduePeriodId: suspended.bill.periodId,
        previousAdmissionDecisionId: suspended.member.admissionDecisionId,
        effectiveDate: '2027-08-01'
      });
      await db
        .doc('memberships/' + suspended.membershipId)
        .update({ suspensionDecisionId: suspensionId });
      assert.equal(
        (
          await P.verifyManual(db, actor, manual(suspended), {
            enabled: true,
            now: Date.parse('2027-08-01T01:00:00Z')
          })
        ).activated,
        true
      );
      const historic = await seed('historic', { historical: true }),
        review = {
          reviewId: 'historic-date-proof',
          membershipId: historic.membershipId,
          personId: historic.personId,
          admissionDecisionId: historic.member.admissionDecisionId,
          ordinaryMemberSince: '2026-01-01',
          ordinaryTenureVerified: true,
          allMoneyDuePaid: true,
          goodStandingConfirmed: true,
          goodStandingSince: '2026-01-01',
          sourceDigest: E.hash({ source: 'synthetic register' }),
          sourceReference: 'Original register verified',
          notes: 'Private historical date verification',
          reviewedBy: 'previous-officer',
          reviewedAt: new Date(now).toISOString(),
          asOfDate: '2027-04-01',
          validUntil: Policy.endOfSydneyDay(now)
        };
      await db.doc('_membershipEligibilityReviews/' + historic.membershipId).set(review);
      await db.doc('_membershipEligibilityHistory/' + review.reviewId).set(review);
      await P.verifyManual(db, actor, manual(historic), { enabled: true, now });
      await R.rollover(db, historic.bill.periodId, { now: boundary });
      const hm = (await db.doc('memberships/' + historic.membershipId).get()).data(),
        hd = (await db.doc('_membershipDecisions/' + hm.admissionDecisionId).get()).data();
      assert.equal(hd.ordinaryTenureStart, '2026-01-01');
      assert.equal(hd.tenureReviewId, review.reviewId);
      const ht = Policy.assessment({
        record: { ...hm, id: historic.membershipId },
        decision: hd,
        admitted: true,
        financialCurrent: true,
        now: boundary
      });
      assert.equal(ht.officeHolding.eligibleFrom, '2028-01-01');
      assert.notEqual(ht.voting.status, 'eligible');
      const cross = await seed('cross-payment'),
        cp = await stripe(cross);
      await db
        .doc('_membershipStripeCheckouts/' + cp.checkout.applicationId)
        .update({ status: 'processing' });
      const ceaseId = 'ceased-cross',
        requestId = 'reinstate-cross',
        lapsedNow = Date.parse('2027-10-01T01:00:00Z');
      await db.doc('_membershipDecisions/' + ceaseId).set({
        state: 'ceased',
        reason: 'annual-fee-nonpayment',
        category: 'ordinary',
        membershipId: cross.membershipId,
        personId: cross.personId,
        previousAdmissionDecisionId: cross.member.admissionDecisionId,
        overduePeriodId: cross.bill.periodId,
        effectiveDate: '2027-10-01'
      });
      await db
        .doc('memberships/' + cross.membershipId)
        .update({ status: 'ceased', admissionDecisionId: ceaseId });
      await db.doc('membershipReinstatements/' + requestId).set({
        requestId,
        membershipId: cross.membershipId,
        applicantPersonId: cross.personId,
        applicantUid: cross.uid,
        cessationDecisionId: ceaseId,
        originalAdmissionDecisionId: cross.member.admissionDecisionId,
        explanation: 'Requested reinstatement with existing account and receipt review.',
        state: 'awaiting_dues_assessment',
        revision: 1,
        createdAt: new Date(lapsedNow).toISOString()
      });
      await assert.rejects(
        require('./membership-reinstatement').preview(
          db,
          actor,
          { requestId, revision: 1 },
          { now: lapsedNow }
        ),
        /Reconcile the existing annual renewal checkout/
      );
      const duplicate = await seed('duplicate');
      await db
        .doc('memberships/duplicate-shadow')
        .set({ ...duplicate.member, membershipId: 'duplicate-shadow' });
      await assert.rejects(
        P.verifyManual(db, actor, manual(duplicate), { enabled: true, now }),
        /duplicate membership identities/
      );
      const dc = await db.runTransaction((tx) => N.context(db, tx, duplicate.bill.periodId, now));
      assert.equal(dc.reason, 'identity-review-required');
      const nonzero = await seed('daily-fee'),
        dailyVersion = {
          ...F.Policy.baseline,
          versionId: 'daily-future',
          effectiveFromYear: 2027,
          dailyLateFeeCents: 100,
          lateFeeNotice: {
            minimumCalendarMonths: 6,
            dailyRateCents: 100,
            firstApplicableYear: 2027,
            notifiedOn: '2026-12-01',
            sourceReference: 'Synthetic member notice evidence',
            verifiedBy: 'treasurer',
            verifiedAt: '2026-12-01T01:00:00Z'
          }
        },
        dailySnapshot = F.quote('ordinary', 2027, 'renewal', [dailyVersion]);
      await db.doc('_membershipFeeVersions/daily-future').set(dailyVersion);
      const oldDaily = (await db.doc('membershipPeriods/' + nonzero.bill.periodId).get()).data();
      await db
        .doc('membershipPeriods/' + nonzero.bill.periodId)
        .update({ feeSnapshot: dailySnapshot });
      await db
        .doc('_membershipDecisions/' + oldDaily.billingDecisionId)
        .update({ feeSnapshot: dailySnapshot });
      const savedDaily = (await db.doc('membershipPeriods/' + nonzero.bill.periodId).get()).data();
      await assert.rejects(
        P.verifyManual(
          db,
          actor,
          {
            ...manual(nonzero),
            receipts: [{ ...manual(nonzero).receipts[0], receivedDate: '2027-08-01' }]
          },
          { enabled: true, now: Date.parse('2027-08-01T01:00:00Z') }
        ),
        /Daily late-fee collection/
      );
      assert.deepEqual(
        (await db.doc('membershipPeriods/' + nonzero.bill.periodId).get()).data(),
        savedDaily
      );
      const disabled = await seed('disabled');
      process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED = 'false';
      await assert.rejects(P.verifyManual(db, actor, manual(disabled), { enabled: true, now }), {
        status: 503
      });
      assert.deepEqual(await R.rolloverRun(null), { disabled: true });
      process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED = 'true';
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(P.verifyManual(db, actor, manual(disabled), { enabled: true, now }), {
        status: 403
      });
      assert.equal((await db.collection('membershipApplications').get()).size, 0);
    } finally {
      delete process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED;
      previousFlag === undefined
        ? delete process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED
        : (process.env.MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED = previousFlag);
      await db.terminate();
      await deleteApp(app);
    }
  }
);
