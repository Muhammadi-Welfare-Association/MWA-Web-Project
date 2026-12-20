'use strict';
const { createHash } = require('node:crypto');
const I = require('./competition-identity');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const statement =
  'I have disclosed any personal, family, professional or financial relationship, or other circumstance that could affect my impartiality in this competition.';
const digest = (email) => createHash('sha256').update(email).digest('hex');
function ref(db, competitionId, email) {
  if (typeof competitionId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(competitionId))
    fail(400, 'Choose a valid competition.');
  return db.doc(
    'competitionJudgeAssignments/' + competitionId + '/judges/' + digest(I.email(email))
  );
}
function summary(assignment, competition) {
  return {
    competitionName: competition.config?.name || 'MWA competition',
    status: assignment.status || 'invited',
    email: assignment.email,
    declaredAt: assignment.declaredAt || null,
    conflictDetails: assignment.conflictDetails || '',
    statement
  };
}
async function invitation(db, identity, competitionId) {
  const email = I.email(identity?.email);
  if (identity?.email_verified !== true) fail(403, 'Sign in with a verified email address.');
  const [competition, assignment] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    ref(db, competitionId, email).get()
  ]);
  if (
    !competition.exists ||
    !assignment.exists ||
    assignment.data().email !== email ||
    assignment.data().active !== true
  )
    fail(404, 'No active judging invitation was found for this email and competition.');
  if (assignment.data().status === 'invited' && assignment.data().inviteExpiresAt <= Date.now())
    fail(410, 'This invitation expired. Ask the coordinator to send a new one.');
  return summary(assignment.data(), competition.data());
}
async function declare(db, identity, competitionId, { hasConflict, details, agree }) {
  const email = I.email(identity?.email);
  if (identity?.email_verified !== true) fail(403, 'Sign in with a verified email address.');
  if (
    typeof hasConflict !== 'boolean' ||
    agree !== true ||
    typeof details !== 'string' ||
    details.length > 1500 ||
    (hasConflict && !details.trim())
  )
    fail(400, 'Complete the conflict declaration and acknowledge the judging terms.');
  return db.runTransaction(async (tx) => {
    const competitionRef = db.doc('competitions/' + competitionId),
      judgeRef = ref(db, competitionId, email);
    const [competition, assignment] = await Promise.all([tx.get(competitionRef), tx.get(judgeRef)]);
    if (
      !competition.exists ||
      !assignment.exists ||
      assignment.data().email !== email ||
      assignment.data().active !== true
    )
      fail(404, 'Judging invitation is no longer active.');
    if (
      ['completed', 'archived', 'cancelled', 'results-published'].includes(
        competition.data().status
      )
    )
      fail(409, 'This competition is closed to new judge registrations.');
    if (assignment.data().status === 'invited' && assignment.data().inviteExpiresAt <= Date.now())
      fail(410, 'This invitation expired. Ask the coordinator to send a new one.');
    if (assignment.data().status === 'conflict-review' && !hasConflict)
      fail(
        409,
        'The coordinator must review your earlier declared conflict before your status can change.'
      );
    if (assignment.data().status === 'accepted' && !hasConflict)
      return summary(assignment.data(), competition.data());
    const stamp = new Date().toISOString(),
      status = hasConflict ? 'conflict-review' : 'accepted';
    const updated = {
      status,
      hasConflict,
      conflictDetails: hasConflict ? details.trim() : '',
      declarationText: statement,
      declarationVersion: 1,
      declaredAt: stamp,
      declaredBy: identity.uid,
      acceptedAt: hasConflict ? null : stamp,
      revision: (assignment.data().revision || 0) + 1
    };
    tx.update(judgeRef, updated);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-judge',
      entityId: competitionId,
      competitionId,
      action: hasConflict
        ? 'competition.judge_conflict_declared'
        : 'competition.judge_declaration_accepted',
      userId: identity.uid,
      userEmail: email,
      timestamp: stamp,
      judgeEmail: email,
      revision: updated.revision
    });
    return summary({ ...assignment.data(), ...updated }, competition.data());
  });
}
module.exports = { statement, digest, ref, invitation, declare };
