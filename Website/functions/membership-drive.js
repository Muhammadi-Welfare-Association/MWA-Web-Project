'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model'),
  Member = require('./my-mwa-model');
const stages = ['prospect', 'contacted', 'interested', 'follow-up', 'closed'];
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
async function identity(db, reader, personId) {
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
  return { person, converted, identityHold };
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
      identityState = await identity(db, tx, value.personId);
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
    tx.create(history, { fingerprint, before, after, result, actorUid: actor.uid, recordedAt: at });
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
async function list(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-drive']);
  if (after && !M.validId(after)) M.fail(400, 'Reload the recruitment list.');
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-drive'], tx);
    let q = db.collection('membershipRecruitment').orderBy('__name__');
    if (after) q = q.startAfter(after);
    const rows = await tx.get(q.limit(51)),
      items = [];
    for (const d of rows.docs.slice(0, 50)) {
      const v = d.data();
      let state;
      try {
        state = await identity(db, tx, d.id);
      } catch (e) {
        if (e.status !== 409) throw e;
        state = { person: {}, converted: false, identityHold: true };
      }
      const allowed = contactAllowed(v, state.person, state);
      items.push({
        personId: d.id,
        revision: v.revision,
        name: [state.person.profile?.firstName, state.person.profile?.lastName]
          .filter(Boolean)
          .join(' '),
        consentStatus: v.consentStatus || 'not-recorded',
        stage: state.converted ? 'converted' : v.stage,
        converted: state.converted,
        contactAllowed: allowed,
        reviewRequired: state.identityHold,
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
      timestamp: new Date().toISOString()
    });
    return {
      items,
      next: rows.size > 50 ? rows.docs[49].id : null,
      enabled: process.env.MWA_MEMBERSHIP_DRIVE_ENABLED === 'true',
      sendingEnabled: false
    };
  });
}
module.exports = { stages, clean, contactAllowed, save, list };
