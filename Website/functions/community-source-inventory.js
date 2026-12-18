// Read-only discovery. Every association still requires the independent sealed review.
'use strict';
const M = require('./community-identity'),
  Store = require('./community-store'),
  S = require('./community-source-review');
async function list(
  db,
  actor,
  v,
  { enabled = process.env.MWA_COMMUNITY_SOURCE_REVIEW_ENABLED === 'true' } = {}
) {
  if (!enabled) M.fail(503, 'Reviewed source discovery is not enabled.');
  if (
    typeof v?.kind !== 'string' ||
    !Object.hasOwn(S.kinds, v.kind) ||
    S.kinds[v.kind].manual === false ||
    (v.after && !M.validId(v.after))
  )
    M.fail(400, 'Choose a supported source type and valid page cursor.');
  const config = S.kinds[v.kind],
    grants = ['membership-community', ...config.grants];
  await Store.requireAccess(db, actor, grants);
  const inventory = await Store.inventory(db);
  let query = db.collection(config.collection).orderBy('__name__');
  if (v.after) query = query.startAfter(v.after);
  const page = await query.limit(26).get();
  const items = await Promise.all(
    page.docs.slice(0, 25).map(async (doc) => {
      const source = doc.data(),
        parent =
          v.kind === 'niaz-eoi' && M.validId(source.sponsorId)
            ? (await db.doc('niazSponsors/' + source.sponsorId).get()).data()
            : null;
      let info = null,
        hold = null;
      try {
        info = S.sourceContact(v.kind, source, parent);
      } catch (e) {
        if (![404, 409].includes(e.status)) throw e;
        hold = 'Review the original source contact in its own module first.';
      }
      const link = (
        await db.doc('_communitySourceLinks/' + M.hash([v.kind, doc.id, config.role])).get()
      ).data();
      const proposed = info
        ? M.candidateMatches(
            {
              firstName: info.name,
              lastName: '',
              email: info.email,
              mobile: info.mobile,
              personId: M.validId(source.personId) ? source.personId : ''
            },
            inventory.people
          )
        : { status: 'review-required', candidates: [] };
      const crowded = proposed.candidates.length > 20;
      if (crowded)
        hold =
          'More than 20 possible identities. Use assisted review; no partial candidate list is shown.';
      return {
        sourceId: doc.id,
        kind: v.kind,
        role: config.role,
        contact: info,
        hold,
        sandbox: v.kind === 'sandbox-donation',
        matchStatus: proposed.status,
        association: link ? { personId: link.personId, status: link.status } : null,
        candidates: crowded
          ? []
          : proposed.candidates.map((c) => {
              const p = inventory.people.find((p) => p.id === c.personId);
              return {
                ...c,
                name: [p?.profile?.firstName, p?.profile?.lastName].filter(Boolean).join(' ')
              };
            })
      };
    })
  );
  await Store.requireAccess(db, actor, grants);
  const state = (await db.doc('_communityState/identity').get()).data();
  if ((state?.generation || 0) !== inventory.generation)
    M.fail(409, 'Community records changed. Refresh source discovery.');
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.source_inventory_viewed',
    userId: actor.uid,
    sourceType: v.kind,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return { items, next: page.size > 25 ? page.docs[24].id : null };
}
module.exports = { list };
