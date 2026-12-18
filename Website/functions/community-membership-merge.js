'use strict';
// Two memberships of the same person (B8 part 2, #292): which one is kept, what happens to each
// year's fees, and the writes. Fees are never added together, and no payment is entered again: a
// year paid only on the duplicate moves to the kept membership with its original receipt.
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model'),
  Budget = require('./membership-source-budget');
const STANDING = ['active', 'approved', 'suspended', 'ceased'],
  PAID = ['verified', 'verified-no-charge'],
  UNPAID = ['awaiting-payment', 'part-paid', 'late-fee-pending'],
  DUPLICATE = 'duplicate',
  CLOSED_BILL = 'closed-duplicate';
const hash = E.hash;
const whole = (n) => Number.isSafeInteger(n) && n >= 0;
const yearOf = (p) => p.feeSnapshot?.period?.startYear;

/** One membership with everything needed to decide, or a reason it must be corrected first. */
async function membership(db, tx, s) {
  const doc = s.members.docs[0],
    data = doc.data(),
    number = data.membershipNumber || '',
    name = number || 'One membership',
    joinedOn = Dates.day(data.joinedAt),
    [decision, numbered] = await Promise.all([
      M.validId(data.admissionDecisionId)
        ? tx.get(db.doc('_membershipDecisions/' + data.admissionDecisionId))
        : null,
      number ? tx.get(db.doc('_membershipNumbers/' + hash(number))) : null
    ]),
    d = decision?.data();
  if (!number || numbered.data()?.membershipId !== doc.id)
    M.fail(409, `${name} has no confirmed membership number. Correct it first.`);
  if (
    !STANDING.includes(data.status) ||
    !joinedOn ||
    d?.membershipId !== doc.id ||
    d.personId !== s.id
  )
    M.fail(
      409,
      `The joining date of ${name} is missing or not confirmed. Correct it first, because the earlier membership is the one that is kept.`
    );
  return {
    id: doc.id,
    ref: doc.ref,
    data,
    number,
    joinedOn,
    person: s,
    periods: s.periods.docs
      .filter((p) => p.data().membershipId === doc.id)
      .map((p) => ({ ref: p.ref, id: p.id, data: p.data() }))
  };
}
/** The earlier membership is kept, unless it has ended and the later one is current. */
function choose(a, b) {
  const order =
      a.joinedOn.localeCompare(b.joinedOn) ||
      a.number.localeCompare(b.number, 'en', { numeric: true }),
    [first, second] = order <= 0 ? [a, b] : [b, a],
    ended = (m) => m.data.status === 'ceased';
  return ended(first) && !ended(second)
    ? { kept: second, duplicate: first, rule: 'current' }
    : { kept: first, duplicate: second, rule: ended(first) ? 'both-ended' : 'earlier' };
}
/** The original payments behind one year, oldest first. */
async function sources(db, tx, owner, period) {
  const p = period.data,
    ids = p.allocationIds || [],
    stop = () =>
      M.fail(
        409,
        `The original receipt for ${label(period)} on ${owner.number} needs checking before it can be counted.`
      );
  if (!ids.length || ids.length > 20 || p.reinstatementAllocationIds?.length) stop();
  const rows = await Promise.all(
    ids.map(async (id) => {
      const ref = db.doc('_membershipPaymentAllocations/' + id),
        a = (await tx.get(ref)).data(),
        r = M.validId(a?.referenceId)
          ? (await tx.get(db.doc('_membershipPaymentReferences/' + a.referenceId))).data()
          : null;
      if (
        !r ||
        a.allocationId !== id ||
        a.membershipId !== owner.id ||
        a.personId !== owner.data.personId ||
        a.currency !== 'AUD' ||
        a.financialReviewRequired ||
        a.reversedAt ||
        !whole(a.amountCents) ||
        !a.amountCents ||
        !Budget.valid(r) ||
        r.allocatedCents < a.amountCents ||
        r.refunded ||
        r.financialReviewRequired ||
        r.method !== a.method ||
        (a.method === 'stripe' && r.mode !== a.mode) ||
        !Dates.validDate(r.receivedDate)
      )
        stop();
      return { ref, a, receivedOn: r.receivedDate };
    })
  );
  if (new Set(rows.map((r) => r.a.referenceId)).size !== rows.length) stop();
  return rows.sort(
    (x, y) =>
      x.receivedOn.localeCompare(y.receivedOn) || x.a.allocationId.localeCompare(y.a.allocationId)
  );
}
/**
 * The first `cents` of those payments, for one year of the kept membership. A payment that moves
 * in full keeps its own record. One that moves in part is split.
 */
