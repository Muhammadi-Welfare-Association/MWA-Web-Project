const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  R = require('./membership-excess-returns'),
  E = require('./membership-payment-evidence'),
  F = require('./membership-fees-model');
test(
  'verified manual excess returns preserve paid membership, require original sources and current office authority, cap funds and survive lost retries',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-excess-return' }, 'excess-' + randomUUID()),
      db = getFirestore(app),
      now = Date.now(),
      date = F.sydneyDate(now),
      at = new Date(now).toISOString(),
      actor = {
        uid: 'treasurer',
        token: {
          email: 'treasurer@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      grant = db.doc('adminAllowlist/' + actor.token.email),
      fee = F.quote('ordinary', F.currentYear(now), 'new-member'),
      reference = 'Receipt  001',
      referenceId = E.hash(['manual', 'cash', 'RECEIPT 001']),
      periodId = E.hash(['member', fee.period.startYear]),
      allocationId = E.hash([referenceId, 'application']),
      sourceRef = db.doc('_membershipPaymentReferences/' + referenceId),
      value = {
        referenceId,
        amount: '30.00',
        reason: 'overpayment',
        returnedOn: date,
        returnReference: 'Return  001',
        authorityReference: 'PRIVATE approved financial delegation',
        sourceReference: 'PRIVATE bank/receipt evidence',
        notes: 'PRIVATE return reconciliation'
      },
      options = { now, enabled: true };
    const preview = () => R.preview(db, actor, value, { now }),
      body = (p) => ({
        ...value,
        reviewToken: p.reviewToken,
        operationId: randomUUID(),
        confirmed: true,
        paymentReturned: true,
        originalPayerVerified: true,
        unallocatedFundsVerified: true
      });
    try {
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.token.email });
      await grant.set({
        uid: actor.uid,
        membershipOffice: 'treasurer',
        modules: ['membership-finance']
      });
      await db
        .doc('communityPeople/person')
        .set({ personId: 'person', profile: { firstName: 'Synthetic', lastName: 'Member' } });
      const member = {
        membershipId: 'member',
        personId: 'person',
        category: 'ordinary',
        status: 'active',
        membershipNumber: '0001',
        admissionDecisionId: 'activated',
        previousApprovalDecisionId: 'ec',
        currentPeriodId: periodId,
        joinedAt: at
      };
      await db.doc('memberships/member').set(member);
      await db.doc('_membershipDecisions/activated').set({
        state: 'approved',
        category: 'ordinary',
        admissionType: 'ordinary-payment-activation',
        membershipId: 'member',
        personId: 'person',
        applicationId: 'application',
        periodId,
        paymentVerified: true,
        createdAt: at
      });
      await db.doc('_membershipDecisions/ec').set({
        state: 'approved_pending_payment',
        category: 'ordinary',
        admissionType: 'ordinary-ec-approval',
        membershipId: 'member',
        personId: 'person',
        applicationId: 'application',
        feeSnapshot: fee,
        createdAt: at
      });
      await db.doc('membershipApplications/application').set({
        state: 'approved',
        membershipId: 'member',
        applicantPersonId: 'person',
        paymentVerifiedAt: at,
        feeSnapshot: fee
      });
      const period = {
        periodId,
        membershipId: 'member',
        personId: 'person',
        startDate: fee.period.startDate,
        endDate: fee.period.endDate,
        feeSnapshot: fee,
        expectedCents: 14000,
        verifiedPaidCents: 14000,
        paymentStatus: 'verified',
        allocationIds: [allocationId]
      };
      await db.doc('membershipPeriods/' + periodId).set(period);
      const receipt = {
        method: 'cash',
        reference,
        receivedDate: date,
        sourceTotalCents: 20000,
        allocatedCents: 14000,
        verifiedBy: actor.uid,
        verifiedAt: at
      };
      await sourceRef.set(receipt);
      const allocation = {
        allocationId,
        referenceId,
        applicationId: 'application',
        membershipId: 'member',
        personId: 'person',
        amountCents: 14000,
        currency: 'AUD',
        method: 'cash',
        verifiedBy: actor.uid,
        verifiedAt: at
      };
      await db.doc('_membershipPaymentAllocations/' + allocationId).set(allocation);
      let p = await preview();
      assert.equal(p.availableCents, 6000);
      assert.equal(p.recordsOnly, true);
      await assert.rejects(R.record(db, actor, body(p), { now, enabled: false }), { status: 503 });
      for (const change of [
        { confirmed: false },
        { originalPayerVerified: false },
        { unallocatedFundsVerified: false },
        { paymentReturned: false }
      ])
        await assert.rejects(R.record(db, actor, { ...body(p), ...change }, options), {
          status: 400
        });
      await assert.rejects(R.preview(db, actor, { ...value, amount: '60.01' }, { now }), {
        status: 409
      });
      await grant.update({ membershipOffice: null });
      await assert.rejects(preview(), { status: 403 });
      await grant.update({ membershipOffice: 'treasurer' });
      await sourceRef.update({ financialReviewRequired: true });
      await assert.rejects(R.record(db, actor, body(p), options), { status: 409 });
      await sourceRef.set(receipt);
      p = await preview();
      const originalPeriod = (await db.doc('membershipPeriods/' + periodId).get()).data();
      await db
        .doc('membershipPeriods/' + periodId)
        .update({ paymentStatus: 'part-paid', verifiedPaidCents: 13000 });
      await assert.rejects(preview(), { status: 409 });
      await db.doc('membershipPeriods/' + periodId).set(originalPeriod);
      p = await preview();
      const stable = body(p),
        results = await Promise.all([
          R.record(db, actor, stable, options),
          R.record(db, actor, stable, options)
        ]);
      assert.ok(results.some((r) => r.replayed));
      assert.equal((await db.collection('_membershipExcessReturns').get()).size, 1);
      const frozenProof = (
        await db.doc('_membershipPaymentRequests/' + results[0].returnId).get()
      ).data();
      assert.equal(frozenProof.before.sourceTotalCents, 20000);
      assert.equal(frozenProof.before.allocatedCents, 14000);
      assert.equal(frozenProof.before.returnedExcessCents, 0);
      assert.match(frozenProof.sourceReviewSeal, /^[a-f0-9]{64}$/);

      assert.equal((await sourceRef.get()).data().returnedExcessCents, 3000);
      assert.equal((await sourceRef.get()).data().allocatedCents, 14000);
      assert.deepEqual((await db.doc('memberships/member').get()).data(), member);
      assert.deepEqual((await db.doc('membershipPeriods/' + periodId).get()).data(), period);
      assert.deepEqual(
        (await db.doc('_membershipPaymentAllocations/' + allocationId).get()).data(),
        allocation
      );
      await assert.rejects(
        R.preview(
          db,
          actor,
          { ...value, returnReference: ' return 001 ', amount: '0.01' },
          { now }
        ),
        { status: 409 }
      );
      const secondValue = { ...value, returnReference: 'Return 002' },
        secondPreview = await R.preview(db, actor, secondValue, { now });
      await R.record(
        db,
        actor,
        { ...body(secondPreview), ...secondValue, operationId: randomUUID() },
        options
      );
      assert.equal((await sourceRef.get()).data().returnedExcessCents, 6000);
      await assert.rejects(preview(), { status: 409 });
      await assert.rejects(R.record(db, actor, { ...stable, notes: 'Changed evidence' }, options), {
        status: 409
      });
      await grant.update({ modules: [] });
      await assert.rejects(R.record(db, actor, stable, options), { status: 403 });
      await grant.update({ modules: ['membership-finance'] });
      const returns = await db.collection('_membershipExcessReturns').get(),
        returnRef = returns.docs[0].ref,
        returnData = returns.docs[0].data();
      await returnRef.update({ amountCents: 1 });
      assert.equal((await R.list(db, actor, '', { now })).items[0].reviewRequired, true);
      await returnRef.set(returnData);
      await sourceRef.update({ returnedExcessCents: 0 });
      assert.equal((await R.list(db, actor, '', { now })).items[0].reviewRequired, true);
      await sourceRef.set({ ...receipt, returnedExcessCents: 6000, excessReturnRevision: 2 });
      await assert.rejects(
        R.preview(
          db,
          actor,
          { ...value, reason: 'duplicate', returnReference: ' return 001 ', amount: '0.01' },
          { now }
        ),
        { status: 409 }
      );
      const audit = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify(audit.docs.map((d) => d.data())),
        /PRIVATE|Receipt|Return {2}|amountCents/
      );
      await sourceRef.set({ ...receipt, method: 'stripe', mode: 'test' });
      assert.equal((await R.list(db, actor, '', { now })).items[0].reviewRequired, true);
      await sourceRef.set({ ...receipt, returnedExcessCents: 6000, excessReturnRevision: 2 });
      const D = require('./membership-duplicate-receipts'),
        duplicate = {
          method: 'eftpos',
          primaryMethod: 'cash',
          reference: 'Duplicate  001',
          primaryReference: reference,
          sourceTotal: '140.00',
          receivedDate: date,
          sourceReference: 'PRIVATE duplicate received funds',
          authorityReference: 'PRIVATE actual authority',
          notes: 'PRIVATE separately received duplicate'
        };
      let dp = await D.preview(db, actor, duplicate, { now });
      assert.equal(dp.feeAllocationCents, 0);
      const cert = {
        ...duplicate,
        reviewToken: dp.reviewToken,
        operationId: randomUUID(),
        confirmed: true,
        fundsReceivedVerified: true,
        originalPayerVerified: true,
        duplicatePurposeVerified: true
      };
      await assert.rejects(D.certify(db, actor, cert, { now, enabled: false }), { status: 503 });
      for (const field of [
        'confirmed',
        'fundsReceivedVerified',
        'originalPayerVerified',
        'duplicatePurposeVerified'
      ])
        await assert.rejects(D.certify(db, actor, { ...cert, [field]: false }, options), {
          status: 400
        });
      await grant.update({ membershipOffice: null });
      await assert.rejects(D.certify(db, actor, cert, options), { status: 403 });
      await grant.update({ membershipOffice: 'treasurer' });
      await sourceRef.update({ financialReviewRequired: true });
      await assert.rejects(D.certify(db, actor, cert, options), { status: 409 });
      await sourceRef.set({ ...receipt, returnedExcessCents: 6000, excessReturnRevision: 2 });
      dp = await D.preview(db, actor, duplicate, { now });
      cert.reviewToken = dp.reviewToken;
      const certified = await Promise.all([
        D.certify(db, actor, cert, options),
        D.certify(db, actor, cert, options)
      ]);
      assert.ok(certified.some((v) => v.replayed));
      const dupRef = db.doc('_membershipPaymentReferences/' + dp.referenceId),
        dupSource = (await dupRef.get()).data();
      assert.equal(dupSource.allocatedCents, 0);
      assert.equal(certified[0].availableCents, 14000);
      assert.deepEqual((await db.doc('memberships/member').get()).data(), member);
      assert.deepEqual((await db.doc('membershipPeriods/' + periodId).get()).data(), period);
      await assert.rejects(D.certify(db, actor, { ...cert, operationId: randomUUID() }, options), {
        status: 409
      });
      await assert.rejects(
        D.preview(
          db,
          actor,
          {
            ...duplicate,
            reference: 'chain',
            primaryMethod: 'eftpos',
            primaryReference: duplicate.reference
          },
          { now }
        ),
        { status: 409 }
      );
      const proofRef = db.doc('_membershipPaymentRequests/' + dupSource.duplicateCertificationId),
        certProof = (await proofRef.get()).data();
      const ret = {
        ...value,
        referenceId: dp.referenceId,
        amount: '140.00',
        reason: 'duplicate',
        returnReference: 'Duplicate return 001'
      };
      for (const patch of [
        { duplicatePurposeVerified: false },
        { sourceReference: 'changed' },
        { afterSource: { ...certProof.afterSource, sourceTotalCents: 1 } }
      ]) {
        await proofRef.set({ ...certProof, ...patch });
        await assert.rejects(R.preview(db, actor, ret, { now }), { status: 409 });
      }
      await proofRef.set(certProof);
      await db
        .doc('membershipPeriods/' + periodId)
        .update({ paymentStatus: 'part-paid', verifiedPaidCents: 13000 });
      await assert.rejects(R.preview(db, actor, ret, { now }), { status: 409 });
      await db.doc('membershipPeriods/' + periodId).set(period);
      const rp = await R.preview(db, actor, ret, { now });
      await R.record(db, actor, { ...body(rp), ...ret }, options);
      assert.equal((await dupRef.get()).data().returnedExcessCents, 14000);
      assert.equal((await dupRef.get()).data().allocatedCents, 0);
      assert.equal((await D.certify(db, actor, cert, options)).availableCents, 0);
      assert.deepEqual((await db.doc('memberships/member').get()).data(), member);
      assert.deepEqual((await sourceRef.get()).data(), {
        ...receipt,
        returnedExcessCents: 6000,
        excessReturnRevision: 2
      });
      const rawId = E.hash(['manual', 'cash', 'RAW ZERO']);
      await db
        .doc('_membershipPaymentReferences/' + rawId)
        .set({ ...receipt, reference: 'Raw Zero', allocatedCents: 0 });
      await assert.rejects(
        R.preview(
          db,
          actor,
          { ...ret, referenceId: rawId, returnReference: 'raw return' },
          { now }
        ),
        { status: 409 }
      );
      const StripeReview = require('./membership-stripe-excess-review');
      await db.doc('membershipApplications/application').update({ applicantUid: 'synthetic-uid' });
      const nativeCreated = Math.floor(now / 1000) - 3600,
        checkout = {
          applicationId: 'application',
          uid: 'synthetic-uid',
          attemptId: 'attempt',
          feeHash: E.hash(fee),
          totalCents: 14000,
          sessionId: 'cs_test_duplicate',
          mode: 'test',
          status: 'closed-unpaid'
        },
        metadata = {
          integration: 'mwa-membership-v1',
          applicationId: 'application',
          attemptId: 'attempt',
          feeHash: E.hash(fee)
        },
        charge = {
          id: 'ch_duplicate',
          amount_captured: 14000,
          created: nativeCreated,
          livemode: false,
          paid: true,
          captured: true,
          currency: 'aud',
          amount: 14000,
          payment_intent: 'pi_duplicate',
          refunded: true,
          amount_refunded: 14000,
          disputed: false
        },
        session = {
          id: checkout.sessionId,
          livemode: false,
          mode: 'payment',
          metadata,
          client_reference_id: 'application',
          currency: 'aud',
          amount_total: 14000,
          amount_subtotal: 14000,
          status: 'complete',
          payment_status: 'paid',
          payment_intent: {
            id: 'pi_duplicate',
            livemode: false,
            status: 'succeeded',
            currency: 'aud',
            amount: 14000,
            amount_received: 14000,
            metadata,
            latest_charge: charge
          }
        },
        refundPage = {
          has_more: false,
          data: [
            {
              id: 're_duplicate',
              status: 'succeeded',
              currency: 'aud',
              amount: 14000,
              charge: charge.id,
              payment_intent: 'pi_duplicate',
              created: nativeCreated + 60
            }
          ]
        };
      await db.doc('_membershipStripeCheckouts/application').set(checkout);
      let providerCalls = 0,
        afterProvider = async () => {};
      const sdk = {
          checkout: {
            sessions: {
              retrieve: async () => {
                providerCalls++;
                return session;
              }
            }
          },
          refunds: {
            list: async () => {
              providerCalls++;
              await afterProvider();
              return refundPage;
            }
          }
        },
        inspectOptions = { now, enabled: true, stripeEnabled: true, mode: 'test' },
        inspection = () =>
          StripeReview.inspect(db, actor, sdk, { applicationId: 'application' }, inspectOptions);
      await assert.rejects(
        StripeReview.inspect(
          db,
          actor,
          sdk,
          { applicationId: 'application' },
          { ...inspectOptions, enabled: false }
        ),
        { status: 503 }
      );
      await grant.update({ membershipOffice: null });
      await assert.rejects(inspection(), { status: 403 });
      assert.equal(providerCalls, 0);
      await grant.update({ membershipOffice: 'treasurer' });
      const nativeProof = await inspection();
      assert.equal(nativeProof.returnedCents, 14000);
      assert.equal(nativeProof.inspectionOnly, true);
      assert.equal(nativeProof.recorded, false);
      assert.equal(
        (await db.doc('_membershipPaymentReferences/' + nativeProof.referenceId).get()).exists,
        false
      );
      assert.deepEqual((await db.doc('memberships/member').get()).data(), member);
      assert.deepEqual((await db.doc('membershipPeriods/' + periodId).get()).data(), period);
      refundPage.data[0].status = 'pending';
      await assert.rejects(inspection(), { status: 409 });
      refundPage.data[0].status = 'succeeded';
      await db
        .doc('_membershipPaymentReferences/' + nativeProof.referenceId)
        .set({ method: 'stripe', allocatedCents: 14000 });
      await assert.rejects(inspection(), { status: 409 });
      await db.doc('_membershipPaymentReferences/' + nativeProof.referenceId).delete();
      afterProvider = () => grant.update({ modules: [] });
      await assert.rejects(inspection(), { status: 403 });
      await grant.update({ modules: ['membership-finance'] });
      afterProvider = () => sourceRef.update({ financialReviewRequired: true });
      await assert.rejects(inspection(), { status: 409 });
      await sourceRef.set({ ...receipt, returnedExcessCents: 6000, excessReturnRevision: 2 });
      afterProvider = async () => {};
      await db.doc('_membershipStripeCheckouts/application').update({ feeHash: 'changed' });
      const callsBeforeHold = providerCalls;
      await assert.rejects(inspection(), { status: 409 });
      assert.equal(providerCalls, callsBeforeHold);
      await db.doc('_membershipStripeCheckouts/application').set(checkout);
      const Native = require('./membership-stripe-excess-records');
      refundPage.data = [
        { ...refundPage.data[0], id: 're_duplicate1', amount: 7000 },
        { ...refundPage.data[0], id: 're_duplicate2', amount: 7000 }
      ];
      let fullPreview = await inspection();
      const nativeBody = {
        applicationId: 'application',
        operationId: randomUUID(),
        reviewToken: fullPreview.reviewToken,
        confirmed: true,
        originalPayerVerified: true,
        unallocatedFundsVerified: true,
        paymentAuthorityVerified: true,
        sourceReference: 'PRIVATE native accounts evidence',
        authorityReference: 'PRIVATE native payment authority',
        notes: 'PRIVATE complete duplicate return reconciled'
      };
      const nativeRecord = (body = nativeBody, opts = inspectOptions) =>
        Native.record(db, actor, sdk, body, opts);
      await assert.rejects(nativeRecord(nativeBody, { ...inspectOptions, enabled: false }), {
        status: 503
      });
      for (const field of [
        'confirmed',
        'originalPayerVerified',
        'unallocatedFundsVerified',
        'paymentAuthorityVerified'
      ])
        await assert.rejects(nativeRecord({ ...nativeBody, [field]: false }), { status: 400 });
      refundPage.data = [{ ...refundPage.data[0], amount: 7000 }];
      charge.amount_refunded = 7000;
      charge.refunded = false;
      const partial = await inspection();
      await assert.rejects(nativeRecord({ ...nativeBody, reviewToken: partial.reviewToken }), {
        status: 409
      });
      charge.amount_refunded = 14000;
      charge.refunded = true;
      refundPage.data = [
        { ...refundPage.data[0], id: 're_duplicate1', amount: 7000 },
        { ...refundPage.data[0], id: 're_duplicate2', amount: 7000 }
      ];
      afterProvider = () => grant.update({ modules: [] });
      await assert.rejects(nativeRecord(), { status: 403 });
      await grant.update({ modules: ['membership-finance'] });
      afterProvider = async () => {};
      fullPreview = await inspection();
      nativeBody.reviewToken = fullPreview.reviewToken;
      const nativeResults = await Promise.all([nativeRecord(), nativeRecord()]);
      assert.ok(nativeResults.some((v) => v.replayed));
      assert.equal(nativeResults[0].returnCount, 2);
      assert.equal(nativeResults[0].amountCents, 14000);
      const nativeSourceRef = db.doc('_membershipPaymentReferences/' + fullPreview.referenceId),
        nativeSource = (await nativeSourceRef.get()).data();
      assert.equal(nativeSource.allocatedCents, 0);
      assert.equal(nativeSource.returnedExcessCents, 14000);
      assert.equal((await inspection()).recorded, true);
      assert.equal((await nativeRecord()).replayed, true);
      await assert.rejects(nativeRecord({ ...nativeBody, operationId: randomUUID() }), {
        status: 409
      });
      await assert.rejects(nativeRecord({ ...nativeBody, notes: 'changed' }), { status: 409 });
      const nativeRows = await db
        .collection('_membershipExcessReturns')
        .where('referenceId', '==', fullPreview.referenceId)
        .get();
      assert.equal(nativeRows.size, 2);
      const nativeRow = nativeRows.docs[0],
        nativeRowData = nativeRow.data();
      await nativeRow.ref.update({ amountCents: 1 });
      await assert.rejects(inspection(), { status: 409 });
      await nativeRow.ref.set(nativeRowData);
      const nativeBinding = db.doc('_membershipReturnReferences/' + nativeRow.id),
        nativeBindingData = (await nativeBinding.get()).data();
      await nativeBinding.update({ amountCents: 1 });
      await assert.rejects(nativeRecord(), { status: 409 });
      await nativeBinding.set(nativeBindingData);
      const nativeCase = db.doc('_membershipPaymentRequests/' + nativeResults[0].caseId),
        nativeCaseData = (await nativeCase.get()).data();
      await nativeCase.update({ unallocatedFundsVerified: false });
      await assert.rejects(inspection(), { status: 409 });
      await nativeCase.set(nativeCaseData);
      await nativeSourceRef.update({ returnedExcessCents: 1 });
      await assert.rejects(nativeRecord(), { status: 409 });
      await nativeSourceRef.set(nativeSource);
      const historicalProvider = (await R.list(db, actor, '', { now })).items.find(
        (item) => item.referenceId === fullPreview.referenceId
      );
      assert.equal(historicalProvider.providerOnly, true);
      assert.equal(historicalProvider.availableCents, 0);
      await assert.rejects(
        R.preview(db, actor, { ...ret, referenceId: fullPreview.referenceId }, { now }),
        { status: 409 }
      );
      await grant.update({ membershipOffice: null });
      await assert.rejects(nativeRecord(), { status: 403 });
      await grant.update({ membershipOffice: 'treasurer' });
      assert.deepEqual((await db.doc('memberships/member').get()).data(), member);
      assert.deepEqual((await db.doc('membershipPeriods/' + periodId).get()).data(), period);
      assert.deepEqual((await sourceRef.get()).data(), {
        ...receipt,
        returnedExcessCents: 6000,
        excessReturnRevision: 2
      });
      const finalAudit = await db.collection('auditLog').get();
      assert.doesNotMatch(
        JSON.stringify(finalAudit.docs.map((d) => d.data())),
        /PRIVATE|Duplicate {2}|amountCents|re_duplicate|pi_duplicate|ch_duplicate|cs_test_duplicate/
      );
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
