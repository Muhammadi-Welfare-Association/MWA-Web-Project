// Own activity projection from immutable reviewed identity evidence, never email matching alone.
'use strict';
const M = require('./community-identity'),
  Own = require('./my-mwa-history'),
  Evidence = require('./membership-payment-evidence'),
  Source = require('./community-source-review');
const labels = {
  'niaz-sponsor': 'Niaz sponsorship contact',
  'niaz-eoi': 'Niaz expression of interest',
  'sandbox-donation': 'Sandbox donation',
  'event-contact': 'Event / booking contact'
};
async function verified(db, tx, who, personId, doc) {
  const link = doc.data(),
    kind = link.sourceType;
  if (
    link.personId !== personId ||
    link.status !== 'reviewed' ||
    typeof kind !== 'string' ||
    !Object.hasOwn(Source.kinds, kind) ||
    Source.kinds[kind].manual === false ||
    !M.validId(link.sourceId) ||
    !M.validId(link.reviewId) ||
    !M.validId(link.reviewedBy) ||
    !Number.isSafeInteger(link.revision) ||
    link.revision < 1 ||
    typeof link.identitySeal !== 'string' ||
    !/^[a-f0-9]{64}$/.test(link.identitySeal)
  )
    return null;
  const config = Source.kinds[kind];
  if (link.module !== config.module || link.role !== config.role) return null;
  const proof = (await tx.get(db.doc('_communityRequests/' + link.reviewId))).data();
  if (
    !proof?.after ||
    proof.kind !== 'community-source-review' ||
    proof.personId !== personId ||
    proof.sourceLinkId !== doc.id ||
    proof.actorUid !== link.reviewedBy ||
    typeof proof.notes !== 'string' ||
    !proof.notes.trim() ||
    typeof proof.sourceReference !== 'string' ||
    !proof.sourceReference.trim() ||
    Evidence.hash(proof.after) !== Evidence.hash(link)
  )
    return null;
  const source = (await tx.get(db.doc(config.collection + '/' + link.sourceId))).data();
  if (!source) return null;
  const parent =
    kind === 'niaz-eoi' && M.validId(source.sponsorId)
      ? (await tx.get(db.doc('niazSponsors/' + source.sponsorId))).data()
      : null;
  let info;
  try {
    info = Source.sourceContact(kind, source, parent);
    if (Source.identitySeal(kind, source, parent) !== link.identitySeal) return null;
  } catch (e) {
    if ([404, 409].includes(e.status)) return null;
    throw e;
  }
  const current = await Source.assess(
    db,
    tx,
    {
      source,
      parent,
      info,
      owner: { uid: who.uid },
      available: true,
      identityHold: false,
      reviewToken: link.identitySeal
    },
    { kind, personId }
  );
  if (current.holds.length) return null;
  const row = {
    id: doc.id,
    kind,
    label: labels[kind],
    sourceId: link.sourceId,
    status: 'reviewed-source',
    href: kind.startsWith('niaz-') ? '/niaz' : kind === 'event-contact' ? '/calendar/' : '/'
  };
  if (kind === 'sandbox-donation') {
    row.status = 'sandbox-record';
    row.requestedAmountCents =
      Number.isSafeInteger(source.amount) && source.amount >= 0 && source.amount <= 10000000
        ? source.amount
        : null;
    row.currency = 'AUD';
  }
  return row;
}
async function list(
  db,
  who,
  v = {},
  { enabled = process.env.MWA_MEMBERSHIP_OWN_ACTIVITY_ENABLED === 'true', now = Date.now() } = {}
) {
  if (!enabled) M.fail(503, 'Own activity history is not enabled.');
  if (v.accountUid !== who?.uid) M.fail(409, 'Your session changed. Sign in again.');
  if (v.after && !M.validId(v.after)) M.fail(400, 'Choose a valid activity page.');
  return db.runTransaction(async (tx) => {
    const { personId } = await Own.context(db, tx, who);
    let query = db
      .collection('_communitySourceLinks')
      .where('personId', '==', personId)
      .orderBy('__name__');
    if (v.after) query = query.startAfter(v.after);
    const page = await tx.get(query.limit(21)),
      items = [];
    for (const doc of page.docs.slice(0, 20)) {
      const row = await verified(db, tx, who, personId, doc);
      items.push(
        row || {
          id: doc.id,
          kind: 'review-required',
          label: 'Linked activity',
          status: doc.data().status === 'revoked' ? 'revoked' : 'requires-review'
        }
      );
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.own_activity_viewed',
      userId: who.uid,
      personId,
      count: items.length,
      timestamp: new Date(now).toISOString()
    });
    return {
      accountUid: who.uid,
      items,
      next: page.size > 20 ? page.docs[19].id : null,
      checkedAt: new Date(now).toISOString()
    };
  });
}
module.exports = { list };
