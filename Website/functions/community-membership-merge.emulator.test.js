const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { getAuth } = require('firebase-admin/auth');
const A = require('./community-account-merge'),
  Fees = require('./community-membership-merge-fees'),
  Two = require('./community-membership-merge'),
  Register = require('./membership-register'),
  Eligibility = require('./membership-eligibility'),
  R = require('./membership-renewal-payments'),
  F = require('./membership-fees-model'),
  E = require('./membership-payment-evidence');
const skip = !process.env.FIRESTORE_EMULATOR_HOST;
const REASON = 'Same person, seen face to face with photo identification.',
  DAY = 86400000;
const officer = (uid, email) => ({
  uid,
  token: { uid, email, email_verified: true, firebase: { sign_in_provider: 'google.com' } }
});
const secretary = officer('b8m-secretary', 'b8m-secretary@example.invalid'),
  treasurer = officer('b8m-treasurer', 'b8m-treasurer@example.invalid'),
  president = officer('b8m-president', 'b8m-president@example.invalid'),
  owner = officer('b8m-owner', 'admin@muhammadiwelfare.org.au');

async function world(now, fn) {
  const app = initializeApp({ projectId: 'demo-mwa-auth' }, 'b8m-' + randomUUID()),
    db = getFirestore(app),
    auth = getAuth(app),
    run = randomUUID().slice(0, 8),
    on = { on: true, now };
  let next = 0;
  const data = async (path) => (await db.doc(path).get()).data(),
    write = (path, value) => db.doc(path).set(value);
  /** A member record without an account. */
  async function member({ joinedOn, status = 'active', category = 'ordinary', confirmed = true }) {
    const n = run + '-' + ++next,
      id = 'ms-' + n,
      personId = 'p-' + n,
      number = 'SYN-' + n,
      decisionId = 'admit-' + n;
    await write('communityPeople/' + personId, {
      personId,
      revision: 1,
      profile: { firstName: 'Synthetic', lastName: 'Twin ' + run, email: n + '@example.invalid' }
    });
    await write('memberships/' + id, {
      membershipId: id,
      personId,
      membershipNumber: number,
      category,
      status,
      admissionDecisionId: decisionId,
      ...(joinedOn ? { joinedAt: joinedOn } : {})
    });
    if (confirmed)
      await write('_membershipDecisions/' + decisionId, {
        state: 'approved',
        category,
        membershipId: id,
        personId,
        admissionType: 'ordinary-historical-register',
        paymentVerified: false,
        historicalAdmission: { joinDate: joinedOn || null },
        createdAt: '2025-01-01T00:00:00.000Z'
      });
    await write('_membershipNumbers/' + E.hash(number), {
      membershipId: id,
      membershipNumber: number
    });
    await write('_communityMembershipIndex/' + personId, { personId, membershipId: id });
    await write('_membershipReferrerSearch/' + id, { personId, tokens: ['synthetic'] });
    return { id, personId, number, decisionId };
  }
  /** A paid year, with the receipt, allocation and reference behind it. */
  async function paid(m, year, { receivedOn, joiningFeeCents = 0, cash = true } = {}) {
    const id = E.hash([m.id, year]),
      fee = F.quote('ordinary', year, 'renewal'),
      totalCents = fee.annualFeeCents + joiningFeeCents,
      referenceId = E.hash(['manual', m.id, year]),
      applicationId = joiningFeeCents ? 'app-' + m.id : 'rn_' + id,
      allocationId = E.hash([referenceId, applicationId]);
    if (cash) {
      await write('_membershipPaymentReferences/' + referenceId, {
        method: 'cash',
        reference: m.id,
        receivedDate: receivedOn,
        sourceTotalCents: totalCents,
        allocatedCents: totalCents,
        verifiedBy: 'b8m-treasurer',
        verifiedAt: receivedOn + 'T02:00:00.000Z'
      });
      await write('_membershipPaymentAllocations/' + allocationId, {
        allocationId,
        referenceId,
        applicationId,
        membershipId: m.id,
        personId: m.personId,
        amountCents: totalCents,
        currency: 'AUD',
        method: 'cash',
        verifiedBy: 'b8m-treasurer',
        verifiedAt: receivedOn + 'T02:00:00.000Z'
      });
      await write('_membershipReceipts/r-' + id, {
        number: 'MR-' + m.number + '-' + year,
        kind: joiningFeeCents ? 'joining' : 'renewal',
        periodId: id,
        membershipId: m.id,
        personId: m.personId,
        allocationIds: [allocationId],
        amountCents: totalCents,
        paidOn: receivedOn,
        copies: {}
      });
    }
    await write('membershipPeriods/' + id, {
      periodId: id,
      membershipId: m.id,
      personId: m.personId,
      startDate: fee.period.startDate,
      endDate: fee.period.endDate,
      feeSnapshot: {
        ...fee,
        ...(joiningFeeCents ? { purpose: 'new-member', joiningFeeCents, totalCents } : {})
      },
      expectedCents: totalCents,
      verifiedPaidCents: totalCents,
      paymentStatus: 'verified',
      allocationIds: cash ? [allocationId] : []
    });
    return { id, allocationId, referenceId, totalCents, annual: fee.annualFeeCents };
  }
  /** An issued, unpaid renewal bill after a paid year. */
  async function billed(m, year, createdAt) {
    const id = E.hash([m.id, year]),
      fee = F.quote('ordinary', year, 'renewal'),
      prior = E.hash([m.id, year - 1]),
      decision = {
        membershipId: m.id,
        personId: m.personId,
        category: 'ordinary'
      };
    await db.doc('_membershipDecisions/' + m.decisionId).update({
      paymentVerified: true,
      periodId: prior
    });
    await db.doc('memberships/' + m.id).update({ currentPeriodId: prior });
    await write('_membershipDecisions/bill-' + id, {
      ...decision,
      state: 'fee-issued',
      periodId: id,
      admissionDecisionId: m.decisionId,
      previousCurrentPeriodId: prior,
      feeSnapshot: fee,
      createdAt
    });
    await write('membershipPeriods/' + id, {
      periodId: id,
      membershipId: m.id,
      personId: m.personId,
      startDate: fee.period.startDate,
      endDate: fee.period.endDate,
      feeSnapshot: fee,
      expectedCents: fee.totalCents,
      verifiedPaidCents: 0,
      paymentStatus: 'awaiting-payment',
      billingDecisionId: 'bill-' + id
    });
    return id;
  }
  const pair = (a, b) => ({ personA: a.personId, personB: b.personId });
  const preview = (a, b) => A.preview(db, auth, secretary, pair(a, b), { now });
  async function send(a, b) {
    const p = await preview(a, b);
    const sent = await A.request(
      db,
      auth,
      secretary,
      {
        ...pair(a, b),
        reviewToken: p.reviewToken,
        identityChecked: true,
        method: 'in-person',
        reason: REASON,
        confirmed: true,
        operationId: randomUUID()
      },
      on
    );
    return { ...sent, view: p };
  }
  const revision = async (id) => (await data('_communityAccountMerges/' + id)).revision;
  const act = async (fn, who, requestId, extra = {}, options = {}) =>
    fn(
      db,
      auth,
      who,
      { requestId, revision: await revision(requestId), confirmed: true, ...extra },
      { ...on, ...options }
    );
  const fees = async (who, requestId, extra, fn = Fees.decide) =>
    fn(
      db,
      who,
      {
        requestId,
        revision: await revision(requestId),
        decision: 'confirm',
        confirmed: true,
        ...extra
      },
      on
    );
  const approve = (id) => act(A.decide, owner, id, { decision: 'approve' });
  const undo = async (id) => {
    await act(A.undoRequest, secretary, id, { reason: REASON });
    return act(A.undoDecide, owner, id, { decision: 'approve' });
  };
  try {
    for (const [o, office] of [
      [secretary, 'secretary'],
      [treasurer, 'treasurer'],
      [president, 'president'],
      [owner, '']
    ]) {
      await write('users/' + o.uid, { role: 'admin', email: o.token.email });
      await write('adminAllowlist/' + o.token.email, {
        uid: o.uid,
        membershipOffice: office,
        modules: [
          'membership-community',
          'membership-admin',
          'membership-finance',
          'membership-election'
        ]
      });
    }
    await fn({
      db,
      auth,
      run,
      data,
      write,
      member,
      paid,
      billed,
      preview,
      send,
      act,
      fees,
      approve,
      undo
    });
  } finally {
    await deleteApp(app);
  }
}
const money = async (db) => {
  const rows = async (name) =>
    (await db.collection(name).get()).docs.map((d) => ({ ...d.data(), id: d.id }));
  return require('./membership-reports').money(
    await rows('membershipPeriods'),
    await rows('_membershipPaymentAllocations'),
    await rows('_membershipPaymentReferences'),
    '2030-01-01'
  );
};

