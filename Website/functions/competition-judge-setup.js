'use strict';
const { createHash } = require('node:crypto');
const I = require('./competition-identity');
const { sendServiceNotice } = require('./enquiries-gmail');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const id = (value, label) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    fail(400, 'Choose a valid ' + label + '.');
  return value;
};
const entryId = (value) => {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    fail(400, 'Choose a valid entry.');
  return value;
};
const digest = (email) => createHash('sha256').update(email).digest('hex');
const rosterPath = (competitionId) => 'competitionJudgeAssignments/' + competitionId + '/judges';
const packetPath = (competitionId) => 'competitionJudgingPackets/' + competitionId + '/entries';
function stamp() {
  return new Date().toISOString();
}
function audit(db, tx, actor, action, competitionId, details) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'competitions',
    entityType: 'competition-judging',
    entityId: competitionId,
    competitionId,
    action,
    userId: actor.uid,
    userEmail: actor.email,
    timestamp: stamp(),
    ...details
  });
}
async function roster(db, competitionId) {
  id(competitionId, 'competition');
  const snap = await db.collection(rosterPath(competitionId)).limit(101).get();
  return {
    items: snap.docs
      .slice(0, 100)
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => a.email.localeCompare(b.email)),
    more: snap.size > 100
  };
}
async function setJudge(
  db,
  actor,
  competitionId,
  { email, active, revision },
  canManage,
  send = sendServiceNotice
) {
  id(competitionId, 'competition');
  const selected = I.email(email);
  if (selected === actor.email)
    fail(403, 'A competition coordinator cannot assign their own account as a judge.');
  if (typeof active !== 'boolean' || !Number.isSafeInteger(revision) || revision < 0)
    fail(400, 'Choose the judge access and current revision.');
  const result = await db.runTransaction(async (tx) => {
    const competition = await tx.get(db.doc('competitions/' + competitionId)),
      ref = db.doc(rosterPath(competitionId) + '/' + digest(selected)),
      previous = await tx.get(ref);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(404, 'Competition not found.');
    if (
      ['completed', 'archived', 'cancelled', 'results-published'].includes(
        competition.data().status
      )
    )
      fail(409, 'Judge assignments are closed at this stage.');
    if ((previous.data()?.revision || 0) !== revision)
      fail(409, 'This judge assignment changed. Reload it.');
    const updated = {
      email: selected,
      active,
      status: active ? 'invited' : 'revoked',
      acceptedAt: null,
      hasConflict: null,
      conflictDetails: '',
      inviteDelivery: active ? 'pending' : 'not-applicable',
      inviteExpiresAt: active ? Date.now() + 14 * 86400000 : null,
      revision: revision + 1,
      updatedAt: stamp(),
      updatedBy: actor.uid,
      createdAt: previous.data()?.createdAt || stamp()
    };
    tx.set(ref, updated);
    audit(
      db,
      tx,
      actor,
      active ? 'competition.judge_assigned' : 'competition.judge_revoked',
      competitionId,
      { judgeEmail: selected, revision: updated.revision }
    );
    return {
      judge: { id: ref.id, ...updated },
      competitionName: competition.data().config?.name || 'MWA competition'
    };
  });
  if (!active) return result;
  const link =
    'https://refreshed.muhammadiwelfare.org.au/competitions/judge?competition=' +
    encodeURIComponent(competitionId);
  try {
    await send(db, {
      to: selected,
      subject: 'Invitation to judge ' + result.competitionName,
      body: `You have been invited to judge ${result.competitionName}. Open ${link} within 14 days and request a one-time email sign-in link using this exact email address. After verification you may optionally set a password for future sign-ins. Before receiving access to judging work, you must declare any conflict of interest. This link does not sign you in or grant access by itself. If you were not expecting this invitation, please contact MWA.`,
      key:
        'competition-judge-invite-' +
        competitionId +
        '-' +
        digest(selected) +
        '-' +
        result.judge.revision
    });
    await db
      .doc(rosterPath(competitionId) + '/' + digest(selected))
      .update({ inviteDelivery: 'sent', invitedAt: stamp() });
    result.judge.inviteDelivery = 'sent';
  } catch (error) {
    await db
      .doc(rosterPath(competitionId) + '/' + digest(selected))
      .update({ inviteDelivery: 'needs-attention' });
    result.judge.inviteDelivery = 'needs-attention';
  }
  return result;
}
async function packets(db, competitionId) {
  id(competitionId, 'competition');
  const snap = await db.collection(packetPath(competitionId)).limit(501).get();
  return {
    items: snap.docs.slice(0, 500).map((doc) => ({ id: doc.id, ...doc.data() })),
    more: snap.size > 500
  };
}
async function savePacket(
  db,
  actor,
  competitionId,
  { formId, responseId, title, description, imageFieldId, approved, identityChecked, revision },
  canManage
) {
  id(competitionId, 'competition');
  id(formId, 'form');
  entryId(responseId);
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 180 ||
    typeof description !== 'string' ||
    description.length > 2000 ||
    typeof approved !== 'boolean' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    fail(400, 'Check the judging packet and its revision.');
  if (
    imageFieldId !== '' &&
    (typeof imageFieldId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(imageFieldId))
  )
    fail(400, 'Choose a valid entry image.');
  return db.runTransaction(async (tx) => {
    const competition = await tx.get(db.doc('competitions/' + competitionId)),
      form = await tx.get(db.doc('registrationForms/' + formId)),
      entry = await tx.get(db.doc('registrationForms/' + formId + '/responses/' + responseId));
    const ref = db.doc(packetPath(competitionId) + '/' + responseId),
      previous = await tx.get(ref);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(404, 'Competition not found.');
    if (
      !['eligibility-review', 'initial-judging', 'final-judging'].includes(
        competition.data().status
      )
    )
      fail(409, 'Judge packets can be prepared only during review or judging.');
    if (
      !form.exists ||
      form.data().competitionId !== competitionId ||
      !entry.exists ||
      entry.data().competitionId !== competitionId ||
      entry.data().eligibilityReview?.status !== 'eligible'
    )
      fail(409, 'Only an eligible entry in this competition can have a judge packet.');
    if (
      imageFieldId &&
      (!entry.data().attachments?.[imageFieldId] ||
        !entry.data().fields?.some((field) => field.id === imageFieldId && field.type === 'image'))
    )
      fail(400, 'Choose an image attached to this entry.');
    if ((previous.data()?.revision || 0) !== revision)
      fail(409, 'This judging packet changed. Reload it.');
    if (approved && identityChecked !== true)
      fail(400, 'Confirm the packet has been checked for identifying details.');
    if (approved && (!title.trim() || (!description.trim() && !imageFieldId)))
      fail(400, 'Add a description or reviewed image before approving the packet.');
    const updated = {
      competitionId,
      formId,
      responseId,
      reference: entry.data().reference,
      title: title.trim(),
      description: description.trim(),
      imageFieldId,
      approved,
      revision: revision + 1,
      entryReviewRevision: entry.data().eligibilityReview.revision,
      categoryId: entry.data().eligibility?.categoryId || null,
      automaticScore: entry.data().automaticScore ?? null,
      updatedAt: stamp(),
      updatedBy: actor.uid,
      createdAt: previous.data()?.createdAt || stamp()
    };
    tx.set(ref, updated);
    audit(
      db,
      tx,
      actor,
      approved ? 'competition.judge_packet_approved' : 'competition.judge_packet_saved',
      competitionId,
      { formId, responseId, revision: updated.revision, approved }
    );
    return { packet: { id: responseId, ...updated } };
  });
}
module.exports = { roster, setJudge, packets, savePacket, digest };
