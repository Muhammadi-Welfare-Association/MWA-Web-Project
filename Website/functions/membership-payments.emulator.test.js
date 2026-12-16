const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const Evidence = require('./membership-payment-evidence');
const P = require('./membership-payment-store'),
  S = require('./membership-stripe'),
  F = require('./membership-fees-model'),
  M = require('./community-identity'),
  Portal = require('./my-mwa-store'),
  Events = require('./membership-payment-events');
test(
  'manual and signed asynchronous Stripe payments activate once, retain UID, and fail closed on conflicts',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-payments' }, 'payments-' + randomUUID()),
      db = getFirestore(app),
      now = Date.now(),
      date = F.sydneyDate(now),
      feeSnapshot = F.quote('ordinary', F.currentYear(now), 'new-member', []);
    const actor = {
      uid: 'treasurer',
      token: {
        uid: 'treasurer',
        email: 'treasurer@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }
    };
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
    function input(id, reference = 'receipt-' + id, sourceTotal = '140.00') {
      return {
        applicationId: id,
        revision: 5,
        requestId: 'request-' + id,
        paymentVerified: true,
        receipts: [
          { method: 'cash', reference, receivedDate: date, sourceTotal, allocation: '140.00' }
        ]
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
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-finance'], membershipOffice: 'treasurer' });
      const first = await seed('manual-one'),
        before = (await db.doc('_communityAccountLinks/' + first.uid).get()).data();
      await assert.rejects(
        P.verifyManual(db, actor, input('manual-one'), { enabled: false, now }),
        { status: 503 }
      );
      for (const method of ['cheque', 'stripe', 'toString', undefined]) {
        const refused = input('manual-one');
        refused.receipts[0].method = method;
        await assert.rejects(P.verifyManual(db, actor, refused, { enabled: true, now }), {
          status: 400
        });
      }
      const split = input('manual-one');
      split.receipts[0].sourceTotal = '40.00';
      split.receipts[0].allocation = '40.00';
      split.receipts.push({
        method: 'bank-transfer',
        reference: 'terminal-0001',
        receivedDate: date,
        sourceTotal: '130.00',
        allocation: '100.00'
      });
      process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED = 'true';
      const result = await Promise.all([
        P.verifyManual(db, actor, split, { enabled: true, now }),
        P.verifyManual(db, actor, split, { enabled: true, now })
      ]);
      assert.equal(
        result.every((r) => r.activated),
        true
      );
      delete process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED;
      const joining = (await db.collection('_membershipReceipts').get()).docs.map((d) => d.data());
      assert.equal(joining.length, 1);
      assert.equal(joining[0].kind, 'joining');
      assert.equal(joining[0].amountCents, 14000);
      assert.equal(joining[0].payer, null);
      assert.equal((await db.collection('membershipPeriods').get()).size, 1);
      assert.deepEqual((await db.doc('_communityAccountLinks/' + first.uid).get()).data(), before);
      const own = await Portal.session(db, first.who);
      assert.equal(own.kind, 'member');
      assert.equal(own.financialStatus, 'paid-current-period');
      assert.equal(own.personId, first.personId);
      assert.deepEqual(own.benefits, []);
      await seed('shared-one');
      await seed('shared-two');
      await seed('shared-three');
      await P.verifyManual(db, actor, input('shared-one', 'family-return-310', '310.00'), {
        enabled: true,
        now
      });
      const Return = require('./membership-excess-returns'),
        returnValue = {
          referenceId: Evidence.hash(['manual', 'cash', 'FAMILY-RETURN-310']),
          amount: '30.00',
          reason: 'overpayment',
          returnedOn: date,
          returnReference: 'return-family',
          sourceReference: 'Independent synthetic accounts evidence',
          authorityReference: 'Recorded synthetic authority',
          notes: 'Verified actual return of excess to original payer'
        };
      const returnPreview = await Return.preview(db, actor, returnValue, { now });
      await Return.record(
        db,
        actor,
        {
          ...returnValue,
          reviewToken: returnPreview.reviewToken,
          operationId: 'family-excess-return',
          confirmed: true,
          paymentReturned: true,
          originalPayerVerified: true,
          unallocatedFundsVerified: true
        },
        { now, enabled: true }
      );
      await assert.rejects(
        Return.preview(
          db,
          actor,
          {
            ...returnValue,
            referenceId: Evidence.hash(['manual', 'bank-transfer', 'TERMINAL-0001']),
            returnReference: ' RETURN-FAMILY ',
            amount: '30.00'
          },
          { now }
        ),
        { status: 409 }
      );
      await P.verifyManual(db, actor, input('shared-two', 'family-return-310', '310.00'), {
        enabled: true,
        now
      });
      assert.equal(
        (await db.doc('_membershipPaymentReferences/' + returnValue.referenceId).get()).data()
          .returnedExcessCents,
        3000
      );
      await assert.rejects(
        P.verifyManual(db, actor, input('shared-three', 'family-return-310', '310.00'), {
          enabled: true,
          now
        }),
        { status: 409 }
      );
      const Duplicate = require('./membership-duplicate-receipts'),
        separate = {
          method: 'cash',
          primaryMethod: 'cash',
          reference: 'reserved-duplicate',
          primaryReference: 'family-return-310',
          sourceTotal: '140.00',
          receivedDate: date,
          sourceReference: 'Independent actual received-funds record',
          authorityReference: 'Approved authority',
          notes: 'Separate duplicate reserved for return'
        },
        separatePreview = await Duplicate.preview(db, actor, separate, { now });
      await Duplicate.certify(
        db,
        actor,
        {
          ...separate,
          reviewToken: separatePreview.reviewToken,
          operationId: randomUUID(),
          confirmed: true,
          fundsReceivedVerified: true,
          originalPayerVerified: true,
          duplicatePurposeVerified: true
        },
        { now, enabled: true }
      );
      await assert.rejects(
        P.verifyManual(db, actor, input('shared-three', 'reserved-duplicate', '140.00'), {
          now,
          enabled: true
        }),
        { status: 409 }
      );
      assert.equal(
        (await db.doc('_membershipPaymentReferences/' + separatePreview.referenceId).get()).data()
          .allocatedCents,
        0
      );
      const held = await seed('identity-held');
      await db
        .doc('_communityAccountLinks/' + held.uid)
        .update({ identityAssistancePending: true });
      await assert.rejects(
        P.verifyManual(db, actor, input('identity-held'), { enabled: true, now }),
        { status: 409 }
      );
      await seed('missing-referee');
      await db.doc('membershipApplications/missing-referee').update({ referrals: [] });
      await assert.rejects(
        P.verifyManual(db, actor, input('missing-referee'), { enabled: true, now }),
        { status: 409 }
      );
      await seed('short');
      const short = input('short');
      short.receipts[0].allocation = '139.00';
      await assert.rejects(P.verifyManual(db, actor, short, { enabled: true, now }), {
        status: 400
      });
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(P.verifyManual(db, actor, input('short'), { enabled: true, now }), {
        status: 403
      });
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: 'treasurer' });
      const stripe = await stripeSeed('stripe-one');
      await assert.rejects(P.verifyManual(db, actor, input('stripe-one'), { enabled: true, now }), {
        status: 409
      });
      await assert.rejects(
        S.checkout(db, { ...stripe.who, uid: 'other' }, null, { enabled: true, now }),
        { status: 403 }
      );
      const sdk = { checkout: { sessions: { retrieve: async () => stripe.session } } },
        ref = db.doc('_membershipStripeEvents/evt_success'),
        provider = new (require('stripe'))('sk_test_local_mock_only'),
        payload = JSON.stringify({
          id: 'evt_success',
          type: 'checkout.session.completed',
          livemode: false,
          data: { object: { id: stripe.session.id, email: 'PRIVATE-PAYLOAD-OMITTED' } }
        }),
        secret = 'whsec_synthetic_local_only';
      const response = () => ({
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
        }),
        signature = provider.webhooks.generateTestHeaderString({ payload, secret }),
        request = { method: 'POST', rawBody: Buffer.from(payload), get: () => signature };
      const bad = response();
      await Events.webhook({ ...request, get: () => signature + 'broken' }, bad, {
        db,
        stripe: provider,
        secret,
        enabled: true
      });
      assert.equal(bad.code, 400);
      assert.equal((await ref.get()).exists, false);
      for (let i = 0; i < 2; i++) {
        const res = response();
        await Events.webhook(request, res, { db, stripe: provider, secret, enabled: true });
        assert.equal(res.code, 200);
      }
      assert.equal((await db.collection('_membershipStripeEvents').get()).size, 1);
      assert.equal(JSON.stringify((await ref.get()).data()).includes('PRIVATE-PAYLOAD'), false);
      await Events.processEvent(db, sdk, ref, { mode: 'test', allowTestActivation: true, now });
      assert.equal((await Portal.session(db, stripe.who)).kind, 'member');
      assert.equal((await ref.get()).data().status, 'complete');
      assert.equal(
        (
          await S.fulfill(db, 'stripe-one', stripe.session, stripe.checkout, {
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).replayed,
        true
      );
      const stale = { ...stripe.session, status: 'open', payment_status: 'unpaid' };
      await S.fulfill(db, 'stripe-one', stale, stripe.checkout, {
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal(
        (await db.doc('_membershipStripeCheckouts/stripe-one').get()).data().status,
        'activated'
      );
      stripe.session.payment_intent.latest_charge.amount_refunded = 100;
      await S.fulfill(db, 'stripe-one', stripe.session, stripe.checkout, {
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal((await Portal.session(db, stripe.who)).financialStatus, 'not-confirmed');
      assert.equal((await Portal.session(db, stripe.who)).kind, 'member');
      const testOnly = await stripeSeed('test-no-live');
      assert.equal(
        (
          await S.fulfill(db, 'test-no-live', testOnly.session, testOnly.checkout, {
            mode: 'test',
            now
          })
        ).activated,
        false
      );
      assert.equal((await Portal.session(db, testOnly.who)).kind, 'non-member');
      const close = await stripeSeed('close-unpaid');
      close.session.status = 'expired';
      close.session.payment_status = 'unpaid';
      close.session.payment_intent.status = 'canceled';
      close.session.payment_intent.latest_charge = null;
      const sdkClose = { checkout: { sessions: { retrieve: async () => close.session } } };
      assert.equal(
        (
          await S.closeUnpaid(db, actor, sdkClose, 'close-unpaid', {
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).status,
        'closed-unpaid'
      );
      await P.verifyManual(db, actor, input('close-unpaid'), { enabled: true, now });
      const uncertain = await stripeSeed('uncertain-close');
      uncertain.session.status = 'expired';
      uncertain.session.payment_status = 'unpaid';
      const uncertainSdk = { checkout: { sessions: { retrieve: async () => uncertain.session } } };
      await assert.rejects(
        S.closeUnpaid(db, actor, uncertainSdk, 'uncertain-close', {
          mode: 'test',
          allowTestActivation: true,
          now
        }),
        { status: 409 }
      );
      assert.equal(
        (await db.doc('_membershipStripeCheckouts/uncertain-close').get()).data().status,
        'processing'
      );
      await assert.rejects(
        P.verifyManual(db, actor, input('uncertain-close'), { enabled: true, now }),
        { status: 409 }
      );
      const invalid = await stripeSeed('wrong-total');
      invalid.session.amount_total = 1;
      assert.equal(
        (
          await S.fulfill(db, 'wrong-total', invalid.session, invalid.checkout, {
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).status,
        'payment-review-required'
      );
      assert.equal((await Portal.session(db, invalid.who)).kind, 'non-member');
      const worker = await stripeSeed('worker-success');
      await db.doc('_membershipStripeEvents/evt_worker_good').set({
        type: 'checkout.session.completed',
        objectId: worker.session.id,
        status: 'pending',
        nextAttemptAt: 0,
        attempts: 0
      });
      await db.doc('_membershipStripeEvents/evt_worker_retry').set({
        type: 'checkout.session.completed',
        objectId: 'cs_provider_down',
        status: 'pending',
        nextAttemptAt: 0,
        attempts: 0
      });
      const workerSdk = {
        checkout: {
          sessions: {
            retrieve: async (id) => {
              if (id === 'cs_provider_down') throw Error('Synthetic provider outage');
              return worker.session;
            }
          }
        }
      };
      assert.deepEqual(
        await Events.run(db, workerSdk, { mode: 'test', allowTestActivation: true, now }),
        { complete: 1, failed: 1 }
      );
      assert.equal((await Portal.session(db, worker.who)).kind, 'member');
      assert.equal(
        (await db.doc('_membershipStripeEvents/evt_worker_retry').get()).data().nextAttemptAt > now,
        true
      );
      assert.deepEqual(
        await Events.run(db, workerSdk, { mode: 'test', allowTestActivation: true, now }),
        { complete: 0, failed: 0 }
      );
      const Rollover = require('./membership-fee-rollover'),
        FeeStore = require('./membership-fees'),
        newYear = Date.parse(F.currentYear(now) + 1 + '-07-01T02:00:00Z');
      const carried = await seed('carried'),
        originalDecision = (await db.doc('_membershipDecisions/ec-carried').get()).data(),
        originalLink = (await db.doc('_communityAccountLinks/' + carried.uid).get()).data();
      await assert.rejects(
        Rollover.preview(db, actor, { applicationId: 'carried', revision: 5 }, { now }),
        { status: 409 }
      );
      const feeInput = {
        effectiveFromYear: F.currentYear(now) + 1,
        annualFee: '160.00',
        joiningFeeEnabled: true,
        joiningFee: '25.00',
        approvalReference: 'Synthetic approved future schedule',
        notes: 'Local test only',
        authorityAttested: true,
        requestId: 'rollover-fee-1',
        revision: 0
      };
      await FeeStore.save(db, actor, feeInput, { enabled: true, now });
      const preview = await Rollover.preview(
        db,
        actor,
        { applicationId: 'carried', revision: 5 },
        { now: newYear }
      );
      assert.equal(preview.feeSnapshot.totalCents, 18500);
      assert.equal((await db.collection('_membershipFeeReviews').get()).size, 0);
      assert.equal(
        (await db.doc('membershipApplications/carried').get()).data().feeSnapshot.period.startYear,
        F.currentYear(now)
      );
      const review = {
        applicationId: 'carried',
        revision: 5,
        proposalHash: preview.proposalHash,
        reviewed: true,
        notes: 'Reviewed current-year fee, retained EC approval and checked no payment.',
        requestId: 'carried-review'
      };
      await assert.rejects(Rollover.issue(db, actor, review, { enabled: false, now: newYear }), {
        status: 503
      });
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(Rollover.issue(db, actor, review, { enabled: true, now: newYear }), {
        status: 403
      });
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: 'treasurer' });
      await FeeStore.save(
        db,
        actor,
        { ...feeInput, requestId: 'rollover-fee-2', revision: 1, annualFee: '170.00' },
        { enabled: true, now }
      );
      await assert.rejects(Rollover.issue(db, actor, review, { enabled: true, now: newYear }), {
        status: 409
      });
      const refreshed = await Rollover.preview(
          db,
          actor,
          { applicationId: 'carried', revision: 5 },
          { now: newYear }
        ),
        body = { ...review, proposalHash: refreshed.proposalHash };
      const reviewed = await Promise.all([
        Rollover.issue(db, actor, body, { enabled: true, now: newYear }),
        Rollover.issue(db, actor, body, { enabled: true, now: newYear })
      ]);
      assert.equal(reviewed[0].reviewId, reviewed[1].reviewId);
      assert.equal((await db.collection('_membershipFeeReviews').get()).size, 1);
      assert.deepEqual(
        (await db.doc('_membershipDecisions/ec-carried').get()).data(),
        originalDecision
      );
      assert.deepEqual(
        (await db.doc('_communityAccountLinks/' + carried.uid).get()).data(),
        originalLink
      );
      const history = (await db.doc('_membershipFeeReviews/' + reviewed[0].reviewId).get()).data();
      assert.equal(history.previousFeeSnapshot.totalCents, 14000);
      assert.equal(history.feeSnapshot.totalCents, 19500);
      assert.equal(
        (await db.doc('memberships/' + carried.memberId).get()).data().admissionDecisionId,
        'ec-carried'
      );
      assert.equal((await Portal.session(db, carried.who)).kind, 'non-member');
      assert.equal(
        (await Portal.session(db, carried.who)).application.paymentDue.totalCents,
        19500
      );
      const manual = input('carried');
      manual.revision = 6;
      manual.receipts[0].receivedDate = F.sydneyDate(newYear);
      manual.receipts[0].sourceTotal = '195.00';
      manual.receipts[0].allocation = '195.00';
      await P.verifyManual(db, actor, manual, { enabled: true, now: newYear });
      assert.equal((await Portal.session(db, carried.who)).kind, 'member');
      const active = (await db.doc('memberships/' + carried.memberId).get()).data(),
        admission = (
          await db.doc('_membershipDecisions/' + active.admissionDecisionId).get()
        ).data();
      assert.equal(admission.ecApprovalDecisionId, 'ec-carried');
      assert.equal(admission.feeReviewId, reviewed[0].reviewId);
      assert.equal(active.membershipNumber, '000-carried');
      const stripeCarry = await seed('carried-stripe'),
        stripePreview = await Rollover.preview(
          db,
          actor,
          { applicationId: 'carried-stripe', revision: 5 },
          { now: newYear }
        );
      await Rollover.issue(
        db,
        actor,
        {
          ...review,
          applicationId: 'carried-stripe',
          proposalHash: stripePreview.proposalHash,
          requestId: 'carried-stripe-review'
        },
        { enabled: true, now: newYear + 1000 }
      );
      let newSession;
      const carrySdk = {
        checkout: {
          sessions: {
            create: async (parameters) => {
              const metadata = parameters.metadata;
              assert.equal(
                parameters.line_items.reduce((sum, line) => sum + line.price_data.unit_amount, 0),
                19500
              );
              newSession = {
                id: 'cs_carried_stripe',
                livemode: false,
                mode: 'payment',
                metadata,
                client_reference_id: 'carried-stripe',
                currency: 'aud',
                amount_total: 19500,
                amount_subtotal: 19500,
                status: 'complete',
                payment_status: 'paid',
                payment_intent: {
                  id: 'pi_carried_stripe',
                  livemode: false,
                  status: 'succeeded',
                  currency: 'aud',
                  amount: 19500,
                  amount_received: 19500,
                  metadata,
                  latest_charge: {
                    id: 'ch_carried_stripe',
                    livemode: false,
                    paid: true,
                    captured: true,
                    currency: 'aud',
                    amount: 19500,
                    payment_intent: 'pi_carried_stripe'
                  }
                }
              };
              return newSession;
            },
            retrieve: async () => newSession
          }
        }
      };
      assert.equal(
        (
          await S.checkout(db, stripeCarry.who, carrySdk, {
            enabled: true,
            mode: 'test',
            allowTestActivation: true,
            now: newYear + 2000
          })
        ).activated,
        true
      );
      assert.equal((await Portal.session(db, stripeCarry.who)).personId, stripeCarry.personId);
      assert.deepEqual(
        (await db.doc('_membershipDecisions/ec-carried-stripe').get()).data().feeSnapshot,
        feeSnapshot
      );
      const stripeOld = await stripeSeed('rollover-open');
      await assert.rejects(
        Rollover.preview(
          db,
          actor,
          { applicationId: 'rollover-open', revision: 5 },
          { now: newYear }
        ),
        { status: 409 }
      );
      let providerCalls = 0;
      await assert.rejects(
        S.checkout(
          db,
          stripeOld.who,
          {
            checkout: {
              sessions: {
                retrieve: async () => {
                  providerCalls++;
                  return stripeOld.session;
                }
              }
            }
          },
          { enabled: true, now: newYear }
        ),
        { status: 409 }
      );
      assert.equal(providerCalls, 0);
      await seed('rollover-exception');
      await db
        .doc('_membershipPaymentExceptions/old-payment')
        .set({ applicationId: 'rollover-exception', status: 'needs-review' });
      await assert.rejects(
        Rollover.preview(
          db,
          actor,
          { applicationId: 'rollover-exception', revision: 5 },
          { now: newYear }
        ),
        { status: 409 }
      );
      await seed('rollover-held');
      await db
        .doc('_communityAccountLinks/uid-rollover-held')
        .update({ identityAssistancePending: true });
      await assert.rejects(
        Rollover.preview(
          db,
          actor,
          { applicationId: 'rollover-held', revision: 5 },
          { now: newYear }
        ),
        { status: 409 }
      );
      for (const collection of [
        'donations',
        'payments',
        '_stripeSandboxDonations',
        '_stripeSandboxEvents'
      ])
        assert.equal((await db.collection(collection).get()).size, 0);
      // Approved without a meeting (Issue #196): payable only while no meeting was required.
      const direct = await seed('no-meeting'),
        directApp = db.doc('membershipApplications/no-meeting');
      await directApp.update({
        secretaryMeeting: null,
        meetingRequired: false,
        referrals: direct.a.referrals.map((r) => ({ ...r, meetingRevision: null }))
      });
      // The EC decision still cites a meeting the application no longer has.
      await assert.rejects(P.verifyManual(db, actor, input('no-meeting'), { enabled: true, now }), {
        status: 409
      });
      await db.doc('_membershipDecisions/ec-no-meeting').update({ secretaryMeeting: null });
      await directApp.update({ meetingRequired: true });
      await assert.rejects(P.verifyManual(db, actor, input('no-meeting'), { enabled: true, now }), {
        status: 409
      });
      await directApp.update({ meetingRequired: false });
      assert.equal(
        (await P.verifyManual(db, actor, input('no-meeting'), { enabled: true, now })).activated,
        true
      );
    } finally {
      delete process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED;
      await db.terminate();
      await deleteApp(app);
    }
  }
);
