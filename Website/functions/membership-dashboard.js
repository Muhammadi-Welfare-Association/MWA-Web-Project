'use strict';
// The first page of Membership Management (#294): what needs an officer, and membership today.
// Counts only. Each officer gets only the lines their access already allows, and a count that
// cannot be finished is reported as such, never as a partial number.
const M = require('./community-identity'),
  Store = require('./community-store'),
  Fee = require('./membership-fees-model'),
  Secretary = require('./membership-secretary'),
  Meeting = require('./membership-meeting'),
  Review = require('./membership-review'),
  Member = require('./my-mwa-model'),
  { OWNER_EMAIL } = require('./adminAccess');
const LIMIT = 5000,
  CURRENT = ['active', 'approved', 'suspended'],
  ENDED = ['ceased', 'former'],
  UNPAID = ['awaiting-payment', 'part-paid', 'late-fee-pending'],
  GRANTS = [
    'membership-community',
    'membership-admin',
    'membership-approval',
    'membership-finance'
  ];
/** Each set of records is read once, however many lines use it. */
function reader(db) {
  const cache = new Map(),
    rows = (key, query) => {
      if (!cache.has(key))
        cache.set(
          key,
          query()
            .limit(LIMIT + 1)
            .get()
            .then((found) => {
              if (found.size > LIMIT) M.fail(422, 'Too many records to count.');
              return found.docs.map((d) => ({ ...d.data(), id: d.id }));
            })
        );
      return cache.get(key);
    };
  return {
    all: (name) => rows(name, () => db.collection(name)),
    where: (name, field, op, value) =>
      rows(JSON.stringify([name, field, op, value]), () =>
        db.collection(name).where(field, op, value)
      ),
    async many(paths) {
      const list = [...new Set(paths)],
        found = new Map();
      for (let i = 0; i < list.length; i += 300)
        for (const doc of await db.getAll(...list.slice(i, i + 300).map((p) => db.doc(p))))
          if (doc.exists) found.set(doc.ref.path, doc.data());
      return found;
    }
  };
}
async function applications(read) {
  const { UNDECIDED } = require('./membership-applicant-emails'),
    out = { 'needs-referees': 0, 'secretary-checks': 0, 'ec-decision': 0 };
  for (const a of await read.where('membershipApplications', 'state', 'in', UNDECIDED)) {
    if (Meeting.refereesNeeded(a) > 0) {
      out['needs-referees']++;
      continue;
    }
    const state =
      a.state === 'in_person_review_required'
        ? Review.nextState(a.referrals || [], a.secretaryMeeting, Meeting.required(a))
        : a.state;
    out[
      ['ready_for_approval', 'pending_approval'].includes(state)
        ? 'ec-decision'
        : 'secretary-checks'
    ]++;
  }
  return out;
}
const members = async (read) =>
  (await read.all('memberships')).filter(
    (m) => m.status !== 'duplicate' && !m.syntheticTestActivation
  );
