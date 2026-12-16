const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence'),
  P = require('./membership-payment-store'),
  D = require('./membership-daily-settlement'),
  R = require('./membership-renewal-payments'),
  S = require('./membership-stripe');
test(
  'principal-first cash and card receipts preserve original fees and permit only EC-approved late-fee clearance',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-daily-settlement' },
        'daily-settle-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-08-10T01:00:00Z'),
      flags = [
        'MWA_MEMBERSHIP_DAILY_FEES_ENABLED',
        'MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED',
        'MWA_MEMBERSHIP_HISTORICAL_LATE_SETTLEMENT_ENABLED',
        'MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED',
        'MWA_MEMBERSHIP_REINSTATEMENT_ENABLED'
      ],
      old = flags.map((k) => process.env[k]);
    for (const k of flags) process.env[k] = 'true';
    const actor = {
      uid: 'treasurer',
      token: {
        uid: 'treasurer',
        email: 'treasurer@example.invalid',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' }
      }
    };
    async function seed(n) {
      const membershipId = 'm-' + n,
        personId = 'p-' + n,
        uid = 'u-' + n,
        priorId = E.hash([membershipId, 2026]),
        periodId = E.hash([membershipId, 2027]),
        version = {
          ...F.Policy.baseline,
          versionId: 'daily-2027',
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
        fee = F.quote('ordinary', 2027, 'renewal', [version]),
        member = {
          membershipId,
          personId,
          membershipNumber: '000-' + n,
          category: 'ordinary',
          status: 'suspended',
          admissionDecisionId: 'admit-' + n,
          currentPeriodId: priorId,
          suspensionDecisionId: 'suspend-' + n,
          joinedAt: '2026-07-01T01:00:00Z'
        };
      await db.doc('_membershipFeeVersions/daily-2027').set(version);
      await db.doc('memberships/' + membershipId).set(member);
      await db
        .doc('communityPeople/' + personId)
        .set({ profile: { firstName: 'Synthetic', lastName: n } });
      await db.doc('_communityMembershipIndex/' + personId).set({ membershipId });
      await db.doc('_membershipNumbers/' + E.hash(member.membershipNumber)).set({ membershipId });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid });
      await db.doc('_communityAccountLinks/' + uid).set({
        uid,
        personId,
        status: 'active',
        verifiedContacts: { email: uid + '@example.invalid' }
      });
      await db.doc('_membershipDecisions/' + member.admissionDecisionId).set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'ordinary-payment-activation',
        membershipId,
        personId,
        periodId: priorId,
        paymentVerified: true,
        createdAt: member.joinedAt
      });
      await db.doc('membershipPeriods/' + priorId).set({
        periodId: priorId,
        membershipId,
        personId,
        startDate: '2026-07-01',
        endDate: '2027-06-30',
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified',
        feeSnapshot: F.quote('ordinary', 2026, 'new-member')
      });
      await db.doc('_membershipDecisions/bill-' + n).set({
        state: 'fee-issued',
        category: 'ordinary',
        membershipId,
        personId,
        periodId,
        admissionDecisionId: member.admissionDecisionId,
        previousCurrentPeriodId: priorId,
        feeSnapshot: fee,
        createdAt: '2027-04-01T01:00:00Z'
      });
      await db.doc('membershipPeriods/' + periodId).set({
        periodId,
        membershipId,
        personId,
        startDate: '2027-07-01',
        endDate: '2028-06-30',
        feeSnapshot: fee,
        expectedCents: 14000,
        verifiedPaidCents: 0,
        paymentStatus: 'awaiting-payment',
        billingDecisionId: 'bill-' + n
      });
      await db.doc('_membershipDecisions/' + member.suspensionDecisionId).set({
        state: 'suspended',
        reason: 'annual-fee-nonpayment',
        category: 'ordinary',
        membershipId,
        personId,
        overduePeriodId: periodId,
        previousAdmissionDecisionId: member.admissionDecisionId,
        effectiveDate: '2027-08-01'
      });
      return {
        membershipId,
        personId,
        uid,
        member,
        periodId,
        fee,
        who: { uid, email: uid + '@example.invalid', passwordAuthenticated: true }
      };
    }
    const input = (c, revision, label, amount, date) => ({
      applicationId: 'rn_' + c.periodId,
      revision,
      requestId: randomUUID(),
      paymentVerified: true,
      receipts: [
        {
          method: 'cash',
          reference: c.membershipId + '-' + label,
          sourceTotal: amount,
          allocation: amount,
          receivedDate: date
        }
      ]
    });
    async function cash(c, revision, label, amount, date, atNow = now) {
      const body = input(c, revision, label, amount, date),
        q = await P.previewManual(db, actor, body, { now: atNow }),
        value = { ...body, previewHash: q.previewHash };
      return {
        q,
        value,
        result: await P.verifyManual(db, actor, value, { enabled: true, now: atNow })
      };
    }
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .set({ uid: actor.uid, modules: ['membership-finance'], membershipOffice: 'treasurer' });
      const c = await seed('waiver'),
        first = await cash(c, 0, 'first', '50.00', '2027-08-01');
      assert.equal(first.result.fullyPaid, false);
      assert.equal(first.result.remainingCents, 10000);
      assert.equal(
        (await db.doc('memberships/' + c.membershipId).get()).data().status,
        'suspended'
      );
      assert.equal(
        (await P.verifyManual(db, actor, first.value, { enabled: true, now })).replayed,
        true
      );
      const principal = await cash(c, 1, 'principal', '90.00', '2027-08-03');
      assert.equal(principal.q.principalPaidOn, '2027-08-03');
      assert.equal(principal.result.lateFeeDueCents, 300);
      let period = (await db.doc('membershipPeriods/' + c.periodId).get()).data();
      assert.equal(period.verifiedPaidCents, 14000);
      assert.equal(period.paymentStatus, 'late-fee-pending');
      assert.equal((await db.doc('memberships/' + c.membershipId).get()).data().status, 'active');
      const wp = await D.waiverPreview(db, actor, { periodId: c.periodId }, { now }),
        body = {
          periodId: c.periodId,
          sourceHash: wp.sourceHash,
          waivedLateFee: '3.00',
          ecApproved: true,
          ecApprovalReference: 'EC-2027-verified',
          notes: 'EC waived the accrued late fee only.',
          operationId: 'waiver-once'
        };
      await assert.rejects(D.recordWaiver(db, actor, { ...body, waivedLateFee: '4.00' }, { now }), {
        status: 400
      });
      const w = await D.recordWaiver(db, actor, body, { now });
      assert.equal(w.clearance.fullyPaid, true);
      assert.equal((await D.recordWaiver(db, actor, body, { now })).replayed, true);
      period = (await db.doc('membershipPeriods/' + c.periodId).get()).data();
      assert.equal(period.paymentStatus, 'verified');
      assert.equal(period.assessedLateFeeCents, 300);
      assert.equal(period.waivedLateFeeCents, 300);
      assert.equal(period.verifiedPaidCents, 14000);
      assert.deepEqual(period.feeSnapshot, c.fee);
      const active = (await db.doc('memberships/' + c.membershipId).get()).data();
      assert.equal(active.currentPeriodId, c.periodId);
      assert.equal(active.joinedAt, c.member.joinedAt);
      assert.equal(
        (await db.doc('_communityPersonAccounts/' + c.personId).get()).data().uid,
        c.uid
      );
      await db.runTransaction(async (tx) => {
        const ready = await R.paymentContext(db, tx, 'rn_' + c.periodId, { now, allowPaid: true });
        await R.paidEvidence(db, tx, ready);
      });
      await db.runTransaction(async (tx) => {
        const eligible = await require('./membership-eligibility').context(db, tx, c.membershipId, {
          now
        });
        assert.equal(eligible.financialCurrent, true);
        assert.equal(await require('./membership-benefits').principal(db, tx, eligible, now), true);
      });
      const early = await seed('early'),
        earlyNow = Date.parse('2027-04-01T01:00:00Z'),
        { suspensionDecisionId, ...earlyMember } = early.member;
      await db.doc('memberships/' + early.membershipId).set({ ...earlyMember, status: 'active' });
      await db.doc('_membershipDecisions/' + suspensionDecisionId).delete();
      const Eligibility = require('./membership-eligibility'),
        beforeEarly = await db.runTransaction((tx) =>
          Eligibility.context(db, tx, early.membershipId, { now: earlyNow })
        );
      await cash(early, 0, 'advance', '50.00', '2027-04-01', earlyNow);
      const afterEarly = await db.runTransaction((tx) =>
        Eligibility.context(db, tx, early.membershipId, { now: earlyNow })
      );
      assert.equal(afterEarly.sourceDigest, beforeEarly.sourceDigest);
      assert.equal(afterEarly.knownMoneyDue, false);
      assert.deepEqual((await db.doc('memberships/' + early.membershipId).get()).data(), {
        ...earlyMember,
        status: 'active'
      });
      const auto = await require('./membership-renewal-automation').run(db, {
        enabled: true,
        now: earlyNow,
        batchSize: 50
      });
      assert.ok(auto.existing >= 1);
      assert.equal(
        (
          await db
            .collection('membershipPeriods')
            .where('membershipId', '==', early.membershipId)
            .get()
        ).size,
        2
      );
      const protectedBody = { periodId: c.periodId };
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: '' });
      await assert.rejects(D.waiverPreview(db, actor, protectedBody, { now }), { status: 403 });
      await db.doc('adminAllowlist/' + actor.token.email).update({ membershipOffice: 'treasurer' });
      const held = await seed('gate');
      process.env.MWA_MEMBERSHIP_DAILY_FEES_ENABLED = 'false';
      await assert.rejects(
        P.previewManual(db, actor, input(held, 0, 'held', '50.00', '2027-08-01'), { now }),
        { status: 503 }
      );
      await assert.rejects(
        D.recordWaiver(db, actor, { ...body, periodId: held.periodId }, { now }),
        { status: 503 }
      );
      assert.equal(
        (await db.doc('membershipPeriods/' + held.periodId).get()).data().verifiedPaidCents,
        0
      );
      process.env.MWA_MEMBERSHIP_DAILY_FEES_ENABLED = 'true';
      const locked = await seed('locked'),
        lockQuote = await D.waiverPreview(db, actor, { periodId: locked.periodId }, { now });
      await db.doc('_membershipStripeCheckouts/rn_' + locked.periodId).set({ status: 'open' });
      await assert.rejects(
        D.recordWaiver(
          db,
          actor,
          {
            ...body,
            periodId: locked.periodId,
            sourceHash: lockQuote.sourceHash,
            operationId: 'locked-waiver'
          },
          { now }
        ),
        { status: 409 }
      );
      assert.equal(
        (await db.doc('_membershipPaymentState/late-waiver-' + locked.periodId).get()).exists,
        false
      );
      const paid = await seed('cash');
      await cash(paid, 0, 'first', '50.00', '2027-08-01');
      await cash(paid, 1, 'principal', '90.00', '2027-08-03');
      const late = await cash(paid, 2, 'late', '3.00', '2027-08-09');
      assert.equal(late.result.activated, true);
      assert.equal(
        (await db.doc('membershipPeriods/' + paid.periodId).get()).data().assessedLateFeeCents,
        300
      );
      const RI = require('./membership-reinstatement'),
        riNow = Date.parse('2027-10-10T01:00:00Z');
      await db
        .doc('adminAllowlist/' + actor.token.email)
        .update({ modules: ['membership-finance', 'membership-approval'] });
      async function reinstate(name, waive, online = false, year = 2027) {
        const assessmentNow = Date.parse(`${year}-10-10T01:00:00Z`);
        await db
          .doc('membershipFeeSchedules/2027')
          .set({ effectiveFromYear: 2027, versionId: 'daily-2027' });
        const person = await seed(name);
        await cash(person, 0, 'partial', '50.00', '2027-08-01');
        const priorId = E.hash([person.membershipId, 2026]),
          priorAllocation = 'prior-' + name;
        await db.doc('_membershipPaymentAllocations/' + priorAllocation).set({
          membershipId: person.membershipId,
          personId: person.personId,
          currency: 'AUD',
          amountCents: 14000,
          verifiedAt: '2026-07-01T01:00:00Z'
        });
        await db.doc('membershipPeriods/' + priorId).update({ allocationIds: [priorAllocation] });
        const cessation = 'ceased-' + name;
        await db.doc('_membershipDecisions/' + cessation).set({
          state: 'ceased',
          category: 'ordinary',
          reason: 'annual-fee-nonpayment',
          membershipId: person.membershipId,
          personId: person.personId,
          previousAdmissionDecisionId: person.member.admissionDecisionId,
          overduePeriodId: person.periodId,
          effectiveDate: '2027-10-01'
        });
        await db
          .doc('memberships/' + person.membershipId)
          .update({ status: 'ceased', admissionDecisionId: cessation });
        if (waive) {
          const q = await D.waiverPreview(
            db,
            actor,
            { periodId: person.periodId },
            { now: assessmentNow }
          );
          const recorded = await D.recordWaiver(
            db,
            actor,
            {
              periodId: person.periodId,
              sourceHash: q.sourceHash,
              waivedLateFee: '61.00',
              ecApproved: true,
              ecApprovalReference: 'EC-RI-1',
              notes: 'EC waived only late fees.',
              operationId: 'ri-waiver-' + name
            },
            { now: assessmentNow }
          );
          assert.equal(recorded.clearance.reviewRequired, true);
        }
        const req = await RI.submit(
            db,
            person.who,
            { explanation: 'Please restore my membership after clearing recorded dues.' },
            { enabled: true, now: assessmentNow }
          ),
          q = await RI.preview(
            db,
            actor,
            { requestId: req.requestId, revision: 1 },
            { now: assessmentNow }
          );
        const extra = year > 2027 ? 14000 : 0;
        assert.equal(q.statement.membershipFeeCents, 9000 + extra);
        assert.equal(q.statement.lateFeeCents, 6100);
        assert.equal(q.statement.waivedLateFeeCents, waive ? 6100 : 0);
        assert.equal(q.statement.totalCents, (waive ? 9000 : 15100) + extra);
        await RI.issue(
          db,
          actor,
          {
            requestId: req.requestId,
            revision: 1,
            proposalHash: q.proposalHash,
            reviewed: true,
            notes:
              'Checked original annual fee, prior receipts, capped daily rate and EC evidence.',
            operationId: 'issue-' + name
          },
          { enabled: true, now: assessmentNow }
        );
        const payment = {
          applicationId: 'ri_' + req.requestId,
          revision: 2,
          requestId: 'pay-' + name,
          paymentVerified: true,
          receipts: [
            {
              method: 'cash',
              reference: 'RI-' + name,
              sourceTotal: (((waive ? 9000 : 15100) + extra) / 100).toFixed(2),
              allocation: (((waive ? 9000 : 15100) + extra) / 100).toFixed(2),
              receivedDate: `${year}-10-10`
            }
          ]
        };
        let paymentResult;
        if (online) {
          let paidSession;
          const sdk = {
            checkout: {
              sessions: {
                create: async (args) => {
                  assert.equal(
                    args.line_items.reduce((n, i) => n + i.price_data.unit_amount, 0),
                    15100
                  );
                  const metadata = args.metadata;
                  paidSession = {
                    id: 'cs_' + name,
                    livemode: false,
                    mode: 'payment',
                    metadata,
                    client_reference_id: 'ri_' + req.requestId,
                    currency: 'aud',
                    amount_total: 15100,
                    amount_subtotal: 15100,
                    status: 'complete',
                    payment_status: 'paid',
                    payment_intent: {
                      id: 'pi_' + name,
                      livemode: false,
                      status: 'succeeded',
                      currency: 'aud',
                      amount: 15100,
                      amount_received: 15100,
                      metadata,
                      latest_charge: {
                        id: 'ch_' + name,
                        livemode: false,
                        paid: true,
                        captured: true,
                        currency: 'aud',
                        amount: 15100,
                        payment_intent: 'pi_' + name,
                        created: Math.floor(assessmentNow / 1000)
                      }
                    }
                  };
                  return paidSession;
                },
                retrieve: async () => paidSession
              }
            }
          };
          paymentResult = await require('./membership-reinstatement-stripe').checkout(
            db,
            person.who,
            sdk,
            { enabled: true, mode: 'test', allowTestActivation: true, now: assessmentNow }
          );
        } else
          paymentResult = await P.verifyManual(db, actor, payment, {
            enabled: true,
            now: assessmentNow
          });
        assert.equal(paymentResult.activated, false);
        assert.equal(
          (await db.doc('memberships/' + person.membershipId).get()).data().status,
          'ceased'
        );
        await RI.approve(
          db,
          actor,
          {
            requestId: req.requestId,
            revision: 3,
            approved: true,
            notes: 'Explanation, history and all paid or EC-waived dues verified.'
          },
          { enabled: true, now: assessmentNow }
        );
        const restored = (await db.doc('memberships/' + person.membershipId).get()).data(),
          period = (await db.doc('membershipPeriods/' + person.periodId).get()).data();
        assert.equal(restored.status, 'active');
        if (year > 2027) {
          const current = (
            await db.doc('membershipPeriods/' + E.hash([person.membershipId, year])).get()
          ).data();
          assert.equal(current.reinstatementAnnualFeeAtReadmission, true);
          assert.equal(current.expectedCents, 14000);
          assert.equal(current.verifiedPaidCents, 14000);
          assert.equal(current.assessedLateFeeCents || 0, 0);
          assert.equal(restored.currentPeriodId, E.hash([person.membershipId, year]));
        }
        assert.equal(restored.joinedAt, person.member.joinedAt);
        assert.equal(
          (await db.doc('_communityPersonAccounts/' + person.personId).get()).data().uid,
          person.uid
        );
        assert.equal(period.assessedLateFeeCents, 6100);
        assert.equal(period.waivedLateFeeCents, waive ? 6100 : 0);
        assert.equal(period.verifiedLateFeePaidCents, waive ? 0 : 6100);
        assert.equal(period.verifiedPaidCents, 14000);
        assert.equal(
          (
            await db
              .collection('membershipApplications')
              .where('applicantPersonId', '==', person.personId)
              .get()
          ).size,
          0
        );
      }
      await reinstate('ri-paid', false);
      await reinstate('ri-waived', true);
      await reinstate('ri-card', false, true);
      await reinstate('ri-next-year', false, false, 2028);
      const Standing = require('./membership-standing-automation'),
        stand = await seed('standing'),
        { suspensionDecisionId: standOld, ...standMember } = stand.member;
      await db.doc('memberships/' + stand.membershipId).set({ ...standMember, status: 'active' });
      await db.doc('_membershipDecisions/' + standOld).delete();
      const aug = Date.parse('2027-08-01T00:00:00Z');
      await Standing.run(db, { enabled: true, now: aug, batchSize: 50 });
      let standingMember = (await db.doc('memberships/' + stand.membershipId).get()).data();
      assert.equal(standingMember.status, 'suspended');
      const standingSuspension = standingMember.suspensionDecisionId;
      assert.equal(
        (await db.doc('_membershipDecisions/' + standingSuspension).get()).data().effectiveDate,
        '2027-08-01'
      );
      await Standing.run(db, { enabled: true, now: aug, batchSize: 50 });
      assert.equal(
        (await db.doc('memberships/' + stand.membershipId).get()).data().suspensionDecisionId,
        standingSuspension
      );
      await db.doc('_membershipStripeCheckouts/rn_' + stand.periodId).set({ status: 'processing' });
      await Standing.run(db, { enabled: true, now: riNow, batchSize: 50 });
      assert.equal(
        (await db.doc('memberships/' + stand.membershipId).get()).data().status,
        'suspended'
      );
      await db
        .doc('_membershipStripeCheckouts/rn_' + stand.periodId)
        .update({ status: 'closed-unpaid' });
      await Standing.run(db, { enabled: true, now: riNow, batchSize: 50 });
      standingMember = (await db.doc('memberships/' + stand.membershipId).get()).data();
      assert.equal(standingMember.status, 'ceased');
      assert.equal(
        (await db.doc('_membershipDecisions/' + standingMember.admissionDecisionId).get()).data()
          .effectiveDate,
        '2027-10-01'
      );
      assert.equal(standingMember.joinedAt, stand.member.joinedAt);
      const history = await db.runTransaction((tx) =>
        require('./membership-history').load(db, tx, { ...standingMember, id: stand.membershipId })
      );
      assert.equal(
        history.events.find((e) => e.eventId === standingSuspension).endedOn,
        '2027-10-01'
      );
      const card = await seed('card');
      await cash(card, 0, 'first', '50.00', '2027-08-01', Date.parse('2027-08-01T01:00:00Z'));
      let session;
      const cardNow = Date.parse('2027-08-03T01:00:00Z'),
        sdk = {
          checkout: {
            sessions: {
              create: async (p) => {
                assert.equal(
                  p.line_items.reduce((a, b) => a + b.price_data.unit_amount, 0),
                  9300
                );
                const metadata = p.metadata;
                session = {
                  id: 'cs_daily_card',
                  livemode: false,
                  mode: 'payment',
                  metadata,
                  client_reference_id: 'rn_' + card.periodId,
                  currency: 'aud',
                  amount_total: 9300,
                  amount_subtotal: 9300,
                  status: 'complete',
                  payment_status: 'paid',
                  payment_intent: {
                    id: 'pi_daily_card',
                    livemode: false,
                    status: 'succeeded',
                    currency: 'aud',
                    amount: 9300,
                    amount_received: 9300,
                    metadata,
                    latest_charge: {
                      id: 'ch_daily_card',
                      livemode: false,
                      paid: true,
                      captured: true,
                      currency: 'aud',
                      amount: 9300,
                      payment_intent: 'pi_daily_card',
                      created: Math.floor(cardNow / 1000)
                    }
                  }
                };
                return session;
              },
              retrieve: async () => session
            }
          }
        };
      const online = await S.checkout(db, card.who, sdk, {
        enabled: true,
        renewal: true,
        mode: 'test',
        allowTestActivation: true,
        now: cardNow
      });
      assert.equal(online.activated, true);
      assert.equal(
        (
          await S.reconcileOwner(db, card.who, sdk, {
            renewal: true,
            mode: 'test',
            allowTestActivation: true,
            now
          })
        ).replayed,
        true
      );
      assert.equal(
        (await db.doc('membershipPeriods/' + card.periodId).get()).data().verifiedLateFeePaidCents,
        300
      );
      const H = require('./membership-historical-late-settlement'),
        oldNow = Date.parse('2028-07-02T01:00:00Z'),
        oldDate = F.sydneyDate(oldNow),
        h = await seed('historical-cash');
      await db
        .doc('communityPeople/' + h.personId)
        .update({ 'profile.email': h.uid + '@example.invalid' });
      await cash(h, 0, 'original-principal', '140.00', '2027-08-03');
      const originalMember = (await db.doc('memberships/' + h.membershipId).get()).data(),
        originalPeriod = (await db.doc('membershipPeriods/' + h.periodId).get()).data();
      await assert.rejects(
        P.previewManual(db, actor, input(h, 1, 'old-late', '3.00', oldDate), { now: oldNow }),
        { status: 409 }
      );
      const historical = {
        periodId: h.periodId,
        operationId: randomUUID(),
        receipts: [
          {
            method: 'cash',
            reference: 'HISTORICAL late receipt',
            sourceTotal: '3.00',
            allocation: '2.00',
            receivedDate: oldDate
          }
        ],
        sourceReference: 'PRIVATE actual accounts evidence',
        authorityReference: 'PRIVATE existing reconciliation authority',
        notes: 'PRIVATE past late fee only; current-year review remains separate'
      };
      const historicalDues = await require('./membership-late-fees').preview(
        db,
        actor,
        { membershipId: h.membershipId },
        { now: oldNow }
      );
      assert.equal(historicalDues.historicalLateEnabled, true);
      assert.equal(
        historicalDues.items.find((p) => p.periodId === h.periodId).historicalLateOnly,
        true
      );
      await assert.rejects(
        H.preview(
          db,
          actor,
          {
            ...historical,
            receipts: historical.receipts.map((r) => ({ ...r, receivedDate: F.sydneyDate(now) }))
          },
          { now }
        ),
        { status: 409 }
      );
      const originalPrincipalAllocation = (
          await db.doc('_membershipPaymentAllocations/' + originalPeriod.allocationIds[0]).get()
        ).data(),
        originalPrincipalSource = db.doc(
          '_membershipPaymentReferences/' + originalPrincipalAllocation.referenceId
        );
      await originalPrincipalSource.update({ receivedDate: '2027-10-01' });
      await db.doc('membershipPeriods/' + h.periodId).update({ principalPaidOn: '2027-10-01' });
      await assert.rejects(H.preview(db, actor, historical, { now: oldNow }), { status: 409 });
      await originalPrincipalSource.update({ receivedDate: '2027-08-03' });
      await db.doc('membershipPeriods/' + h.periodId).set(originalPeriod);
      let hp = await H.preview(db, actor, historical, { now: oldNow });
      assert.equal(hp.principalPaidOn, '2027-08-03');
      assert.equal(hp.lateFeeDueCents, 300);
      assert.equal(hp.remainingCents, 100);
      assert.equal(hp.financialOnly, true);
      const historicalBody = {
          ...historical,
          reviewToken: hp.reviewToken,
          confirmed: true,
          fundsVerified: true,
          unallocatedFundsVerified: true,
          paymentAuthorityVerified: true
        },
        hOptions = { now: oldNow, enabled: true },
        hRecord = (body = historicalBody, options = hOptions) => H.record(db, actor, body, options);
      await assert.rejects(hRecord(historicalBody, { ...hOptions, enabled: false }), {
        status: 503
      });
      for (const field of [
        'confirmed',
        'fundsVerified',
        'unallocatedFundsVerified',
        'paymentAuthorityVerified'
      ])
        await assert.rejects(hRecord({ ...historicalBody, [field]: false }), { status: 400 });
      await assert.rejects(hRecord({ ...historicalBody, principalWaiverCents: 1 }), {
        status: 400
      });
      await db.doc('_membershipStripeCheckouts/rn_' + h.periodId).set({ status: 'open' });
      await assert.rejects(hRecord(), { status: 409 });
      await db.doc('_membershipStripeCheckouts/rn_' + h.periodId).delete();
      await db.doc('_communityAccountLinks/' + h.uid).update({ identityAssistancePending: true });
      await assert.rejects(hRecord(), { status: 409 });
      await db.doc('_communityAccountLinks/' + h.uid).update({ identityAssistancePending: false });
      const liveGrant = db.doc('adminAllowlist/' + actor.token.email);
      await liveGrant.update({ membershipOffice: null });
      await assert.rejects(hRecord(), { status: 403 });
      await liveGrant.update({ membershipOffice: 'treasurer' });
      hp = await H.preview(db, actor, historical, { now: oldNow });
      historicalBody.reviewToken = hp.reviewToken;
      const hResults = await Promise.all([hRecord(), hRecord()]);
      assert.ok(hResults.some((v) => v.replayed));
      assert.equal(hResults[0].amountCents, 200);
      assert.equal(hResults[0].fullySettled, false);
      assert.deepEqual(
        (await db.doc('memberships/' + h.membershipId).get()).data(),
        originalMember
      );
      const partialHistorical = (await db.doc('membershipPeriods/' + h.periodId).get()).data();
      assert.equal(partialHistorical.verifiedPaidCents, 14000);
      assert.equal(partialHistorical.verifiedLateFeePaidCents, 200);
      assert.equal(partialHistorical.principalPaidOn, originalPeriod.principalPaidOn);
      await assert.rejects(hRecord({ ...historicalBody, notes: 'Changed evidence' }), {
        status: 409
      });
      const rest = {
          ...historical,
          operationId: randomUUID(),
          receipts: [{ ...historical.receipts[0], allocation: '1.00' }]
        },
        restPreview = await H.preview(db, actor, rest, { now: oldNow }),
        restResult = await H.record(
          db,
          actor,
          { ...historicalBody, ...rest, reviewToken: restPreview.reviewToken },
          hOptions
        );
      assert.equal(restResult.fullySettled, true);
      assert.equal(restResult.requiresCurrentYearReview, true);
      const closed = (await db.doc('membershipPeriods/' + h.periodId).get()).data();
      assert.equal(closed.paymentStatus, 'verified');
      assert.equal(closed.verifiedLateFeePaidCents, 300);
      assert.deepEqual(closed.feeSnapshot, h.fee);
      assert.equal(closed.verifiedPaidCents, 14000);
      assert.equal(closed.allocationIds.length, 3);
      assert.deepEqual(
        (await db.doc('memberships/' + h.membershipId).get()).data(),
        originalMember
      );
      assert.equal(
        (await db.doc('_communityPersonAccounts/' + h.personId).get()).data().uid,
        h.uid
      );
      const historicalSourceId = E.hash(['manual', 'cash', 'HISTORICAL LATE RECEIPT']);
      assert.equal(
        (await db.doc('_membershipPaymentReferences/' + historicalSourceId).get()).data()
          .allocatedCents,
        300
      );
      assert.equal((await hRecord()).replayed, true);
      const ownHistorical = await require('./my-mwa-history').list(
        db,
        h.who,
        { accountUid: h.uid },
        { now: oldNow, enabled: true }
      );
      assert.equal(ownHistorical.items.length, 3);
      assert.equal(
        ownHistorical.items.reduce((n, r) => n + r.amountCents, 0),
        14300
      );
      assert.ok(ownHistorical.items.every((r) => r.status === 'source-confirmed'));
      assert.doesNotMatch(JSON.stringify(ownHistorical), /PRIVATE|authority|HISTORICAL late/);
      await db.runTransaction(async (tx) => {
        const stillExpired = await require('./membership-eligibility').context(
          db,
          tx,
          h.membershipId,
          { now: oldNow }
        );
        assert.equal(stillExpired.financialCurrent, false);
        assert.equal(
          await require('./membership-benefits').principal(db, tx, stillExpired, oldNow),
          false
        );
      });

      const waiverOld = await seed('historical-waiver');
      await cash(waiverOld, 0, 'original-principal', '140.00', '2027-08-03');
      await db
        .doc('memberships/' + waiverOld.membershipId)
        .update({ status: 'ceased', cessationDecisionId: 'synthetic-other-cessation' });
      await db.doc('_membershipDecisions/synthetic-other-cessation').set({
        state: 'ceased',
        category: 'ordinary',
        membershipId: waiverOld.membershipId,
        personId: waiverOld.personId,
        reason: 'synthetic-reviewed-cessation',
        effectiveDate: '2028-01-01'
      });
      const waiverOldMember = (await db.doc('memberships/' + waiverOld.membershipId).get()).data(),
        oldWaiverPreview = await D.waiverPreview(
          db,
          actor,
          { periodId: waiverOld.periodId },
          { now: oldNow }
        );
      const oldWaiver = await D.recordWaiver(
        db,
        actor,
        {
          periodId: waiverOld.periodId,
          sourceHash: oldWaiverPreview.sourceHash,
          waivedLateFee: '3.00',
          ecApproved: true,
          ecApprovalReference: 'EC-synthetic-old-dues',
          notes: 'Existing EC waiver of late fee only',
          operationId: randomUUID()
        },
        { now: oldNow }
      );
      assert.equal(oldWaiver.clearance.reviewRequired, true);
      const zero = {
          ...historical,
          periodId: waiverOld.periodId,
          operationId: randomUUID(),
          receipts: []
        },
        zeroPreview = await H.preview(db, actor, zero, { now: oldNow });
      assert.equal(zeroPreview.lateFeeDueCents, 0);
      const zeroResult = await H.record(
        db,
        actor,
        { ...historicalBody, ...zero, reviewToken: zeroPreview.reviewToken },
        hOptions
      );
      assert.equal(zeroResult.amountCents, 0);
      assert.equal(zeroResult.fullySettled, true);
      const waivedPeriod = (await db.doc('membershipPeriods/' + waiverOld.periodId).get()).data();
      assert.equal(waivedPeriod.verifiedPaidCents, 14000);
      assert.equal(waivedPeriod.waivedLateFeeCents, 300);
      assert.equal(waivedPeriod.verifiedLateFeePaidCents, 0);
      assert.deepEqual(
        (await db.doc('memberships/' + waiverOld.membershipId).get()).data(),
        waiverOldMember
      );
      const historicAudit = await db
        .collection('auditLog')
        .where('action', 'in', [
          'membership.historical_late_previewed',
          'membership.historical_late_recorded'
        ])
        .get();
      assert.doesNotMatch(
        JSON.stringify(historicAudit.docs.map((d) => d.data())),
        /PRIVATE|HISTORICAL late|amountCents/
      );
    } finally {
      flags.forEach((k, i) =>
        old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])
      );
      await db.terminate();
      await deleteApp(app);
    }
  }
);
