'use strict';
const { randomUUID } = require('node:crypto'),
  Store = require('./community-store'),
  M = require('./community-identity'),
  Model = require('./membership-fees-model');
const stateRef = (db) => db.doc('_membershipFeeState/current');
async function read(db, actor, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  const before = await stateRef(db).get(),
    snap = await db
      .collection('membershipFeeSchedules')
      .orderBy('effectiveFromYear')
      .limit(201)
      .get();
  if (snap.size > 200)
    M.fail(422, 'A paginated fee policy review is required; no partial schedule was returned.');
  const schedules = [];
  for (const head of snap.docs) {
    const data = head.data(),
      version = await db.doc('_membershipFeeVersions/' + data.versionId).get();
    if (!version.exists || version.data().effectiveFromYear !== data.effectiveFromYear)
      M.fail(409, 'Fee schedule evidence needs review.');
    schedules.push({ ...version.data(), versionId: version.id });
  }
  const after = await stateRef(db).get();
  if ((before.data()?.revision || 0) !== (after.data()?.revision || 0))
    M.fail(409, 'Fee settings changed. Reload.');
  await Store.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.fee_settings_viewed',
    userId: actor.uid,
    count: schedules.length,
    timestamp: new Date().toISOString()
  });
  const year = Model.currentYear(now);
  return {
    revision: after.data()?.revision || 0,
    currentYear: year,
    asOfDate: Model.sydneyDate(now),
    categories: Model.Policy.categories,
    financialYear: Model.Policy.financialYear,
    baseline: Model.Policy.baseline,
    schedules,
    current: Model.quote('ordinary', year, 'new-member', schedules),
    honorary: Model.quote('honorary', year, 'new-member', schedules),
    lateFeePolicy: {
      dailyRateCents: Model.select(year, schedules).dailyLateFeeCents ?? 0,
      assessmentEnabled: false,
      status: 'daily-preview-only',
      firstChargeDate: Model.currentYear(now) + '-08-01'
    },
    renewalPolicy: Model.Policy.renewal,
    nextRenewal: require('./membership-renewal-model').window(
      year + 1,
      Model.select(year + 1, schedules).openingDaysBeforeYearEnd ??
        Model.Policy.renewal.openingDaysBeforeYearEnd
    ),
    editingEnabled: process.env.MWA_MEMBERSHIP_FEES_CONFIG_ENABLED === 'true',
    notice:
      'Fees are policy settings only. No invoice, charge, payment, member status or prior snapshot is changed.'
  };
}
async function save(
  db,
  actor,
  input,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_FEES_CONFIG_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (!enabled) M.fail(503, 'Fee schedule editing is not enabled.');
  const value = Model.clean(input, { now }),
    fingerprint = M.hash(value),
    requestRef = db.doc('_membershipFeeRequests/' + M.hash([actor.uid, input.requestId])),
    versionId = randomUUID(),
    timestamp = new Date(now).toISOString();
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const [state, request] = await Promise.all([tx.get(stateRef(db)), tx.get(requestRef)]);
    if (request.exists) {
      if (request.data().fingerprint !== fingerprint)
        M.fail(409, 'The request ID was already used for a different fee change.');
      return { versionId: request.data().versionId, replayed: true };
    }
    const revision = state.data()?.revision || 0;
    if (input.revision !== revision)
      M.fail(409, 'Fee settings changed. Reload before recording a new version.');
    const inherited = await schedule(db, tx, value.effectiveFromYear),
      dailyLateFeeCents = value.dailyLateFeeCents ?? inherited.dailyLateFeeCents ?? 0,
      Notice = require('./membership-late-notice'),
      lateFeeNotice =
        dailyLateFeeCents === 0
          ? null
          : value.lateFeeNoticeInput
            ? Notice.record(value.lateFeeNoticeInput, {
                dailyRateCents: dailyLateFeeCents,
                year: value.effectiveFromYear,
                actorUid: actor.uid,
                now
              })
            : Notice.validate(inherited.lateFeeNotice, {
                dailyRateCents: dailyLateFeeCents,
                year: value.effectiveFromYear,
                now
              });
    const { lateFeeNoticeInput, ...policy } = value;
    const version = {
      ...policy,
      dailyLateFeeCents,
      lateFeeNotice,
      openingDaysBeforeYearEnd:
        value.openingDaysBeforeYearEnd ??
        inherited.openingDaysBeforeYearEnd ??
        Model.Policy.renewal.openingDaysBeforeYearEnd,
      versionId,
      createdBy: actor.uid,
      createdAt: timestamp,
      policySourceHash: Model.Policy.source.sha256
    };
    tx.create(db.doc('_membershipFeeVersions/' + versionId), version);
    tx.set(db.doc('membershipFeeSchedules/' + value.effectiveFromYear), {
      effectiveFromYear: value.effectiveFromYear,
      versionId,
      updatedAt: timestamp
    });
    tx.set(stateRef(db), { revision: revision + 1, updatedAt: timestamp });
    tx.create(requestRef, { fingerprint, versionId, actorUid: actor.uid, createdAt: timestamp });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.fee_schedule_recorded',
      userId: actor.uid,
      versionId,
      effectiveFromYear: value.effectiveFromYear,
      timestamp
    });
    return { versionId, replayed: false };
  });
}
async function approvalQuote(db, tx, { now = Date.now() } = {}) {
  const year = Model.currentYear(now);
  await tx.get(stateRef(db));
  const heads = await tx.get(
    db
      .collection('membershipFeeSchedules')
      .where('effectiveFromYear', '<=', year)
      .orderBy('effectiveFromYear', 'desc')
      .limit(1)
  );
  const schedules = [];
  if (heads.size) {
    const h = heads.docs[0].data(),
      v = await tx.get(db.doc('_membershipFeeVersions/' + h.versionId));
    if (!v.exists || v.data().effectiveFromYear !== h.effectiveFromYear)
      M.fail(409, 'Current fee evidence needs review.');
    schedules.push({ ...v.data(), versionId: v.id });
  }
  return {
    ...Model.quote('ordinary', year, 'new-member', schedules),
    preparedAt: new Date(now).toISOString(),
    snapshotPurpose: 'post-approval-payment-verification'
  };
}
async function schedule(db, tx, year) {
  Model.period(year);
  await tx.get(stateRef(db));
  const heads = await tx.get(
    db
      .collection('membershipFeeSchedules')
      .where('effectiveFromYear', '<=', year)
      .orderBy('effectiveFromYear', 'desc')
      .limit(1)
  );
  if (!heads.size) return Model.Policy.baseline;
  const h = heads.docs[0].data(),
    v = await tx.get(db.doc('_membershipFeeVersions/' + h.versionId));
  if (!v.exists || v.data().effectiveFromYear !== h.effectiveFromYear)
    M.fail(409, 'Fee schedule evidence needs review.');
  return { ...v.data(), versionId: v.id };
}
async function renewalQuote(db, tx, { year, now = Date.now() } = {}) {
  Model.period(year);
  await tx.get(stateRef(db));
  const heads = await tx.get(
      db
        .collection('membershipFeeSchedules')
        .where('effectiveFromYear', '<=', year)
        .orderBy('effectiveFromYear', 'desc')
        .limit(1)
    ),
    schedules = [];
  if (heads.size) {
    const h = heads.docs[0].data(),
      v = await tx.get(db.doc('_membershipFeeVersions/' + h.versionId));
    if (!v.exists || v.data().effectiveFromYear !== h.effectiveFromYear)
      M.fail(409, 'Renewal fee evidence needs review.');
    schedules.push({ ...v.data(), versionId: v.id });
  }
  const selected = Model.select(year, schedules);
  require('./membership-late-notice').validate(selected.lateFeeNotice, {
    dailyRateCents: selected.dailyLateFeeCents ?? 0,
    year,
    now
  });
  const Renewal = require('./membership-renewal-model');
  let window;
  try {
    window = Renewal.window(
      year,
      selected.openingDaysBeforeYearEnd ?? Model.Policy.renewal.openingDaysBeforeYearEnd
    );
  } catch {
    M.fail(409, 'Renewal opening policy needs review.');
  }
  return {
    fee: Model.quote('ordinary', year, 'renewal', schedules),
    window,
    lateFeePolicy: {
      dailyRateCents: selected.dailyLateFeeCents ?? 0,
      firstChargeDate: year + '-08-01',
      assessmentEnabled: false
    }
  };
}
module.exports = { read, save, approvalQuote, renewalQuote };
