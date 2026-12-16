'use strict';
const { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Model = require('./my-mwa-model'),
  Fees = require('./membership-fees-model'),
  FeeStore = require('./membership-fees'),
  Catalog = require('./notification-catalog.json'),
  Runtime = require('./notification-runtime-policy'),
  Schedule = require('./notification-schedule'),
  Plan = require('./membership-notification-plan'),
  Guest = require('./membership-guest-payments'),
  E = require('./membership-payment-evidence');
const SITE = 'https://refreshed.muhammadiwelfare.org.au';
const definitions = Catalog.rules.filter((r) => r.adapter === 'membership-renewal'),
  id = (v) => (M.validId(v) ? v : M.fail(409, 'Renewal notification source needs review.'));
async function context(db, tx, periodId, now) {
  const period = (await tx.get(db.doc('membershipPeriods/' + id(periodId)))).data();
  if (!period || period.periodId !== periodId) return { reason: 'period-proof-required' };
  const raw = (await tx.get(db.doc('memberships/' + id(period.membershipId)))).data(),
    member = raw ? { ...raw, membershipId: period.membershipId, id: period.membershipId } : null;
  if (!member) return { reason: 'member-missing' };
  const siblings = await tx.get(
    db.collection('memberships').where('personId', '==', id(member.personId)).limit(2)
  );
  if (siblings.size !== 1 || siblings.docs[0].id !== period.membershipId)
    return { reason: 'identity-review-required' };
  const billing = M.validId(period.billingDecisionId)
      ? (await tx.get(db.doc('_membershipDecisions/' + period.billingDecisionId))).data()
      : null,
    eligible = Plan.eligibility(member, period, billing, { now });
  if (!eligible.eligible) return { reason: eligible.reason };
  if (period.verifiedPaidCents > 0 && period.verifiedPaidCents < period.expectedCents) {
    try {
      await require('./membership-renewal-payments').read(db, tx, periodId, { now });
    } catch (error) {
      if (![409, 422, 503].includes(error.status)) throw error;
      return { reason: 'payment-source-review-required' };
    }
  }
  const admission = M.validId(member.admissionDecisionId)
    ? (await tx.get(db.doc('_membershipDecisions/' + member.admissionDecisionId))).data()
    : null;
  if (!Model.admissionVerified(member, admission, member.personId))
    return { reason: 'admission-review-required' };
  const fee = period.feeSnapshot,
    version =
      fee.feeVersionId === Fees.Policy.baseline.versionId
        ? Fees.Policy.baseline
        : M.validId(fee.feeVersionId)
          ? (await tx.get(db.doc('_membershipFeeVersions/' + fee.feeVersionId))).data()
          : null;
  if (
    !version ||
    version.effectiveFromYear > fee.period.startYear ||
    version.annualFeeCents !== fee.annualFeeCents
  )
    return { reason: 'fee-version-review-required' };
  const quote = await FeeStore.renewalQuote(db, tx, { year: fee.period.startYear, now }),
    rules = [];
  for (const definition of definitions)
    rules.push({ definition, rule: await Runtime.read(db, definition.id, { reader: tx }) });
  const candidate = Plan.candidates(member, period, billing, rules, {
    now,
    opensOn: quote.window.opensOn
  });
  if (!candidate.items.length) return { reason: candidate.reason };
  const person = (await tx.get(db.doc('communityPeople/' + id(member.personId)))).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + member.personId))).data(),
    account = M.validId(owner?.uid)
      ? (await tx.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
      : null;
  if (!person || person.mergedInto) return { reason: 'identity-review-required' };
  if (person.preferences?.membershipReminders === false) return { reason: 'reminders-declined' };
  let email = null;
  if (owner) {
    if (
      !account ||
      account.personId !== member.personId ||
      account.status !== 'active' ||
      account.identityAssistancePending === true
    )
      return { reason: 'verified-account-required' };
    email = M.email(account.verifiedContacts?.email);
    if (!email) return { reason: 'no-email' };
  } else {
    // No My MWA account: the reminder is useful only with a link that can be paid without one.
    if (!Guest.flag()) return { reason: 'verified-account-required' };
    const contact = await require('./membership-receipts').memberEmail(
      db,
      (doc) => tx.get(doc),
      member.personId,
      person
    );
    if (!contact.email) return { reason: contact.reason };
    email = contact.email;
  }
  const item = candidate.items[0],
    rule = rules.find((r) => r.definition.id === item.notificationId).rule;
  return {
    item,
    member,
    period,
    uid: owner?.uid || null,
    email,
    enabledAt: rule.enabledAt,
    reason: 'due'
  };
}
async function prepare(
  db,
  { enabled = process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED === 'true', now = Date.now() } = {}
) {
  if (!enabled) return { disabled: true };
  const today = Schedule.local(now).date,
    rows = await db
      .collection('membershipPeriods')
      .where('feeSnapshot.purpose', '==', 'renewal')
      .where('endDate', '>=', today)
      .orderBy('endDate')
      .orderBy('__name__')
      .limit(5001)
      .get();
  if (rows.size > 5000)
    M.fail(422, 'Renewal notification scan requires pagination; no partial scan was queued.');
  let queued = 0,
    suppressed = 0;
  for (const period of rows.docs) {
    const result = await db.runTransaction(async (tx) => {
      const c = await context(db, tx, period.id, now);
      if (!c.item) return false;
      const key = E.hash([c.member.membershipId, period.id, c.item.occurrenceOn, 'email']),
        ref = db.doc('_membershipNotificationOutbox/' + key),
        old = await tx.get(ref);
      if (old.exists) return false;
      tx.create(ref, {
        ...c.item,
        state: 'pending',
        attempts: 0,
        createdAt: new Date(now).toISOString(),
        nextAttempt: now
      });
      return true;
    });
    if (result) queued++;
    else suppressed++;
  }
  return { queued, suppressed };
}
const nativeLookup = (uid) => require('firebase-admin/auth').getAuth().getUser(uid);
function matches(user, c) {
  return (
    !!user &&
    !user.disabled &&
    user.uid === c.uid &&
    user.emailVerified === true &&
    M.email(user.email) === c.email
  );
}
async function deliver(
  db,
  jobId,
  {
    enabled = process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED === 'true',
    now,
    lookupUser = nativeLookup,
    send = require('./enquiries-gmail').sendServiceNotice
  } = {}
) {
  if (!enabled) return { disabled: true };
  const fixedNow = now,
    clock = () => fixedNow ?? Date.now();
  now = clock();
  id(jobId);
  const ref = db.doc('_membershipNotificationOutbox/' + jobId),
    lease = randomUUID();
  let job;
  await db.runTransaction(async (tx) => {
    const s = await tx.get(ref),
      v = s.data();
    if (
      !v ||
      !['pending', 'retry', 'sending'].includes(v.state) ||
      v.nextAttempt > now ||
      v.leaseUntil > now
    )
      return;
    job = v;
    tx.update(ref, {
      state: 'sending',
      lease,
      leaseUntil: now + 180000,
      attempts: (v.attempts || 0) + 1
    });
  });
  if (!job) return { ignored: true };
  async function suppress(reason) {
    await db.runTransaction(async (tx) => {
      const latest = await tx.get(ref);
      if (latest.data()?.lease === lease) {
        tx.update(ref, {
          state: 'suppressed',
          leaseUntil: 0,
          completedAt: new Date(clock()).toISOString(),
          suppressionReason: reason
        });
        tx.set(db.doc('_membershipNotificationLog/' + jobId), {
          state: 'suppressed',
          membershipId: job.membershipId,
          periodId: job.periodId,
          reason,
          completedAt: new Date(clock()).toISOString()
        });
      }
    });
    return { suppressed: true, reason };
  }
  try {
    let c = await db.runTransaction((tx) => context(db, tx, job.periodId, clock()));
    if (!c.item) return suppress(c.reason);
    if (
      c.item.notificationId !== job.notificationId ||
      c.item.policyRevision !== job.policyRevision ||
      c.item.occurrenceOn !== job.occurrenceOn ||
      (c.enabledAt && Date.parse(job.createdAt) < Date.parse(c.enabledAt))
    )
      return suppress('rule-or-occurrence-changed');
    let user = null;
    const account = c.uid,
      address = c.email;
    if (account)
      try {
        user = await lookupUser(account);
      } catch (e) {
        if (e.code === 'auth/user-not-found') return suppress('native-contact-review-required');
        throw e;
      }
    if (account && !matches(user, c)) return suppress('native-contact-review-required');
    // Payment, identity, source and rule are reread immediately before handing mail to the sender.
    c = await db.runTransaction((tx) => context(db, tx, job.periodId, clock()));
    if (!c.item) return suppress(c.reason);
    if (
      c.uid !== account ||
      c.email !== address ||
      (account && !matches(user, c)) ||
      c.item.policyRevision !== job.policyRevision ||
      c.item.notificationId !== job.notificationId ||
      c.item.occurrenceOn !== job.occurrenceOn
    )
      return suppress('source-changed');
    const current = (await ref.get()).data();
    if (current?.lease !== lease || current.leaseUntil <= clock()) return { ignored: true };
    let link = null;
    if (Guest.flag())
      try {
        link =
          SITE + '/#membership-fee=' + (await Guest.createLink(db, job.periodId, { now: clock() }));
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    if (!account && !link) return suppress('not-payable-online');
    const outstanding = c.period.expectedCents - c.period.verifiedPaidCents,
      year = c.period.feeSnapshot.period,
      grace = job.notificationId === 'membership.grace-7',
      notice = {
        to: c.email,
        subject: 'MWA annual membership renewal · ' + year.label,
        body:
          'Your annual membership renewal for ' +
          year.label +
          ' is awaiting verified payment.\n\nOutstanding annual membership fee: ' +
          new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(
            outstanding / 100
          ) +
          '.\n' +
          (grace
            ? 'The grace period ends on 31 July ' + year.startYear + '.'
            : 'The renewal payment deadline is 30 June ' + year.startYear + '.') +
          (link
            ? '\n\nPay online, with no sign-in needed:\n' +
              link +
              '\n\nThis private link opens only this fee and stops working once it is paid. You can share it with someone who is paying for you.'
            : '') +
          (account
            ? '\n\nPlease check My MWA or contact the Membership Secretary about renewal and payment instructions. If payment is awaiting reconciliation, please provide your existing receipt reference.\n\n' +
              SITE +
              '/my-mwa'
            : '\n\nYou can also pay by bank transfer, cash or EFTPOS. Please contact the Membership Secretary for help, or if you have already paid.') +
          '\n\nMuhammadi Welfare Association',
        key: 'membership-renewal:' + jobId,
        service: 'membership'
      };
    const result = await send(db, notice);
    await db.runTransaction(async (tx) => {
      const latest = await tx.get(ref);
      if (latest.data()?.lease !== lease) return;
      tx.update(ref, {
        state: 'sent',
        leaseUntil: 0,
        completedAt: new Date(clock()).toISOString()
      });
      tx.set(db.doc('_membershipNotificationLog/' + jobId), {
        state: 'sent',
        membershipId: job.membershipId,
        periodId: job.periodId,
        recipientHash: E.hash(c.email),
        gmailId: result.gmailId || null,
        sentAt: new Date(clock()).toISOString()
      });
    });
    return { sent: true };
  } catch (e) {
    await db.runTransaction(async (tx) => {
      const latest = await tx.get(ref);
      if (latest.data()?.lease === lease)
        tx.update(ref, {
          state: e.deliveryUncertain || (latest.data().attempts || 0) >= 4 ? 'attention' : 'retry',
          leaseUntil: 0,
          nextAttempt: clock() + 60000,
          lastError: e.deliveryUncertain
            ? 'Delivery outcome needs mailbox reconciliation before retry.'
            : 'Notification requires source or delivery review.'
        });
    });
    return { delayed: true };
  }
}
async function run(db, options = {}) {
  if (!(options.enabled ?? process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED === 'true'))
    return { disabled: true };
  const now = options.now ?? Date.now(),
    jobs = await db
      .collection('_membershipNotificationOutbox')
      .where('state', 'in', ['pending', 'retry', 'sending'])
      .where('nextAttempt', '<=', now)
      .orderBy('nextAttempt')
      .limit(20)
      .get();
  const result = [];
  for (const job of jobs.docs) result.push(await deliver(db, job.id, options));
  return { processed: result.length };
}
module.exports = { context, prepare, deliver, run };
