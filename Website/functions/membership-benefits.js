'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Store = require('./community-store'),
  Dates = require('./membership-eligibility-model'),
  Fee = require('./membership-fees-model');
const flag = () => process.env.MWA_MEMBERSHIP_BENEFITS_ENABLED === 'true';
function clean(v) {
  if (
    !v ||
    !M.validId(v.operationId) ||
    !Number.isSafeInteger(v.revision) ||
    v.revision < 0 ||
    v.approved !== true ||
    typeof v.approvalReference !== 'string' ||
    !v.approvalReference.trim() ||
    v.approvalReference.length > 500 ||
    !Array.isArray(v.items) ||
    v.items.length > 50
  )
    M.fail(400, 'Record approved benefits, a reference, revision and operation.');
  const ids = new Set();
  const items = v.items.map((b) => {
    if (!M.validId(b.id) || ids.has(b.id)) M.fail(400, 'Use unique permanent benefit IDs.');
    ids.add(b.id);
    for (const [k, max] of [
      ['title', 120],
      ['description', 1500],
      ['module', 60]
    ])
      if (
        typeof b[k] !== 'string' ||
        !b[k].trim() ||
        b[k].length > max ||
        M.hasControl(b[k], k === 'description')
      )
        M.fail(400, 'Use readable benefit text within the stated limits.');
    if (
      !['admitted', 'paid-current'].includes(b.eligibility) ||
      !Array.isArray(b.categories) ||
      !b.categories.length ||
      new Set(b.categories).size !== b.categories.length ||
      b.categories.some((c) => !['ordinary', 'honorary'].includes(c)) ||
      !Dates.validDate(b.effectiveFrom) ||
      (b.effectiveUntil &&
        (!Dates.validDate(b.effectiveUntil) || b.effectiveUntil < b.effectiveFrom)) ||
      !Number.isInteger(b.displayOrder) ||
      b.displayOrder < 0 ||
      b.displayOrder > 1000 ||
      typeof b.enabled !== 'boolean' ||
      typeof b.promotion !== 'boolean'
    )
      M.fail(400, 'Choose explicit categories, eligibility, effective dates and display settings.');
    let url = b.url || '';
    if (url) {
      try {
        const u = new URL(url, 'https://mwa.invalid');
        if (
          u.protocol !== 'https:' ||
          u.username ||
          u.password ||
          url.startsWith('//') ||
          (!(url.startsWith('/') && !url.startsWith('//')) && u.origin === 'https://mwa.invalid')
        )
          throw Error();
      } catch {
        M.fail(400, 'Use a local path or HTTPS benefit link.');
      }
      if (url.length > 500 || M.hasControl(url)) M.fail(400, 'Use a valid benefit link.');
    }
    const d = b.discountRule || { kind: 'none', value: 0 };
    if (
      !['none', 'percentage', 'fixed'].includes(d.kind) ||
      !Number.isSafeInteger(d.value) ||
      d.value < 0 ||
      (d.kind === 'none' && d.value !== 0) ||
      (d.kind === 'percentage' && d.value > 10000) ||
      (d.kind !== 'none' && b.eligibility !== 'paid-current')
    )
      M.fail(400, 'Discounts require financial eligibility; use basis points or AUD cents.');
    return {
      id: b.id,
      title: b.title.trim(),
      description: b.description.trim(),
      module: b.module.trim(),
      eligibility: b.eligibility,
      categories: b.categories,
      effectiveFrom: b.effectiveFrom,
      effectiveUntil: b.effectiveUntil || null,
      displayOrder: b.displayOrder,
      enabled: b.enabled,
      promotion: b.promotion,
      url,
      discountRule: { kind: d.kind, value: d.value }
    };
  });
  return { items, approvalReference: v.approvalReference.trim() };
}
async function sealed(db, tx) {
  const head = (await tx.get(db.doc('membershipBenefits/config'))).data();
  if (!head) return { revision: 0, items: [] };
  const event = M.validId(head.eventId)
    ? (await tx.get(db.doc('membershipBenefits/config/history/' + head.eventId))).data()
    : null;
  if (!event || E.hash(event.after) !== E.hash(head))
    M.fail(409, 'Benefit configuration needs source review.');
  return head;
}
async function list(db, actor) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const c = await sealed(db, tx);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.benefits_viewed',
      userId: actor.uid,
      count: c.items.length,
      timestamp: new Date().toISOString()
    });
    return {
      ...c,
      enabled: process.env.MWA_MEMBERSHIP_BENEFITS_CONFIG_ENABLED === 'true',
      entitlementsEnabled: flag()
    };
  });
}
async function save(
  db,
  actor,
  v,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_BENEFITS_CONFIG_ENABLED === 'true' } = {}
) {
  await Store.requireAccess(db, actor, ['membership-finance']);
  if (!enabled) M.fail(503, 'Benefit configuration is not enabled.');
  const value = clean(v),
    fingerprint = E.hash(value),
    eventId = E.hash([actor.uid, v.operationId]);
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-finance'], tx);
    const ref = db.doc('membershipBenefits/config/history/' + eventId),
      old = (await tx.get(ref)).data();
    if (old) {
      if (old.fingerprint !== fingerprint) M.fail(409, 'Use a new operation for changed benefits.');
      return { revision: old.after.revision, replayed: true };
    }
    const before = await sealed(db, tx);
    if (before.revision !== v.revision) M.fail(409, 'Benefits changed. Reload before editing.');
    const at = new Date(now).toISOString(),
      after = {
        ...value,
        revision: before.revision + 1,
        eventId,
        updatedAt: at,
        updatedBy: actor.uid
      };
    tx.create(ref, { before, after, fingerprint, recordedAt: at, actorUid: actor.uid });
    tx.set(db.doc('membershipBenefits/config'), after);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.benefits_updated',
      userId: actor.uid,
      count: value.items.length,
      revision: after.revision,
      timestamp: at
    });
    return { revision: after.revision };
  });
}
// Reconstruct received principal from private receipts; an editable paid flag alone is insufficient.
async function principal(db, tx, c, now) {
  if (c.record.syntheticTestActivation) return false;
  const p = c.periods.find((p) => p.id === c.record.currentPeriodId);
  if (!p || !c.financialCurrent || c.knownMoneyDue || c.ledgerUnverified) return false;
  const direct = p.allocationIds || [],
    split = p.reinstatementAllocationIds || [];
  if (
    !Array.isArray(direct) ||
    !Array.isArray(split) ||
    direct.length + split.length > 80 ||
    new Set([...direct, ...split]).size !== direct.length + split.length
  )
    return false;
  let total = 0;
  const refs = new Map();
  async function source(id) {
    if (!M.validId(id)) return null;
    const a = (await tx.get(db.doc('_membershipPaymentAllocations/' + id))).data();
    if (
      !a ||
      a.membershipId !== c.record.id ||
      a.personId !== c.record.personId ||
      a.currency !== 'AUD' ||
      a.financialReviewRequired ||
      !Number.isSafeInteger(a.amountCents) ||
      a.amountCents <= 0 ||
      !M.validId(a.referenceId) ||
      !Number.isFinite(Date.parse(a.verifiedAt)) ||
      Date.parse(a.verifiedAt) > now + 60000
    )
      return null;
    const ref = (await tx.get(db.doc('_membershipPaymentReferences/' + a.referenceId))).data();
    if (
      !ref ||
      ref.refunded ||
      ref.syntheticTestActivation ||
      a.syntheticTestActivation ||
      ref.financialReviewRequired ||
      ref.method !== a.method ||
      (a.method === 'stripe' && ref.mode !== a.mode) ||
      !Dates.validDate(ref.receivedDate) ||
      ref.receivedDate > Fee.sydneyDate(now) ||
      !Number.isSafeInteger(ref.sourceTotalCents) ||
      !Number.isSafeInteger(ref.allocatedCents) ||
      ref.allocatedCents < a.amountCents ||
      !require('./membership-source-budget').valid(ref)
    )
      return null;
    refs.set(a.referenceId, ref);
    return a;
  }
  for (const id of direct) {
    const a = await source(id);
    if (!a || (a.applicationId !== c.decision.applicationId && a.applicationId !== 'rn_' + p.id))
      return false;
    total += a.amountCents;
  }
  for (const id of split) {
    if (!M.validId(id)) return false;
    const piece = (await tx.get(db.doc('_membershipPaymentPeriodAllocations/' + id))).data();
    if (
      !piece ||
      piece.periodId !== p.id ||
      piece.membershipId !== c.record.id ||
      !Number.isSafeInteger(piece.amountCents) ||
      piece.amountCents <= 0
    )
      return false;
    const a = await source(piece.allocationId);
    if (!a || a.applicationId !== 'ri_' + piece.requestId) return false;
    const pieces = await tx.get(
      db
        .collection('_membershipPaymentPeriodAllocations')
        .where('allocationId', '==', piece.allocationId)
        .limit(81)
    );
    if (
      pieces.size > 80 ||
      pieces.docs.some(
        (d) =>
          !Number.isSafeInteger(d.data().amountCents) ||
          d.data().amountCents <= 0 ||
          d.data().membershipId !== c.record.id
      ) ||
      pieces.docs.reduce((n, d) => n + d.data().amountCents, 0) > a.amountCents
    )
      return false;
    if (piece.component !== 'late-fee') total += piece.amountCents;
  }
  for (const [id, ref] of refs) {
    const rows = await tx.get(
      db.collection('_membershipPaymentAllocations').where('referenceId', '==', id).limit(81)
    );
    if (
      rows.size > 80 ||
      rows.docs.some(
        (d) => !Number.isSafeInteger(d.data().amountCents) || d.data().amountCents <= 0
      ) ||
      rows.docs.reduce((n, d) => n + d.data().amountCents, 0) !== ref.allocatedCents
    )
      return false;
  }
  // Renewal direct allocations include principal and late fees; validate their complete ledger separately.
  if (p.billingDecisionId && !p.reinstatementStatementId) {
    try {
      const R = require('./membership-renewal-payments'),
        renewal = await R.read(db, tx, p.id, { now, allowPaid: true });
      await R.paidEvidence(db, tx, renewal);
      return true;
    } catch (e) {
      if ([409, 422, 503].includes(e.status)) return false;
      throw e;
    }
  }
  return p.expectedCents === total && (total > 0 || c.decision.paymentVerified === true);
}
function eligible(items, { category, financial, today }) {
  return items
    .filter(
      (b) =>
        b.enabled &&
        b.categories.includes(category) &&
        b.effectiveFrom <= today &&
        (!b.effectiveUntil || b.effectiveUntil >= today) &&
        (b.eligibility === 'admitted' || financial)
    )
    .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
}
async function own(db, record, { who, now = Date.now(), enabled = flag() } = {}) {
  if (!enabled || record.syntheticTestActivation) return [];
  return db.runTransaction(async (tx) => {
    const c = await require('./membership-eligibility').context(db, tx, record.id, { now });
    if (
      E.hash(c.record) !== E.hash(record) ||
      c.identityHold ||
      c.record.status !== 'active' ||
      !who ||
      c.ownerUid !== who.uid ||
      !(
        (who.email && who.email === c.account?.verifiedContacts?.email) ||
        (who.mobile && who.mobile === c.account?.verifiedContacts?.mobile)
      )
    )
      M.fail(403, 'Refresh your verified membership account.');
    const config = await sealed(db, tx),
      financial = await principal(db, tx, c, now);
    return eligible(config.items, {
      category: c.record.category,
      financial,
      today: Fee.sydneyDate(now)
    }).map((b) => ({
      id: b.id,
      title: b.title,
      description: b.description,
      module: b.module,
      url: b.url
    }));
  });
}
module.exports = { clean, list, save, own, eligible, principal, sealed };
