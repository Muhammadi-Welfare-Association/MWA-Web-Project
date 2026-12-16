'use strict';
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model'),
  Fees = require('./membership-fees-model');
async function context(db, tx, who) {
  if (!require('./my-mwa-model').accountAuthenticated(who) || !M.validId(who.uid))
    M.fail(403, 'Sign in securely to view private account records.');
  const link = (await tx.get(db.doc('_communityAccountLinks/' + who.uid))).data();
  if (
    link?.status !== 'active' ||
    !M.validId(link.personId) ||
    link.passwordSetupRequired ||
    link.identityAssistancePending
  )
    M.fail(
      403,
      'Your linked identity needs assistance before private account records are available.'
    );
  const person = (await tx.get(db.doc('communityPeople/' + link.personId))).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + link.personId))).data();
  if (
    !person ||
    person.mergedInto ||
    owner?.uid !== who.uid ||
    !(
      (who.email &&
        who.email === link.verifiedContacts?.email &&
        who.email === M.email(person.profile?.email)) ||
      (who.mobile &&
        who.mobile === link.verifiedContacts?.mobile &&
        who.mobile === M.mobile(person.profile?.mobile))
    )
  )
    M.fail(403, 'Refresh your verified linked account before viewing private account records.');
  return { personId: link.personId };
}
function validAmount(n) {
  return Number.isSafeInteger(n) && n > 0;
}
async function list(
  db,
  who,
  v = {},
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_OWN_HISTORY_ENABLED === 'true' } = {}
) {
  if (!enabled) M.fail(503, 'Own payment history is not enabled.');
  if (v.accountUid !== who?.uid) M.fail(409, 'Your session changed. Sign in again.');
  const after = v.after || '';
  if (after && !M.validId(after)) M.fail(400, 'Choose a valid history page.');
  return db.runTransaction(async (tx) => {
    const c = await context(db, tx, who);
    let query = db
      .collection('_membershipPaymentAllocations')
      .where('personId', '==', c.personId)
      .orderBy('__name__');
    if (after) query = query.startAfter(after);
    const page = await tx.get(query.limit(21)),
      items = [],
      cache = new Map();
    for (const doc of page.docs.slice(0, 20)) {
      const a = doc.data();
      if (a.personId !== c.personId) M.fail(409, 'Payment ownership needs source review.');
      const member = M.validId(a.membershipId)
        ? (await tx.get(db.doc('memberships/' + a.membershipId))).data()
        : null;
      let status = 'requires-review',
        receivedDate = null,
        known = a.method === 'stripe' || require('./membership-payment-methods').manual(a.method),
        method = known ? a.method : 'recorded',
        mode = a.method === 'stripe' && ['test', 'live'].includes(a.mode) ? a.mode : null;
      if (
        known &&
        (a.method !== 'stripe' || mode) &&
        member?.personId === c.personId &&
        a.currency === 'AUD' &&
        validAmount(a.amountCents) &&
        !a.financialReviewRequired &&
        M.validId(a.referenceId) &&
        Number.isFinite(Date.parse(a.verifiedAt)) &&
        Date.parse(a.verifiedAt) <= now + 60000
      ) {
        if (!cache.has(a.referenceId)) {
          const reference = (
              await tx.get(db.doc('_membershipPaymentReferences/' + a.referenceId))
            ).data(),
            allocations = await tx.get(
              db
                .collection('_membershipPaymentAllocations')
                .where('referenceId', '==', a.referenceId)
                .limit(81)
            );
          let sum = 0,
            valid = allocations.size > 0 && allocations.size <= 80;
          for (const row of allocations.docs) {
            const value = row.data();
            if (
              !validAmount(value.amountCents) ||
              value.currency !== 'AUD' ||
              value.financialReviewRequired
            )
              valid = false;
            sum += value.amountCents;
            if (!Number.isSafeInteger(sum)) valid = false;
          }
          cache.set(a.referenceId, {
            reference,
            valid: valid && reference && sum === reference.allocatedCents
          });
        }
        const { reference: ref, valid } = cache.get(a.referenceId);
        if (
          valid &&
          Number.isFinite(Date.parse(ref.verifiedAt)) &&
          Date.parse(ref.verifiedAt) <= now + 60000 &&
          !ref.refunded &&
          !ref.financialReviewRequired &&
          ref.method === a.method &&
          validAmount(ref.sourceTotalCents) &&
          validAmount(ref.allocatedCents) &&
          require('./membership-source-budget').valid(ref) &&
          (a.method !== 'stripe' || ref.mode === mode) &&
          (a.method === 'stripe' ||
            (Dates.validDate(ref.receivedDate) && ref.receivedDate <= Fees.sydneyDate(now)))
        ) {
          status = mode === 'test' ? 'sandbox-record' : 'source-confirmed';
          receivedDate = Dates.validDate(ref.receivedDate) ? ref.receivedDate : null;
        }
      }
      if (a.reversedAt) status = 'returned';
      items.push({
        id: doc.id,
        amountCents: validAmount(a.amountCents) ? a.amountCents : null,
        currency: 'AUD',
        method,
        mode,
        status,
        receivedDate,
        recordedAt: Number.isFinite(Date.parse(a.verifiedAt))
          ? new Date(a.verifiedAt).toISOString()
          : null
      });
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.own_payment_history_viewed',
      userId: who.uid,
      personId: c.personId,
      count: items.length,
      timestamp: new Date(now).toISOString()
    });
    return {
      accountUid: who.uid,
      items,
      next: page.size > 20 ? page.docs[19].id : null,
      checkedAt: new Date(now).toISOString()
    };
  });
}
module.exports = { context, list };
