'use strict';

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const identifier = (value, label) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    fail(400, 'Choose a valid ' + label + '.');
  return value;
};
const entryId = (value) => {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    fail(400, 'Choose a valid entry.');
  return value;
};
const reviewOf = (row) => row.eligibilityReview || { status: 'pending', revision: 0, reason: '' };
const summary = (snap) => {
  const row = snap.data();
  return {
    id: snap.id,
    reference: row.reference,
    createdAt: row.createdAt,
    phase: row.competitionPhase,
    categoryId: row.eligibility?.categoryId || null,
    formTitle: row.formTitle,
    review: reviewOf(row),
    withdrawal: row.withdrawalRequestedAt
      ? {
          requestedAt: row.withdrawalRequestedAt,
          reason: row.withdrawalReason || '',
          decision: row.withdrawalDecision || null,
          revision: row.withdrawalRevision || 0
        }
      : null,
    attendance: row.attendance || { status: 'not-recorded', revision: 0 }
  };
};

async function formFor(db, competitionId, formId) {
  const form = await db.doc('registrationForms/' + identifier(formId, 'form')).get();
  if (!form.exists || form.data().competitionId !== competitionId)
    fail(404, 'Competition form not found.');
  return form;
}

async function list(db, competitionId, formId, after = '') {
  await formFor(db, competitionId, formId);
  const collection = db.doc('registrationForms/' + formId).collection('responses');
  let query = collection.orderBy('createdAt', 'desc');
  if (after) {
    const cursor = await collection.doc(entryId(after)).get();
    if (!cursor.exists || cursor.data().competitionId !== competitionId)
      fail(400, 'This entry page is no longer available.');
    query = query.startAfter(cursor);
  }
  const snap = await query.limit(51).get();
  return {
    items: snap.docs
      .slice(0, 50)
      .filter((row) => row.data().competitionId === competitionId)
      .map(summary),
    next: snap.size > 50 ? snap.docs[49].id : null
  };
}

async function exportPage(db, competitionId, formId, after = '') {
  await formFor(db, competitionId, formId);
  const collection = db.doc('registrationForms/' + formId).collection('responses');
  let query = collection.orderBy('createdAt', 'desc');
  if (after) {
    const cursor = await collection.doc(entryId(after)).get();
    if (!cursor.exists || cursor.data().competitionId !== competitionId)
      fail(400, 'This export page is no longer available.');
    query = query.startAfter(cursor);
  }
  const snap = await query.limit(201).get();
  const rows = snap.docs
    .slice(0, 200)
    .filter((doc) => doc.data().competitionId === competitionId)
    .map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        reference: data.reference || '',
        createdAt: data.createdAt || '',
        phase: data.competitionPhase || '',
        categoryId: data.eligibility?.categoryId || '',
        reviewStatus: reviewOf(data).status,
        attendanceStatus: data.attendance?.status || '',
        withdrawalStatus: data.withdrawalDecision?.status || '',
        contactMethod: data.contactVerification?.method || '',
        contact: data.contactVerification?.contact || '',
        answers: Object.fromEntries(
          Object.entries(data.answers || {}).filter(
            ([, value]) =>
              value == null ||
              typeof value === 'string' ||
              typeof value === 'number' ||
              typeof value === 'boolean' ||
              (Array.isArray(value) && value.every((item) => typeof item === 'string'))
          )
        )
      };
    });
  return { rows, next: snap.size > 200 ? snap.docs[199].id : null };
}

async function detail(db, competitionId, formId, id) {
  await formFor(db, competitionId, formId);
  const snap = await db.doc('registrationForms/' + formId + '/responses/' + entryId(id)).get();
  if (!snap.exists || snap.data().competitionId !== competitionId) fail(404, 'Entry not found.');
  const row = snap.data();
  return {
    ...summary(snap),
    fields: row.fields || [],
    answers: row.answers || {},
    verifiedContact: row.contactVerification
      ? { method: row.contactVerification.method, contact: row.contactVerification.contact }
      : null,
    termsRevision: row.termsRevision,
    configVersion: row.competitionConfigVersion
  };
}