async function unpaidFees(read) {
  const current = new Set(
    (await members(read)).filter((m) => ['active', 'suspended'].includes(m.status)).map((m) => m.id)
  );
  return (await read.where('membershipPeriods', 'paymentStatus', 'in', UNPAID)).filter(
    (p) =>
      p.feeSnapshot?.purpose === 'renewal' && !p.syntheticTestBilling && current.has(p.membershipId)
  ).length;
}
async function merges(read, now) {
  const open = { 'merges-treasurer': 0, 'merges-admin': 0 };
  for (const r of await read.all('_communityAccountMerges')) {
    if (r.undo?.status === 'waiting') open['merges-admin']++;
    if (r.status !== 'waiting' || r.expiresAt <= now) continue;
    open[r.fees?.status === 'waiting' ? 'merges-treasurer' : 'merges-admin']++;
  }
  return open;
}
async function today(read, now) {
  const all = await members(read),
    current = all.filter((m) => CURRENT.includes(m.status)),
    live = current.filter((m) => m.status !== 'suspended' && m.category !== 'honorary'),
    decision = (m) => '_membershipDecisions/' + m.admissionDecisionId,
    period = (m) => 'membershipPeriods/' + m.currentPeriodId,
    proof = await read.many([
      ...live.filter((m) => M.validId(m.admissionDecisionId)).map(decision),
      ...live.filter((m) => M.validId(m.currentPeriodId)).map(period)
    ]),
    // The same rule as My MWA and the Community Database.
    paid = live.filter(
      (m) =>
        Member.membershipProjection(
          m,
          proof.get(decision(m)),
          m.personId,
          proof.get(period(m)),
          now
        ).financialStatus === 'paid-current-period'
    ).length,
    suspended = current.filter((m) => m.status === 'suspended').length,
    ended = all.filter((m) => ENDED.includes(m.status)).length;
  return {
    total: current.length,
    paid,
    notPaid: live.length - paid,
    suspended,
    // Honorary members pay no yearly fee, so they are neither paid nor unpaid.
    noFee: current.length - live.length - suspended,
    ended,
    needsChecking: all.length - current.length - ended
  };
}
async function money(read, now) {
  const year = Fee.period(Fee.currentYear(now)),
    test = new Set(
      (await read.all('memberships')).filter((m) => m.syntheticTestActivation).map((m) => m.id)
    ),
    current = new Set(
      (await members(read)).filter((m) => CURRENT.includes(m.status)).map((m) => m.id)
    ),
    // Test payments and payments from earlier years are left out before anything is added up.
    references = (await read.all('_membershipPaymentReferences')).filter(
      (r) => r.mode !== 'test' && !(r.receivedDate < year.startDate)
    ),
    known = new Set(references.map((r) => r.id)),
    allocations = (await read.all('_membershipPaymentAllocations')).filter(
      (a) => known.has(a.referenceId) && !test.has(a.membershipId)
    ),
    sum = require('./membership-reports').money(
      (await read.all('membershipPeriods')).filter(
        (p) => current.has(p.membershipId) && !p.syntheticTestBilling
      ),
      allocations,
      references,
      Fee.sydneyDate(now)
    );
  return {
    since: year.startDate,
    receivedCents: sum.verifiedReceivedCents,
    paymentsNotIncluded: sum.heldReceiptCount,
    owingCents: sum.recordedAnnualOutstandingCents,
    feesNotIncluded: sum.periodReviewCount
  };
}
async function access(db, actor) {
  const current = await Store.requireAccess(db, actor, []);
  if (!GRANTS.some((g) => current.modules.includes(g)))
    M.fail(403, 'Explicit membership access is required.');
  const entry = (await db.doc('adminAllowlist/' + current.email).get()).data(),
    has = (id) => current.modules.includes(id),
    office = current.email !== OWNER_EMAIL && entry?.uid === current.uid && entry.membershipOffice;
  return {
    modules: current.modules,
    applications: has('membership-admin') || has('membership-approval'),
    followUp: has('membership-admin') && (await Secretary.allowed(db, actor)),
    // The same people who can open Payments on hold.
    holds:
      has('membership-finance') ||
      (has('membership-admin') && ['secretary', 'president'].includes(office)),
    community: has('membership-community'),
    merges: has('membership-community') && has('membership-admin'),
    register: has('membership-admin'),
    finance: has('membership-finance')
  };
}
/** [line, the page it opens, how it is counted] */
function lines(db, allowed, read, now) {
  const apps = (key) => async () => (await applications(read))[key],
    merge = (key) => async () => (await merges(read, now))[key],
    list = [];
  if (allowed.applications)
    list.push(
      ['needs-referees', 'applications', apps('needs-referees')],
      ['secretary-checks', 'applications', apps('secretary-checks')],
      ['ec-decision', 'applications', apps('ec-decision')],
      [
        'approved-unpaid',
        'applications',
        async () =>
          (await read.where('membershipApplications', 'state', '==', 'approved_pending_payment'))
            .length
      ]
    );
  if (allowed.followUp)
    list.push(
      ['unpaid-fees', 'follow-up', () => unpaidFees(read)],
      [
        'standing-calls',
        'follow-up',
        async () => (await require('./membership-standing-emails').phoneList(db)).length
      ]
    );
  if (allowed.holds)
    list.push([
      'payments-on-hold',
      'holds',
      // Two records about one payment are one payment on hold, as on the page itself.
      async () =>
        new Set(
          (await read.where('_membershipPaymentExceptions', 'status', '==', 'needs-review')).map(
            (r) => M.hash([r.applicationId, r.sessionId || null])
          )
        ).size
    ]);
  if (allowed.community)
    list.push(
      [
        'identity-requests',
        'claims',
        async () =>
          (
            await read.where('_communityClaimReviews', 'status', 'in', Review.CLAIMS_WAITING)
          ).filter((r) => !r.expiresAt || new Date(r.expiresAt).getTime() > now).length
      ],
      [
        'community-review',
        'review',
        async () =>
          (await read.where('_communityReviewQueue', 'status', '==', 'open')).filter((r) =>
            require('./community-review-queue').visible(r, allowed.modules)
          ).length
      ]
    );
  if (allowed.finance || allowed.merges)
    list.push([
      'merges-treasurer',
      allowed.finance ? 'merge-fees' : 'duplicates',
      merge('merges-treasurer')
    ]);
  if (allowed.merges) list.push(['merges-admin', 'duplicates', merge('merges-admin')]);
  return list;
}
// One failed count never hides the others, and never shows as zero.
async function settle(load) {
  try {
    return { value: await load() };
  } catch (error) {
    console.error('Membership dashboard: a count could not be finished', {
      code: error.status || error.code || 'error'
    });
    return { unavailable: true };
  }
}
async function view(db, actor, { now = Date.now() } = {}) {
  const allowed = await access(db, actor),
    read = reader(db),
    asOf = new Date(now).toISOString(),
    [actions, membership, fees] = await Promise.all([
      Promise.all(
        lines(db, allowed, read, now).map(async ([id, page, load]) => {
          const r = await settle(load);
          return { id, page, ...(r.unavailable ? r : { count: r.value }) };
        })
      ),
      allowed.register ? settle(() => today(read, now)) : null,
      allowed.finance ? settle(() => money(read, now)) : null
    ]);
  // Access is checked again in case it was withdrawn while the records were being counted.
  if (JSON.stringify(await access(db, actor)) !== JSON.stringify(allowed))
    M.fail(409, 'Your access changed. Reload Membership Management.');
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.dashboard_viewed',
    userId: actor.uid,
    timestamp: asOf
  });
  return { asOf, actions, membership, fees };
}
module.exports = { view };
