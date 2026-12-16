'use strict';
// Invites existing members to register for My MWA and reclaim their membership (#204, D14). Email
// only. The Secretary or President confirms every send, reminders included, for exactly the people
// shown; each person is checked again immediately before their email goes out.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Access = require('./membership-secretary'),
  Receipts = require('./membership-receipts'),
  Fee = require('./membership-fees-model'),
  { problemRef } = require('./membership-fee-follow-up');
const SITE = 'https://refreshed.muhammadiwelfare.org.au',
  CURRENT = ['approved', 'active', 'suspended'],
  RESULTS = ['spoke', 'no-answer', 'will-register', 'declined', 'wrong-number', 'do-not-call'],
  KINDS = ['pilot', 'invite', 'reminder'],
  WAIT = 14 * 24 * 60 * 60000,
  REMINDERS = 2,
  PILOT = 15,
  MAX_SEND = 300,
  MAX = 2000,
  iso = (now) => new Date(now).toISOString(),
  emailRef = (db, membershipId, round) =>
    db.doc('_membershipInvitationEmails/' + M.hash([membershipId, round])),
  name = (p) => [p?.profile?.firstName, p?.profile?.lastName].filter(Boolean).join(' ');
// Inviting someone who could not then reclaim would only send them to the Secretary.
const sending = () =>
  process.env.MWA_MEMBERSHIP_INVITATIONS_ENABLED === 'true' &&
  process.env.MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED === 'true';
async function senders(db, actor, tx) {
  if (!['secretary', 'president'].includes(await Access.authority(db, actor, tx)))
    M.fail(403, 'Only the Membership Secretary or President can send invitations.');
}
/** Where an invitation can go now, or why it cannot. */
async function destination(db, member, person) {
  if (!member || !CURRENT.includes(member.status)) return { reason: 'not-a-current-member' };
  if (!person || person.mergedInto) return { reason: 'identity-review-required' };
  const [owner, twins] = await Promise.all([
    db.doc('_communityPersonAccounts/' + member.personId).get(),
    db.collection('memberships').where('personId', '==', member.personId).limit(2).get()
  ]);
  if (owner.exists) return { reason: 'has-account' };
  if (twins.size > 1) return { reason: 'identity-review-required' };
  const contact = await Receipts.memberEmail(db, (doc) => doc.get(), member.personId, person);
  if (!contact.email) return { reason: contact.reason };
  if ((await problemRef(db, contact.email).get()).exists) return { reason: 'undeliverable' };
  return { email: contact.email };
}
/** What happens next for one member. `emails` holds one entry per round. */
function progress({ reason, emails, calls, now }) {
  if (reason === 'has-account') return { state: 'joined' };
  const waiting = emails.find((e) => ['pending', 'retry', 'sending'].includes(e.state)),
    // An uncertain email may have arrived, so it counts as sent and is never repeated.
    last = emails
      .filter((e) => ['sent', 'attention'].includes(e.state))
      .sort((a, b) => a.round - b.round)
      .at(-1);
  if (calls.some((c) => c.result === 'declined')) return { state: 'declined' };
  if (waiting) return { state: 'sending', round: waiting.round };
  if (reason) return { state: 'cannot-email', phone: reason !== 'identity-review-required' };
  if (!last) return { state: 'ready', round: 0 };
  const due = Date.parse(last.completedAt) + WAIT <= now;
  if (!due) return { state: 'invited' };
  return last.round < REMINDERS
    ? { state: 'reminder-due', round: last.round + 1 }
    : { state: 'no-response', phone: true };
}
async function byMember(db, collection) {
  const rows = new Map();
  for (const doc of (await db.collection(collection).get()).docs) {
    const v = doc.data();
    if (!rows.has(v.membershipId)) rows.set(v.membershipId, []);
    rows.get(v.membershipId).push(v);
  }
  return rows;
}
async function overview(db, now) {
  const [members, emails, calls] = await Promise.all([
    db
      .collection('memberships')
      .where('status', 'in', CURRENT)
      .limit(MAX + 1)
      .get(),
    byMember(db, '_membershipInvitationEmails'),
    byMember(db, '_membershipInvitationCalls')
  ]);
  if (members.size > MAX)
    M.fail(422, 'There are too many members to check at once. No partial list was shown.');
  async function row(doc) {
    const member = doc.data(),
      person = M.validId(member.personId)
        ? (await db.doc('communityPeople/' + member.personId).get()).data()
        : null,
      to = await destination(db, member, person),
      mobile = M.mobile(person?.profile?.mobile),
      holders = mobile
        ? (await db.doc('_communityContactIndex/' + M.hash(['mobile', mobile])).get()).data()
            ?.personIds || []
        : [],
      sent = emails.get(doc.id) || [],
      history = (calls.get(doc.id) || []).sort(
        (a, b) => b.calledOn.localeCompare(a.calledOn) || b.recordedAt.localeCompare(a.recordedAt)
      );
    return {
      membershipId: doc.id,
      membershipNumber: member.membershipNumber || '',
      name: name(person) || 'Name needs review',
      ...progress({ reason: to.reason, emails: sent, calls: history, now }),
      emailIssue: to.reason && to.reason !== 'has-account' ? to.reason : null,
      mobileIssue: !mobile
        ? 'no-mobile'
        : holders.some((id) => id !== member.personId)
          ? 'shared-mobile'
          : null,
      recordedMobile: person?.profile?.mobile || '',
      uncertain: sent.some((e) => e.state === 'attention'),
      calls: history.slice(0, 10).map(({ calledOn, result }) => ({ calledOn, result }))
    };
  }
  const items = [];
  for (let i = 0; i < members.docs.length; i += 20)
    items.push(...(await Promise.all(members.docs.slice(i, i + 20).map(row))));
  // The same name twice may be one person imported twice, so the Secretary checks before inviting.
  const names = new Map(),
    key = (i) => i.name.trim().toLowerCase();
  for (const i of items) names.set(key(i), (names.get(key(i)) || 0) + 1);
  for (const i of items) i.sameName = names.get(key(i)) > 1;
  return items.sort(
    (a, b) => a.name.localeCompare(b.name) || a.membershipId.localeCompare(b.membershipId)
  );
}
const pilots = (db) =>
  db.collection('_membershipInvitationBatches').where('kind', '==', 'pilot').limit(1);