async function file(db, competitionId, formId, id, fieldId, store) {
  await formFor(db, competitionId, formId);
  entryId(id);
  if (typeof fieldId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(fieldId))
    fail(400, 'Choose a valid attachment.');
  const snap = await db.doc('registrationForms/' + formId + '/responses/' + id).get();
  if (!snap.exists || snap.data().competitionId !== competitionId)
    fail(404, 'Attachment not found.');
  const attachment = snap.data().attachments?.[fieldId],
    prefix = `registration-attachments/${formId}/${id}/${fieldId}/`;
  if (!attachment || typeof attachment.key !== 'string' || !attachment.key.startsWith(prefix))
    fail(404, 'Attachment not found.');
  return (store || require('./registration-attachment').storage()).get(attachment.key);
}

async function decide(
  db,
  actor,
  { competitionId, formId, id, status, reason, revision },
  canManage
) {
  identifier(competitionId, 'competition');
  identifier(formId, 'form');
  entryId(id);
  if (
    !['eligible', 'ineligible', 'needs-information', 'pending'].includes(status) ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof reason !== 'string' ||
    reason.length > 1000 ||
    (status !== 'eligible' && !reason.trim())
  )
    fail(400, 'Choose a decision and explain any non-eligible status.');
  return db.runTransaction(async (tx) => {
    const competitionRef = db.doc('competitions/' + competitionId),
      formRef = db.doc('registrationForms/' + formId),
      entryRef = db.doc('registrationForms/' + formId + '/responses/' + id);
    const [competition, form, entry] = await Promise.all([
      tx.get(competitionRef),
      tx.get(formRef),
      tx.get(entryRef)
    ]);
    if (
      !competition.exists ||
      !canManage(actor, competition.data()) ||
      !form.exists ||
      form.data().competitionId !== competitionId ||
      !entry.exists ||
      entry.data().competitionId !== competitionId
    )
      fail(404, 'Competition entry not found.');
    if (
      ![
        'registration-open',
        'registration-closed',
        'submission-open',
        'submission-closed',
        'eligibility-review'
      ].includes(competition.data().status)
    )
      fail(409, 'Entry review is unavailable at this competition stage.');
    const previous = reviewOf(entry.data());
    if (previous.revision !== revision) fail(409, 'This decision changed. Reload the entry.');
    const review = {
      status,
      revision: revision + 1,
      reason: reason.trim(),
      decidedAt: new Date().toISOString(),
      decidedBy: actor.uid
    };
    tx.update(entryRef, { eligibilityReview: review });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-entry',
      entityId: id,
      competitionId,
      formId,
      action: 'competition.entry_reviewed',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: review.decidedAt,
      from: previous.status,
      to: status,
      revision: review.revision
    });
    return { review };
  });
}

