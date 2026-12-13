'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Fee = require('./membership-fees-model'),
  Store = require('./community-store'),
  Late = require('./membership-late-fees-model');
const id = (v) => (M.validId(v) ? v : M.fail(400, 'Choose a valid membership reference.'));
async function source(db, tx, record, p, { now = Date.now() } = {}) {
  const f = p.feeSnapshot,
    y = f?.period?.startYear;
  if (
    p.membershipId !== record.id ||
    p.personId !== record.personId ||
    p.financialReviewRequired ||
    f?.purpose !== 'renewal' ||
    f.category !== 'ordinary' ||
    f.currency !== 'AUD' ||
    f.joiningFeeCents !== 0 ||
    p.periodId !== E.hash([record.id, y]) ||
    p.startDate !== f.period?.startDate ||
    p.endDate !== f.period?.endDate ||
    !Number.isSafeInteger(p.expectedCents) ||
    p.expectedCents < 0 ||
    p.expectedCents !== f.annualFeeCents ||
    f.totalCents !== p.expectedCents ||
    !Number.isSafeInteger(p.verifiedPaidCents) ||
    p.verifiedPaidCents < 0 ||
    p.verifiedPaidCents > p.expectedCents ||
    !['awaiting-payment', 'part-paid', 'late-fee-pending'].includes(p.paymentStatus) ||
    !M.validId(p.billingDecisionId)
  )
    M.fail(
      409,
      'Verify the recorded renewal bill and receipt evidence before calculating late fees.'
    );
  const period = Fee.period(y);
  if (p.startDate !== period.startDate || p.endDate !== period.endDate)
    M.fail(409, 'Review the recorded renewal period.');
  const proof = (await tx.get(db.doc('_membershipDecisions/' + p.billingDecisionId))).data();
  if (
    proof?.state !== 'fee-issued' ||
    proof.category !== 'ordinary' ||
    proof.membershipId !== record.id ||
    proof.personId !== record.personId ||
    proof.periodId !== p.periodId ||
    E.hash(proof.feeSnapshot) !== E.hash(f)
  )
    M.fail(409, 'The original fee issuance evidence needs review.');
  const version =
    f.feeVersionId === Fee.Policy.baseline.versionId
      ? Fee.Policy.baseline
      : M.validId(f.feeVersionId)
        ? (await tx.get(db.doc('_membershipFeeVersions/' + f.feeVersionId))).data()
        : null;
  if (
    !version ||
    version.effectiveFromYear > y ||
    version.annualFeeCents !== f.annualFeeCents ||
    !Number.isSafeInteger(version.dailyLateFeeCents ?? 0) ||
    (version.dailyLateFeeCents ?? 0) < 0
  )
    M.fail(409, 'The original approved daily-rate evidence needs review.');
  if (p.verifiedPaidCents > 0)
    await require('./membership-daily-ledger').load(db, tx, {
      periodId: p.periodId,
      period: p,
      member: record,
      billSnapshot: f,
      now,
      allowDisabled: true
    });
  await require('./membership-daily-settlement').rate(db, tx, f, { now });
  return { year: y, dailyRateCents: version.dailyLateFeeCents ?? 0, feeVersionId: f.feeVersionId };
}
async function members(db, actor, after = '') {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (after) id(after);
  let q = db.collection('memberships').where('category', '==', 'ordinary').orderBy('__name__');
  if (after) q = q.startAfter(after);
  const rows = await q.limit(51).get(),
    items = [];
  for (const d of rows.docs.slice(0, 50)) {
    const m = d.data();
    if (
      !M.validId(d.id) ||
      !M.validId(m.personId) ||
      !['active', 'approved', 'suspended', 'ceased'].includes(m.status)
    )
      continue;
    const person = (await db.doc('communityPeople/' + m.personId).get()).data();
    items.push({
      membershipId: d.id,
      membershipNumber: m.membershipNumber || '',
      name: [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' '),
      status: m.status
    });
  }
  await Store.requireAccess(db, actor, ['membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.daily_dues_members_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: new Date().toISOString()
  });
  const cursor = rows.docs[49]?.id;
  if (rows.size > 50 && !M.validId(cursor))
    M.fail(422, 'Legacy membership references need assisted review.');
  return { items, next: rows.size > 50 ? cursor : null };
}
async function preview(db, actor, value, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  id(value?.membershipId);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const m = (await tx.get(db.doc('memberships/' + value.membershipId))).data();
    if (
      !m ||
      m.category !== 'ordinary' ||
      !M.validId(m.personId) ||
      !['active', 'approved', 'suspended', 'ceased'].includes(m.status)
    )
      M.fail(409, 'An existing Ordinary membership is required.');
    const record = { ...m, id: value.membershipId },
      rows = await tx.get(
        db
          .collection('membershipPeriods')
          .where('membershipId', '==', record.id)
          .orderBy('__name__')
          .limit(201)
      );
    if (rows.size > 200)
      M.fail(422, 'A paginated dues review is required; no partial balance was returned.');
    const asOfDate = Fee.sydneyDate(now),
      items = [];
    let principalCents = 0,
      lateFeeCents = 0,
      complete = true;
    for (const d of rows.docs) {
      const p = d.data();
      if (
        p.expectedCents === p.verifiedPaidCents &&
        ['verified', 'verified-no-charge'].includes(p.paymentStatus) &&
        !p.financialReviewRequired
      )
        continue;
      try {
        const rate = await source(db, tx, record, { ...p, periodId: d.id }, { now });
        const ledger = await require('./membership-daily-ledger').load(db, tx, {
            periodId: d.id,
            period: p,
            member: record,
            billSnapshot: p.feeSnapshot,
            now,
            allowDisabled: true
          }),
          q = ledger.before,
          quote = {
            calculation: q.calculation,
            currency: 'AUD',
            firstChargeDate: q.firstChargeDate,
            asOfDate,
            assessedThrough: q.assessedThrough,
            chargeableDays: q.chargeableDays,
            dailyRateCents: q.dailyRateCents,
            principalCents: q.principalDueCents,
            grossLateFeeCents: q.grossLateFeeCents,
            waivedLateFeeCents: q.waivedLateFeeCents,
            lateFeePaidCents: q.lateFeePaidCents,
            lateFeeCents: q.lateFeeDueCents,
            totalDueCents: q.payableCents
          };
        principalCents += quote.principalCents;
        lateFeeCents += quote.lateFeeCents;
        if (!Number.isSafeInteger(principalCents + lateFeeCents))
          M.fail(422, 'An extended financial review is required.');
        items.push({
          periodId: d.id,
          periodLabel: p.feeSnapshot.period.label,
          feeVersionId: rate.feeVersionId,
          state: 'calculated',
          historicalLateOnly:
            p.endDate < asOfDate &&
            q.principalDueCents === 0 &&
            !!q.principalPaidOn &&
            q.principalPaidOn <= p.feeSnapshot.period.startYear + '-09-30',
          ...quote
        });
      } catch (error) {
        if (error.status !== 409) throw error;
        complete = false;
        items.push({
          periodId: d.id,
          state: 'review-required',
          reason: 'source-evidence-review-required'
        });
      }
    }
    const result = {
      membershipId: record.id,
      asOfDate,
      firstChargeRule: '1 August; July is grace',
      cessationRule: 'Stop accrual at cessation; retain accrued dues',
      items,
      complete,
      historicalLateEnabled: require('./membership-historical-late-settlement').enabled(),
      collectionEnabled: require('./membership-daily-settlement').enabled(),
      ...(complete
        ? { principalCents, lateFeeCents, totalDueCents: principalCents + lateFeeCents }
        : {})
    };
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.daily_dues_previewed',
      userId: actor.uid,
      membershipId: record.id,
      periodCount: items.length,
      complete,
      timestamp: new Date(now).toISOString()
    });
    return result;
  });
}
function guardUncollected(rate, year, now = Date.now()) {
  if (!Number.isSafeInteger(rate ?? 0) || (rate ?? 0) < 0)
    M.fail(409, 'The approved daily rate needs financial review.');
  if ((rate ?? 0) > 0 && Fee.sydneyDate(now) >= Late.firstChargeDate(year))
    M.fail(
      409,
      'Daily late-fee collection awaits validation. Contact MWA before paying the principal alone.'
    );
}
module.exports = { source, members, preview, guardUncollected };