test('the earlier membership is kept unless only it has ended', () => {
  const m = (number, joinedOn, status) => ({ number, joinedOn, data: { status } }),
    old = m('A-2', '2015-01-01', 'active'),
    late = m('A-1', '2024-01-01', 'active');
  const pick = (a, b) => [Two.choose(a, b), Two.choose(b, a)];
  for (const c of pick(old, late)) assert.deepEqual([c.kept.number, c.rule], ['A-2', 'earlier']);
  for (const c of pick(m('A-2', '2015-01-01', 'ceased'), late))
    assert.deepEqual([c.kept.number, c.rule], ['A-1', 'current']);
  for (const c of pick(m('A-2', '2015-01-01', 'ceased'), m('A-1', '2024-01-01', 'ceased')))
    assert.deepEqual([c.kept.number, c.rule], ['A-2', 'both-ended']);
  // The same joining date: the lower number is kept.
  for (const c of pick(m('A-10', '2015-01-01', 'active'), m('A-9', '2015-01-01', 'active')))
    assert.equal(c.kept.number, 'A-9');
});

test(
  'an old member who joined again: one year counts once with the original receipt',
  { skip },
  () =>
    world(Date.parse('2026-12-18T01:00:00Z'), async (w) => {
      const { db, data } = w,
        old = await w.member({ joinedOn: '2015-03-01', status: 'approved' }),
        again = await w.member({ joinedOn: '2026-09-01' }),
        year = await w.paid(again, 2026, { receivedOn: '2026-09-01', joiningFeeCents: 2000 }),
        keptPeriod = E.hash([old.id, 2026]),
        moved = E.hash([year.referenceId, 'rn_' + keptPeriod]),
        paths = [
          'memberships/' + old.id,
          'memberships/' + again.id,
          'communityPeople/' + old.personId,
          'communityPeople/' + again.personId,
          'membershipPeriods/' + year.id,
          'membershipPeriods/' + keptPeriod,
          '_membershipPaymentAllocations/' + year.allocationId,
          '_membershipPaymentAllocations/' + moved,
          '_membershipReferrerSearch/' + again.id,
          '_communityAliases/' + again.personId
        ],
        snapshot = () =>
          Promise.all(
            paths.map(async (p) => {
              const { revision: _r, updatedAt: _u, ...rest } = (await data(p)) || {};
              return rest;
            })
          ),
        before = await snapshot(),
        received = await money(db);
      const { requestId: id, view, treasurer: needed } = await w.send(again, old);
      assert.equal(needed, true);
      assert.equal(view.survivorId, old.personId);
      assert.equal(view.memberships.rule, 'earlier');
      const [line] = view.memberships.lines;
      assert.deepEqual(
        [line.outcome, line.countedCents, line.extraCents],
        ['counted', year.annual, 2000]
      );
      assert.deepEqual(line.receipts, [`MR-${again.number}-2026`]);
      // The Treasurer comes first, and only the Treasurer.
      await assert.rejects(w.approve(id), /Treasurer must confirm/);
      for (const who of [secretary, president, owner])
        await assert.rejects(w.fees(who, id, {}), { status: 403 });
      await assert.rejects(w.fees(treasurer, id, {}), /Choose what happens/);
      const choices = { [line.periodId]: 'return' };
      await assert.rejects(w.fees(treasurer, id, { choices }), /Say why/);
      assert.deepEqual(await snapshot(), before);
      await w.fees(treasurer, id, { choices, note: 'The joining fee was not needed.' });
      assert.equal((await w.approve(id)).status, 'approved');

      const kept = await data('memberships/' + old.id),
        dup = await data('memberships/' + again.id);
      assert.deepEqual(
        [kept.membershipNumber, kept.joinedAt, kept.status, kept.currentPeriodId],
        [old.number, '2015-03-01', 'active', keptPeriod]
      );
      assert.deepEqual([dup.status, dup.duplicateOfMembershipId], ['duplicate', old.id]);
      assert.equal(
        (await data('_membershipNumbers/' + E.hash(again.number))).membershipId,
        again.id
      );
      assert.equal((await data('_membershipPaymentAllocations/' + moved)).amountCents, year.annual);
      assert.equal(
        (await data('_membershipPaymentAllocations/' + year.allocationId)).amountCents,
        2000
      );
      assert.equal(
        (await db.collection('_membershipReceipts').where('membershipId', '==', old.id).get()).size,
        0
      );
      // The same money is reported once.
      const after = await money(db);
      assert.equal(after.verifiedReceivedCents, received.verifiedReceivedCents);
      assert.equal(after.heldReceiptCount, received.heldReceiptCount);
      // The kept membership is paid for this year in every later check, and can be billed next year.
      const now = Date.parse('2026-12-18T02:00:00Z');
      await db.runTransaction(async (tx) => {
        const c = await Eligibility.context(db, tx, old.id, { now });
        assert.equal(c.financialCurrent, true);
        assert.equal(c.ledgerUnverified, false);
        assert.equal(await require('./membership-benefits').principal(db, tx, c, now), true);
        await require('./membership-renewal-billing').source(
          db,
          tx,
          { membershipId: old.id },
          Date.parse('2027-04-15T01:00:00Z')
        );
        await assert.rejects(Eligibility.context(db, tx, again.id, { now }), { status: 409 });
      });
      // Reminders, billing and voting lists leave the duplicate out.
      assert.deepEqual(
        await require('./membership-renewal-automation').member(db, again.id, {
          now: Date.parse('2027-04-15T01:00:00Z')
        }),
        { skipped: true }
      );
      const election = [];
      for (let after = ''; after !== null;) {
        const page = await require('./membership-history').list(db, president, after);
        election.push(...page.items.map((i) => i.membershipId));
        after = page.next;
      }
      assert.ok(election.includes(old.id) && !election.includes(again.id));
      // Searching either number finds the kept membership once.
      for (const q of [old.number, again.number]) {
        const found = await Register.search(db, president, { q });
        assert.deepEqual(
          found.items.map((i) => i.membershipId),
          [old.id]
        );
      }
      const detail = await Register.detail(db, president, { membershipId: again.id }, { now });
      assert.equal(detail.membershipId, old.id);
      assert.equal(detail.duplicates[0].membershipNumber, again.number);
      assert.equal(detail.duplicates[0].years[0].countedCents, year.annual);
      assert.equal(detail.duplicates[0].receipts[0].number, `MR-${again.number}-2026`);

      const list = await Fees.list(db, treasurer),
        item = list.items.find((i) => i.requestId === id);
      assert.equal(list.canAct, true);
      assert.equal(item.returnDue, true);
      assert.equal((await Fees.list(db, president)).canAct, false);

      const undone = await w.undo(id);
      assert.equal(undone.status, 'undone');
      assert.deepEqual(await snapshot(), before);
      const decisions = await db
        .collection('_membershipDecisions')
        .where('membershipId', '==', old.id)
        .get();
      assert.deepEqual(decisions.docs.map((d) => d.data().state).sort(), [
        'approved',
        'undone-merge'
      ]);
      assert.equal((await money(db)).verifiedReceivedCents, received.verifiedReceivedCents);
    })
);