async function attendance(
  db,
  actor,
  { competitionId, formId, id, status, note, revision },
  canManage
) {
  identifier(competitionId, 'competition');
  identifier(formId, 'form');
  entryId(id);
  if (
    !['present', 'absent', 'excused'].includes(status) ||
    typeof note !== 'string' ||
    note.length > 1000 ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    fail(400, 'Choose attendance and the current revision.');
  return db.runTransaction(async (tx) => {
    const [competition, form, entry] = await Promise.all([
      tx.get(db.doc('competitions/' + competitionId)),
      tx.get(db.doc('registrationForms/' + formId)),
      tx.get(db.doc('registrationForms/' + formId + '/responses/' + id))
    ]);
    if (
      !competition.exists ||
      !canManage(actor, competition.data()) ||
      !form.exists ||
      form.data().competitionId !== competitionId ||
      !entry.exists ||
      entry.data().competitionId !== competitionId
    )
      fail(404, 'Competition registration not found.');
    if (
      !['in-person', 'hybrid'].includes(competition.data().config?.method) ||
      entry.data().competitionPhase !== 'registration'
    )
      fail(409, 'Attendance applies to in-person competition registrations.');
    if (
      ![
        'registration-closed',
        'eligibility-review',
        'preliminary-assessment',
        'initial-judging',
        'live-assessment'
      ].includes(competition.data().status) ||
      entry.data().eligibilityReview?.status !== 'eligible'
    )
      fail(409, 'Only eligible registrations can have attendance recorded before results.');
    const previous = entry.data().attendance || { status: 'not-recorded', revision: 0 };
    if (previous.revision !== revision) fail(409, 'Attendance changed. Reload the registration.');
    const stamp = new Date().toISOString(),
      record = {
        status,
        note: note.trim(),
        revision: revision + 1,
        recordedAt: stamp,
        recordedBy: actor.uid
      };
    tx.update(db.doc('registrationForms/' + formId + '/responses/' + id), { attendance: record });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-attendance',
      entityId: id,
      competitionId,
      formId,
      action: 'competition.attendance_recorded',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      from: previous.status,
      to: status,
      revision: record.revision
    });
    return { attendance: record };
  });
}
async function decideWithdrawal(
  db,
  actor,
  { competitionId, formId, id, decision, note, revision },
  canManage
) {
  identifier(competitionId, 'competition');
  identifier(formId, 'form');
  entryId(id);
  if (
    !['approve', 'decline'].includes(decision) ||
    typeof note !== 'string' ||
    note.length > 1000 ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    fail(400, 'Choose a withdrawal decision and current revision.');
  return db.runTransaction(async (tx) => {
    const [competition, form, entry] = await Promise.all([
      tx.get(db.doc('competitions/' + competitionId)),
      tx.get(db.doc('registrationForms/' + formId)),
      tx.get(db.doc('registrationForms/' + formId + '/responses/' + id))
    ]);
    if (
      !competition.exists ||
      !canManage(actor, competition.data()) ||
      !form.exists ||
      form.data().competitionId !== competitionId ||
      !entry.exists ||
      entry.data().competitionId !== competitionId
    )
      fail(404, 'Competition entry not found.');
    if (
      [
        'awaiting-approval',
        'results-published',
        'award-distribution',
        'completed',
        'archived',
        'cancelled'
      ].includes(competition.data().status)
    )
      fail(
        409,
        'This competition is past the withdrawal decision stage. Contact the MWA Super Admin.'
      );
    const row = entry.data();
    if (
      !row.withdrawalRequestedAt ||
      row.withdrawalDecision ||
      (row.withdrawalRevision || 0) !== revision
    )
      fail(409, 'This withdrawal request changed. Reload the entry.');
    const stamp = new Date().toISOString(),
      record = {
        status: decision === 'approve' ? 'approved' : 'declined',
        note: note.trim(),
        decidedAt: stamp,
        decidedBy: actor.uid
      },
      update = { withdrawalDecision: record, withdrawalRevision: revision + 1 };
    if (decision === 'approve') {
      const previous = reviewOf(row);
      update.eligibilityReview = {
        status: 'ineligible',
        revision: previous.revision + 1,
        reason: 'Withdrawal approved',
        decidedAt: stamp,
        decidedBy: actor.uid
      };
    }
    tx.update(db.doc('registrationForms/' + formId + '/responses/' + id), update);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-entry',
      entityId: id,
      competitionId,
      formId,
      action: 'competition.withdrawal_' + record.status,
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      revision: update.withdrawalRevision
    });
    return {
      withdrawal: {
        requestedAt: row.withdrawalRequestedAt,
        reason: row.withdrawalReason || '',
        decision: record,
        revision: update.withdrawalRevision
      },
      review: update.eligibilityReview || reviewOf(row)
    };
  });
}
module.exports = {
  list,
  exportPage,
  detail,
  file,
  decide,
  attendance,
  decideWithdrawal,
  summary,
  reviewOf
};
