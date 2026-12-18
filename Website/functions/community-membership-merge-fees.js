'use strict';
// The Treasurer's step when two memberships are merged (B8 part 2, #292). The Treasurer confirms
// which original payments count and decides about any extra payment. No money moves from here.
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Fee = require('./membership-fees-model'),
  Dates = require('./membership-eligibility-model'),
  C = require('./community-account-merge-context'),
  Two = require('./community-membership-merge'),
  { OWNER_EMAIL } = require('./adminAccess');
const enabled = () => process.env.MWA_COMMUNITY_ACCOUNT_MERGE_ENABLED === 'true';
const ready = (on) => on || M.fail(503, 'Merging memberships is not switched on.');
const requests = (db) => db.collection('_communityAccountMerges');
/** Finance officers may look. Only the assigned Treasurer may act. */
async function access(db, actor, tx, act = true) {
  const current = await Store.requireAccess(db, actor, ['membership-finance'], tx),
    ref = db.doc('adminAllowlist/' + current.email),
    entry = (await (tx ? tx.get(ref) : ref.get())).data(),
    treasurer =
      current.email !== OWNER_EMAIL &&
      entry?.uid === current.uid &&
      entry.membershipOffice === 'treasurer';
  if (act && !treasurer) M.fail(403, 'Only the Treasurer can do this.');
  return { uid: current.uid, email: current.email, treasurer };
}
function text(value, min, message) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > 1200)
    M.fail(400, message);
  return value.trim();
}
function audit(db, tx, who, action, details, now) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.account_merge_' + action,
    userId: who.uid,
    timestamp: C.iso(now),
    ...details
  });
}
async function current(db, tx, input) {
  if (!M.validId(input?.requestId)) M.fail(400, 'Choose a merge request.');
  const ref = requests(db).doc(input.requestId),
    r = (await tx.get(ref)).data();
  if (!r?.fees) M.fail(404, 'Merge request not found.');
  if (r.revision !== input.revision) M.fail(409, 'This request changed. Refresh the page.');
  return { ref, r };
}
const extras = (r) => r.view.memberships.lines.filter((l) => l.extraCents > 0);
async function decide(db, actor, input, { now = Date.now(), on = enabled() } = {}) {
  await access(db, actor);
  ready(on);
  if (!['confirm', 'send-back'].includes(input.decision))
    M.fail(400, 'Confirm the fees or send the request back.');
  const back = input.decision === 'send-back',
    note = back
      ? text(input.note, 12, 'Give a reason of 12 to 1,200 characters.')
      : text(input.note ?? '', 0, 'Write a note of up to 1,200 characters.');
  return db.runTransaction(async (tx) => {
    const who = await access(db, actor, tx),
      { ref, r } = await current(db, tx, input),
      by = { uid: who.uid, email: who.email };
    if (r.status !== 'waiting' || r.fees.status !== 'waiting')
      M.fail(409, 'This request is no longer waiting for you.');
    if (r.expiresAt <= now) M.fail(409, 'This request expired. The Secretary can send it again.');
    if (r.requestedBy.uid === who.uid) M.fail(403, 'A different person must confirm the fees.');
    const returned = (reason) => {
      tx.update(ref, {
        status: 'returned',
        fees: { ...r.fees, status: 'sent-back' },
        decision: { by, at: C.iso(now), reason },
        revision: r.revision + 1
      });
      audit(db, tx, who, 'fees_sent_back', { requestId: ref.id }, now);
      return { requestId: ref.id, status: 'returned', reason };
    };
    if (back) return returned(note);
    if (input.confirmed !== true) M.fail(400, 'Confirm that you checked these payments.');
    const choices = {};
    for (const line of extras(r)) {
      const choice = input.choices?.[line.periodId];
      if (!['keep', 'return'].includes(choice))
        M.fail(400, `Choose what happens to the extra ${line.year} payment.`);
      choices[line.periodId] = choice;
    }
    if (Object.keys(choices).length && note.length < 12)
      M.fail(400, 'Say why, in 12 to 1,200 characters, for any extra payment.');
    let view;
    try {
      const pair = await Promise.all([r.personA, r.personB].map((id) => C.side(db, tx, id)));
      if (pair.some((s) => s.members.size !== 1 || s.person.data()?.mergedInto))
        M.fail(409, 'One of the records changed after this was sent.');
      view = (await Two.plan(db, tx, pair, now)).view;
      if (E.hash(view) !== E.hash(r.view.memberships))
        M.fail(409, 'The memberships or payments changed after this was sent.');
    } catch (e) {
      if (![409, 422].includes(e.status)) throw e;
      return returned(e.message);
    }
    tx.update(ref, {
      fees: { status: 'confirmed', by, at: C.iso(now), choices, note },
      revision: r.revision + 1
    });
    audit(db, tx, who, 'fees_confirmed', { requestId: ref.id }, now);
    return { requestId: ref.id, status: 'fees-confirmed' };
  });
}
/** Records that an extra payment was given back outside this system. It never sends money. */
async function returned(db, actor, input, { now = Date.now(), on = enabled() } = {}) {
  await access(db, actor);
  ready(on);
  const reference = text(
    input.reference,
    3,
    'Record the reference of the return, without bank or card details.'
  );
  if (reference.length > 160 || M.hasControl(reference))
    M.fail(400, 'Use a reference of up to 160 characters.');
  if (!Dates.validDate(input.returnedOn) || input.returnedOn > Fee.sydneyDate(now))
    M.fail(400, 'Choose the date the money was returned.');
  if (input.confirmed !== true) M.fail(400, 'Confirm that the money was returned.');
  return db.runTransaction(async (tx) => {
    const who = await access(db, actor, tx),
      { ref, r } = await current(db, tx, input);
    if (r.status !== 'approved' || !r.fees.returnDue || r.fees.returned)
      M.fail(409, 'There is no extra payment waiting to be returned.');
    if (input.returnedOn < Fee.sydneyDate(Date.parse(r.decision.at)))
      M.fail(400, 'The return date cannot be before the merge was approved.');
    if (r.undo?.status === 'waiting') M.fail(409, 'An undo of this merge is waiting for approval.');
    tx.update(ref, {
      fees: {
        ...r.fees,
        returned: {
          by: { uid: who.uid, email: who.email },
          at: C.iso(now),
          returnedOn: input.returnedOn,
          reference
        }
      },
      revision: r.revision + 1
    });
    audit(db, tx, who, 'extra_payment_returned', { requestId: ref.id, mergeId: r.mergeId }, now);
    return { requestId: ref.id, status: 'returned-recorded' };
  });
}
async function list(db, actor, { now = Date.now() } = {}) {
  const who = await access(db, actor, undefined, false),
    rows = await requests(db).orderBy('requestedAt', 'desc').limit(100).get();
  return {
    canAct: who.treasurer,
    enabled: enabled(),
    items: rows.docs
      .filter((d) => d.data().fees)
      .map((d) => {
        const r = d.data();
        return {
          requestId: d.id,
          revision: r.revision,
          status: r.status === 'waiting' && r.expiresAt <= now ? 'expired' : r.status,
          feesStatus: r.fees.status,
          names: [...new Set(r.view.records.map((x) => x.name))],
          memberships: r.view.memberships,
          reason: r.reason,
          requestedBy: r.requestedBy.email,
          requestedAt: r.requestedAt,
          expiresAt: C.iso(r.expiresAt),
          choices: r.fees.choices || {},
          note: r.fees.note || '',
          confirmedBy: r.fees.by?.email || null,
          returnDue: r.status === 'approved' && !!r.fees.returnDue && !r.fees.returned,
          returned: r.fees.returned
            ? { returnedOn: r.fees.returned.returnedOn, reference: r.fees.returned.reference }
            : null
        };
      })
  };
}
module.exports = { decide, returned, list };
