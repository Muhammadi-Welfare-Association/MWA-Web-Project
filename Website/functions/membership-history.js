'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Dates = require('./membership-eligibility-model'),
  Store = require('./community-store');
const id = (v) => (M.validId(v) ? v : M.fail(400, 'Choose a valid membership reference.'));
function project(rows, record) {
  const events = [],
    closures = new Map();
  let reviewRequired = false;
  for (const d of rows) {
    if (d.membershipId !== record.id || d.personId !== record.personId) {
      reviewRequired = true;
      continue;
    }
    if (d.state === 'approved' && M.validId(d.liftedSuspensionDecisionId)) {
      const date = Dates.day(d.createdAt);
      if (!date || closures.has(d.liftedSuspensionDecisionId)) reviewRequired = true;
      else closures.set(d.liftedSuspensionDecisionId, { date, id: d.id });
    }
  }
  for (const d of rows) {
    if (
      d.state !== 'ceased' ||
      d.membershipId !== record.id ||
      d.personId !== record.personId ||
      d.reason !== 'annual-fee-nonpayment' ||
      !Dates.validDate(d.effectiveDate) ||
      !M.validId(d.overduePeriodId) ||
      !M.validId(d.previousAdmissionDecisionId)
    )
      continue;
    const matching = rows.filter(
      (s) =>
        s.state === 'suspended' &&
        s.membershipId === record.id &&
        s.personId === record.personId &&
        s.reason === 'annual-fee-nonpayment' &&
        s.overduePeriodId === d.overduePeriodId &&
        s.previousAdmissionDecisionId === d.previousAdmissionDecisionId &&
        // An earlier suspension that was already lifted does not compete with this one.
        !closures.has(s.id)
    );
    if (matching.length === 1) closures.set(matching[0].id, { date: d.effectiveDate, id: d.id });
    else if (matching.length > 1) reviewRequired = true;
  }
  for (const d of rows) {
    if (d.membershipId !== record.id || d.personId !== record.personId) continue;
    let type, date, reasonCode;
    if (d.state === 'suspended') {
      type = 'suspension';
      date = d.effectiveDate;
      reasonCode =
        d.reason === 'annual-fee-nonpayment' ? 'annual-fee-nonpayment' : 'other-suspension';
    } else if (d.state === 'ceased') {
      type = 'cessation';
      date = d.effectiveDate;
      reasonCode =
        d.reason === 'annual-fee-nonpayment' ? 'annual-fee-nonpayment' : 'other-cessation';
    } else if (d.state === 'approved' && d.admissionType === 'ordinary-reinstatement') {
      type = 'restoration';
      date = Dates.day(d.createdAt);
      reasonCode = 'approved-restoration';
    } else if (d.state === 'approved' && M.validId(d.liftedSuspensionDecisionId)) {
      type = 'suspension-lifted';
      date = Dates.day(d.createdAt);
      reasonCode =
        d.admissionType === 'annual-fee-principal-clearance'
          ? 'annual-principal-received'
          : 'verified-renewal-payment';
    } else continue;
    if (!Dates.validDate(date)) {
      reviewRequired = true;
      date = null;
    }
    const close = type === 'suspension' ? closures.get(d.id) : null;
    if (type === 'suspension' && (!close || !date || close.date < date)) reviewRequired = true;
    events.push({
      eventId: d.id,
      type,
      date,
      reasonCode,
      ...(type === 'suspension' ? { endedOn: close?.date || null } : {}),
      ...(type === 'suspension-lifted' ? { suspensionId: d.liftedSuspensionDecisionId } : {})
    });
  }
  if (
    record.suspensionDecisionId &&
    !events.some((e) => e.type === 'suspension' && e.eventId === record.suspensionDecisionId)
  )
    reviewRequired = true;
  events.sort(
    (a, b) =>
      (a.date || '9999').localeCompare(b.date || '9999') || a.eventId.localeCompare(b.eventId)
  );
  return {
    events,
    reviewRequired,
    coverage: 'recorded-history-only',
    sourceDigest: E.hash({ events, reviewRequired }),
    notice:
      'This view contains recorded membership decisions. Missing historical records do not certify uninterrupted membership or good standing.'
  };
}
async function load(db, tx, record) {
  const rows = await tx.get(
    db
      .collection('_membershipDecisions')
      .where('membershipId', '==', record.id)
      .orderBy('__name__')
      .limit(501)
  );
  if (rows.size > 500)
    M.fail(
      422,
      'A paginated standing-history review is required; no partial eligibility history was used.'
    );
  return project(
    rows.docs.map((d) => ({ ...d.data(), id: d.id })),
    record
  );
}
async function list(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-election']);
  if (after) id(after);
  let q = db.collection('memberships').orderBy('__name__');
  if (after) q = q.startAfter(after);
  const rows = await q.limit(51).get(),
    items = [];
  for (const doc of rows.docs.slice(0, 50)) {
    const m = doc.data();
    if (m.status === 'duplicate') continue;
    const p = M.validId(m.personId)
      ? (await db.doc('communityPeople/' + m.personId).get()).data()
      : null;
    items.push({
      membershipId: doc.id,
      membershipNumber: typeof m.membershipNumber === 'string' ? m.membershipNumber : '',
      name: [p?.profile?.firstName, p?.profile?.lastName].filter(Boolean).join(' '),
      category: ['ordinary', 'honorary'].includes(m.category) ? m.category : null,
      status: ['active', 'approved', 'suspended', 'ceased'].includes(m.status)
        ? m.status
        : 'review-required'
    });
  }
  await Store.requireAccess(db, actor, ['membership-election']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.election_queue_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  return { items, next: rows.size > 50 ? rows.docs[49].id : null };
}
async function view(db, actor, value, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-election']);
  id(value?.membershipId);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-election'], tx);
    const raw = (await tx.get(db.doc('memberships/' + value.membershipId))).data();
    if (!raw || !M.validId(raw.personId)) M.fail(404, 'Membership history not found.');
    const record = { ...raw, id: value.membershipId },
      person = (await tx.get(db.doc('communityPeople/' + record.personId))).data(),
      history = await load(db, tx, record);
    let assessment;
    try {
      const c = await require('./membership-eligibility').context(db, tx, record.id, { now });
      assessment = Dates.assessment({ ...c, admitted: true, now });
    } catch (error) {
      if (![409, 422].includes(error.status)) throw error;
      assessment = Dates.assessment({ record, admitted: false, now });
      if (['active', 'approved'].includes(record.status)) {
        assessment.voting =
          assessment.ecElectionVoting =
          assessment.officeHolding =
            { status: 'review_required', reason: 'review-required' };
      }
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.election_history_viewed',
      userId: actor.uid,
      membershipId: record.id,
      timestamp: new Date(now).toISOString()
    });
    return {
      membershipId: record.id,
      name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' '),
      membershipNumber: record.membershipNumber || '',
      category: ['ordinary', 'honorary'].includes(record.category) ? record.category : null,
      status: ['active', 'approved', 'suspended', 'ceased'].includes(record.status)
        ? record.status
        : 'review-required',
      joinedOn: Dates.day(record.joinedAt),
      reinstatedOn: Dates.day(record.reinstatedAt),
      history,
      assessment
    };
  });
}
module.exports = { project, load, list, view };
