'use strict';
// Community Database list with tags, activity dates, filters and counts (#277, B5).
// Reads are bounded at 5,000 records per collection; above that the officer is told plainly
// rather than shown partial counts.
const M = require('./community-identity'),
  Store = require('./community-store'),
  S = require('./community-source-review'),
  Model = require('./community-directory-model'),
  Portal = require('./my-mwa-model'),
  Fees = require('./membership-fees-model'),
  Recording = require('./community-recording-model');
const LIMIT = 5000;
async function bounded(query) {
  const snap = await query.limit(LIMIT + 1).get();
  if (snap.size > LIMIT)
    M.fail(
      422,
      'The Community Database list supports up to 5,000 records of each kind. A larger list needs a paginated job; no partial counts were returned.'
    );
  return snap.docs;
}
async function many(db, paths) {
  const out = new Map(),
    unique = [...new Set(paths)];
  for (let i = 0; i < unique.length; i += 300) {
    const chunk = unique.slice(i, i + 300);
    if (!chunk.length) continue;
    const snaps = await db.getAll(...chunk.map((p) => db.doc(p)));
    snaps.forEach((s, n) => out.set(chunk[n], s.exists ? s.data() : null));
  }
  return out;
}
const group = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!M.validId(id)) continue;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(row);
  }
  return map;
};
// The tag a reviewed link stands for, or null when the link is not one that counts.
function linkTag(link) {
  if (
    link.module === 'form-insights' &&
    link.role === 'respondent' &&
    (link.sourceType === 'form-insights-respondent' || link.sourceType === undefined)
  )
    return 'form-respondent';
  const kind = Object.hasOwn(S.kinds, link.sourceType) ? S.kinds[link.sourceType] : null;
  if (!kind || link.module !== kind.module || link.role !== kind.role) return null;
  return Model.SOURCE_TAG[link.sourceType] || null;
}
async function load(db, { now }) {
  const { people, memberships } = await Store.inventory(db);
  const [links, accounts, accountLinks, applications, reciters] = await Promise.all([
    bounded(db.collection('_communitySourceLinks').where('status', '==', 'reviewed')),
    bounded(db.collection('_communityPersonAccounts').orderBy('__name__')),
    bounded(db.collection('_communityAccountLinks').orderBy('__name__')),
    bounded(db.collection('membershipApplications').orderBy('__name__')),
    bounded(db.collection('reciterPeople').orderBy('__name__'))
  ]);
  const reviewed = links
    .map((d) => d.data())
    .filter((l) => M.validId(l.personId) && M.validId(l.sourceId))
    .map((l) => ({ ...l, tag: linkTag(l) }))
    .filter((l) => l.tag);
  // Dates come from each linked record itself, not from when it was linked.
  const collection = {
    'niaz-sponsor': ['niazSponsors', 'createdAt'],
    'niaz-eoi': ['niazEOIs', 'createdAt'],
    'event-contact': ['events', 'startAt'],
    'education-enquiry': ['enquiries', 'createdAt'],
    enquiry: ['enquiries', 'createdAt'],
    reciter: ['reciterProfiles', 'createdAt']
  };
  const path = (l) => {
    if (l.sourceType === 'registration-response') {
      const r = Recording.splitResponse(l.sourceId);
      return r ? `registrationForms/${r.formId}/responses/${r.id}` : null;
    }
    return collection[l.sourceType] ? collection[l.sourceType][0] + '/' + l.sourceId : null;
  };
  const direct = reviewed.filter((l) => path(l)),
    records = await many(
      db,
      direct.map((l) => path(l))
    ),
    sources = direct.map((l) => ({
      personId: l.personId,
      tag: l.tag,
      date: Model.when(records.get(path(l))?.[collection[l.sourceType]?.[1] || 'createdAt'])
    }));
  // Everyone who offered to recite or was added by a coordinator (#455), under the kept record.
  const mergedInto = new Map(people.map((p) => [p.id, p.mergedInto]));
  for (const doc of reciters)
    sources.push({
      personId: mergedInto.get(doc.id) || doc.id,
      tag: 'reciter',
      date: Model.when(doc.data().lastAt)
    });
  // A form respondent's activity is each registration response linked to them.
  const respondents = reviewed.filter(
    (l) => l.tag === 'form-respondent' && l.sourceType !== 'registration-response'
  );
  if (respondents.length) {
    const wanted = new Set(respondents.map((l) => l.sourceId)),
      responseLinks = (
        await bounded(db.collection('_respondentLinks').where('status', '==', 'linked'))
      )
        .map((d) => d.data())
        .filter((r) => wanted.has(r.personId) && M.validId(r.formId) && M.validId(r.responseId)),
      responses = await many(
        db,
        responseLinks.map((r) => `registrationForms/${r.formId}/responses/${r.responseId}`)
      ),
      byRespondent = group(responseLinks, 'personId');
    for (const l of respondents) {
      const own = byRespondent.get(l.sourceId) || [];
      if (!own.length) sources.push({ personId: l.personId, tag: l.tag, date: null });
      for (const r of own)
        sources.push({
          personId: l.personId,
          tag: l.tag,
          date: Model.when(
            responses.get(`registrationForms/${r.formId}/responses/${r.responseId}`)?.createdAt
          )
        });
    }
  }
  // A website account counts only while its sign-in link is active and points back here.
  const links2 = new Map(accountLinks.map((d) => [d.id, d.data()])),
    active = new Set(
      accounts
        .filter((d) => {
          const uid = d.data()?.uid,
            link = M.validId(uid) ? links2.get(uid) : null;
          return link?.status === 'active' && link.personId === d.id;
        })
        .map((d) => d.id)
    );
  // Financial standing uses the same rule as My MWA and renewals.
  const current = memberships.filter(
    (m) => ['active', 'approved'].includes(m.status) && !m.syntheticTestActivation
  );
  const proof = await many(db, [
    ...current
      .filter((m) => M.validId(m.admissionDecisionId))
      .map((m) => '_membershipDecisions/' + m.admissionDecisionId),
    ...current
      .filter((m) => M.validId(m.currentPeriodId))
      .map((m) => 'membershipPeriods/' + m.currentPeriodId)
  ]);
  const financial = (m) =>
    Portal.membershipProjection(
      m,
      proof.get('_membershipDecisions/' + m.admissionDecisionId),
      m.personId,
      proof.get('membershipPeriods/' + m.currentPeriodId),
      now
    ).financialStatus === 'paid-current-period';
  return Model.facts({
    people,
    sources,
    accounts: active,
    memberships: group(memberships, 'personId'),
    applications: group(
      applications.map((d) => d.data()),
      'applicantPersonId'
    ),
    financial
  });
}
async function list(db, actor, input = {}, { now = Date.now() } = {}) {
  const first = await Store.requireAccess(db, actor, ['membership-community']),
    seen = Model.access(first.modules),
    f = Model.clean(input, seen);
  const all = await load(db, { now });
  // Access is checked again after reading, so a revoked grant shows nothing it no longer covers.
  const again = await Store.requireAccess(db, actor, ['membership-community']);
  if (JSON.stringify(Model.access(again.modules)) !== JSON.stringify(seen))
    M.fail(409, 'Your access changed. Reload the Community Database.');
  const result = Model.view(
    all.map((p) => Model.project(p, seen)),
    f,
    seen,
    { today: Fees.sydneyDate(now) }
  );
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.community_directory_viewed',
    userId: actor.uid,
    count: result.items.length,
    matched: result.summary.total,
    // The filters used, but never the words searched for.
    filters: {
      searched: !!f.q,
      suburb: f.suburb || null,
      tags: f.tags,
      membership: f.membership || null,
      activity: f.activity || null,
      page: !!f.after
    },
    timestamp: new Date(now).toISOString()
  });
  // How many review items this officer could act on or see.
  const waiting = await db
    .collection('_communityReviewQueue')
    .where('status', '==', 'open')
    .limit(LIMIT + 1)
    .get();
  const reviewWaiting = waiting.docs.filter((d) => {
    const g = d.data().grants;
    return Array.isArray(g) && g.every((x) => again.modules.includes(x));
  }).length;
  return { ...result, reviewWaiting, asOf: new Date(now).toISOString() };
}
module.exports = { list, load, linkTag };