test('a suspended member whose bill was paid on the duplicate becomes active again', { skip }, () =>
  world(Date.parse('2027-08-10T01:00:00Z'), async (w) => {
    const { db, data } = w,
      now = Date.parse('2027-08-10T01:00:00Z'),
      old = await w.member({ joinedOn: '2016-02-01', status: 'suspended' }),
      second = await w.member({ joinedOn: '2025-10-01' });
    await w.paid(old, 2026, { receivedOn: '2026-07-02' });
    const bill = await w.billed(old, 2027, '2027-04-05T01:00:00.000Z'),
      suspension = 'suspend-' + old.id;
    await db.doc('memberships/' + old.id).update({ suspensionDecisionId: suspension });
    await w.write('_membershipDecisions/' + suspension, {
      state: 'suspended',
      reason: 'annual-fee-nonpayment',
      category: 'ordinary',
      membershipId: old.id,
      personId: old.personId,
      overduePeriodId: bill,
      previousAdmissionDecisionId: old.decisionId,
      effectiveDate: '2027-08-01'
    });
    // Paid on the duplicate before the kept membership's own bill was issued.
    await w.paid(second, 2026, { receivedOn: '2026-07-03' });
    const paid = await w.paid(second, 2027, { receivedOn: '2027-04-01' });
    const { requestId: id, view } = await w.send(old, second);
    assert.deepEqual(
      view.memberships.lines.map((l) => [l.outcome, l.countedCents, l.extraCents]),
      [
        ['extra', 0, paid.annual],
        ['counted', paid.annual, 0]
      ]
    );
    await w.fees(treasurer, id, {
      choices: { [view.memberships.lines[0].periodId]: 'keep' },
      note: 'The member asked MWA to keep the extra year.'
    });
    const billBefore = await data('membershipPeriods/' + bill);
    assert.equal((await w.approve(id)).status, 'approved');
    assert.equal((await data('memberships/' + old.id)).status, 'active');
    await db.runTransaction(async (tx) => {
      const c = await R.read(db, tx, bill, { now, allowPaid: true });
      await R.paidEvidence(db, tx, c);
      assert.equal(c.paid, true);
      const e = await Eligibility.context(db, tx, old.id, { now });
      assert.equal(e.financialCurrent, true);
      assert.equal(e.standingHistoryUnverified, false);
      assert.equal(await require('./membership-benefits').principal(db, tx, e, now), true);
    });
    assert.equal((await w.undo(id)).status, 'undone');
    assert.equal((await data('memberships/' + old.id)).status, 'suspended');
    const { paymentRevision, ...billAfter } = await data('membershipPeriods/' + bill);
    assert.deepEqual(billAfter, billBefore);
    assert.ok(paymentRevision > 0);
    // The bill can be paid in the normal way again.
    await db.runTransaction((tx) => R.read(db, tx, bill, { now }));
  })
);

