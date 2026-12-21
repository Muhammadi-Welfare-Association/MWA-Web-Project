'use strict';
const I = require('./competition-identity');
const Judge = require('./competition-judge-registration');
const fault = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
async function verify(db, form, { proof, authorization, getAuth, secret } = {}) {
  if (typeof secret !== 'string' || secret.length < 32)
    fault(503, 'Competition verification is not configured.');
  const competition = (await db.doc('competitions/' + form.competitionId).get()).data();
  if (!I.phaseOpen(competition, form.competitionPhase) || !(competition.configVersion > 0))
    fault(410, 'This competition is not accepting entries.');
  let identity,
    challengeRef = null,
    sessionIdHash = null;
  if (proof?.challengeId) {
    if (!/^[A-Za-z0-9_-]{40,50}$/.test(proof.challengeId))
      fault(403, 'Verify your contact before submitting.');
    challengeRef = db.doc('_competitionVerificationChallenges/' + proof.challengeId);
    sessionIdHash = I.sessionHash(proof.sessionId);
    const challenge = (await challengeRef.get()).data();
    if (
      !challenge ||
      !I.challengeValid(challenge, {
        competitionId: form.competitionId,
        phase: form.competitionPhase,
        method: challenge.method,
        selectedContact: challenge.contact,
        sessionIdHash
      })
    )
      fault(403, 'Your contact verification expired. Verify again.');
    identity = {
      method: challenge.method,
      contact: challenge.contact,
      verifiedAt: challenge.verifiedAt
    };
  } else if (authorization) {
    const tokenText = /^Bearer (.+)$/.exec(authorization)?.[1];
    let token;
    try {
      token = await getAuth().verifyIdToken(tokenText, true);
    } catch {
      fault(403, 'Sign in again or verify your contact.');
    }
    if (token.email_verified === true && token.email)
      identity = {
        method: 'email',
        contact: I.email(token.email),
        verifiedAt: new Date().toISOString()
      };
    else if (token.firebase?.sign_in_provider === 'phone' && token.phone_number)
      identity = {
        method: 'mobile',
        contact: I.phone(token.phone_number),
        verifiedAt: new Date().toISOString()
      };
    else fault(403, 'Sign in with a verified account or verify your contact.');
  } else fault(403, 'Verify your email or mobile before submitting.');
  const participantRef = db.doc(
    '_competitionParticipantIndex/' +
      I.participantId(
        secret,
        form.competitionId,
        form.competitionPhase,
        identity.method + '\0' + identity.contact
      )
  );
  return { competition, identity, challengeRef, sessionIdHash, participantRef };
}
function judgeExclusionRef(db, competitionId, config, identity) {
  if (!config?.eligibility?.excludeAssignedJudges) return null;
  if (identity?.method !== 'email') fault(403, 'Verify your email to enter this competition.');
  return Judge.ref(db, competitionId, identity.contact);
}
function rejectAssignedJudge(snapshot) {
  if (snapshot?.exists) fault(403, 'Appointed judges cannot enter this competition.');
}
function validateContactAnswers(fields, answers, identity) {
  if (!identity) return;
  for (const field of fields) {
    if (
      (identity.method === 'email' && field.type !== 'email') ||
      (identity.method === 'mobile' && field.type !== 'phone')
    )
      continue;
    const value = answers[field.id];
    if (value == null || String(value).trim() === '') continue;
    let normal;
    try {
      normal = I.contact(identity.method, value);
    } catch {
      fault(400, 'Use your verified contact in the matching form field.');
    }
    if (normal !== identity.contact)
      fault(400, 'Use your verified contact in the matching form field.');
  }
}
module.exports = { verify, validateContactAnswers, judgeExclusionRef, rejectAssignedJudge };
