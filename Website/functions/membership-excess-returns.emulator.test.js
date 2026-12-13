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
        originalPayerVerified: true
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
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