test(
  'fees: skipped when there are none, sent back, extra returned, and undo limits',
  { skip },
  () =>
    world(Date.parse('2027-12-18T01:00:00Z'), async (w) => {
      const { db, data } = w,
        a = await w.member({ joinedOn: '2012-01-01', status: 'ceased' }),
        b = await w.member({ joinedOn: '2022-01-01' });
      const plain = await w.send(a, b);
      assert.equal(plain.treasurer, false);
      assert.equal(plain.view.survivorId, b.personId);
      assert.equal(plain.view.memberships.rule, 'current');
      assert.equal((await w.approve(plain.requestId)).status, 'approved');
      assert.equal((await data('memberships/' + b.id)).joinedAt, '2022-01-01');
      // A change of standing on the kept membership stops an undo.
      await db.doc('memberships/' + b.id).update({ status: 'suspended' });
      await assert.rejects(w.act(A.undoPreview, secretary, plain.requestId), /change of standing/);

      const c = await w.member({ joinedOn: '2018-01-01' }),
        d = await w.member({ joinedOn: '2023-01-01' });
      await w.paid(c, 2027, { receivedOn: '2027-07-05' });
      const twice = await w.paid(d, 2027, { receivedOn: '2027-07-06' }),
        earlier = await w.paid(d, 2026, { receivedOn: '2026-07-06' });
      let sent = await w.send(c, d);
      assert.deepEqual(
        sent.view.memberships.lines.map((l) => l.outcome),
        ['recorded', 'extra']
      );
      const back = await w.fees(treasurer, sent.requestId, {
        decision: 'send-back',
        note: 'The July receipt belongs to someone else.'
      });
      assert.equal(back.status, 'returned');
      await assert.rejects(w.approve(sent.requestId), { status: 409 });

      const choose = { choices: { [twice.id]: 'return' }, note: 'Paid twice for the same year.' };
      sent = await w.send(c, d);
      await w.fees(treasurer, sent.requestId, choose);
      // Anything that changes after the Treasurer confirms goes back to the Secretary.
      const ref = db.doc('membershipPeriods/' + earlier.id);
      await ref.update({ verifiedPaidCents: 1 });
      assert.equal((await w.approve(sent.requestId)).status, 'returned');
      await ref.update({ verifiedPaidCents: earlier.totalCents });

      sent = await w.send(c, d);
      await w.fees(treasurer, sent.requestId, choose);
      const keptBefore = await data('memberships/' + c.id);
      assert.equal((await w.approve(sent.requestId)).status, 'approved');
      assert.deepEqual(await data('memberships/' + c.id), keptBefore);
      const giveBack = (extra) =>
        w.fees(
          treasurer,
          sent.requestId,
          { returnedOn: '2027-12-18', reference: 'Transfer 44', ...extra },
          Fees.returned
        );
      await assert.rejects(giveBack({ returnedOn: '2027-12-01' }), /before the merge/);
      await w.act(A.undoPreview, secretary, sent.requestId);
      await giveBack();
      await assert.rejects(giveBack(), /no extra payment/);
      await assert.rejects(w.act(A.undoPreview, secretary, sent.requestId), /was returned/);
      await assert.rejects(
        w.act(
          A.undoPreview,
          secretary,
          plain.requestId,
          {},
          { now: Date.parse('2027-12-18T01:00:00Z') + 31 * DAY }
        ),
        /30 days/
      );
    })
);

