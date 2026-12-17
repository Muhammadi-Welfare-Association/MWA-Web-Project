'use strict';
// Officer steps for the old-records import (#260): decide each conflict, correct a status, then
// confirm, which gives every person a permanent member number. The confirmed people are then
// imported by the existing historical import, one reviewed person or batch at a time.
const { Timestamp } = require('firebase-admin/firestore'),
  M = require('./community-identity'),
  Store = require('./community-store'),
  Staging = require('./import-staging'),
  Workbook = require('./import-workbook'),
  People = require('./import-people-model'),
  Fees = require('./membership-fees-model'),
  { OWNER_EMAIL } = require('./adminAccess');
const grants = ['membership-community', 'membership-admin'],
  COUNTER = '_membershipNumberState/counter',
  iso = (now) => new Date(now).toISOString();
async function context(db, actor, input, tx, now) {
  // The Super Admin account views only.
  if (M.email(actor.token?.email) === OWNER_EMAIL)
    M.fail(403, 'The Super Admin account can view imports but not decide them.');
  await Store.requireAccess(db, actor, grants, tx);
  const jobId = M.validId(input?.jobId) ? input.jobId : M.fail(400, 'Choose an import.'),
    staged = await Staging.readRaw(db, actor, jobId, { tx, now });
  if (staged.job.templateVersion !== People.VERSION)
    M.fail(409, 'This step is for the old member records template only.');
  if (staged.job.peopleFinalised)
    M.fail(409, 'The member numbers were already confirmed. Upload again to change anything.');
  return { jobId, ref: db.doc('membershipImportJobs/' + jobId), ...staged };
}
const plan = (c, now, extra = {}) =>
  Staging.preview(c.rows, null, c.job.mode, People.VERSION, { ...c.job, ...extra }, now);
const who = (actor) => actor.token?.name || M.email(actor.token?.email) || 'Officer';
function audit(db, tx, actor, action, details, now) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: actor.uid,
    ...details,
    timestamp: iso(now)
  });
}
async function decide(db, actor, input, { now = Date.now() } = {}) {
  if (!['merge', 'separate'].includes(input?.decision))
    M.fail(400, 'Choose same person or different people.');
  return db.runTransaction(async (tx) => {
    const c = await context(db, actor, input, tx, now),
      conflict = plan(c, now).conflicts.find((x) => x.id === input.conflictId);
    if (!conflict) M.fail(404, 'This conflict is no longer in the import. Refresh the preview.');
    const decisions = {
      ...(c.job.peopleDecisions || {}),
      [conflict.id]: { decision: input.decision, by: actor.uid, byName: who(actor), at: iso(now) }
    };
    tx.update(c.ref, { peopleDecisions: decisions });
    audit(
      db,
      tx,
      actor,
      'membership.import_conflict_decided',
      { jobId: c.jobId, decision: input.decision },
      now
    );
    return plan(c, now, { peopleDecisions: decisions });
  });
}
async function correct(db, actor, input, { now = Date.now() } = {}) {
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 5 || reason.length > 500 || M.hasControl(reason, true))
    M.fail(400, 'Give a reason of 5 to 500 characters.');
  const change = {};
  if (input.lastFeePaid !== undefined) {
    if (
      input.lastFeePaid !== '' &&
      (!require('./membership-eligibility-model').validDate(input.lastFeePaid) ||
        input.lastFeePaid > Fees.sydneyDate(now))
    )
      M.fail(400, 'Enter a real date that is not in the future.');
    change.lastFeePaid = input.lastFeePaid;
  }
  if (input.status !== undefined) {
    if (!People.STATUSES.includes(input.status)) M.fail(400, 'Choose a listed status.');
    change.status = input.status;
  }
  if (!Object.keys(change).length) M.fail(400, 'Change the last fee date or the status.');
  return db.runTransaction(async (tx) => {
    const c = await context(db, actor, input, tx, now),
      person = plan(c, now).people.find((p) => p.key === input.personKey);
    if (!person) M.fail(404, 'This person is no longer in the import. Refresh the preview.');
    const corrections = {
      ...(c.job.peopleCorrections || {}),
      [person.key]: { ...change, reason, by: actor.uid, byName: who(actor), at: iso(now) }
    };
    tx.update(c.ref, { peopleCorrections: corrections });
    audit(db, tx, actor, 'membership.import_status_corrected', { jobId: c.jobId }, now);
    return plan(c, now, { peopleCorrections: corrections });
  });
}
async function keep(db, actor, input, { now = Date.now() } = {}) {
  return db.runTransaction(async (tx) => {
    const c = await context(db, actor, input, tx, now),
      item = plan(c, now).shared.find((x) => x.id === input.sharedId);
    if (!item) M.fail(404, 'This shared contact is no longer in the import. Refresh the preview.');
    if (!item.people.some((p) => p.oldId === input.keeper))
      M.fail(400, 'Choose one of the people who share it.');
    const keepers = {
      ...(c.job.peopleKeepers || {}),
      [item.id]: { oldId: input.keeper, by: actor.uid, byName: who(actor), at: iso(now) }
    };
    tx.update(c.ref, { peopleKeepers: keepers });
    audit(db, tx, actor, 'membership.import_shared_contact_assigned', { jobId: c.jobId }, now);
    return plan(c, now, { peopleKeepers: keepers });
  });
}
/**
 * Gives every person the next permanent numbers, in the preview's order (first joined first).
 * Numbers come from one counter, so they are never reused, even if this import is discarded.
 */
