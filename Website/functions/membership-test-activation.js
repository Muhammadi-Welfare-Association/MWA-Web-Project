'use strict';
// Server-only pre-launch permits. No public/admin UI may enrol an identity for test activation.
const M = require('./community-identity'),
  E = require('./membership-payment-evidence');
const { PRODUCTION_PROJECT } = require('./membership-payment-config');
const fixtureId = (uid) => E.hash(['synthetic-membership-fixture', uid]);
const permitId = (checkout) =>
  E.hash(['synthetic-membership-checkout', checkout.applicationId, checkout.attemptId]);
function identityHash(person, account) {
  return E.hash({
    profile: person?.profile || null,
    uid: account?.uid || null,
    personId: account?.personId || null,
    verifiedContacts: account?.verifiedContacts || null
  });
}
function windowValid(v, now, maximum) {
  const from = Date.parse(v?.approvedAt),
    until = Date.parse(v?.expiresAt);
  return (
    Number.isFinite(now) &&
    Number.isFinite(from) &&
    Number.isFinite(until) &&
    from <= now &&
    until > now &&
    until > from &&
    until - from <= maximum
  );
}
async function check(db, tx, checkout, options = {}) {
  if (options.mode !== 'test') return null;
  // The actual SDK project is authoritative; an injected boolean cannot override the shared project.
  if (db.projectId !== PRODUCTION_PROJECT) {
    if (options.allowTestActivation === true) return null;
    M.fail(409, 'Test payment activation is not authorised here.');
  }
  const policy = options.prelaunchTestActivation;
  if (
    policy?.projectId !== PRODUCTION_PROJECT ||
    !Array.isArray(policy.uids) ||
    !policy.uids.includes(checkout?.uid) ||
    !M.validId(checkout?.uid) ||
    !M.validId(checkout?.applicationId) ||
    !M.validId(checkout?.attemptId) ||
    typeof checkout.feeHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(checkout.feeHash) ||
    ![undefined, 'renewal', 'reinstatement'].includes(checkout.target) ||
    (checkout.target === 'renewal' && !M.validId(checkout.periodId)) ||
    checkout.mode !== 'test' ||
    !M.validId(checkout.sessionId)
  )
    M.fail(409, 'This account has no approved pre-launch test activation.');
  const fid = fixtureId(checkout.uid),
    pid = permitId(checkout),
    now = options.now ?? Date.now();
  const fixture = (await tx.get(db.doc('_membershipTestFixtures/' + fid))).data(),
    permit = (await tx.get(db.doc('_membershipTestActivationPermits/' + pid))).data();
  if (
    !fixture ||
    !permit ||
    fixture.schema !== 'mwa-synthetic-membership-fixture-v1' ||
    permit.schema !== 'mwa-synthetic-membership-permit-v1' ||
    fixture.active !== true ||
    permit.active !== true ||
    fixture.synthetic !== true ||
    fixture.projectId !== db.projectId ||
    permit.projectId !== db.projectId ||
    fixture.uid !== checkout.uid ||
    permit.uid !== checkout.uid ||
    permit.fixtureId !== fid ||
    !M.validId(fixture.personId) ||
    !M.validId(fixture.membershipId) ||
    !M.validId(fixture.approvedBy) ||
    !M.validId(permit.approvedBy) ||
    !windowValid(fixture, now, 7 * 86400000) ||
    !windowValid(permit, now, 86400000) ||
    Date.parse(permit.expiresAt) > Date.parse(fixture.expiresAt) ||
    Date.parse(permit.approvedAt) < Date.parse(fixture.approvedAt) ||
    permit.applicationId !== checkout.applicationId ||
    permit.attemptId !== checkout.attemptId ||
    permit.sessionId !== checkout.sessionId ||
    permit.feeHash !== checkout.feeHash ||
    permit.totalCents !== checkout.totalCents ||
    permit.target !== (checkout.target || 'application') ||
    permit.personId !== fixture.personId ||
    permit.membershipId !== fixture.membershipId
  )
    M.fail(409, 'Synthetic test evidence is missing, expired, revoked or changed.');
  const history = (await tx.get(db.doc('_membershipTestActivationHistory/' + pid))).data();
  if (
    !history ||
    !history.fixture ||
    !history.permit ||
    E.hash(history.fixture) !== E.hash(fixture) ||
    E.hash(history.permit) !== E.hash(permit)
  )
    M.fail(409, 'The private test authorisation differs from its immutable evidence.');
  const person = (await tx.get(db.doc('communityPeople/' + fixture.personId))).data(),
    account = (await tx.get(db.doc('_communityAccountLinks/' + fixture.uid))).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + fixture.personId))).data(),
    member = (await tx.get(db.doc('memberships/' + fixture.membershipId))).data();
  if (
    !person ||
    person.mergedInto ||
    account?.status !== 'active' ||
    account.identityAssistancePending ||
    account.personId !== fixture.personId ||
    account.uid !== fixture.uid ||
    owner?.uid !== fixture.uid ||
    member?.personId !== fixture.personId ||
    fixture.identityHash !== identityHash(person, account)
  )
    M.fail(409, 'The approved synthetic identity or account binding changed.');
  const current = (
    await tx.get(db.doc('_membershipStripeCheckouts/' + checkout.applicationId))
  ).data();
  if (
    !current ||
    [
      'applicationId',
      'uid',
      'attemptId',
      'feeHash',
      'sessionId',
      'mode',
      'totalCents',
      'target',
      'periodId'
    ].some((key) => (current[key] ?? null) !== (checkout[key] ?? null))
  )
    M.fail(409, 'The approved test checkout changed.');
  const source =
    checkout.target === 'renewal'
      ? (await tx.get(db.doc('membershipPeriods/' + checkout.periodId))).data()
      : checkout.target === 'reinstatement'
        ? (
            await tx.get(db.doc('membershipReinstatements/' + checkout.applicationId.slice(3)))
          ).data()
        : (await tx.get(db.doc('membershipApplications/' + checkout.applicationId))).data();
  if (
    !source ||
    (checkout.target === 'renewal'
      ? source.personId !== fixture.personId || source.membershipId !== fixture.membershipId
      : source.applicantPersonId !== fixture.personId ||
        source.applicantUid !== fixture.uid ||
        source.membershipId !== fixture.membershipId)
  )
    M.fail(409, 'The test checkout is not bound to its approved synthetic source.');
  return { fixtureId: fid, permitId: pid, testOnly: true };
}
async function permitted(db, checkout, options) {
  try {
    await db.runTransaction((tx) => check(db, tx, checkout, options));
    return true;
  } catch (error) {
    if (error.status === 409) return false;
    throw error;
  }
}
async function recheck(db, tx, member, checkoutKey, now, options) {
  if (!member?.syntheticTestActivation) return;
  if (
    !M.validId(member.id) ||
    !M.validId(member.syntheticTestActivation.permitId) ||
    !M.validId(member.syntheticTestActivation.fixtureId) ||
    member.syntheticTestActivation.testOnly !== true
  )
    M.fail(409, 'Synthetic membership evidence requires review.');
  const permit = (
    await tx.get(
      db.doc('_membershipTestActivationPermits/' + member.syntheticTestActivation.permitId)
    )
  ).data();
  if (!permit || permit.applicationId !== checkoutKey || permit.membershipId !== member.id)
    M.fail(409, 'Synthetic activation requires its current matching payment permit.');
  const checkout = (await tx.get(db.doc('_membershipStripeCheckouts/' + checkoutKey))).data();
  const evidence = await check(db, tx, checkout, {
    ...(options || require('./membership-payment-config').configuration()),
    mode: 'test',
    now
  });
  if (E.hash(evidence) !== E.hash(member.syntheticTestActivation))
    M.fail(409, 'Synthetic membership authorisation changed.');
}
function mark(db, tx, evidence, membershipId) {
  if (!evidence) return;
  // Permanent fixture classification survives switch-off, expiry and later go-live.
  tx.set(
    db.doc('memberships/' + membershipId),
    { syntheticTestActivation: evidence },
    { merge: true }
  );
}
module.exports = {
  check,
  permitted,
  recheck,
  mark,
  fixtureId,
  permitId,
  identityHash,
  windowValid
};
