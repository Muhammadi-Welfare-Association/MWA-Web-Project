'use strict';
// One email when unpaid fees suspend a membership and one when they end it (#294). Each is queued in
// the same transaction as the standing change, then checked again before it is sent. Anyone who
// cannot be emailed goes on the Secretary's phone list. Off until the Secretary approves the wording.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Fee = require('./membership-fees-model'),
  Runtime = require('./notification-runtime-policy');
const SITE = 'https://refreshed.muhammadiwelfare.org.au',
  COLLECTION = '_membershipStandingEmails',
  KINDS = { suspended: 'membership.standing-suspended', ended: 'membership.standing-ended' },
  // Reasons the member was not told, so the Secretary phones them.
  PHONE = [
    'no-email',
    'shared-email',
    'verified-account-required',
    'identity-review-required',
    'undeliverable',
    'too-late'
  ],
  OUTCOMES = ['phoned', 'posted', 'in-person', 'checked', 'not-reached'],
  DAY = 86400000,
  LIMIT = 500,
  enabled = () => process.env.MWA_MEMBERSHIP_STANDING_EMAILS_ENABLED === 'true',
  iso = (now) => new Date(now).toISOString(),
  ref = (db, id) => db.doc(COLLECTION + '/' + id);
/** Writes only, so it is safe after a transaction's reads. One job per decision, so never twice. */
function queue(
  db,
  tx,
  { kind, decisionId, membershipId, member, period, yearLabel, ledger, effectiveDate, now }
) {
  if (!enabled()) return;
  if (member.syntheticTestActivation || period.syntheticTestBilling) return;
  tx.create(ref(db, decisionId), {
    kind,
    decisionId,
    membershipId,
    personId: member.personId,
    periodId: period.periodId,
    yearLabel,
    effectiveDate,
    asOf: Fee.sydneyDate(now),
    feeCents: ledger.principalDueCents,
    lateFeeCents: ledger.lateFeeDueCents,
    state: 'pending',
    attempts: 0,
    nextAttempt: now,
    createdAt: iso(now)
  });
}
/** Why this email no longer matches the membership, or null while it still does. */
function outdated(job, member) {
  const same =
    member?.personId === job.personId &&
    (job.kind === 'suspended'
      ? member.status === 'suspended' && member.suspensionDecisionId === job.decisionId
      : member.status === 'ceased' && member.admissionDecisionId === job.decisionId);
  return same ? null : 'membership-changed';
}
const money = (cents) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100),
  longDate = (date) =>
    new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(date + 'T00:00:00Z')
    ),
  greetingName = (profile) =>
    String(profile?.firstName || '')
      .normalize('NFKC')
      .replace(/[^\p{L}\p{M}' -]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
/** Draft wording. Keep it in step with the text the Secretary approves (MEMBERSHIP.md). */
function compose(job, profile, { link = null, account = false } = {}) {
  const owing = [
    `Amount owing on ${longDate(job.asOf)}:`,
    `Annual fee for ${job.yearLabel}: ${money(job.feeCents)}`,
    ...(job.lateFeeCents ? ['Late fee: ' + money(job.lateFeeCents)] : []),
    'Total: ' + money(job.feeCents + job.lateFeeCents)
  ].join('\n');
  const lines =
    job.kind === 'suspended'
      ? [
          `Your MWA membership was suspended on ${longDate(job.effectiveDate)} because the annual membership fee for ${job.yearLabel} has not been paid. Member benefits are not available while it is suspended.`,
          owing,
          link
            ? `You can pay here. You do not need to sign in:\n${link}\n\nTo pay another way, please contact the Membership Secretary.`
            : 'To pay, please contact the Membership Secretary.',
          `Your membership becomes active again once the annual fee is paid. If it is not paid before ${longDate(job.effectiveDate.slice(0, 4) + '-10-01')}, your membership will end.`,
          'If you have already paid, or paying is difficult at the moment, please reply to this email so we can help.'
        ]
      : [
          `Your MWA membership ended on ${longDate(job.effectiveDate)} because the annual membership fee for ${job.yearLabel} was not paid.`,
          owing,
          account
            ? `You are welcome to return. Sign in to My MWA to ask, and we will confirm the amount to pay:\n${SITE}/my-mwa`
            : 'You are welcome to return. Please contact the Membership Secretary, who will confirm the amount to pay.',
          'If you have already paid, please reply to this email. You are still welcome at our programs.'
        ];
  return {
    subject:
      job.kind === 'suspended'
        ? 'Your MWA membership is suspended'
        : 'Your MWA membership has ended',
    body: [
      ['Assalamu Alaikum', greetingName(profile)].filter(Boolean).join(' ') + ',',
      ...lines,
      'Membership Secretary\nMuhammadi Welfare Association'
    ].join('\n\n')
  };
}
/** Everything that must still be true at the moment of sending. */
async function context(db, tx, job, now) {
  const get = (r) => tx.get(r),
    member = (await get(db.doc('memberships/' + job.membershipId))).data(),
    late = outdated(job, member);
  if (late) return { reason: late };
  const rule = await Runtime.read(db, KINDS[job.kind], { reader: tx });
  if (
    !rule.enabled ||
    !rule.channels.includes('email') ||
    (rule.enabledAt && Date.parse(job.createdAt) < Date.parse(rule.enabledAt))
  )
    return { reason: 'switched-off' };
  // After a long pause the dates and amount in the email would mislead.
  if (now - Date.parse(job.createdAt) > 14 * DAY) return { reason: 'too-late' };
  const person = (await get(db.doc('communityPeople/' + job.personId))).data();
  if (!person || person.mergedInto) return { reason: 'identity-review-required' };
  const to = await require('./membership-receipts').memberEmail(db, get, job.personId, person);
  if (!to.email) return { reason: to.reason };
  const problem = await get(db.doc('_membershipEmailProblems/' + M.hash(['email', to.email])));
  if (problem.exists) return { reason: 'undeliverable' };
  return { email: to.email, account: to.verified, profile: person.profile };
}
async function claim(db, id, now) {
  return db.runTransaction(async (tx) => {
    const job = (await tx.get(ref(db, id))).data();
    if (!job || !['pending', 'retry', 'sending'].includes(job.state) || !(job.nextAttempt <= now))
      return null;
    const change = {
      state: 'sending',
      lease: randomUUID(),
      nextAttempt: now + 180000,
      attempts: job.attempts + 1
    };
    tx.update(ref(db, id), change);
    return { ...job, ...change };
  });
}
/** A private link, only while the bill can really be paid online. */
async function payLink(db, job, now) {
  const Guest = require('./membership-guest-payments');
  if (job.kind !== 'suspended' || !Guest.flag()) return null;
  try {
    return SITE + '/#membership-fee=' + (await Guest.createLink(db, job.periodId, { now }));
  } catch (error) {
    if (error.status !== 409) throw error;
    return null;
  }
}
async function deliver(
  db,
  id,
  { now = Date.now(), send = require('./enquiries-gmail').sendServiceNotice } = {}
) {
  if (!enabled()) return { disabled: true };
  const job = await claim(db, id, now);
  if (!job) return { ignored: true };
  const finish = (change) =>
    db.runTransaction(async (tx) => {
      if ((await tx.get(ref(db, id))).data()?.lease !== job.lease) return { ignored: true };
      tx.update(ref(db, id), {
        nextAttempt: FieldValue.delete(),
        ...change,
        ...(change.state === 'attention' || PHONE.includes(change.reason)
          ? { phone: 'waiting' }
          : {}),
        lease: FieldValue.delete(),
        updatedAt: iso(now)
      });
      return { state: change.state, ...(change.reason ? { reason: change.reason } : {}) };
    });
  try {
    const first = await db.runTransaction((tx) => context(db, tx, job, now));
    if (first.reason) return await finish({ state: 'not-sent', reason: first.reason });
    const link = await payLink(db, job, now),
      // The membership, rule and address are read again after the link was made.
      c = await db.runTransaction((tx) => context(db, tx, job, now));
    if (c.reason) return await finish({ state: 'not-sent', reason: c.reason });
    const sent = await send(db, {
      to: c.email,
      ...compose(job, c.profile, { link, account: c.account }),
      key: 'membership-standing:' + id,
      standingEmail: id,
      service: 'membership'
    });
    return await finish({ state: 'sent', sentAt: iso(now), gmailId: sent?.gmailId || null });
  } catch (error) {
    // An uncertain send is never repeated blindly; an officer checks the mailbox.
    return finish(
      error.deliveryUncertain || job.attempts >= 5
        ? { state: 'attention' }
        : { state: 'retry', nextAttempt: now + 60000 * 2 ** job.attempts }
    );
  }
}
async function run(db, options = {}) {
  if (!enabled()) return { disabled: true };
  const now = options.now ?? Date.now(),
    jobs = await db
      .collection(COLLECTION)
      .where('nextAttempt', '<=', now)
      .orderBy('nextAttempt')
      .limit(20)
      .get();
  for (const job of jobs.docs) await deliver(db, job.id, { ...options, now });
  return { processed: jobs.size };
}
/** Members still to be told by phone. Anyone whose membership has since changed drops off. */
async function phoneList(db) {
  const rows = await db
    .collection(COLLECTION)
    .where('phone', '==', 'waiting')
    .limit(LIMIT + 1)
    .get();
  if (rows.size > LIMIT)
    M.fail(422, 'There are too many members to phone to list at once. No partial list was shown.');
  const items = await Promise.all(
    rows.docs.map(async (doc) => {
      const job = doc.data(),
        [member, person] = await Promise.all(
          ['memberships/' + job.membershipId, 'communityPeople/' + job.personId].map(async (path) =>
            (await db.doc(path).get()).data()
          )
        );
      if (outdated(job, member)) return null;
      return {
        noticeId: doc.id,
        kind: job.kind,
        name:
          [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(' ') ||
          'Name needs review',
        membershipNumber: member.membershipNumber || '',
        mobile: person?.profile?.mobile || '',
        effectiveDate: job.effectiveDate,
        period: job.yearLabel,
        totalCents: job.feeCents + job.lateFeeCents,
        asOf: job.asOf,
        reason: job.state === 'attention' ? 'attention' : job.reason
      };
    })
  );
  return items
    .filter(Boolean)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.name.localeCompare(b.name));
}
/** The caller has already checked that the officer is the Membership Secretary. */
async function handled(db, tx, actor, input, now) {
  const id = M.validId(input?.noticeId) ? input.noticeId : M.fail(400, 'Choose a member.');
  if (!OUTCOMES.includes(input.how)) M.fail(400, 'Choose how the member was told.');
  const job = (await tx.get(ref(db, id))).data();
  if (!job) M.fail(404, 'This member is no longer on the list.');
  if (job.phone !== 'waiting') return { handled: true, replayed: true };
  tx.update(ref(db, id), {
    phone: 'done',
    handled: { how: input.how, by: actor.uid, at: iso(now) }
  });
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.standing_notice_handled',
    userId: actor.uid,
    membershipId: job.membershipId,
    kind: job.kind,
    how: input.how,
    timestamp: iso(now)
  });
  return { handled: true, replayed: false };
}
module.exports = {
  COLLECTION,
  KINDS,
  OUTCOMES,
  enabled,
  queue,
  outdated,
  compose,
  deliver,
  run,
  phoneList,
  handled
};