async function finalise(db, actor, input, { now = Date.now() } = {}) {
  if (input?.confirmed !== true) M.fail(400, 'Confirm the people and numbers shown.');
  return db.runTransaction(async (tx) => {
    const c = await context(db, actor, input, tx, now),
      result = plan(c, now);
    if (!result.ready)
      M.fail(409, 'Fix every row problem and decide every conflict before confirming.');
    if (input.count !== result.people.length)
      M.fail(409, 'The import changed since you looked. Refresh the preview.');
    const counter = await tx.get(db.doc(COUNTER)),
      first = (counter.data()?.last || 0) + 1,
      rows = People.rows(result.people, first);
    if (first + rows.length - 1 > 9999) M.fail(409, 'Member numbers would pass MWA-9999.');
    const taken = await tx.getAll(
      ...rows.map((r) => db.doc('_membershipNumbers/' + M.hash(r.membershipNumber)))
    );
    if (taken.some((t) => t.exists))
      M.fail(409, 'A member number is already in use. Ask for the number counter to be checked.');
    const bytes = Buffer.from(JSON.stringify(rows)),
      chunks = Staging.parts(bytes),
      ids = chunks.map((_, i) => c.jobId + '-people-' + i);
    chunks.forEach((data, index) =>
      tx.create(db.doc('_membershipImportStaging/' + ids[index]), {
        jobId: c.jobId,
        kind: 'people',
        index,
        data,
        expiresAt: c.job.expiresAt
      })
    );
    tx.set(db.doc(COUNTER), { last: first + rows.length - 1, updatedAt: iso(now) });
    const finalised = {
      at: iso(now),
      by: actor.uid,
      byName: who(actor),
      first: rows[0].membershipNumber,
      last: rows.at(-1).membershipNumber,
      count: rows.length,
      chunks: chunks.length,
      rowHash: Workbook.digest(bytes)
    };
    tx.update(c.ref, {
      peopleFinalised: finalised,
      chunkIds: [...c.job.chunkIds, ...ids],
      updatedAt: Timestamp.fromMillis(now)
    });
    audit(
      db,
      tx,
      actor,
      'membership.import_numbers_confirmed',
      { jobId: c.jobId, count: rows.length, first: finalised.first, last: finalised.last },
      now
    );
    return {
      finalised,
      people: rows.map((r) => ({ membershipNumber: r.membershipNumber, legacyIds: r.legacyIds }))
    };
  });
}
/** The next number for a new member approved by the EC. Inside the caller's transaction. */
async function next(db, tx) {
  const counter = await tx.get(db.doc(COUNTER)),
    last = counter.data()?.last || 0;
  return {
    number: People.number(last + 1),
    write: () => tx.set(db.doc(COUNTER), { last: last + 1, updatedAt: new Date().toISOString() })
  };
}
module.exports = { decide, correct, keep, finalise, next, COUNTER };
