'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model'),
  Member = require('./my-mwa-model'),
  { OWNER_EMAIL } = require('./adminAccess');
const { officerStages, legacy } = require('./membership-drive-catalog.json');
const CLOSED_APPLICATIONS = ['approved', 'rejected', 'withdrawn'];
const SYSTEM_CONSENT = 'system-membership-consent',
  SYSTEM_SEND = 'system-membership-invitation',
  SYSTEM_UNSUBSCRIBE = 'system-membership-unsubscribe',
  SYSTEM_MERGE = 'system-membership-merge';
// The stage shown for a case: automatic stages first, then what an officer or a send set.
function stageOf(record, { converted = false, applying = false } = {}) {
  if (converted)
    return record?.startedAsNonMember === true && record?.everConsented === true
      ? 'joined'
      : 'already-member';
  if (record?.consentStatus === 'opted-out') return 'do-not-contact';
  if (applying) return 'application-submitted';
  const stage = legacy[record?.stage] || record?.stage;
  return stage || 'not-contacted';
}
function clean(input, { now = Date.now() } = {}) {
  if (
    !M.validId(input?.personId) ||
    !M.validId(input.operationId) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0 ||
    !['consent', 'progress'].includes(input.action)
  )
    M.fail(400, 'Reload the recruitment case and use a valid person and operation.');
  const common = { personId: input.personId, revision: input.revision, action: input.action };
  if (input.action === 'consent') {
    if (
      !['consented', 'declined', 'opted-out'].includes(input.consentStatus) ||
      !Dates.validDate(input.consentOn) ||
      input.consentOn > Fee.sydneyDate(now) ||
      typeof input.sourceReference !== 'string' ||
      !input.sourceReference.trim() ||
      input.sourceReference.length > 500
    )
      M.fail(
        400,
        'Record the consent decision, actual date and evidence reference. Activity alone is not outreach consent.'
      );
    const channels = input.consentStatus === 'consented' ? input.channels : [];
    if (
      !Array.isArray(channels) ||
      (!channels.length && input.consentStatus === 'consented') ||
      new Set(channels).size !== channels.length ||
      channels.some((c) => !['email', 'phone'].includes(c)) ||
      (input.consentStatus === 'consented' && input.adultVerified !== true)
    )
      M.fail(400, 'Verify adult eligibility and the explicitly agreed contact methods.');
    return {
      ...common,
      consentStatus: input.consentStatus,
      consentOn: input.consentOn,
      sourceReference: input.sourceReference.trim(),
      adultVerified: input.adultVerified === true,
      channels
    };
  }
  if (
    !officerStages.includes(input.stage) ||
    typeof input.notes !== 'string' ||
    !input.notes.trim() ||
    input.notes.length > 1200 ||
    (input.followUpOn && !Dates.validDate(input.followUpOn))
  )
    M.fail(400, 'Record a recruitment stage, follow-up date if needed and a short note.');
  return {
    ...common,
    stage: input.stage,
    followUpOn: input.followUpOn || null,
    notes: input.notes.trim()
  };
}
function contactEvidence(profile, channels) {
  const values = { email: M.email(profile?.email), phone: M.mobile(profile?.mobile) };
  if (channels.some((c) => !values[c]))
    M.fail(409, 'A chosen contact method is missing or invalid on the community profile.');
  return channels.map((c) => M.hash([c, values[c]])).sort();
}
function contactAllowed(record, person, { converted = false, identityHold = false } = {}) {
  if (
    converted ||
    identityHold ||
    !record ||
    person?.mergedInto ||
    record.consentStatus !== 'consented' ||
    record.adultVerified !== true ||
    !Array.isArray(record.channels) ||
    !record.channels.length
  )
    return false;
  try {
    return (
      E.hash(contactEvidence(person.profile, record.channels)) === E.hash(record.contactEvidence)
    );
  } catch {
    return false;
  }
}
// A complete transactional canonical view catches shared contacts with no recruitment case/index.
async function canonicalContacts(db, tx) {
  const page = await tx.get(db.collection('communityPeople').orderBy('__name__').limit(5001));
  if (page.size > 5000)
    M.fail(
      422,
      'Recruitment contact review supports up to 5,000 community people; no incomplete contact list was returned.'
    );
  const contacts = new Map();
  for (const doc of page.docs) {
    const person = doc.data();
    if (person.mergedInto) continue;
    for (const [kind, value] of Object.entries(M.keys(person.profile || {}))) {
      if (!['email', 'mobile'].includes(kind) || !value) continue;
      const key = kind + ':' + value;
      if (!contacts.has(key)) contacts.set(key, new Set());
      contacts.get(key).add(doc.id);
    }
  }
  return contacts;
}
async function identity(db, reader, personId, contacts) {
  const person = (await reader.get(db.doc('communityPeople/' + personId))).data();
  if (!person || person.mergedInto)
    M.fail(409, 'Use the retained community identity after resolving duplicates.');
  const rows = await reader.get(
    db.collection('memberships').where('personId', '==', personId).limit(2)
  );
  let converted = false,
    identityHold = rows.size > 1;
  for (const d of rows.docs) {
    const m = { ...d.data(), id: d.id },
      proof = M.validId(m.admissionDecisionId)
        ? (await reader.get(db.doc('_membershipDecisions/' + m.admissionDecisionId))).data()
        : null;
    if (['active', 'approved', 'suspended'].includes(m.status)) {
      if (Member.admissionVerified({ ...m, status: 'active' }, proof, personId)) converted = true;
      else identityHold = true;
    } else if (m.status !== 'ceased') identityHold = true;
  }
  const owner = (await reader.get(db.doc('_communityPersonAccounts/' + personId))).data();
  if (owner) {
    const account = M.validId(owner.uid)
      ? (await reader.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
      : null;
    if (
      !account ||
      account.status !== 'active' ||
      account.personId !== personId ||
      account.identityAssistancePending === true
    )
      identityHold = true;
  }
  for (const [kind, value] of Object.entries(M.keys(person.profile || {}))) {
    if (!['email', 'mobile'].includes(kind) || !value) continue;
    const hash = M.hash([kind, value]),
      index = (await reader.get(db.doc('_communityContactIndex/' + hash))).data(),
      login = (await reader.get(db.doc('_communityLoginIdentifiers/' + hash))).data(),
      protectedAdmin =
        kind === 'email' &&
        (value === OWNER_EMAIL || (await reader.get(db.doc('adminAllowlist/' + value))).exists),
      people = contacts?.get(kind + ':' + value);
    if (
      !people ||
      people.size !== 1 ||
      !people.has(personId) ||
      protectedAdmin ||
      (index &&
        (!Array.isArray(index.personIds) ||
          index.personIds.length !== 1 ||
          index.personIds[0] !== personId)) ||
      (login && (!M.validId(owner?.uid) || login.uid !== owner.uid || login.personId !== personId))
    )
      identityHold = true;
  }
  const applications = await reader.get(
    db.collection('membershipApplications').where('applicantPersonId', '==', personId).limit(5)
  );
  const applying = applications.docs.some((d) => !CLOSED_APPLICATIONS.includes(d.data().state));
  return { person, converted, identityHold, applying };
}
async function sealed(db, tx, personId, value, now = Date.now()) {
  if (
    !M.validId(value?.lastEventId) ||
    value.personId !== personId ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    !Number.isFinite(Date.parse(value.updatedAt)) ||
    Date.parse(value.updatedAt) > now + 60000
  )
    return false;
  const event = (
    await tx.get(db.doc('membershipRecruitment/' + personId + '/history/' + value.lastEventId))
  ).data();
  return (
    !!event &&
    E.hash(event.after) === E.hash(value) &&
    event.recordedAt === value.updatedAt &&
    M.validId(event.actorUid)
  );
}
async function save(
  db,
  actor,
  input,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_DRIVE_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, ['membership-drive']);
  if (!enabled) M.fail(503, 'Membership recruitment recording is not enabled.');
  const value = clean(input, { now }),
    fingerprint = E.hash(value);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-drive'], tx);
    const ref = db.doc('membershipRecruitment/' + value.personId),
      history = ref.collection('history').doc(E.hash([actor.uid, input.operationId])),
      oldEvent = (await tx.get(history)).data();
    if (oldEvent) {
      if (oldEvent.fingerprint !== fingerprint)
        M.fail(409, 'This recruitment operation was already used.');
      return { ...oldEvent.result, replayed: true };
    }
    const before = (await tx.get(ref)).data() || { revision: 0, stage: 'not-contacted' },
      contacts =
        value.action === 'consent' && value.consentStatus !== 'consented'
          ? null
          : await canonicalContacts(db, tx),
      identityState = await identity(db, tx, value.personId, contacts);
    if (before.revision > 0 && !(await sealed(db, tx, value.personId, before, now)))
      M.fail(409, 'Recruitment consent history needs assisted review.');
    // Only the person's own new opt-in on a website form lifts an opt-out.
    if (
      value.action === 'consent' &&
      value.consentStatus === 'consented' &&
      before.consentStatus === 'opted-out'
    )
      M.fail(
        409,
        'This person opted out. Only their own new opt-in on a website form can lift it.'
      );
    if ((before.revision || 0) !== value.revision)
      M.fail(
        409,
        'Recruitment consent or progress changed. Reload before recording this decision.'
      );
    if (
      value.action === 'progress' &&
      (!contactAllowed(before, identityState.person, identityState) || identityState.converted)
    )
      M.fail(
        409,
        'Outreach is suppressed for missing/withdrawn/stale consent, member conversion or identity review.'
      );
    const at = new Date(now).toISOString(),
      after = {
        ...before,
        personId: value.personId,
        lastEventId: history.id,
        createdAt: before.createdAt || at,
        startedAsNonMember:
          before.startedAsNonMember ?? (!identityState.converted && !identityState.identityHold),
        everConsented:
          before.everConsented === true ||
          (value.action === 'consent' &&
            value.consentStatus === 'consented' &&
            !identityState.converted &&
            !identityState.identityHold),
        revision: value.revision + 1,
        updatedAt: at,
        updatedBy: actor.uid,
        ...(value.action === 'consent'
          ? {
              consentStatus: value.consentStatus,
              consentOn: value.consentOn,
              sourceReference: value.sourceReference,
              adultVerified: value.adultVerified,
              channels: value.channels,
              contactEvidence:
                value.consentStatus === 'consented'
                  ? contactEvidence(identityState.person.profile, value.channels)
                  : [],
              consentRecordedAt: at
            }
          : { stage: value.stage, followUpOn: value.followUpOn, lastNote: value.notes })
      },
      result = { personId: value.personId, revision: after.revision };
    tx.set(ref, after);
    tx.create(history, {
      action: value.action,
      fingerprint,
      before,
      after,
      result,
      actorUid: actor.uid,
      recordedAt: at
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.recruitment_' + value.action + '_recorded',
      userId: actor.uid,
      personId: value.personId,
      timestamp: at
    });
    return { ...result, replayed: false };
  });
}
async function list(db, actor, after = '', { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-drive']);
  if (after && !M.validId(after)) M.fail(400, 'Reload the recruitment list.');
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-drive'], tx);
    let q = db.collection('membershipRecruitment').orderBy('__name__');
    if (after) q = q.startAfter(after);
    const rows = await tx.get(q.limit(51)),
      contacts = await canonicalContacts(db, tx),
      items = [];
    for (const d of rows.docs.slice(0, 50)) {
      const v = d.data();
      let state;
      try {
        state = await identity(db, tx, d.id, contacts);
      } catch (e) {
        if (e.status !== 409) throw e;
        state = { person: {}, converted: false, identityHold: true };
      }
      const verified = await sealed(db, tx, d.id, v, now),
        allowed = verified && contactAllowed(v, state.person, state);
      items.push({
        personId: d.id,
        revision: v.revision,
        name: [state.person.profile?.firstName, state.person.profile?.lastName]
          .filter(Boolean)
          .join(' '),
        consentStatus: verified ? v.consentStatus || 'not-recorded' : 'review-required',
        stage: !verified ? 'review-required' : stageOf(v, state),
        converted:
          verified && state.converted && v.startedAsNonMember === true && v.everConsented === true,
        contactAllowed: allowed,
        reviewRequired: !verified || state.identityHold,
        followUpOn: allowed ? v.followUpOn : null,
        ...(allowed
          ? {
              email: v.channels.includes('email') ? state.person.profile.email : '',
              mobile: v.channels.includes('phone') ? state.person.profile.mobile : ''
            }
          : {})
      });
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.recruitment_viewed',
      userId: actor.uid,
      count: items.length,
      timestamp: new Date(now).toISOString()
    });
    return {
      items,
      next: rows.size > 50 ? rows.docs[49].id : null,
      enabled: process.env.MWA_MEMBERSHIP_DRIVE_ENABLED === 'true'
    };
  });
}
async function history(db, actor, { personId, after } = {}) {
  await Store.requireAccess(db, actor, ['membership-drive']);
  if (!M.validId(personId) || (after && !M.validId(after)))
    M.fail(400, 'Choose a valid recruitment case.');
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-drive'], tx);
    let q = db
      .collection('membershipRecruitment/' + personId + '/history')
      .orderBy('recordedAt', 'desc');
    if (after) {
      const cursor = await tx.get(
        db.doc('membershipRecruitment/' + personId + '/history/' + after)
      );
      if (!cursor.exists) M.fail(409, 'Reload recruitment history.');
      q = q.startAfter(cursor);
    }
    const rows = await tx.get(q.limit(51)),
      items = rows.docs.slice(0, 50).map((d) => {
        const v = d.data(),
          a = v.after || {};
        return {
          eventId: d.id,
          recordedAt: v.recordedAt,
          revision: a.revision,
          consentStatus: a.consentStatus,
          stage: a.stage,
          followUpOn: a.followUpOn || null,
          action: v.action || 'record',
          notes: v.action === 'progress' ? a.lastNote || '' : '',
          consentReference: a.sourceReference || ''
        };
      });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.recruitment_history_viewed',
      userId: actor.uid,
      personId,
      count: items.length,
      timestamp: new Date().toISOString()
    });
    return { items, next: rows.size > 50 ? rows.docs[49].id : null };
  });
}
async function report(db, actor, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-drive']);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-drive'], tx);
    const rows = await tx.get(
      db.collection('membershipRecruitment').orderBy('__name__').limit(2001)
    );
    if (rows.size > 2000)
      M.fail(422, 'A paginated recruitment report is required; no partial totals returned.');
    const contacts = await canonicalContacts(db, tx);
    let consentedProspects = 0,
      converted = 0,
      contactAllowedCount = 0,
      reviewRequired = 0;
    const stages = {},
      sources = {};
    for (const d of rows.docs) {
      const v = d.data();
      let state;
      try {
        state = await identity(db, tx, d.id, contacts);
      } catch (e) {
        if (e.status !== 409) throw e;
        reviewRequired++;
        continue;
      }
      if (!(await sealed(db, tx, d.id, v, now)) || state.identityHold) {
        reviewRequired++;
        continue;
      }
      if (v.startedAsNonMember === true && v.everConsented === true) {
        consentedProspects++;
        if (state.converted) converted++;
        // Which form the consent came from; an officer's own record has no form.
        const source = v.consentSource?.kind || 'officer';
        sources[source] ??= { consented: 0, joined: 0 };
        sources[source].consented++;
        if (state.converted) sources[source].joined++;
      }
      if (contactAllowed(v, state.person, state)) contactAllowedCount++;
      const stage = stageOf(v, state);
      stages[stage] = (stages[stage] || 0) + 1;
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.recruitment_report_viewed',
      userId: actor.uid,
      timestamp: new Date(now).toISOString()
    });
    return {
      scope: 'drive',
      asOf: new Date(now).toISOString(),
      caseCount: rows.size,
      consentedProspects,
      converted,
      contactAllowedCount,
      reviewRequired,
      stages,
      consentSources: sources,
      conversionRate: consentedProspects ? converted / consentedProspects : null,
      denominator:
        'Conversions divided by distinct source-verified cases that began as nonmembers with recorded adult recruitment consent. Existing members and unverified cases are excluded.'
    };
  });
}
async function outreachInTransaction(db, tx, actor, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-export', 'membership-drive'], tx);
  const rows = await tx.get(db.collection('membershipRecruitment').orderBy('__name__').limit(2001));
  if (rows.size > 2000)
    M.fail(422, 'A paginated outreach export is required; no partial contacts returned.');
  const contacts = await canonicalContacts(db, tx),
    items = [],
    candidates = [],
    frequency = new Map();
  for (const d of rows.docs) {
    const v = d.data();
    let state;
    try {
      state = await identity(db, tx, d.id, contacts);
    } catch (e) {
      if (e.status === 409) continue;
      throw e;
    }
    const profile = state.person.profile || {},
      allKeys = [M.email(profile.email), M.mobile(profile.mobile)].filter(Boolean);
    allKeys.forEach((k) => frequency.set(k, (frequency.get(k) || 0) + 1));
    if (!(await sealed(db, tx, d.id, v, now)) || !contactAllowed(v, state.person, state)) continue;
    const email = v.channels.includes('email') ? M.email(profile.email) : '',
      mobile = v.channels.includes('phone') ? M.mobile(profile.mobile) : '';
    candidates.push({
      id: d.id,
      data: {
        personId: d.id,
        firstName: profile.firstName || '',
        lastName: profile.lastName || '',
        email: email || '',
        mobile: mobile || '',
        consentOn: v.consentOn,
        stage: stageOf(v, state),
        followUpOn: v.followUpOn || ''
      }
    });
  }
  for (const item of candidates) {
    if ([item.data.email, item.data.mobile].filter(Boolean).some((k) => frequency.get(k) > 1))
      continue;
    items.push(item);
  }
  return { items, asOf: rows.readTime?.toDate?.().toISOString() || new Date(now).toISOString() };
}
// A person's own website tick (#282). All reads happen here, before any write.
async function consentReads(db, tx, personId, now = Date.now()) {
  const [record, members] = await Promise.all([
    tx.get(db.doc('membershipRecruitment/' + personId)),
    tx.get(db.collection('memberships').where('personId', '==', personId).limit(5))
  ]);
  const value = record.data() || null;
  return {
    record: value,
    member: members.docs.some((d) => ['active', 'approved', 'suspended'].includes(d.data().status)),
    sealed: !value || (await sealed(db, tx, personId, value, now))
  };
}
/**
 * Record email consent ticked on a website form. Only for non-members, and only when the email
 * given is the one on the profile. Returns what happened, for the caller's log.
 */