function take(rows, cents, periodId) {
  const out = [];
  let left = cents;
  for (const row of rows) {
    const part = Math.min(left, row.a.amountCents);
    if (part > 0) {
      const whole = part === row.a.amountCents;
      out.push({
        row,
        cents: part,
        whole,
        allocationId: whole ? row.a.allocationId : hash([row.a.referenceId, 'rn_' + periodId])
      });
    }
    left -= part;
  }
  return out;
}
const label = (period) => period.data.feeSnapshot?.period?.label || period.data.startDate || '';
const total = (list) => list.reduce((n, x) => n + x.cents, 0);
async function settlement(db, tx, kept, bill, rows, now) {
  const periodId = bill.id,
    read = (parts) =>
      require('./membership-renewal-payments').read(db, tx, periodId, {
        now,
        manualReceipts: parts.map((x) => ({
          referenceId: x.row.a.referenceId,
          allocationId: x.allocationId,
          allocationCents: x.cents,
          receivedDate: x.row.receivedOn
        }))
      });
  const available = rows.reduce((n, r) => n + r.a.amountCents, 0),
    principal = Math.min(available, bill.data.expectedCents - bill.data.verifiedPaidCents);
  let parts = take(rows, principal, periodId),
    c = await read(parts);
  // A late fee depends on the day the money was originally received.
  const late = Math.min(available - principal, c.dailyLedger.proposed.payableCents);
  if (late > 0) {
    parts = take(rows, principal + late, periodId);
    c = await read(parts);
  }
  if (!c.dailyLedger.proposed.fullyPaid)
    M.fail(
      409,
      `the original payment does not cover the whole ${label(bill)} bill on ${kept.number}`
    );
  return { kind: 'settle', c, parts, periodId };
}
/** This year was paid only on the duplicate and the kept membership was never billed for it. */
function carried(kept, period, rows) {
  const f = period.data.feeSnapshot,
    annual = f?.annualFeeCents;
  if (
    kept.data.category !== 'ordinary' ||
    !['approved', 'active'].includes(kept.data.status) ||
    !whole(annual) ||
    !annual ||
    f.currency !== 'AUD' ||
    f.category !== 'ordinary'
  )
    M.fail(409, `${kept.number} cannot take this payment in its current standing`);
  if (kept.periods.some((p) => !PAID.includes(p.data.paymentStatus)))
    M.fail(409, `an earlier bill on ${kept.number} must be settled first`);
  const periodId = hash([kept.id, yearOf(period.data)]),
    parts = take(rows, annual, periodId);
  if (total(parts) < annual) M.fail(409, 'the original payment does not cover the whole year');
  return { kind: 'carry', parts, periodId, annual };
}
/**
 * Both memberships, which one is kept, and a line for every year with money on the duplicate.
 * Reads only. Fails with the reason if anything must be corrected first.
 */
