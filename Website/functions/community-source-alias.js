// Resolve one historical native binding only from a still-current controlled merge.
'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence');
const version = (s) => (s.exists ? `${s.updateTime.seconds}:${s.updateTime.nanoseconds}` : '');
const associations = [
  ['memberships', 'personId'],
  ['membershipPeriods', 'personId'],
  ['membershipApplications', 'applicantPersonId'],
  ['_communityAccountLinks', 'personId'],
  ['_communityLoginIdentifiers', 'personId'],
  ['_communityClaimReviews', 'personId'],
  ['_communityAliases', 'canonicalPersonId'],
  ['communityPeople', 'mergedInto']
];
async function resolve(db, tx, historicalId, personId) {
  if (!M.validId(historicalId) || !M.validId(personId) || historicalId === personId) return null;
  const [aliasSnap, sourceSnap, targetAlias] = await Promise.all([
    tx.get(db.doc('_communityAliases/' + historicalId)),
    tx.get(db.doc('communityPeople/' + historicalId)),
    tx.get(db.doc('_communityAliases/' + personId))
  ]);
  const alias = aliasSnap.data(),
    source = sourceSnap.data();
  if (
    !alias ||
    !source ||
    targetAlias.exists ||
    alias.canonicalPersonId !== personId ||
    !M.validId(alias.mergeId) ||
    source.personId !== historicalId ||
    source.mergedInto !== personId ||
    source.mergeId !== alias.mergeId ||
    !Number.isSafeInteger(source.revision) ||
    source.revision < 2
  )
    return null;
  // Field projection excludes potentially large source/contact recovery tables.
  const proofQuery = db
    .collection('_communityMergeHistory')
    .where('__name__', '==', alias.mergeId)
    .limit(1)
    .select(
      'mergeId',
      'sourceId',
      'targetId',
      'actorUid',
      'confirmed',
      'identityVerified',
      'reason',
      'createdAt',
      'after.source'
    );
  const [proofPage, recovery, fixed, linked] = await Promise.all([
    tx.get(proofQuery),
    tx.get(db.doc('_communityMergeRecoveries/' + alias.mergeId)),
    Promise.all(
      ['_communityPersonAccounts', '_communityMembershipIndex', '_membershipApplicantIndex'].map(
        (name) => tx.get(db.doc(name + '/' + historicalId))
      )
    ),
    Promise.all(
      associations.map(([name, field]) =>
        tx.get(db.collection(name).where(field, '==', historicalId).limit(1))
      )
    )
  ]);
  const proofSnap = proofPage.docs[0],
    h = proofSnap?.data();
  if (
    recovery.exists ||
    fixed.some((s) => s.exists) ||
    linked.some((s) => !s.empty) ||
    !h ||
    h.mergeId !== alias.mergeId ||
    h.sourceId !== historicalId ||
    h.targetId !== personId ||
    !M.validId(h.actorUid) ||
    h.confirmed !== true ||
    h.identityVerified !== true ||
    typeof h.reason !== 'string' ||
    !h.reason.trim() ||
    typeof h.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(h.createdAt)) ||
    h.createdAt !== alias.createdAt ||
    source.updatedAt !== h.createdAt ||
    !h.after?.source ||
    E.hash(h.after.source) !== E.hash(source)
  )
    return null;
  return M.hash([
    historicalId,
    personId,
    alias.mergeId,
    version(aliasSnap),
    version(sourceSnap),
    version(proofSnap)
  ]);
}
module.exports = { resolve };