function applyConsent(db, tx, personId, pre, { profile, email, kind, sourceId, consent, label }) {
  if (pre.member) return 'member';
  if (!pre.sealed) return 'review-required';
  const given = M.email(email);
  if (!given || M.email(profile?.email) !== given) return 'email-mismatch';
  const before = pre.record || { revision: 0, stage: 'not-contacted' },
    at = consent.at,
    ref = db.doc('membershipRecruitment/' + personId),
    history = ref.collection('history').doc(E.hash([SYSTEM_CONSENT, kind, sourceId]));
  let channels = [
    ...new Set([...(before.consentStatus === 'consented' ? before.channels || [] : []), 'email'])
  ];
  let evidence;
  try {
    evidence = contactEvidence(profile, channels);
  } catch {
    channels = ['email'];
    evidence = contactEvidence(profile, channels);
  }
  const after = {
      ...before,
      personId,
      lastEventId: history.id,
      createdAt: before.createdAt || at,
      startedAsNonMember: before.startedAsNonMember ?? true,
      everConsented: true,
      revision: (before.revision || 0) + 1,
      updatedAt: at,
      updatedBy: SYSTEM_CONSENT,
      consentStatus: 'consented',
      consentOn: Fee.sydneyDate(Date.parse(at)),
      sourceReference: `Ticked on the website: ${label} (wording ${consent.version})`,
      adultVerified: true,
      channels,
      contactEvidence: evidence,
      consentRecordedAt: at,
      consentSource: { kind, sourceId, version: consent.version },
      stage: legacy[before.stage] || before.stage || 'not-contacted'
    },
    result = { personId, revision: after.revision };
  tx.set(ref, after);
  tx.create(history, {
    action: 'consent',
    fingerprint: E.hash([kind, sourceId, consent]),
    before,
    after,
    result,
    actorUid: SYSTEM_CONSENT,
    recordedAt: at
  });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.recruitment_consent_ticked',
    userId: SYSTEM_CONSENT,
    personId,
    sourceType: kind,
    liftedOptOut: before.consentStatus === 'opted-out',
    timestamp: at
  });
  return before.consentStatus === 'opted-out' ? 'opt-in-again' : 'recorded';
}
// One automatic change to a case, sealed the same way as an officer's own record.
function systemEvent(db, tx, personId, before, change, { actorUid, action, key, now }) {
  const at = new Date(now).toISOString(),
    ref = db.doc('membershipRecruitment/' + personId),
    event = ref.collection('history').doc(E.hash([actorUid, ...key, before.revision || 0])),
    after = {
      ...before,
      personId,
      lastEventId: event.id,
      createdAt: before.createdAt || at,
      revision: (before.revision || 0) + 1,
      updatedAt: at,
      updatedBy: actorUid,
      ...change
    };
  tx.set(ref, after);
  tx.create(event, {
    action,
    fingerprint: E.hash([actorUid, ...key]),
    before,
    after,
    result: { personId, revision: after.revision },
    actorUid,
    recordedAt: at
  });
}
/** Moves a case to Invitation sent, unless an officer has already taken it further. */
function applyInvited(db, tx, personId, pre, { sendId, now }) {
  if (!pre.record || !pre.sealed) return false;
  const stage = legacy[pre.record.stage] || pre.record.stage || 'not-contacted';
  if (stage !== 'not-contacted') return false;
  systemEvent(
    db,
    tx,
    personId,
    pre.record,
    { stage: 'invitation-sent' },
    { actorUid: SYSTEM_SEND, action: 'invited', key: [sendId], now }
  );
  return true;
}
/** Unsubscribing always works, also for a case that needs review or was never recorded. */
function applyUnsubscribe(db, tx, personId, record, { key, now }) {
  if (record?.consentStatus === 'opted-out') return false;
  const before = record || { revision: 0, stage: 'not-contacted' };
  systemEvent(
    db,
    tx,
    personId,
    before,
    {
      consentStatus: 'opted-out',
      consentOn: Fee.sydneyDate(now),
      sourceReference: 'Unsubscribed using the link in an email',
      channels: [],
      contactEvidence: [],
      consentRecordedAt: new Date(now).toISOString()
    },
    { actorUid: SYSTEM_UNSUBSCRIBE, action: 'unsubscribed', key: [key], now }
  );
  return true;
}
/** A merged record's opt-out carries over to the record that stays (B8). It is never lifted here. */
function applyMergedOptOut(db, tx, personId, record, { mergeId, now }) {
  if (record?.consentStatus === 'opted-out') return false;
  systemEvent(
    db,
    tx,
    personId,
    record || { revision: 0, stage: 'not-contacted' },
    {
      consentStatus: 'opted-out',
      consentOn: Fee.sydneyDate(now),
      sourceReference: 'Opted out on a duplicate record that was merged into this one',
      channels: [],
      contactEvidence: [],
      consentRecordedAt: new Date(now).toISOString()
    },
    { actorUid: SYSTEM_MERGE, action: 'merged-opt-out', key: [mergeId], now }
  );
  return true;
}
/**
 * Whether one person may be emailed now: { email, stage } or { reason }. `contacts` is the
 * complete contact view from canonicalContacts.
 */