async function plan(db, tx, pair, now) {
  const both = await Promise.all(pair.map((s) => membership(db, tx, s))),
    { kept, duplicate, rule } = choose(...both),
    today = Fee.currentYear(now);
  if (kept.data.category !== duplicate.data.category)
    M.fail(
      409,
      'One membership is Honorary and the other is Ordinary. Agree the correct category first.'
    );
  if (!!kept.data.syntheticTestActivation !== !!duplicate.data.syntheticTestActivation)
    M.fail(409, 'One of these is a test membership, so they cannot be merged.');
  for (const m of both)
    if (
      m.periods.some(
        ({ data: p }) =>
          p.financialReviewRequired ||
          ![...PAID, ...UNPAID].includes(p.paymentStatus) ||
          !whole(p.expectedCents) ||
          !whole(p.verifiedPaidCents) ||
          !Number.isInteger(yearOf(p))
      )
    )
      M.fail(409, `A fee record on ${m.number} needs financial review first.`);
  const [receipts, referee, reviews] = await Promise.all([
      tx.get(
        db.collection('_membershipReceipts').where('membershipId', '==', duplicate.id).limit(201)
      ),
      tx.get(db.doc('_membershipReferrerSearch/' + duplicate.id)),
      tx.get(
        db
          .collection('_membershipRenewalReviews')
          .where('membershipId', '==', duplicate.id)
          .limit(51)
      )
    ]),
    lines = [],
    moves = [];
  if (receipts.size > 200 || reviews.size > 50)
    M.fail(422, 'These fee records are too large to check safely. Ask for technical help.');
  for (const period of [...duplicate.periods].sort((a, b) => yearOf(a.data) - yearOf(b.data))) {
    const p = period.data,
      year = yearOf(p),
      paidCents = p.verifiedPaidCents + (p.verifiedLateFeePaidCents || 0),
      same = kept.periods.filter((k) => yearOf(k.data) === year),
      bill = same[0];
    if (same.length > 1) M.fail(409, `${kept.number} has more than one fee for the same year.`);
    if (!paidCents) continue;
    const line = {
      periodId: period.id,
      year: label(period),
      paidCents,
      receipts: receipts.docs
        .filter((d) => d.data().periodId === period.id && d.data().number && !d.data().voidedAt)
        .map((d) => d.data().number)
        .sort(),
      outcome: 'extra',
      countedCents: 0,
      extraCents: paidCents
    };
    lines.push(line);
    if (bill && PAID.includes(bill.data.paymentStatus)) continue;
    // An ended membership stays ended, so a payment is never used to settle its last bill.
    if (bill && kept.data.status === 'ceased') continue;
    if (!bill && (kept.data.status === 'ceased' || year < today)) {
      // Nothing is owed for this year on the kept membership, so there is nothing to settle.
      Object.assign(line, { outcome: 'recorded', extraCents: 0 });
      continue;
    }
    if (moves.length)
      M.fail(409, `More than one unpaid year on ${kept.number} was paid on ${duplicate.number}.`);
    if (kept.data.syntheticTestActivation)
      M.fail(409, 'A test payment cannot be counted towards another membership.');
    let move;
    try {
      if (!bill && year > today)
        M.fail(409, `the ${label(period)} bill for ${kept.number} must be issued first`);
      const rows = await sources(db, tx, duplicate, period);
      move = bill ? await settlement(db, tx, kept, bill, rows, now) : carried(kept, period, rows);
    } catch (e) {
      if (![409, 422, 503].includes(e.status)) throw e;
      M.fail(
        409,
        `The ${label(period)} fee was paid on ${duplicate.number} and cannot be counted on ${kept.number} yet: ${e.message}`
      );
    }
    move.period = period;
    for (const part of move.parts) {
      part.target = db.doc('_membershipPaymentAllocations/' + part.allocationId);
      if (!part.whole && (await tx.get(part.target)).exists)
        M.fail(409, 'One receipt already covers both memberships and needs financial review.');
    }
    const countedCents = total(move.parts);
    Object.assign(line, {
      outcome: 'counted',
      countedCents,
      extraCents: Math.max(0, paidCents - countedCents)
    });
    moves.push(move);
  }
  const closing = duplicate.periods.filter((p) => !PAID.includes(p.data.paymentStatus));
  return {
    keep: pair.findIndex((s) => s.id === kept.person.id),
    kept,
    duplicate,
    moves,
    closing,
    referee,
    reviews: reviews.docs.filter((d) => d.data().state === 'review-required'),
    view: {
      rule,
      keptNumber: kept.number,
      duplicateNumber: duplicate.number,
      closedBills: closing.map((p) => label(p)),
      lines
    }
  };
}
/** Marks the duplicate and closes its unpaid bills. Same shape as the account merge's writes. */
function writes(two, { mergeId, at }) {
  const list = [],
    { kept, duplicate: d } = two,
    put = (ref, before, after, kind) => list.push({ path: ref.path, before, after, kind });
  put(
    d.ref,
    d.data,
    {
      ...d.data,
      status: DUPLICATE,
      standingBeforeMerge: d.data.status,
      duplicateOfMembershipId: kept.id,
      duplicateMergeId: mergeId,
      duplicateMarkedAt: at
    },
    'duplicate'
  );
  for (const p of d.periods) {
    const move = two.moves.find((m) => m.period.id === p.id),
      closing = two.closing.includes(p);
    if (!move && !closing) continue;
    put(
      p.ref,
      p.data,
      {
        ...p.data,
        ...(closing ? { paymentStatus: CLOSED_BILL, duplicateMergeId: mergeId } : {}),
        ...(move
          ? {
              movedPayment: {
                mergeId,
                cents: total(move.parts),
                membershipId: kept.id,
                periodId: move.periodId
              }
            }
          : {})
      },
      'duplicate-bill'
    );
  }
  for (const move of two.moves)
    for (const { row, cents, allocationId } of move.parts.filter((x) => !x.whole))
      put(
        row.ref,
        row.a,
        {
          ...row.a,
          amountCents: row.a.amountCents - cents,
          movedCents: (row.a.movedCents || 0) + cents,
          movedToAllocationId: allocationId,
          duplicateMergeId: mergeId
        },
        'moved-payment'
      );
  if (two.referee.exists) put(two.referee.ref, two.referee.data(), null, 'referee');
  for (const r of two.reviews)
    put(r.ref, r.data(), { ...r.data(), state: CLOSED_BILL, duplicateMergeId: mergeId }, 'review');
  return list;
}
/** Passes writes through and remembers each one, so that an undo can put it back. */
function recorder(tx, known) {
  const rows = new Map(),
    kinds = {
      _membershipDecisions: 'decision',
      _membershipPaymentAllocations: 'kept-payment',
      membershipPeriods: 'bill',
      memberships: 'kept-membership'
    };
  function note(ref, change) {
    const kind = kinds[ref.parent.id];
    if (!kind) return;
    const before = known.get(ref.path) || null,
      current = rows.get(ref.path)?.after || before || {};
    rows.set(ref.path, { path: ref.path, before, after: { ...current, ...change }, kind });
  }
  return {
    rows: () => [...rows.values()],
    tx: {
      create(ref, value) {
        tx.create(ref, value);
        note(ref, value);
      },
      update(ref, value) {
        tx.update(ref, value);
        note(ref, value);
      },
      set: (...args) => tx.set(...args)
    }
  };
}
/** Counts the moved payments on the kept membership. Returns every write it made. */
function settle(db, tx, two, { mergeId, actorUid, now }) {
  const at = new Date(now).toISOString(),
    { kept } = two,
    rec = recorder(
      tx,
      new Map([
        [kept.ref.path, kept.data],
        ...kept.periods.map((p) => [p.ref.path, p.data]),
        ...two.moves.flatMap((m) => m.parts.map(({ row }) => [row.ref.path, row.a]))
      ])
    );
  for (const move of two.moves) {
    const ids = move.parts.map((x) => x.allocationId),
      periodRef = db.doc('membershipPeriods/' + move.periodId);
    for (const { row, cents, allocationId, target, whole: all } of move.parts) {
      const bound = {
        applicationId: 'rn_' + move.periodId,
        membershipId: kept.id,
        personId: kept.data.personId,
        periodId: move.periodId,
        movedFrom: { applicationId: row.a.applicationId, membershipId: two.duplicate.id },
        mergeId
      };
      if (all) rec.tx.update(target, bound);
      else
        rec.tx.create(target, {
          ...row.a,
          ...bound,
          allocationId,
          amountCents: cents,
          movedFromAllocationId: row.a.allocationId
        });
    }
    if (move.kind === 'settle') {
      // The original receipt stands, so no second receipt is issued.
      require('./membership-renewal-payments').settle(
        db,
        rec.tx,
        { ...move.c, originalReceiptKept: true },
        ids,
        actorUid,
        now
      );
      rec.tx.update(periodRef, { mergedPaymentId: mergeId });
      continue;
    }
    const f = move.period.data.feeSnapshot,
      decisionId = randomUUID(),
      paidOn = move.parts.at(-1).row.receivedOn;
    rec.tx.create(periodRef, {
      periodId: move.periodId,
      membershipId: kept.id,
      personId: kept.data.personId,
      startDate: move.period.data.startDate,
      endDate: move.period.data.endDate,
      feeSnapshot: {
        ...f,
        purpose: 'renewal',
        joiningFeeCents: 0,
        totalCents: move.annual
      },
      expectedCents: move.annual,
      verifiedPaidCents: move.annual,
      paymentStatus: 'verified',
      principalPaidOn: paidOn,
      allocationIds: ids,
      paymentDecisionId: decisionId,
      paymentVerifiedAt: at,
      mergedPaymentId: mergeId,
      createdAt: at
    });
    rec.tx.create(db.doc('_membershipDecisions/' + decisionId), {
      state: 'approved',
      category: 'ordinary',
      admissionType: 'ordinary-merged-payment',
      membershipId: kept.id,
      personId: kept.data.personId,
      periodId: move.periodId,
      paymentVerified: true,
      allocationIds: ids,
      previousAdmissionDecisionId: kept.data.admissionDecisionId,
      mergeId,
      actorUid,
      createdAt: at
    });
    rec.tx.update(kept.ref, {
      status: 'active',
      admissionDecisionId: decisionId,
      previousAdmissionDecisionId: kept.data.admissionDecisionId,
      currentPeriodId: move.periodId,
      paymentState: 'verified',
      renewedAt: at
    });
  }
  return rec.rows();
}
/** What an undo writes for one of these rows. `undefined` means leave it as it is. */
function restore(x, same, now) {
  if (x.kind === 'review') return same ? x.before : undefined;
  if (!same)
    M.fail(
      409,
      'The memberships or their payments have changed since in a way that cannot be undone.'
    );
  if (x.kind === 'decision')
    return {
      ...x.after,
      state: 'undone-merge',
      stateBeforeUndo: x.after.state,
      undoneAt: new Date(now).toISOString()
    };
  if (x.kind === 'bill' && x.before)
    return { ...x.before, paymentRevision: (x.after.paymentRevision || 0) + 1 };
  return x.before;
}
const KINDS = [
  'duplicate',
  'duplicate-bill',
  'moved-payment',
  'referee',
  'review',
  'decision',
  'kept-payment',
  'bill',
  'kept-membership'
];
/** The kept membership that a duplicate finally leads to, from a map of id to membership. */
function leadsTo(members, id) {
  let current = id;
  for (let i = 0; i < 10 && members.get(current)?.status === DUPLICATE; i++)
    current = members.get(current).duplicateOfMembershipId;
  return members.get(current)?.status === DUPLICATE ? null : current;
}
/** Follows a duplicate to the membership that was kept. */
async function resolve(db, id) {
  let current = id;
  for (let i = 0; i < 10; i++) {
    const m = (await db.doc('memberships/' + current).get()).data();
    if (m?.status !== DUPLICATE) return current;
    current = m.duplicateOfMembershipId;
  }
  return M.fail(409, 'This membership needs technical help.');
}
/** Every membership marked as a duplicate of this one, directly or through an earlier merge. */
async function duplicatesOf(db, id) {
  const found = [];
  for (let wave = [id]; wave.length && found.length < 10;) {
    const rows = await db
      .collection('memberships')
      .where('duplicateOfMembershipId', 'in', wave)
      .limit(10)
      .get();
    wave = rows.docs.filter((d) => d.data().status === DUPLICATE).map((d) => d.id);
    found.push(...rows.docs.filter((d) => wave.includes(d.id)));
  }
  return found.map((d) => ({ id: d.id, ...d.data() }));
}
module.exports = {
  DUPLICATE,
  KINDS,
  choose,
  plan,
  writes,
  settle,
  restore,
  leadsTo,
  resolve,
  duplicatesOf
};
