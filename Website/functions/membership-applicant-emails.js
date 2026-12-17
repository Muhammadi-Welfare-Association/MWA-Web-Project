'use strict';
// Emails that tell an applicant where their membership application is up to (#236). Each is queued in
// the same transaction as the step it reports, then checked again against the live application before
// it is sent. No email names a referee or repeats an officer's note or the Committee's reason.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Meeting = require('./membership-meeting'),
  Secretary = require('./membership-secretary'),
  Runtime = require('./notification-runtime-policy');
const SITE = 'https://refreshed.muhammadiwelfare.org.au',
  COLLECTION = '_membershipApplicantEmails',
  KINDS = {
    received: 'membership.application-received',
    referee: 'membership.application-referee',
    contact: 'membership.application-contact',
    withdrawn: 'membership.application-withdrawn',
    approved: 'membership.application-approved',
    rejected: 'membership.application-not-approved'
  },
  UNDECIDED = [
    'referral_assistance_required',
    'pending_referral_verification',
    'referral_correction_required',
    'ready_for_approval',
    'pending_approval',
    'in_person_review_required'
  ],
  enabled = () => process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED === 'true',
  iso = (now) => new Date(now).toISOString(),
  ref = (db, id) => db.doc(COLLECTION + '/' + id);
const refused = (referrals) =>
  (referrals || []).some((r) => r.verificationStatus === 'not_verified');
