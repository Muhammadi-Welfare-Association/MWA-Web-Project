// Automatic community recording (#280, B6). Each new submission is matched to the Community
// Database once: recorded against the one matching person, used to create a new person, or sent
// to the Secretary's review queue. Existing profiles are never changed.
'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  R = require('./community-recording-model'),
  Store = require('./community-store'),
  Consent = require('./membership-consent'),
  Drive = require('./membership-drive');
const SYSTEM = 'system:community-recording';
const LIMIT = 5000,
  BATCH = 200;
const flag = () => process.env.MWA_COMMUNITY_RECORDING_ENABLED === 'true';
const version = (s) => (s.exists ? `${s.updateTime.seconds}:${s.updateTime.nanoseconds}` : '');
// One reader for both a transaction and a plain preview.
const txReader = (tx) => ({ get: (refOrQuery) => tx.get(refOrQuery) });
const plainReader = { get: (refOrQuery) => refOrQuery.get() };

function sourceRef(db, kind, sourceId) {
  if (kind === 'registration-response') {
    const r = R.splitResponse(sourceId);
    if (!r) M.fail(400, 'Choose a valid registration response.');
    return db.doc(`registrationForms/${r.formId}/responses/${r.id}`);
  }
  if (!Object.hasOwn(R.SOURCES, kind) || !M.validId(sourceId))
    M.fail(400, 'Choose a supported source record.');
  return db.doc(R.SOURCES[kind].collection + '/' + sourceId);
}
// The source, what it says about the person, and the details the queue may show.
async function readSource(db, reader, kind, sourceId) {
  const snap = await reader.get(sourceRef(db, kind, sourceId)),
    source = snap.exists ? snap.data() : null,
    extra = {};
  if (source && kind === 'niaz-eoi' && M.validId(source.sponsorId)) {
    const sponsor = await reader.get(db.doc('niazSponsors/' + source.sponsorId));
    extra.sponsor = sponsor.exists ? sponsor.data() : null;
  }
  if (source && kind === 'registration-response') {
    const { formId } = R.splitResponse(sourceId),
      rev = source.revision;
    if (Number.isSafeInteger(rev) && rev > 0) {
      const mapping = await reader.get(
        db.doc(`_insightsState/fieldMappings/forms/${formId}/revisions/${rev}`)
      );
      extra.evidence = require('./insights-respondent').evidence(source, mapping.data());
    }
  }
  // Enquiries split by topic: a Tutoring enquiry is never processed as a general one.
  if (
    source &&
    R.SOURCES[kind].collection === 'enquiries' &&
    R.kindOf('enquiries', source) !== kind
  )
    return { snap, source, info: { skip: 'other-kind' } };
  return {
    snap,
    source,
    info: R.contact(kind, source, extra),
    topic: R.SOURCES[kind].collection === 'enquiries' ? source?.topic || null : null,
    sourceDate: source ? when(source.createdAt || source.startAt) : null
  };
}
function when(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
  return null;
}
// Everyone the contact already points to, and whether it is staff or sign-in bound.
async function facts(db, reader, info, { names }) {
  const hashes = [
    ['email', info.email],
    ['mobile', info.mobile]
  ].filter(([, v]) => v);
  const byType = { email: [], mobile: [] },
    owners = new Set();
  for (const [type, value] of hashes) {
    const hash = M.hash([type, value]),
      [bucket, login] = await Promise.all([
        reader.get(db.doc('_communityContactIndex/' + hash)),
        reader.get(db.doc('_communityLoginIdentifiers/' + hash))
      ]);
    for (const id of bucket.data()?.personIds || []) {
      if (!M.validId(id)) continue;
      const person = await reader.get(db.doc('communityPeople/' + id));
      if (person.exists) byType[type].push({ ...person.data(), id });
    }
    if (M.validId(login.data()?.personId)) owners.add(login.data().personId);
  }
  const staff = info.email
    ? (await reader.get(db.doc('adminAllowlist/' + info.email))).exists
    : false;
  let sameName = [];
  const split = R.splitName(info.name);
  if (names && split && !byType.email.length && !byType.mobile.length) {
    const found = await reader.get(
      db
        .collection('communityPeople')
        .where('profile.lastName', 'in', R.surnameVariants(split.lastName))
        .limit(50)
    );
    sameName = found.docs.map((d) => ({ ...d.data(), id: d.id }));
  }
  return {
    contact: info,
    byEmail: byType.email,
    byMobile: byType.mobile,
    staffEmail: staff,
    loginOwners: [...owners],
    sameName
  };
}
/**
 * Decide (and, unless dryRun, write) the outcome for one source record.
 * Returns { outcome: 'recorded'|'created'|'queued'|'skipped'|'already', reason?, personId? }.
 */
