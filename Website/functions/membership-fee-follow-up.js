'use strict';
// Secretary's phone list and officer view for unpaid membership fees (#220). The President and
// Treasurer can look; only the Secretary records calls and handles receipts that were not emailed.
const M = require('./community-identity'),
  Access = require('./membership-secretary'),
  Receipts = require('./membership-receipts'),
  Fee = require('./membership-fees-model'),
  R = require('./membership-renewal-payments');
const UNPAID = ['awaiting-payment', 'part-paid', 'late-fee-pending'],
  RESULTS = ['spoke', 'no-answer', 'will-pay', 'wrong-number', 'do-not-call'],
  HANDLED = ['printed', 'phoned', 'checked'],
  MAX = 2000,
  enabled = () => process.env.MWA_MEMBERSHIP_FEE_FOLLOW_UP_ENABLED === 'true',
  iso = (now) => new Date(now).toISOString(),
  problemRef = (db, email) => db.doc('_membershipEmailProblems/' + M.hash(['email', email])),
  name = (person) =>
    [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' ');
async function view(db, actor, tx) {
  if (!enabled()) M.fail(503, 'Membership fee follow-up is not enabled.');
  return Access.authority(db, actor, tx);
}
async function secretary(db, actor, tx) {
  if ((await view(db, actor, tx)) !== 'secretary')
    M.fail(403, 'Only the Membership Secretary can update this list.');
}
/** The agreed call times: before 30 June, in July, and a final call in September. */
function stage(startYear, now) {
  const today = Fee.sydneyDate(now);
  if (today < startYear + '-07-01') return 'before-due';
  if (today < startYear + '-08-01') return 'grace';
  if (today >= startYear + '-09-01' && today < startYear + '-10-01') return 'final';
  return null;
}
function callState(startYear, calls, now) {
  const latest = calls[0]?.result,
    current = stage(startYear, now);
  if (latest === 'do-not-call') return 'do-not-call';
  if (latest === 'wrong-number') return 'wrong-number';
  if (!current) return 'none';
  // An unanswered call is tried again; a conversation counts until the next call time.
  return calls.some(
    (c) =>
      ['spoke', 'will-pay'].includes(c.result) &&
      stage(startYear, Date.parse(c.calledOn + 'T02:00:00Z')) === current
  )
    ? 'done'
    : current;
}
async function row(db, doc, now) {
  const p = doc.data(),
    get = (ref) => ref.get(),
    [person, member, owner, calls, reminders, checkout] = await Promise.all([
      db.doc('communityPeople/' + p.personId).get(),
      db.doc('memberships/' + p.membershipId).get(),
      db.doc('_communityPersonAccounts/' + p.personId).get(),
      db.collection('_membershipFeeCalls').where('periodId', '==', doc.id).get(),
      db.collection('_membershipNotificationOutbox').where('periodId', '==', doc.id).get(),
      db.doc('_membershipStripeCheckouts/' + R.key(doc.id)).get()
    ]).then((found) =>
      found.map((x) => (x.docs ? x.docs.map((d) => d.data()) : x.exists ? x.data() : null))
    );
  // Once membership has ended, the fee is settled through the return process instead.
  if (!member || !['active', 'suspended'].includes(member.status)) return null;
  let snapshot = p.feeSnapshot,
    review = !person || !!person.mergedInto || !!p.financialReviewRequired;
  try {
    snapshot = (await db.runTransaction((tx) => R.read(db, tx, doc.id, { now }))).snapshot;
  } catch (error) {
    if (![403, 404, 409, 422, 503].includes(error.status)) throw error;
    review = true;
  }
  const sent = reminders
      .filter((r) => ['sent', 'attention'].includes(r.state))
      .sort((a, b) => b.occurrenceOn.localeCompare(a.occurrenceOn))[0],
    contact = person
      ? await Receipts.memberEmail(db, get, p.personId, person)
      : { reason: 'identity-review-required' },
    problem = contact.email ? (await problemRef(db, contact.email).get()).data() : null,
    // A later reminder that did not bounce clears an earlier delivery problem.
    emailState = contact.reason
      ? contact.reason
      : problem && !(sent?.state === 'sent' && sent.completedAt > problem.at)
        ? 'undeliverable'
        : 'ok',
    history = calls
      .sort(
        (a, b) => b.calledOn.localeCompare(a.calledOn) || b.recordedAt.localeCompare(a.recordedAt)
      )
      .map(({ calledOn, result }) => ({ calledOn, result })),
    onPhoneList = !review && ['no-email', 'shared-email', 'undeliverable'].includes(emailState);
  return {
    periodId: doc.id,
    membershipNumber: member.membershipNumber || '',
    name: name(person) || 'Name needs review',
    period: p.feeSnapshot.period.label,
    totalCents: snapshot.totalCents,
    status: member.status,
    hasAccount: !!owner,
    emailState,
    remindersDeclined: person?.preferences?.membershipReminders === false,
    lastReminder: sent ? { on: sent.occurrenceOn, state: sent.state } : null,
    paymentOpen: ['open', 'processing'].includes(checkout?.status) ? checkout.status : null,
    reviewRequired: review,
    onPhoneList,
    // The number is shown only where a call is needed.
    mobile: onPhoneList ? person.profile?.mobile || '' : null,
    callState: callState(p.feeSnapshot.period.startYear, history, now),
    calls: history.slice(0, 10)
  };
}
async function list(db, actor, { now = Date.now() } = {}) {
  const office = await view(db, actor),
    [bills, receipts] = await Promise.all([
      db
        .collection('membershipPeriods')
        .where('feeSnapshot.purpose', '==', 'renewal')
        .where('paymentStatus', 'in', UNPAID)
        .limit(MAX + 1)
        .get(),
      db.collection('_membershipReceipts').where('needsOfficer', '==', true).limit(200).get()
    ]);
  if (bills.size > MAX)
    M.fail(422, 'There are too many unpaid fees to list at once. No partial list was shown.');
  const returns = await require('./membership-reinstatement').inProgress(db),
    items = [],
    docs = bills.docs.filter(
      (d) => M.validId(d.data().personId) && M.validId(d.data().membershipId)
    );
  for (let i = 0; i < docs.length; i += 20)
    items.push(
      ...(await Promise.all(docs.slice(i, i + 20).map((d) => row(db, d, now)))).filter(Boolean)
    );
  items.sort((a, b) => a.name.localeCompare(b.name) || a.periodId.localeCompare(b.periodId));
  const unsent = await Promise.all(
    receipts.docs.map(async (doc) => {
      const r = doc.data();
      return {
        receiptId: doc.id,
        number: r.number,
        paidOn: r.paidOn,
        amountCents: r.amountCents,
        test: r.test,
        name: name((await db.doc('communityPeople/' + r.personId).get()).data()),
        copies: Object.entries(r.copies)
          .filter(([, c]) => ['not-sent', 'attention'].includes(c.state))
          .map(([copy, c]) => ({ copy, state: c.state, reason: c.reason || null }))
      };
    })
  );
  // Authority is checked again in case it was withdrawn while the list was being read.
  await view(db, actor);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.fee_follow_up_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: iso(now)
  });
  return {
    canUpdate: office === 'secretary',
    today: Fee.sydneyDate(now),
    items,
    receipts: unsent,
    standing: await require('./membership-standing-emails').phoneList(db),
    returns: returns.sort((a, b) => a.name.localeCompare(b.name)),
    returnsEnabled: process.env.MWA_MEMBERSHIP_REINSTATEMENT_ENABLED === 'true'
  };
}
async function recordCall(db, actor, input, { now = Date.now() } = {}) {
  const periodId = input?.periodId;
  if (!M.validId(periodId) || !M.validId(input.requestId) || !RESULTS.includes(input.result))
    M.fail(400, 'Choose the member and the result of the call.');
  if (!require('./membership-meeting').validDate(input.calledOn, now))
    M.fail(400, 'Enter the date of the call. It cannot be in the future.');
  const ref = db.doc('_membershipFeeCalls/' + M.hash([actor.uid, input.requestId]));
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    const [old, bill] = await Promise.all([
        tx.get(ref),
        tx.get(db.doc('membershipPeriods/' + periodId))
      ]),
      p = bill.data();
    if (old.exists) {
      const o = old.data();
      if (o.periodId !== periodId || o.result !== input.result || o.calledOn !== input.calledOn)
        M.fail(409, 'This call was already recorded differently. Reload the list.');
      return { recorded: true, replayed: true };
    }
    if (p?.feeSnapshot?.purpose !== 'renewal' || !UNPAID.includes(p.paymentStatus))
      M.fail(409, 'This fee is no longer due. Reload the list.');
    if (bill.createTime && input.calledOn < Fee.sydneyDate(bill.createTime.toMillis()))
      M.fail(400, 'The call date is before this fee was issued.');
    tx.create(ref, {
      periodId,
      membershipId: p.membershipId,
      personId: p.personId,
      calledOn: input.calledOn,
      result: input.result,
      recordedBy: actor.uid,
      recordedAt: iso(now)
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.fee_call_recorded',
      userId: actor.uid,
      membershipId: p.membershipId,
      periodId,
      result: input.result,
      timestamp: iso(now)
    });
    return { recorded: true, replayed: false };
  });
}
const receiptId = (input) =>
  M.validId(input?.receiptId) ? input.receiptId : M.fail(400, 'Choose a receipt.');