test('unpaid bills on the duplicate are closed; unsafe pairs are refused', { skip }, () =>
  world(Date.parse('2027-07-10T01:00:00Z'), async (w) => {
    const { db, data } = w,
      refused = (a, b, reason) => assert.rejects(w.preview(a, b), reason),
      a = await w.member({ joinedOn: '2014-01-01' }),
      b = await w.member({ joinedOn: '2021-01-01' });
    await w.paid(b, 2026, { receivedOn: '2026-07-02' });
    const bill = await w.billed(b, 2027, '2027-04-05T01:00:00.000Z'),
      review = '_membershipRenewalReviews/' + E.hash(['standing-review', b.id, 2027]);
    await w.write(review, { membershipId: b.id, targetYear: 2027, state: 'review-required' });
    await w.paid(a, 2026, { receivedOn: '2026-07-01' });
    const owing = (await money(db)).recordedAnnualOutstandingCents,
      sent = await w.send(a, b),
      due = (await data('membershipPeriods/' + bill)).expectedCents;
    assert.deepEqual(sent.view.memberships.closedBills, [
      (await data('membershipPeriods/' + bill)).feeSnapshot.period.label
    ]);
    await w.fees(treasurer, sent.requestId, {
      choices: { [sent.view.memberships.lines[0].periodId]: 'keep' },
      note: 'Agreed with the member by phone.'
    });
    await w.approve(sent.requestId);
    assert.equal((await data('membershipPeriods/' + bill)).paymentStatus, 'closed-duplicate');
    assert.equal((await data(review)).state, 'closed-duplicate');
    assert.equal((await money(db)).recordedAnnualOutstandingCents, owing - due);
    await db.doc(review).update({ lastCheckedAt: 'later' });
    assert.equal((await w.undo(sent.requestId)).status, 'undone');
    assert.equal((await data('membershipPeriods/' + bill)).paymentStatus, 'awaiting-payment');

    await refused(a, await w.member({}), /joining date/);
    await refused(a, await w.member({ joinedOn: '2020-01-01', confirmed: false }), /joining date/);
    await refused(
      a,
      await w.member({ joinedOn: '2020-01-01', status: 'review-required' }),
      /joining date/
    );
    await refused(
      a,
      await w.member({ joinedOn: '2020-01-01', category: 'honorary' }),
      /Honorary and the other is Ordinary/
    );
    const held = await w.member({ joinedOn: '2020-01-01' }),
      period = await w.paid(held, 2026, { receivedOn: '2026-07-02' });
    await db.doc('membershipPeriods/' + period.id).update({ financialReviewRequired: true });
    await refused(a, held, /financial review/);
    // This year was paid only on the duplicate, but nothing shows where the money came from.
    const noProof = await w.member({ joinedOn: '2020-01-01' });
    await w.paid(noProof, 2027, { receivedOn: '2027-07-02', cash: false });
    await refused(a, noProof, /original receipt/);
  })
);
