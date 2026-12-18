// The Community review queue (#280, B6): submissions an officer must confirm, link or dismiss.
// Each item is shown only to officers who can also see the module it came from.
'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  R = require('./community-recording-model'),
  Rec = require('./community-recording'),
  Store = require('./community-store'),
  Consent = require('./membership-consent'),
  Drive = require('./membership-drive');
const ACT = ['membership-community', 'membership-admin'];
const LIMIT = 5000;
const visible = (item, modules) =>
  Array.isArray(item.grants) && item.grants.every((g) => modules.includes(g));

async function list(db, actor, v = {}, { now = Date.now(), enabled = Rec.flag() } = {}) {
  const first = await Store.requireAccess(db, actor, ['membership-community']),
    status = v.status === 'closed' ? 'closed' : 'open';
  const snap = await db
    .collection('_communityReviewQueue')
    .where('status', 'in', status === 'open' ? ['open'] : ['closed'])
    .limit(LIMIT + 1)
    .get();
  if (snap.size > LIMIT)
    M.fail(422, 'The review queue holds more than 5,000 items. Ask for assisted review.');
  const mine = snap.docs
    .map((d) => ({ id: d.id, data: d.data() }))
    .filter((d) => visible(d.data, first.modules))
    .sort((a, b) =>
      status === 'open'
        ? String(a.data.createdAt).localeCompare(String(b.data.createdAt))
        : String(b.data.closedAt).localeCompare(String(a.data.closedAt))
    )
    .slice(0, 100);
  // The people an item might belong to, so an officer can choose without searching.
  const ids = [
    ...new Set(
      mine.flatMap((d) => [...(d.data.candidates || []), d.data.personId].filter(M.validId))
    )
  ];
  const people = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const refs = ids.slice(i, i + 100).map((id) => db.doc('communityPeople/' + id));
    if (refs.length)
      for (const s of await db.getAll(...refs))
        if (s.exists)
          people.set(s.id, {
            personId: s.id,
            name: [s.data().profile?.firstName, s.data().profile?.lastName]
              .filter(Boolean)
              .join(' '),
            email: s.data().profile?.email || '',
            mobile: s.data().profile?.mobile || '',
            suburb: s.data().profile?.suburb || '',
            merged: !!s.data().mergedInto
          });
  }
  const again = await Store.requireAccess(db, actor, ['membership-community']);
  if (again.modules.join() !== first.modules.join())
    M.fail(409, 'Your access changed. Reload the review queue.');
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.community_review_viewed',
    userId: actor.uid,
    status,
    count: mine.length,
    timestamp: new Date(now).toISOString()
  });
  const open =
    status === 'open' ? snap.docs.filter((d) => visible(d.data(), first.modules)).length : null;
  return {
    items: mine.map((d) => ({
      ...R.queueView(d.data, d.id),
      people: [...(d.data.candidates || []), d.data.personId]
        .filter((id) => people.has(id))
        .map((id) => people.get(id))
    })),
    open,
    canAct: ACT.every((g) => first.modules.includes(g)),
    recordingEnabled: enabled,
    sources: Object.entries(R.SOURCES)
      .filter(([, c]) => c.grants.every((g) => first.modules.includes(g)))
      .map(([kind, c]) => ({ kind, label: c.label, mode: c.mode })),
    dismissReasons: Object.entries(R.DISMISS).map(([id, label]) => ({ id, label }))
  };
}
function input(v) {
  const actions = ['confirm', 'link', 'keep', 'merged', 'dismiss', 'reopen'];
  if (
    !v ||
    typeof v.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.id) ||
    !actions.includes(v.action) ||
    !Number.isSafeInteger(v.revision)
  )
    M.fail(400, 'Choose a review item, an action and its current revision.');
  if (v.action === 'link' && !M.validId(v.personId)) M.fail(400, 'Choose a person to link to.');
  if (v.action === 'dismiss' && !Object.hasOwn(R.DISMISS, v.reason))
    M.fail(400, 'Choose a reason for dismissing.');
  return v;
}
async function act(db, actor, raw, { now = Date.now() } = {}) {
  const v = input(raw),
    ref = db.doc('_communityReviewQueue/' + v.id);
  await Store.requireAccess(db, actor, ACT);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref),
      item = snap.data();
    if (!item) M.fail(404, 'That review item no longer exists.');
    await Store.requireAccess(db, actor, [...ACT, ...(item.grants || [])], tx);
    if ((item.revision || 1) !== v.revision)
      M.fail(409, 'Someone else changed this item. Reload the queue.');
    const stamp = new Date(now).toISOString(),
      kind = item.kind,
      linkRef = db.doc('_communitySourceLinks/' + R.linkKey(kind, item.sourceId)),
      closing = { status: 'closed', closedAt: stamp, closedBy: actor.uid };
    const linked = ['possible-duplicate', 'new-contact'].includes(item.reason);
    let patch,
      personId = null;
    if (v.action === 'reopen') {
      if (item.status !== 'closed' || item.outcome !== 'dismissed')
        M.fail(409, 'Only a dismissed item can be reopened.');
      patch = {
        status: 'open',
        outcome: null,
        dismissReason: null,
        closedAt: null,
        closedBy: null
      };
    } else {
      if (item.status !== 'open') M.fail(409, 'This item is already closed.');
      if (v.action === 'dismiss')
        patch = { ...closing, outcome: 'dismissed', dismissReason: v.reason };
      else if (v.action === 'keep') {
        if (!linked) M.fail(409, 'Confirm, link or dismiss this item instead.');
        patch = { ...closing, outcome: 'kept' };
      } else if (v.action === 'merged') {
        const person = await tx.get(db.doc('communityPeople/' + item.personId));
        if (item.reason !== 'possible-duplicate' || !person.data()?.mergedInto)
          M.fail(409, 'Merge the two records first.');
        patch = { ...closing, outcome: 'merged', mergedInto: person.data().mergedInto };
      } else {
        // confirm or link: the source becomes a reviewed link to one person.
        if (linked) M.fail(409, 'This record is already linked to a person.');
        const [link, source, state] = await Promise.all([
          tx.get(linkRef),
          tx.get(sourceRefFor(db, kind, item.sourceId)),
          tx.get(db.doc('_communityState/identity'))
        ]);
        if (link.exists) M.fail(409, 'This record is already linked to a person.');
        if (!source.exists) M.fail(409, 'The original record is no longer available.');
        let person = null,
          profile = null,
          pre = { record: null, member: false, sealed: true };
        const consent = Consent.valid(item.consent) ? item.consent : null;
        if (v.action === 'link') {
          person = await tx.get(db.doc('communityPeople/' + v.personId));
          if (!person.exists || person.data().mergedInto)
            M.fail(409, 'Choose a current community person.');
          personId = v.personId;
          if (consent) pre = await Drive.consentReads(db, tx, personId, now);
        } else {
          const names = R.splitName(item.contact?.name);
          if (!names) M.fail(409, 'Only one name was given. Link this item to a person instead.');
          profile = M.cleanProfile({
            firstName: names.firstName,
            lastName: names.lastName,
            email: item.contact?.email || '',
            mobile: item.contact?.mobile || '',
            suburb: item.contact?.suburb || ''
          });
          const hashes = M.contactHashes(profile),
            buckets = await Promise.all(
              hashes.map((h) => tx.get(db.doc('_communityContactIndex/' + h)))
            );
          if (buckets.some((b) => b.data()?.personIds?.length))
            M.fail(409, 'Someone already has this email or mobile. Link the item to them instead.');
          personId = randomUUID();
          tx.create(db.doc('communityPeople/' + personId), {
            personId,
            profile,
            revision: 1,
            contactVerification: { email: false, mobile: false },
            createdAt: stamp,
            updatedAt: stamp,
            createdBy: actor.uid,
            origin: { sourceType: kind, recordedAt: stamp, reviewQueueId: v.id }
          });
          for (const h of hashes)
            tx.set(db.doc('_communityContactIndex/' + h), { personIds: [personId] });
        }
        tx.set(
          linkRef,
          Rec.linkRecord(
            kind,
            item.sourceId,
            personId,
            source,
            actor.uid,
            stamp,
            'review-queue',
            v.id
          )
        );
        if (person)
          tx.update(person.ref, { revision: (person.data().revision || 0) + 1, updatedAt: stamp });
        tx.set(db.doc('_communityState/identity'), {
          generation: (state.data()?.generation || 0) + 1
        });
        // Consent ticked on the form waited for this confirmation.
        const consentOutcome = consent
          ? Drive.applyConsent(db, tx, personId, pre, {
              profile: person ? person.data().profile : profile,
              email: item.contact?.email,
              kind,
              sourceId: item.sourceId,
              consent,
              label: R.SOURCES[kind].label
            })
          : null;
        patch = {
          ...closing,
          outcome: v.action === 'link' ? 'linked' : 'confirmed',
          personId,
          consentOutcome
        };
      }
    }
    tx.update(ref, { ...patch, revision: (item.revision || 1) + 1, updatedAt: stamp });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.community_review_' + v.action,
      userId: actor.uid,
      reviewId: v.id,
      sourceType: kind,
      personId: personId || item.personId || null,
      dismissReason: v.action === 'dismiss' ? v.reason : null,
      timestamp: stamp
    });
    return { id: v.id, status: patch.status, outcome: patch.outcome || null, personId };
  });
}
function sourceRefFor(db, kind, sourceId) {
  if (kind === 'registration-response') {
    const r = R.splitResponse(sourceId);
    if (!r) M.fail(409, 'The original record is no longer available.');
    return db.doc(`registrationForms/${r.formId}/responses/${r.id}`);
  }
  return db.doc(R.SOURCES[kind].collection + '/' + sourceId);
}
module.exports = { list, act, visible };
