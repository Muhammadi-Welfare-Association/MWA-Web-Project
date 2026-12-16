const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto');
const R = require('./membership-reinstatement'),
  P = require('./membership-payment-store'),
  S = require('./membership-stripe'),
  RS = require('./membership-reinstatement-stripe'),
  Portal = require('./my-mwa-store'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model');
test(
  'reinstatement pays recorded dues plus current year, preserves identity, and waits for officer approval',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-reinstatement' }, 'ri-' + randomUUID()),
      db = getFirestore(app),
      now = Date.now(),
      today = Fee.sydneyDate(now),
      year = Fee.currentYear(now),
      oldYear = year - 2;
    const officer = {
      uid: 'treasurer',
      token: {
        uid: 'treasurer',
        email: 'treasurer@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }
    };
    async function seed(name, reason = 'annual-fee-nonpayment', billYear = oldYear) {
      const feeAnnual = billYear === year ? 14000 : 12000;
      const personId = 'person-' + name,
        memberId = 'member-' + name,
        uid = 'uid-' + name,
        who = { uid, email: uid + '@example.invalid', passwordAuthenticated: true },
        periodId = E.hash([memberId, billYear]),
        period = {
          startYear: billYear,
          label: billYear + '-' + (billYear + 1),
          startDate: billYear + '-07-01',
          endDate: billYear + 1 + '-06-30'
        },
        feeSnapshot = {
          currency: 'AUD',
          category: 'ordinary',
          purpose: 'renewal',
          annualFeeCents: feeAnnual,
          joiningFeeCents: 0,
          totalCents: feeAnnual,
          period,
          feeVersionId:
            billYear === year ? Fee.Policy.baseline.versionId : 'reviewed-historical-fee'
        },
        billingDecisionId = 'bill-' + name,
        admissionId = 'admit-' + name,
        cessationId = 'cease-' + name,
        allocationId = 'paid-' + name;
      await db
        .doc('communityPeople/' + personId)
        .set({ profile: { firstName: name, lastName: 'Synthetic' } });
      await db
        .doc('_communityAccountLinks/' + uid)
        .set({ uid, personId, status: 'active', verifiedContacts: { email: who.email } });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid, personId });
      await db.doc('memberships/' + memberId).set({
        personId,
        membershipNumber: '000-' + name,
        category: 'ordinary',
        status: 'ceased',
        admissionDecisionId: cessationId,
        joinedAt: '2020-01-01T00:00:00Z'
      });
      await db.doc('_membershipDecisions/' + admissionId).set({
        state: 'approved',
        category: 'ordinary',
        membershipId: memberId,
        personId,
        createdAt: '2020-01-01T00:00:00Z'
      });
      await db.doc('_membershipDecisions/' + cessationId).set({
        state: 'ceased',
        category: 'ordinary',
        reason,
        effectiveDate: billYear + '-10-01',
        overduePeriodId: periodId,
        previousAdmissionDecisionId: admissionId,
        membershipId: memberId,
        personId
      });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId: memberId });
      await db.doc('_membershipNumbers/' + E.hash('000-' + name)).set({ membershipId: memberId });
      await db.doc('_membershipDecisions/' + billingDecisionId).set({
        state: 'fee-issued',
        category: 'ordinary',
        membershipId: memberId,
        personId,
        periodId,
        feeSnapshot
      });
      await db.doc('_membershipPaymentAllocations/' + allocationId).set({
        membershipId: memberId,
        personId,
        currency: 'AUD',
        amountCents: 2000,
        verifiedAt: '2020-01-01T00:00:00Z'
      });
      await db.doc('membershipPeriods/' + periodId).set({
        membershipId: memberId,
        personId,
        startDate: period.startDate,
        endDate: period.endDate,
        feeSnapshot,
        expectedCents: feeAnnual,
        verifiedPaidCents: 2000,
        paymentStatus: 'part-paid',
        billingDecisionId,
        allocationIds: [allocationId]
      });
      return { who, personId, memberId, periodId, admissionId, cessationId };
    }
    async function request(person) {
      return R.submit(
        db,
        person.who,
        { explanation: 'I was away and ask to reinstate after clearing my recorded dues.' },
        { enabled: true, now }
      );
    }
    async function issue(person) {
      const req = await request(person),
        preview = await R.preview(db, officer, { requestId: req.requestId, revision: 1 }, { now });
      assert.equal(preview.statement.membershipFeeCents, 24000);
      assert.deepEqual(
        preview.statement.lines.map((p) => p.feeSnapshot.period.startYear),
        [oldYear, year]
      );
      assert.equal(preview.statement.lateFeeCents, 0);
      assert.equal(preview.statement.waivedLateFeeCents, 0);
      await assert.rejects(
        R.issue(
          db,
          officer,
          {
            requestId: req.requestId,
            revision: 1,
            proposalHash: preview.proposalHash,
            reviewed: true,
            notes: 'Reviewed recorded dues.',
            membershipWaiverCents: 1
          },
          { enabled: true, now }
        ),
        { status: 400 }
      );
      const issueBody = {
        requestId: req.requestId,
        revision: 1,
        proposalHash: preview.proposalHash,
        reviewed: true,
        notes: 'Verified recorded arrears and current annual fee; no late fee.',
        operationId: 'issue-' + req.requestId
      };
      const issued = await Promise.all([
        R.issue(db, officer, issueBody, { enabled: true, now }),
        R.issue(db, officer, issueBody, { enabled: true, now })
      ]);
      assert.equal(
        issued.some((x) => x.replayed),
        true
      );
      return req;
    }
    process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED = 'true';
    try {
      await db.doc('users/' + officer.uid).set({ role: 'admin', email: officer.token.email });
      await db.doc('adminAllowlist/' + officer.token.email).set({
        uid: officer.uid,
        membershipOffice: 'treasurer',
        modules: ['membership-finance', 'membership-approval']
      });
      const person = await seed('manual'),
        before = (await db.doc('memberships/' + person.memberId).get()).data(),
        account = (await db.doc('_communityAccountLinks/' + person.who.uid).get()).data();
      await assert.rejects(R.submit(db, person.who, { explanation: '' }, { enabled: true, now }), {
        status: 400
      });
      const req = await issue(person);
      assert.equal((await request(person)).requestId, req.requestId);
      assert.equal((await Portal.session(db, person.who)).canReadMemberDetails, false);
      await assert.rejects(
        R.approve(
          db,
          officer,
          { requestId: req.requestId, revision: 2, approved: true, notes: 'Too early' },
          { enabled: true, now }
        ),
        { status: 409 }
      );
      const pay = {
        applicationId: R.target(req.requestId),
        revision: 2,
        requestId: 'manual-ri-payment',
        paymentVerified: true,
        receipts: [
          {
            method: 'cash',
            reference: 'RI-CASH-001',
            sourceTotal: '240.00',
            allocation: '240.00',
            receivedDate: today
          }
        ]
      };
      process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED = 'true';
      const paid = await P.verifyManual(db, officer, pay, { enabled: true, now });
      delete process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED;
      const receipts = (await db.collection('_membershipReceipts').get()).docs.map((d) => d.data());
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0].kind, 'return');
      assert.equal(receipts[0].amountCents, 24000);
      assert.equal(
        receipts[0].items.reduce((n, item) => n + item.cents, 0),
        24000
      );
      assert.equal(paid.paymentVerified, true);
      assert.equal(paid.activated, false);
      assert.equal((await Portal.session(db, person.who)).canReadMemberDetails, false);
      assert.equal((await db.doc('memberships/' + person.memberId).get()).data().status, 'ceased');
      const current = (await db.doc('membershipReinstatements/' + req.requestId).get()).data();
      assert.equal(current.state, 'awaiting_office_approval');
      const verifiedIds = current.paymentAllocationIds,
        allocationRef = db.doc('_membershipPaymentAllocations/' + verifiedIds[0]),
        verifiedAllocation = (await allocationRef.get()).data();
      await allocationRef.update({ amountCents: 1 });
      await assert.rejects(
        R.approve(
          db,
          officer,
          {
            requestId: req.requestId,
            revision: 3,
            approved: true,
            notes: 'Must not approve incomplete payment proof'
          },
          { enabled: true, now }
        ),
        { status: 409 }
      );
      await allocationRef.set(verifiedAllocation);
      await db
        .doc('adminAllowlist/' + officer.token.email)
        .update({ modules: ['membership-finance'] });
      await assert.rejects(
        R.approve(
          db,
          officer,
          { requestId: req.requestId, revision: 3, approved: true, notes: 'Office review' },
          { enabled: true, now }
        ),
        { status: 403 }
      );
      await db
        .doc('adminAllowlist/' + officer.token.email)
        .update({ modules: ['membership-finance', 'membership-approval'] });
      await R.approve(
        db,
        officer,
        {
          requestId: req.requestId,
          revision: 3,
          approved: true,
          notes: 'Explanation and fully paid dues reviewed.'
        },
        { enabled: true, now }
      );
      assert.equal(
        (
          await R.approve(
            db,
            officer,
            {
              requestId: req.requestId,
              revision: 3,
              approved: true,
              notes: 'Explanation and fully paid dues reviewed.'
            },
            { enabled: true, now }
          )
        ).replayed,
        true
      );
      const active = (await db.doc('memberships/' + person.memberId).get()).data();
      assert.equal(active.membershipNumber, before.membershipNumber);
      assert.equal(active.joinedAt, before.joinedAt);
      assert.deepEqual(
        (await db.doc('_communityAccountLinks/' + person.who.uid).get()).data(),
        account
      );
      assert.equal((await Portal.session(db, person.who)).financialStatus, 'paid-current-period');
      assert.deepEqual((await Portal.session(db, person.who)).benefits, []);
      assert.equal((await db.collection('membershipApplications').get()).size, 0);
      assert.equal((await db.collection('applicationReferrals').get()).size, 0);
      const stripePerson = await seed('stripe'),
        stripeReq = await issue(stripePerson);
      let session;
      const sdk = {
        checkout: {
          sessions: {
            create: async (parameters) => {
              assert.equal(
                parameters.line_items.reduce((n, p) => n + p.price_data.unit_amount, 0),
                24000
              );
              const metadata = parameters.metadata;
              session = {
                id: 'cs_reinstate',
                livemode: false,
                mode: 'payment',
                metadata,
                client_reference_id: R.target(stripeReq.requestId),
                currency: 'aud',
                amount_total: 24000,
                amount_subtotal: 24000,
                status: 'complete',
                payment_status: 'paid',
                payment_intent: {
                  id: 'pi_reinstate',
                  livemode: false,
                  status: 'succeeded',
                  currency: 'aud',
                  amount: 24000,
                  amount_received: 24000,
                  metadata,
                  latest_charge: {
                    id: 'ch_reinstate',
                    livemode: false,
                    paid: true,
                    captured: true,
                    currency: 'aud',
                    amount: 24000,
                    payment_intent: 'pi_reinstate'
                  }
                }
              };
              return session;
            },
            retrieve: async () => session
          }
        }
      };
      const stripePaid = await RS.checkout(db, stripePerson.who, sdk, {
        enabled: true,
        mode: 'test',
        allowTestActivation: true,
        now
      });
      assert.equal(stripePaid.paymentVerified, true);
      assert.equal(stripePaid.activated, false);
      assert.equal((await Portal.session(db, stripePerson.who)).canReadMemberDetails, false);
      const checkout = (
        await db.doc('_membershipStripeCheckouts/' + R.target(stripeReq.requestId)).get()
      ).data();
      assert.equal(
        (
          await S.fulfill(db, R.target(stripeReq.requestId), session, checkout, {
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).replayed,
        true
      );
      session.payment_intent.latest_charge.refunded = true;
      await S.fulfill(db, R.target(stripeReq.requestId), session, checkout, {
        mode: 'test',
        allowTestActivation: true,
        now
      });
      await assert.rejects(
        R.approve(
          db,
          officer,
          {
            requestId: stripeReq.requestId,
            revision: 3,
            approved: true,
            notes: 'Must not approve reversed payment'
          },
          { enabled: true, now }
        ),
        { status: 409 }
      );
      const disciplinary = await seed('disciplinary', 'disciplinary');
      await assert.rejects(request(disciplinary), { status: 409 });
      const held = await seed('held');
      await db
        .doc('_communityAccountLinks/' + held.who.uid)
        .update({ identityAssistancePending: true });
      await assert.rejects(request(held), { status: 409 });
      const sameYear = await seed('same-year', 'annual-fee-nonpayment', year),
        sameYearNow = Math.max(now, Date.parse(year + '-12-11T02:00:00Z')),
        sameYearReq = await R.submit(
          db,
          sameYear.who,
          { explanation: 'Please reinstate after this year fee lapse.' },
          { enabled: true, now: sameYearNow }
        ),
        sameYearDues = await R.preview(
          db,
          officer,
          { requestId: sameYearReq.requestId, revision: 1 },
          { now: sameYearNow }
        );
      assert.equal(sameYearDues.statement.lines.length, 1);
      assert.equal(sameYearDues.statement.totalCents, 12000);
      const dailyPeriodRef = db.doc('membershipPeriods/' + sameYear.periodId),
        dailyPeriod = (await dailyPeriodRef.get()).data(),
        dailySnapshot = { ...dailyPeriod.feeSnapshot, feeVersionId: 'daily-configured' };
      await db.doc('_membershipFeeVersions/daily-configured').set({
        ...Fee.Policy.baseline,
        versionId: 'daily-configured',
        dailyLateFeeCents: 100,
        lateFeeNotice: {
          minimumCalendarMonths: 6,
          dailyRateCents: 100,
          firstApplicableYear: year,
          notifiedOn: year + '-02-01',
          sourceReference: 'Synthetic member notice',
          verifiedBy: 'treasurer',
          verifiedAt: year + '-02-01T01:00:00Z'
        }
      });
      await dailyPeriodRef.update({ feeSnapshot: dailySnapshot });
      await db
        .doc('_membershipDecisions/' + dailyPeriod.billingDecisionId)
        .update({ feeSnapshot: dailySnapshot });
      await assert.rejects(
        R.preview(
          db,
          officer,
          { requestId: sameYearReq.requestId, revision: 1 },
          { now: sameYearNow }
        ),
        /Daily late-fee collection awaits validation/
      );
      const currency = await seed('currency');
      const badPeriodRef = db.doc('membershipPeriods/' + currency.periodId),
        badPeriod = (await badPeriodRef.get()).data();
      badPeriod.feeSnapshot.currency = 'USD';
      await badPeriodRef.set(badPeriod);
      await db
        .doc('_membershipDecisions/' + badPeriod.billingDecisionId)
        .update({ feeSnapshot: badPeriod.feeSnapshot });
      const currencyReq = await request(currency);
      await assert.rejects(
        R.preview(db, officer, { requestId: currencyReq.requestId, revision: 1 }, { now }),
        { status: 409 }
      );
      const fake = await seed('unverified');
      await db.doc('_membershipPaymentAllocations/paid-unverified').delete();
      const fakeReq = await request(fake);
      await assert.rejects(
        R.preview(db, officer, { requestId: fakeReq.requestId, revision: 1 }, { now }),
        { status: 409 }
      );
      for (const collection of ['donations', 'payments', '_stripeSandboxDonations'])
        assert.equal((await db.collection(collection).get()).size, 0);
    } finally {
      delete process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED;
      delete process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED;
      await db.terminate();
      await deleteApp(app);
    }
  }
);