/** A printable copy for someone who cannot be emailed. */
async function receipt(db, actor, input, { now = Date.now() } = {}) {
  await secretary(db, actor);
  const id = receiptId(input),
    html = await Receipts.printable(db, id, input.copy);
  await secretary(db, actor);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.receipt_opened_for_printing',
    userId: actor.uid,
    receiptId: id,
    timestamp: iso(now)
  });
  return { html };
}
/** The same copy as a PDF, for officers to save or send. */
async function receiptPdf(db, actor, input, { now = Date.now() } = {}) {
  await secretary(db, actor);
  const id = receiptId(input),
    copy = ['member', 'payer'].includes(input.copy) ? input.copy : M.fail(400, 'Choose a copy.'),
    result = await Receipts.pdf(db, id, copy);
  await secretary(db, actor);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.receipt_pdf_downloaded',
    userId: actor.uid,
    receiptId: id,
    copy,
    timestamp: iso(now)
  });
  return result;
}
async function receiptHandled(db, actor, input, { now = Date.now() } = {}) {
  const id = receiptId(input);
  if (!HANDLED.includes(input.how)) M.fail(400, 'Choose how the receipt was given.');
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    const ref = db.doc('_membershipReceipts/' + id),
      r = (await tx.get(ref)).data();
    if (!r) M.fail(404, 'Receipt not found.');
    if (r.needsOfficer !== true) return { handled: true, replayed: true };
    tx.update(ref, {
      needsOfficer: false,
      handled: { how: input.how, by: actor.uid, at: iso(now) }
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.receipt_handled',
      userId: actor.uid,
      receiptId: id,
      how: input.how,
      timestamp: iso(now)
    });
    return { handled: true, replayed: false };
  });
}
/** A member who could not be emailed about a suspension or ending has been told another way. */
async function standingHandled(db, actor, input, { now = Date.now() } = {}) {
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    return require('./membership-standing-emails').handled(db, tx, actor, input, now);
  });
}
const returns = () => {
  if (!enabled()) M.fail(503, 'Membership fee follow-up is not enabled.');
  return require('./membership-reinstatement');
};
const findReturn = async (...args) => returns().findForReturn(...args),
  startReturn = async (...args) => returns().submitAssisted(...args);
module.exports = {
  receiptPdf,
  findReturn,
  startReturn,
  enabled,
  stage,
  callState,
  list,
  recordCall,
  receipt,
  receiptHandled,
  standingHandled,
  problemRef
};