async function evaluate(db, reader, kind, sourceId) {
  const marker = await reader.get(db.doc('_communityRecording/' + R.sourceKey(kind, sourceId)));
  if (marker.exists) return { outcome: 'already', marker: marker.data() };
  const link = await reader.get(db.doc('_communitySourceLinks/' + R.linkKey(kind, sourceId)));
  if (link.exists) return { outcome: 'already', linked: true };
  const read = await readSource(db, reader, kind, sourceId);
  if (read.info.skip) return { outcome: 'skipped', reason: read.info.skip };
  const base = { read };
  if (read.info.queue)
    return { ...base, outcome: 'queued', reason: read.info.queue, contact: read.info };
  const f = await facts(db, reader, read.info, { names: true }),
    d = R.decide(f);
  if (R.SOURCES[kind].mode === 'queue')
    return {
      ...base,
      outcome: 'queued',
      reason: 'needs-confirmation',
      contact: read.info,
      candidates: d.personId ? [d.personId] : d.candidates || d.duplicates || []
    };
  if (d.action === 'queue')
    return {
      ...base,
      outcome: 'queued',
      reason: d.reason,
      contact: read.info,
      candidates: d.candidates || []
    };
  if (d.action === 'record') return { ...base, outcome: 'recorded', decision: d, facts: f };
  return { ...base, outcome: 'created', decision: d, facts: f };
}
function queueItem(kind, sourceId, e, stamp, extra = {}) {
  const cfg = R.SOURCES[kind];
  return {
    kind,
    sourceId,
    module: cfg.module,
    grants: cfg.grants,
    reason: extra.reason || e.reason,
    status: 'open',
    contact: {
      name: e.read.info.name || e.contact?.name || '',
      email: e.read.info.email || '',
      mobile: e.read.info.mobile || '',
      suburb: e.read.info.suburb || ''
    },
    topic: e.read.topic || null,
    sourceDate: e.read.sourceDate || null,
    candidates: extra.candidates || e.candidates || [],
    personId: extra.personId || null,
    suggestion: extra.suggestion || null,
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp
  };
}
// The reviewed link written for an automatic or queue-confirmed record.
function linkRecord(kind, sourceId, personId, snap, by, stamp, origin, reviewId) {
  const cfg = R.SOURCES[kind];
  return {
    personId,
    module: cfg.module,
    sourceType: kind,
    sourceId,
    role: cfg.role,
    status: 'reviewed',
    origin,
    sourceVersion: version(snap),
    revision: 1,
    reviewedBy: by,
    reviewedAt: stamp,
    linkedAt: stamp,
    reviewId
  };
}
function audit(db, tx, uid, action, details, stamp) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: uid,
    timestamp: stamp,
    ...details
  });
}
async function record(db, kind, sourceId, { enabled = flag(), now = Date.now() } = {}) {
  if (!enabled) return { outcome: 'disabled' };
  if (!Object.hasOwn(R.SOURCES, kind)) M.fail(400, 'Choose a supported source record.');
  const key = R.sourceKey(kind, sourceId),
    markerRef = db.doc('_communityRecording/' + key),
    queueRef = db.doc('_communityReviewQueue/' + key);
  return db.runTransaction(async (tx) => {
    const reader = txReader(tx),
      e = await evaluate(db, reader, kind, sourceId);
    if (e.outcome === 'already' || e.outcome === 'skipped')
      return { outcome: e.outcome, reason: e.reason };
    const state = await tx.get(db.doc('_communityState/identity')),
      generation = state.data()?.generation || 0,
      stamp = new Date(now).toISOString(),
      marker = { kind, sourceId, outcome: e.outcome, recordedAt: stamp };
    const touched = { personId: null, queued: false };
    // Consent ticked on the form travels with the record (#282). Reads come before writes.
    const consent = Consent.valid(e.read.source?.membershipConsent)
      ? e.read.source.membershipConsent
      : null;
    let existing = null,
      pre = { record: null, member: false, sealed: true };
    if (e.outcome === 'recorded') {
      existing = await tx.get(db.doc('communityPeople/' + e.decision.personId));
      if (consent) pre = await Drive.consentReads(db, tx, e.decision.personId, now);
    }
    if (e.outcome === 'queued') {
      tx.set(queueRef, { ...queueItem(kind, sourceId, e, stamp), consent });
      touched.queued = true;
    } else if (e.outcome === 'recorded') {
      const personId = e.decision.personId,
        person = existing;
      tx.set(
        db.doc('_communitySourceLinks/' + R.linkKey(kind, sourceId)),
        linkRecord(kind, sourceId, personId, e.read.snap, SYSTEM, stamp, 'automatic', key)
      );
      tx.update(person.ref, { revision: (person.data().revision || 0) + 1, updatedAt: stamp });
      if (e.decision.suggestion) {
        tx.set(
          queueRef,
          queueItem(kind, sourceId, e, stamp, {
            reason: 'new-contact',
            personId,
            suggestion: e.decision.suggestion,
            candidates: []
          })
        );
        touched.queued = true;
      }
      touched.personId = personId;
    } else {
      const personId = randomUUID(),
        profile = e.decision.profile;
      tx.create(db.doc('communityPeople/' + personId), {
        personId,
        profile,
        revision: 1,
        contactVerification: { email: false, mobile: false },
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: SYSTEM,
        origin: { sourceType: kind, recordedAt: stamp }
      });
      for (const hash of M.contactHashes(profile))
        tx.set(db.doc('_communityContactIndex/' + hash), { personIds: [personId] });
      tx.set(
        db.doc('_communitySourceLinks/' + R.linkKey(kind, sourceId)),
        linkRecord(kind, sourceId, personId, e.read.snap, SYSTEM, stamp, 'automatic', key)
      );
      if (e.decision.duplicates) {
        tx.set(
          queueRef,
          queueItem(kind, sourceId, e, stamp, {
            reason: 'possible-duplicate',
            personId,
            candidates: e.decision.duplicates
          })
        );
        touched.queued = true;
      }
      touched.personId = personId;
    }
    if (touched.personId)
      tx.set(db.doc('_communityState/identity'), { generation: generation + 1 });
    let consentOutcome = null;
    if (consent && touched.personId)
      consentOutcome = Drive.applyConsent(db, tx, touched.personId, pre, {
        profile: e.outcome === 'recorded' ? existing.data().profile : e.decision.profile,
        email: e.read.info.email,
        kind,
        sourceId,
        consent,
        label: R.SOURCES[kind].label
      });
    tx.set(markerRef, {
      ...marker,
      ...(touched.personId ? { personId: touched.personId } : {}),
      ...(touched.queued ? { queueId: key } : {}),
      reason: e.reason || null,
      consent: consentOutcome || (consent && !touched.personId ? 'waiting' : null)
    });
    // The log says where it came from, never the message or contact details.
    audit(
      db,
      tx,
      SYSTEM,
      {
        recorded: 'membership.community_activity_recorded',
        created: 'membership.community_person_auto_created',
        queued: 'membership.community_review_queued'
      }[e.outcome],
      {
        sourceType: kind,
        recordingId: key,
        personId: touched.personId,
        queued: touched.queued,
        reason: e.reason || null
      },
      stamp
    );
    return {
      outcome: e.outcome,
      personId: touched.personId,
      queued: touched.queued,
      ...(consent ? { consent: consentOutcome || 'waiting' } : {})
    };
  });
}
// Ids of every record a source holds, bounded so an officer never sees a partial count.
async function sourceIds(db, kind) {
  if (kind === 'registration-response') {
    const snap = await db
      .collectionGroup('responses')
      .limit(LIMIT + 1)
      .get();
    if (snap.size > LIMIT) M.fail(422, 'Catch up supports up to 5,000 records per source.');
    return snap.docs
      .filter((d) => d.ref.parent.parent?.parent?.id === 'registrationForms')
      .map((d) => R.responseId(d.ref.parent.parent.id, d.id))
      .filter((id) => R.splitResponse(id));
  }
  const cfg = R.SOURCES[kind],
    snap = await db
      .collection(cfg.collection)
      .orderBy('__name__')
      .limit(LIMIT + 1)
      .get();
  if (snap.size > LIMIT) M.fail(422, 'Catch up supports up to 5,000 records per source.');
  return snap.docs
    .filter((d) => cfg.collection !== 'enquiries' || R.kindOf('enquiries', d.data()) === kind)
    .map((d) => d.id)
    .filter((id) => M.validId(id));
}
function catchUpKind(v) {
  if (typeof v?.kind !== 'string' || !Object.hasOwn(R.SOURCES, v.kind))
    M.fail(400, 'Choose a supported source.');
  return v.kind;
}
const catchUpGrants = (kind) => [
  'membership-community',
  'membership-admin',
  ...R.SOURCES[kind].grants
];
async function catchUpPreview(db, actor, v, { enabled = flag(), now = Date.now() } = {}) {
  const kind = catchUpKind(v);
  await Store.requireAccess(db, actor, catchUpGrants(kind));
  if (!enabled) M.fail(503, 'Community recording is not switched on.');
  const ids = await sourceIds(db, kind),
    counts = { recorded: 0, created: 0, queued: 0, skipped: 0, already: 0 };
  for (let i = 0; i < ids.length; i += 20) {
    const part = await Promise.all(
      ids.slice(i, i + 20).map((id) => evaluate(db, plainReader, kind, id))
    );
    for (const e of part) counts[e.outcome] += 1;
  }
  await Store.requireAccess(db, actor, catchUpGrants(kind));
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.community_catch_up_previewed',
    userId: actor.uid,
    sourceType: kind,
    total: ids.length,
    counts,
    timestamp: new Date(now).toISOString()
  });
  return { kind, total: ids.length, counts, asOf: new Date(now).toISOString() };
}
// Records up to 200 (and looks at up to 1,000) per call; the officer's screen calls again until none remain.
async function catchUp(db, actor, v, { enabled = flag(), now = Date.now() } = {}) {
  const kind = catchUpKind(v);
  await Store.requireAccess(db, actor, catchUpGrants(kind));
  if (!enabled) M.fail(503, 'Community recording is not switched on.');
  if (v.confirmed !== true) M.fail(400, 'Confirm the catch up after reviewing the preview.');
  const ids = await sourceIds(db, kind),
    counts = { recorded: 0, created: 0, queued: 0, skipped: 0, already: 0 };
  let done = 0,
    processed = 0;
  for (const id of ids) {
    if (processed >= BATCH || done >= 1000) break;
    const result = await record(db, kind, id, { enabled, now });
    counts[result.outcome] = (counts[result.outcome] || 0) + 1;
    done += 1;
    if (result.outcome !== 'already' && result.outcome !== 'skipped') processed += 1;
  }
  await Store.requireAccess(db, actor, catchUpGrants(kind));
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.community_catch_up_run',
    userId: actor.uid,
    sourceType: kind,
    counts,
    timestamp: new Date(now).toISOString()
  });
  return { kind, counts, remaining: done < ids.length };
}
module.exports = {
  SYSTEM,
  flag,
  record,
  evaluate,
  readSource,
  linkRecord,
  catchUpPreview,
  catchUp,
  txReader,
  plainReader
};
