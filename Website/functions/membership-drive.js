'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model'),
  Member = require('./my-mwa-model'),
  { OWNER_EMAIL } = require('./adminAccess');
const { stages } = require('./membership-drive-catalog.json');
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
    !stages.includes(input.stage) ||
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
  return { person, converted, identityHold };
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
    const before = (await tx.get(ref)).data() || { revision: 0, stage: 'prospect' },
      contacts =
        value.action === 'consent' && value.consentStatus !== 'consented'
          ? null
          : await canonicalContacts(db, tx),
      identityState = await identity(db, tx, value.personId, contacts);
    if (before.revision > 0 && !(await sealed(db, tx, value.personId, before, now)))
      M.fail(409, 'Recruitment consent history needs assisted review.');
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
        stage: !verified
          ? 'review-required'
          : state.converted
            ? v.startedAsNonMember === true && v.everConsented === true
              ? 'converted'
              : 'already-member'
            : v.stage,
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
      enabled: process.env.MWA_MEMBERSHIP_DRIVE_ENABLED === 'true',
      sendingEnabled: false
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
    const stages = {};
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
      }
      if (contactAllowed(v, state.person, state)) contactAllowedCount++;
      const stage = state.converted ? 'converted' : v.stage;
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
      conversionRate: consentedProspects ? converted / consentedProspects : null,
      sendingEnabled: false,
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
        stage: v.stage,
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
async function outreach(db, actor, options = {}) {
  return db.runTransaction((tx) => outreachInTransaction(db, tx, actor, options));
}

module.exports = {
  outreachInTransaction,
  outreach,
  report,
  stages,
  clean,
  contactAllowed,
  save,
  list,
  history
};