/** Writes only, so it is safe after a transaction's reads. `step` is the application revision. */
function queue(db, tx, { applicationId, kind, step, now = Date.now() }) {
  if (!enabled()) return;
  tx.create(ref(db, `${applicationId}_${kind}_${step}`), {
    applicationId,
    kind,
    state: 'pending',
    attempts: 0,
    nextAttempt: now,
    createdAt: iso(now)
  });
}
/** Sent only when an officer asks, after a missed call, and at most once a day. */
async function requestContact(db, actor, input, { now = Date.now() } = {}) {
  const applicationId = M.validId(input?.applicationId)
    ? input.applicationId
    : M.fail(400, 'Choose a valid application.');
  if (!enabled()) M.fail(409, 'Membership emails are switched off.');
  return db.runTransaction(async (tx) => {
    await Secretary.authority(db, actor, tx);
    const app = (await tx.get(db.doc('membershipApplications/' + applicationId))).data(),
      step = Meeting.sydneyToday(now),
      sent = await tx.get(ref(db, `${applicationId}_contact_${step}`));
    if (outdated('contact', app, now))
      M.fail(409, 'This application no longer needs referees. Refresh the page.');
    if (sent.exists) M.fail(409, 'This applicant has already been emailed today.');
    queue(db, tx, { applicationId, kind: 'contact', step, now });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.applicant_contact_email_requested',
      userId: actor.uid,
      applicationId,
      timestamp: iso(now)
    });
    return { queued: true };
  });
}
/** Why this email no longer matches the application, or null while it still does. */
function outdated(kind, app, now) {
  if (!app) return 'application-missing';
  if (kind === 'received') return UNDECIDED.includes(app.state) ? null : 'application-moved-on';
  if (kind === 'referee')
    return UNDECIDED.includes(app.state) && refused(app.referrals) ? null : 'application-moved-on';
  if (kind === 'contact')
    return UNDECIDED.includes(app.state) && Meeting.refereesNeeded(app) > 0
      ? null
      : 'application-moved-on';
  if (kind === 'withdrawn') return app.state === 'withdrawn' ? null : 'application-moved-on';
  if (kind === 'rejected') return app.state === 'rejected' ? null : 'application-moved-on';
  if (kind !== 'approved' || app.state !== 'approved_pending_payment')
    return 'application-moved-on';
  const fee = app.feeSnapshot;
  // After 30 June the Treasurer reviews the fee for the new year first.
  return fee?.currency === 'AUD' &&
    [fee.totalCents, fee.annualFeeCents, fee.joiningFeeCents].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) &&
    fee.totalCents === fee.annualFeeCents + fee.joiningFeeCents &&
    fee.period?.label &&
    fee.period.endDate >= Meeting.sydneyToday(now)
    ? null
    : 'fee-review-required';
}
const money = (cents) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100),
  greetingName = (profile) =>
    String(profile?.firstName || '')
      .normalize('NFKC')
      .replace(/[^\p{L}\p{M}' -]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
function compose(
  kind,
  app,
  profile,
  { online = process.env.MWA_MEMBERSHIP_STRIPE_ENABLED === 'true' } = {}
) {
  const portal = SITE + '/my-mwa',
    met = Meeting.complete(app.secretaryMeeting),
    subjects = {
      received: 'We have received your MWA membership application',
      referee: 'Your MWA membership application needs another step',
      contact: 'We tried to call you about your MWA membership application',
      withdrawn: 'You have withdrawn your MWA membership application',
      approved: 'Your MWA membership application is approved',
      rejected: 'Your MWA membership application'
    };
  let lines;
  if (kind === 'received') {
    const help = {
      assistance_needed:
        'You asked for help with referees. The Membership Secretary will contact you to arrange a short meeting in person and help you find two members who can support your application.',
      one_known:
        'You named one referee. The Membership Secretary will contact you to arrange a short meeting in person and help you find a second member who can support your application.'
    }[app.referralPathway];
    lines = [
      'Thank you for applying for Ordinary membership. ' +
        (help
          ? help + ' The Executive Committee will then decide.'
          : 'The Membership Secretary will check your referees, and the Executive Committee will then decide.') +
        ' There is nothing to pay now.',
      'You can follow your application in My MWA:\n' + portal
    ];
  } else if (kind === 'referee')
    lines = [
      'We could not confirm one of your referees. Your application is still open. The Membership Secretary will contact you ' +
        (met ? 'to help you' : 'to arrange a short meeting in person and help you') +
        ' with another referee.'
    ];
  else if (kind === 'withdrawn')
    lines = [
      'You have withdrawn your application for MWA membership, so it will not go to the Executive Committee. You are still welcome at our programs, and your My MWA account stays open.',
      'If this was a mistake, or you would like to apply again later, please contact the Membership Secretary.'
    ];
  else if (kind === 'contact') {
    const two = Meeting.refereesNeeded(app) > 1;
    lines = [
      `We tried to call you about your MWA membership application but could not reach you. Your application is still open. It needs ${two ? 'two referees' : 'one more referee'} before the Executive Committee can decide.`,
      'Please reply to this email with a good time to call you.',
      `You are also welcome to come to the MWA centre in person, at 81–89 Clifton Avenue, Kemps Creek NSW 2178. Our officers can help you find ${two ? 'two members' : 'another member'} who can support your application.`
    ];
  } else if (kind === 'approved') {
    const fee = app.feeSnapshot;
    lines = [
      'The Executive Committee has approved your application. Your membership starts once your first payment is confirmed.',
      [
        ...(fee.joiningFeeCents ? ['Joining fee: ' + money(fee.joiningFeeCents)] : []),
        `Annual fee for ${fee.period.label}: ${money(fee.annualFeeCents)}`,
        'Total: ' + money(fee.totalCents)
      ].join('\n'),
      online
        ? `Sign in to My MWA to pay:\n${portal}\n\nTo pay another way, please contact the Membership Secretary.`
        : 'To pay, please contact the Membership Secretary.'
    ];
  } else
    lines = [
      'Thank you for your interest in joining MWA. The Executive Committee has considered your application and has not approved it at this time.',
      'If you would like to discuss this, please reply to this email. You are still welcome at our programs, and your My MWA account stays open.'
    ];
  return {
    subject: subjects[kind],
    body: [
      ['Assalamu Alaikum', greetingName(profile)].filter(Boolean).join(' ') + ',',
      ...lines,
      'Membership Secretary\nMuhammadi Welfare Association'
    ].join('\n\n')
  };
}
/** Everything that must still be true at the moment of sending. */
async function context(db, tx, job, now) {
  const app = (await tx.get(db.doc('membershipApplications/' + job.applicationId))).data(),
    late = outdated(job.kind, app, now);
  if (late) return { reason: late };
  const rule = await Runtime.read(db, KINDS[job.kind], { reader: tx });
  if (
    !rule.enabled ||
    !rule.channels.includes('email') ||
    (rule.enabledAt && Date.parse(job.createdAt) < Date.parse(rule.enabledAt))
  )
    return { reason: 'switched-off' };
  if (!M.validId(app.applicantUid) || !M.validId(app.applicantPersonId))
    return { reason: 'identity-review-required' };
  const person = (await tx.get(db.doc('communityPeople/' + app.applicantPersonId))).data(),
    owner = (await tx.get(db.doc('_communityPersonAccounts/' + app.applicantPersonId))).data(),
    account = (await tx.get(db.doc('_communityAccountLinks/' + app.applicantUid))).data();
  if (
    !person ||
    person.mergedInto ||
    owner?.uid !== app.applicantUid ||
    account?.personId !== app.applicantPersonId ||
    account.status !== 'active' ||
    account.identityAssistancePending === true
  )
    return { reason: 'identity-review-required' };
  const email = M.email(account.verifiedContacts?.email);
  return email
    ? { app, email, uid: app.applicantUid, profile: person.profile }
    : { reason: 'no-email' };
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
async function deliver(
  db,
  id,
  {
    now = Date.now(),
    lookupUser = (uid) => require('firebase-admin/auth').getAuth().getUser(uid),
    send = require('./enquiries-gmail').sendServiceNotice
  } = {}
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
        lease: FieldValue.delete(),
        updatedAt: iso(now)
      });
      return { state: change.state, ...(change.reason ? { reason: change.reason } : {}) };
    });
  try {
    const first = await db.runTransaction((tx) => context(db, tx, job, now));
    if (first.reason) return await finish({ state: 'not-sent', reason: first.reason });
    const user = await lookupUser(first.uid).catch((error) => {
      if (error.code === 'auth/user-not-found') return null;
      throw error;
    });
    // The application, rule and account are read again after the slower sign-in lookup.
    const c = await db.runTransaction((tx) => context(db, tx, job, now));
    if (c.reason) return await finish({ state: 'not-sent', reason: c.reason });
    if (
      !user ||
      user.disabled ||
      user.uid !== c.uid ||
      user.emailVerified !== true ||
      M.email(user.email) !== c.email
    )
      return await finish({ state: 'not-sent', reason: 'verified-account-required' });
    const sent = await send(db, {
      to: c.email,
      ...compose(job.kind, c.app, c.profile),
      key: 'membership-applicant:' + id,
      applicantEmail: id,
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
/** What officers see beside each application: no address, only what happened. */
async function statuses(db, applicationIds) {
  const found = {};
  for (let i = 0; i < applicationIds.length; i += 30) {
    const rows = await db
      .collection(COLLECTION)
      .where('applicationId', 'in', applicationIds.slice(i, i + 30))
      .get();
    for (const doc of rows.docs) {
      const { applicationId, kind, state, reason, createdAt, sentAt } = doc.data();
      (found[applicationId] ||= []).push({
        kind,
        state: ['pending', 'retry', 'sending'].includes(state) ? 'waiting' : state,
        reason: reason || null,
        at: sentAt || createdAt
      });
    }
  }
  for (const rows of Object.values(found)) rows.sort((a, b) => a.at.localeCompare(b.at));
  return found;
}
module.exports = {
  COLLECTION,
  KINDS,
  UNDECIDED,
  enabled,
  requestContact,
  queue,
  refused,
  outdated,
  compose,
  deliver,
  run,
  statuses
};