async function list(db, actor, { now = Date.now() } = {}) {
  await Access.authority(db, actor);
  const [items, pilot] = await Promise.all([overview(db, now), pilots(db).get()]),
    // Authority is checked again in case it was withdrawn while the list was being read.
    office = await Access.authority(db, actor);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.invitations_viewed',
    userId: actor.uid,
    count: items.length,
    timestamp: iso(now)
  });
  return {
    enabled: sending(),
    canSend: ['secretary', 'president'].includes(office),
    canCall: office === 'secretary',
    pilotDone: !pilot.empty,
    pilotLimit: PILOT,
    sendLimit: MAX_SEND,
    today: Fee.sydneyDate(now),
    // The number is shown only where a call is needed.
    items: items.map(({ recordedMobile, ...i }) => ({
      ...i,
      mobile: i.phone ? recordedMobile : null
    }))
  };
}
/** Queues one confirmed send. The people must be exactly those the officer was shown. */
async function confirm(db, actor, input, { now = Date.now() } = {}) {
  await senders(db, actor);
  if (!sending()) M.fail(503, 'Sending invitations is not switched on.');
  const ids = input?.membershipIds,
    kind = input?.kind;
  if (
    !KINDS.includes(kind) ||
    !M.validId(input.requestId) ||
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every(M.validId) ||
    new Set(ids).size !== ids.length ||
    input.count !== ids.length ||
    input.confirmed !== true
  )
    M.fail(400, 'Check the list and the number of people, then confirm.');
  if (ids.length > (kind === 'pilot' ? PILOT : MAX_SEND))
    M.fail(
      400,
      kind === 'pilot' ? `Choose up to ${PILOT} people.` : `Send up to ${MAX_SEND} at a time.`
    );
  const batch = db.doc('_membershipInvitationBatches/' + M.hash([actor.uid, input.requestId])),
    fingerprint = M.hash([kind, ...[...ids].sort()]),
    replay = (old) =>
      old.fingerprint === fingerprint
        ? { queued: old.count, replayed: true }
        : M.fail(409, 'This send was already confirmed for other people. Reload the list.'),
    earlier = (await batch.get()).data();
  if (earlier) return replay(earlier);
  const wanted = kind === 'reminder' ? 'reminder-due' : 'ready',
    rounds = new Map(
      (await overview(db, now))
        .filter((i) => i.state === wanted)
        .map((i) => [i.membershipId, i.round])
    );
  if (ids.some((id) => !rounds.has(id)))
    M.fail(
      409,
      'The list changed since you opened it. Nothing was sent. Reload and check it again.'
    );
  return db.runTransaction(async (tx) => {
    await senders(db, actor, tx);
    const refs = ids.map((id) => emailRef(db, id, rounds.get(id))),
      [old, pilot, emails] = await Promise.all([
        tx.get(batch),
        tx.get(pilots(db)),
        tx.getAll(...refs)
      ]);
    if (old.exists) return replay(old.data());
    if (kind === 'pilot' && !pilot.empty) M.fail(409, 'The pilot group was already invited.');
    if (kind !== 'pilot' && pilot.empty) M.fail(409, 'Invite a small pilot group first.');
    // An email that never left may be confirmed again; anything else was already sent or queued.
    if (emails.some((e) => e.exists && e.data().state !== 'not-sent'))
      M.fail(409, 'Someone else just sent these. Nothing was sent twice. Reload the list.');
    for (const [i, ref] of refs.entries())
      tx.set(ref, {
        membershipId: ids[i],
        round: rounds.get(ids[i]),
        batchId: batch.id,
        state: 'pending',
        attempts: 0,
        nextAttempt: now,
        createdAt: iso(now)
      });
    tx.create(batch, {
      kind,
      fingerprint,
      count: ids.length,
      confirmedBy: actor.uid,
      confirmedAt: iso(now)
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.invitations_confirmed',
      userId: actor.uid,
      kind,
      count: ids.length,
      batchId: batch.id,
      timestamp: iso(now)
    });
    return { queued: ids.length, replayed: false };
  });
}
async function recordCall(db, actor, input, { now = Date.now() } = {}) {
  const id = input?.membershipId;
  if (!M.validId(id) || !M.validId(input.requestId) || !RESULTS.includes(input.result))
    M.fail(400, 'Choose the member and the result of the call.');
  if (!require('./membership-meeting').validDate(input.calledOn, now))
    M.fail(400, 'Enter the date of the call. It cannot be in the future.');
  const ref = db.doc('_membershipInvitationCalls/' + M.hash([actor.uid, input.requestId]));
  return db.runTransaction(async (tx) => {
    if ((await Access.authority(db, actor, tx)) !== 'secretary')
      M.fail(403, 'Only the Membership Secretary can update this list.');
    const [old, member] = await Promise.all([tx.get(ref), tx.get(db.doc('memberships/' + id))]);
    if (old.exists) {
      const o = old.data();
      if (o.membershipId !== id || o.result !== input.result || o.calledOn !== input.calledOn)
        M.fail(409, 'This call was already recorded differently. Reload the list.');
      return { recorded: true, replayed: true };
    }
    if (!CURRENT.includes(member.data()?.status))
      M.fail(409, 'This membership changed. Reload the list.');
    tx.create(ref, {
      membershipId: id,
      calledOn: input.calledOn,
      result: input.result,
      recordedBy: actor.uid,
      recordedAt: iso(now)
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.invitation_call_recorded',
      userId: actor.uid,
      membershipId: id,
      result: input.result,
      timestamp: iso(now)
    });
    return { recorded: true, replayed: false };
  });
}
/** Gives no membership details, in case the address is out of date. */
function message(person, round) {
  const first = person.profile?.preferredName || person.profile?.firstName || 'member';
  return {
    subject: (round ? 'Reminder: c' : 'C') + 'onnect your MWA membership online',
    body: [
      `Dear ${first},`,
      round
        ? 'We recently invited you to connect your existing MWA membership to My MWA, our online members’ area. We have not seen it connected yet.'
        : 'MWA now has an online members’ area called My MWA. You are invited to register and connect your existing membership to it.',
      'How to connect your membership:\n' +
        `1. Go to ${SITE}/my-mwa\n` +
        '2. Create your account with your own name, email and mobile. If you can, use this email address and the mobile number MWA has for you.\n' +
        '3. Verify both your email and your mobile.\n' +
        '4. When My MWA asks “Is this your membership?”, confirm it.',
      'Your membership number, join date and standing stay the same, and there is nothing to pay to connect it. Each adult needs their own email and mobile.',
      'If your details have changed or your membership is not shown, choose “Already an MWA member?” in My MWA and the Membership Secretary will help. If you have already asked the Secretary, you do not need to do anything else.',
      'If you would rather not go online, reply to this email or contact the Membership Secretary. Your membership continues either way.',
      'MWA will never ask for your password, verification codes or card details by email or phone.',
      'Muhammadi Welfare Association'
    ].join('\n\n')
  };
}
async function deliver(
  db,
  id,
  { now = Date.now(), send = require('./enquiries-gmail').sendServiceNotice } = {}
) {
  const ref = db.doc('_membershipInvitationEmails/' + id),
    job = await db.runTransaction(async (tx) => {
      const v = (await tx.get(ref)).data();
      if (!v || !['pending', 'retry', 'sending'].includes(v.state) || !(v.nextAttempt <= now))
        return null;
      const change = {
        state: 'sending',
        lease: randomUUID(),
        nextAttempt: now + 180000,
        attempts: v.attempts + 1
      };
      tx.update(ref, change);
      return { ...v, ...change };
    });
  if (!job) return { ignored: true };
  const finish = (change) =>
    db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.lease !== job.lease) return;
      tx.update(ref, {
        lease: FieldValue.delete(),
        nextAttempt: FieldValue.delete(),
        completedAt: iso(now),
        ...change
      });
    });
  try {
    const member = (await db.doc('memberships/' + job.membershipId).get()).data(),
      person = M.validId(member?.personId)
        ? (await db.doc('communityPeople/' + member.personId).get()).data()
        : null,
      to = await destination(db, member, person),
      calls = await db
        .collection('_membershipInvitationCalls')
        .where('membershipId', '==', job.membershipId)
        .get(),
      reason = calls.docs.some((d) => d.data().result === 'declined') ? 'declined' : to.reason;
    if (reason) {
      await finish({ state: 'not-sent', reason });
      return { sent: false, reason };
    }
    await send(db, {
      to: to.email,
      ...message(person, job.round),
      key: 'membership-invitation:' + id,
      service: 'membership'
    });
    await finish({ state: 'sent' });
    return { sent: true };
  } catch (error) {
    // An uncertain send is never repeated blindly; the Secretary checks the sent mail.
    await finish(
      error.deliveryUncertain
        ? { state: 'attention', reason: 'delivery-uncertain' }
        : job.attempts >= 5
          ? { state: 'not-sent', reason: 'could-not-send' }
          : { state: 'retry', nextAttempt: now + 60000 * 2 ** job.attempts }
    );
    return { delayed: true };
  }
}
async function run(db, options = {}) {
  if (!sending()) return { disabled: true };
  const now = options.now ?? Date.now(),
    rows = await db
      .collection('_membershipInvitationEmails')
      .where('nextAttempt', '<=', now)
      .orderBy('nextAttempt')
      .limit(20)
      .get();
  for (const doc of rows.docs) await deliver(db, doc.id, { ...options, now });
  return { processed: rows.size };
}
module.exports = { progress, message, list, confirm, recordCall, deliver, run };
