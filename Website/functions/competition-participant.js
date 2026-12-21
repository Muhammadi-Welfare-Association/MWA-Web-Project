'use strict';
const I = require('./competition-identity');
const { bumpSourceVersionTx } = require('./insights-state');
const Quiz = require('./competition-quiz');
const formModel = import('./registration-model.mjs');
const { createHash } = require('node:crypto');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);

function verifiedContact(identity) {
  if (identity?.email_verified === true && identity.email)
    return { method: 'email', contact: I.email(identity.email) };
  if (identity?.firebase?.sign_in_provider === 'phone' && identity.phone_number)
    return { method: 'mobile', contact: I.phone(identity.phone_number) };
  fail(403, 'Sign in with your verified email or mobile to see your entries.');
}

async function mine(db, identity, competitionId, secret) {
  if (!validId(competitionId)) fail(400, 'Choose a competition.');
  const { method, contact } = verifiedContact(identity);
  const competition = await db.doc('competitions/' + competitionId).get();
  if (!competition.exists) fail(404, 'Competition not found.');
  const result = ['results-published', 'award-distribution', 'completed', 'archived'].includes(
    competition.data().status
  )
    ? await db.doc('competitionResults/' + competitionId).get()
    : null;
  const winnerIds =
    result?.exists && result.data().approvedAt
      ? result.data().selectedWinnerEntryIds || [result.data().selectedWinnerEntryId]
      : [];
  const items = [];
  for (const phase of ['registration', 'submission']) {
    const indexId = I.participantId(secret, competitionId, phase, method + '\0' + contact);
    const refs = await db
      .doc('_competitionParticipantIndex/' + indexId)
      .collection('entries')
      .limit(501)
      .get();
    if (refs.size > 500)
      fail(409, 'Your history is too large to display here. Contact MWA for an export.');
    for (const row of refs.docs) {
      const link = row.data();
      if (
        link.competitionId !== competitionId ||
        link.phase !== phase ||
        !validId(link.formId) ||
        !validId(link.responseId)
      )
        continue;
      const response = await db
        .doc('registrationForms/' + link.formId + '/responses/' + link.responseId)
        .get();
      if (!response.exists) continue;
      const data = response.data();
      if (
        data.competitionId !== competitionId ||
        data.competitionPhase !== phase ||
        data.contactVerification?.method !== method ||
        data.contactVerification?.contact !== contact
      )
        continue;
      items.push({
        id: response.id,
        formId: link.formId,
        reference: data.reference,
        phase,
        createdAt: data.createdAt,
        editRevision: data.editRevision || 0,
        canEdit: I.phaseOpen(competition.data(), phase),
        isWinner: winnerIds.includes(response.id),
        categoryId: data.eligibility?.categoryId || null,
        reviewStatus: data.eligibilityReview?.status || 'pending',
        withdrawalRequestedAt: data.withdrawalRequestedAt || null,
        withdrawalDecision: data.withdrawalDecision?.status || null,
        attendanceStatus: data.attendance?.status || null,
        answers: data.answers || {},
        fields: (data.fields || [])
          .filter((field) => !['image', 'document', 'consent'].includes(field.type))
          .map((field) => ({
            id: field.id,
            label: field.label,
            type: field.type,
            description: field.description || '',
            showWhen: field.showWhen || null,
            options: field.options || [],
            required: field.required
          })),
        files: Object.entries(data.attachments || {}).map(([fieldId, file]) => ({
          fieldId,
          name: file.name,
          type: file.type
        }))
      });
    }
  }
  items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { competitionId, items };
}
async function change(db, identity, competitionId, input, action) {
  if (
    !validId(competitionId) ||
    !validId(input?.formId) ||
    !validId(input?.entryId) ||
    !Number.isSafeInteger(input?.editRevision) ||
    input.editRevision < 0 ||
    !['edit', 'withdraw'].includes(action)
  )
    fail(400, 'Choose a valid entry and current revision.');
  const { method, contact } = verifiedContact(identity),
    reason = String(input?.reason || '').trim();
  if (action === 'withdraw' && (!reason || reason.length > 1000))
    fail(400, 'Explain the withdrawal request in 1,000 characters or less.');
  if (
    action === 'edit' &&
    (!input.answers ||
      typeof input.answers !== 'object' ||
      Array.isArray(input.answers) ||
      Buffer.byteLength(JSON.stringify(input.answers)) > 80000)
  )
    fail(400, 'Check the edited answers.');
  const responseRef = db.doc('registrationForms/' + input.formId + '/responses/' + input.entryId),
    competitionRef = db.doc('competitions/' + competitionId);
  return db.runTransaction(async (tx) => {
    const [competition, response, form] = await Promise.all([
      tx.get(competitionRef),
      tx.get(responseRef),
      tx.get(db.doc('registrationForms/' + input.formId))
    ]);
    if (
      !competition.exists ||
      !response.exists ||
      !form.exists ||
      form.data().competitionId !== competitionId
    )
      fail(404, 'Entry not found.');
    const current = response.data(),
      contest = competition.data();
    if (
      current.competitionId !== competitionId ||
      current.contactVerification?.method !== method ||
      current.contactVerification?.contact !== contact
    )
      fail(404, 'Entry not found.');
    if ((current.editRevision || 0) !== input.editRevision)
      fail(409, 'This entry changed. Refresh your entries before trying again.');
    if (action === 'edit' && !I.phaseOpen(contest, current.competitionPhase))
      fail(409, 'This entry is closed for editing. Contact the competition coordinator.');
    if (
      current.withdrawalRequestedAt &&
      (action === 'withdraw' || current.withdrawalDecision?.status !== 'declined')
    )
      fail(409, 'A withdrawal request is already pending or decided for this entry.');
    const stamp = new Date().toISOString(),
      revision = input.editRevision + 1,
      update = { editRevision: revision };
    let versionRecord = null;
    if (action === 'edit') {
      const allowed = new Set(
        (current.fields || [])
          .filter((field) => !['image', 'document', 'consent'].includes(field.type))
          .map((field) => field.id)
      );
      if (Object.keys(input.answers).some((id) => !allowed.has(id)))
        fail(400, 'Submitted files and consent cannot be changed here.');
      const answers = { ...current.answers, ...input.answers };
      for (const field of current.fields || [])
        if (
          !['image', 'document', 'consent'].includes(field.type) &&
          !(await formModel).fieldVisible(field, answers)
        )
          delete answers[field.id];
      const errors = (await formModel).validateAnswers(current.fields, answers);
      if (Object.keys(errors).length) fail(400, Object.values(errors)[0]);
      for (const field of current.fields || [])
        if (
          ((method === 'email' && field.type === 'email') ||
            (method === 'mobile' && field.type === 'phone')) &&
          answers[field.id] != null &&
          I.contact(method, answers[field.id]) !== contact
        )
          fail(400, 'Keep your verified contact in the matching form field.');
      const changed = Object.keys(input.answers).filter(
        (id) => JSON.stringify(input.answers[id]) !== JSON.stringify(current.answers[id])
      );
      if (!changed.length) fail(400, 'Change at least one answer before saving.');
      versionRecord = {
        formId: input.formId,
        competitionId,
        entryId: input.entryId,
        revision,
        previousAnswers: current.answers,
        changedFields: changed,
        recordedAt: stamp,
        recordedBy: identity.uid || null
      };
      Object.assign(update, {
        answers,
        editedAt: stamp,
        editedBy: identity.uid || null,
        eligibilityReview: {
          status: 'pending',
          revision: (current.eligibilityReview?.revision || 0) + 1,
          reason: 'Entry edited by participant; review again',
          decidedAt: null,
          decidedBy: null
        }
      });
      if (contest.config.method === 'online-assessment')
        update.automaticScore = Quiz.score(contest.config, form.data(), answers);
    } else Object.assign(update, { withdrawalRequestedAt: stamp, withdrawalReason: reason });
    await bumpSourceVersionTx(tx, db, input.formId);
    if (versionRecord)
      tx.create(
        db.doc(
          'competitionEntryVersions/' +
            competitionId +
            '/entries/' +
            input.entryId +
            '/versions/' +
            revision
        ),
        versionRecord
      );
    tx.update(responseRef, update);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-entry',
      entityId: input.entryId,
      competitionId,
      action: action === 'edit' ? 'competition.entry_edited' : 'competition.withdrawal_requested',
      userId: identity.uid || null,
      userEmail: method === 'email' ? contact : null,
      timestamp: stamp,
      revision
    });
    return { ok: true, editRevision: revision };
  });
}
module.exports = { mine, verifiedContact, change };