async function emailable(db, reader, personId, { contacts, now = Date.now() }) {
  const record = (await reader.get(db.doc('membershipRecruitment/' + personId))).data();
  if (record?.consentStatus === 'opted-out') return { reason: 'do-not-contact' };
  if (record?.consentStatus !== 'consented') return { reason: 'no-consent' };
  if (record.adultVerified !== true) return { reason: 'not-adult' };
  if (!record.channels?.includes('email')) return { reason: 'no-consent' };
  let state;
  try {
    state = await identity(db, reader, personId, contacts);
  } catch (e) {
    if (e.status !== 409) throw e;
    return { reason: 'review-required' };
  }
  const email = M.email(state.person.profile?.email),
    stage = stageOf(record, state);
  if (state.converted) return { reason: 'member' };
  if (state.applying) return { reason: 'applying' };
  if (stage === 'declined') return { reason: 'declined' };
  if (email && contacts.get('email:' + email)?.size > 1) return { reason: 'shared-email' };
  if (state.identityHold || !(await sealed(db, reader, personId, record, now)))
    return { reason: 'review-required' };
  if (!contactAllowed(record, state.person, state)) return { reason: 'contact-changed' };
  return { email, stage, profile: state.person.profile };
}
async function outreach(db, actor, options = {}) {
  return db.runTransaction((tx) => outreachInTransaction(db, tx, actor, options));
}

module.exports = {
  outreachInTransaction,
  outreach,
  report,
  stageOf,
  consentReads,
  applyConsent,
  applyInvited,
  applyUnsubscribe,
  applyMergedOptOut,
  emailable,
  canonicalContacts,
  officerStages,
  SYSTEM_CONSENT,
  clean,
  contactAllowed,
  save,
  list,
  history
};
