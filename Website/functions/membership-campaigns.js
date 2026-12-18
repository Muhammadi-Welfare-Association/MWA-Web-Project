'use strict';
// Membership Drive campaigns (#284, B7 part 2, D14, D15). The Secretary prepares a list and sees
// who would be emailed; the Secretary or President confirms that exact list. Each person is
// checked again immediately before their email goes out.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomBytes, randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Store = require('./community-store'),
  Access = require('./membership-secretary'),
  Directory = require('./community-directory'),
  DirectoryModel = require('./community-directory-model'),
  Drive = require('./membership-drive'),
  Fee = require('./membership-fees-model'),
  Model = require('./membership-campaign-model'),
  { problemRef } = require('./membership-fee-follow-up');
const SENDS = '_membershipDriveSends',
  ROUNDS = ['invite', 'reminder'],
  MAX_CAMPAIGNS = 500,
  MAX_SENDS = 20000,
  iso = (now) => new Date(now).toISOString(),
  // Plain reads where no transaction is needed.
  reader = { get: (ref) => ref.get() },
  campaignRef = (db, id) => db.doc('membershipCampaigns/' + id),
  sendId = (campaignId, personId, round) => M.hash([campaignId, personId, round]),
  name = (p) => [p?.firstName, p?.lastName].filter(Boolean).join(' '),
  sending = () =>
    process.env.MWA_MEMBERSHIP_DRIVE_SENDING_ENABLED === 'true' &&
    process.env.MWA_MEMBERSHIP_DRIVE_ENABLED === 'true';
async function office(db, actor, tx) {
  await Store.requireAccess(db, actor, ['membership-drive'], tx);
  return Access.authority(db, actor, tx);
}
async function secretary(db, actor, tx) {
  if ((await office(db, actor, tx)) !== 'secretary')
    M.fail(403, 'Only the Membership Secretary can prepare a campaign.');
}
async function senders(db, actor, tx) {
  if (!['secretary', 'president'].includes(await office(db, actor, tx)))
    M.fail(403, 'Only the Membership Secretary or President can send invitations.');
}
async function role(db, actor) {
  try {
    return await office(db, actor);
  } catch (e) {
    if (e.status === 403) return null;
    throw e;
  }
}
async function seenBy(db, actor) {
  const current = await Store.requireAccess(db, actor, ['membership-drive']);
  return DirectoryModel.access(current.modules);
}
async function all(query, max, what) {
  const rows = await query.limit(max + 1).get();
  if (rows.size > max)
    M.fail(422, `There are too many ${what} to count here. No partial figures were returned.`);
  return rows.docs.map((d) => ({ ...d.data(), id: d.id }));
}
/** Earlier sends to this person, or to the same address under another record. */
async function sendsTo(db, personId, email) {
  const at = db.collection(SENDS),
    found = await Promise.all([
      at.where('personId', '==', personId).get(),
      ...(email ? [at.where('emailKey', '==', M.hash(['email', email])).get()] : [])
    ]);
  return [
    ...new Map(found.flatMap((r) => r.docs.map((d) => [d.id, { ...d.data(), id: d.id }]))).values()
  ];
}
/** Whether one person may get this round now: { email, profile } or { reason }. */
async function check(db, personId, { round, campaignId, contacts, now, except, waiting = true }) {
  const to = await Drive.emailable(db, reader, personId, { contacts, now });
  if (to.reason) return to;
  if ((await problemRef(db, to.email).get()).exists) return { reason: 'undeliverable' };
  const sends = await sendsTo(db, personId, to.email),
    reason =
      round === 'reminder'
        ? Model.reminderReason(sends, { campaignId, now, stage: to.stage, except })
        : Model.invitedRecently(sends, { now, except, waiting })
          ? 'sent-recently'
          : null;
  return reason ? { reason } : to;
}
async function assess(db, ids, options) {
  const contacts = await Drive.canonicalContacts(db, reader),
    results = [];
  for (let i = 0; i < ids.length; i += 20)
    results.push(
      ...(await Promise.all(
        ids.slice(i, i + 20).map(async (personId) => ({
          personId,
          ...(await check(db, personId, { ...options, contacts }))
        }))
      ))
    );
  return results;
}
async function choose(db, f, seen, now) {
  const people = (await Directory.load(db, { now })).map((p) => DirectoryModel.project(p, seen)),
    ids = Model.matched(people, f, Fee.sydneyDate(now)).map((p) => p.personId);
  return assess(db, ids, { round: 'invite', now });
}
function ready(results) {
  const going = results.filter((r) => !r.reason);
  if (!going.length) M.fail(409, 'Nobody on this list can be emailed, so nothing was prepared.');
  if (going.length > Model.RULES.maxRecipients)
    M.fail(
      409,
      `This would email ${going.length} people. Narrow the filters to ${Model.RULES.maxRecipients} or fewer for each campaign.`
    );
  return { recipients: going.map((r) => r.personId), counts: Model.tally(results) };
}
const audit = (db, tx, actor, action, now, extra) =>
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.campaign_' + action,
    userId: actor.uid,
    ...extra,
    timestamp: iso(now)
  });
async function preview(db, actor, input, { now = Date.now() } = {}) {
  await secretary(db, actor);
  const seen = await seenBy(db, actor),
    f = Model.filters(input?.filters, seen),
    results = await choose(db, f, seen, now),
    counts = Model.tally(results);
  await db.runTransaction(async (tx) =>
    audit(db, tx, actor, 'previewed', now, { filters: f, ...counts })
  );
  return { ...counts, max: Model.RULES.maxRecipients, asOf: iso(now) };
}
/** Saves the list for confirmation. Nothing is sent. */
async function prepare(db, actor, input, { now = Date.now() } = {}) {
  await secretary(db, actor);
  if (!M.validId(input?.requestId)) M.fail(400, 'Reload the page and prepare the campaign again.');
  const seen = await seenBy(db, actor),
    wanted = Model.clean(input, seen),
    id = M.hash([actor.uid, input.requestId]),
    fingerprint = M.hash([wanted.name, JSON.stringify(wanted.filters)]),
    ref = campaignRef(db, id),
    replay = (old) =>
      old.fingerprint === fingerprint
        ? { id, ...old.invite.counts, replayed: true }
        : M.fail(409, 'This campaign was already prepared differently. Reload the page.'),
    earlier = (await ref.get()).data();
  if (earlier) return replay(earlier);
  const list = ready(await choose(db, wanted.filters, seen, now));
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    const old = (await tx.get(ref)).data();
    if (old) return replay(old);
    tx.create(ref, {
      ...wanted,
      fingerprint,
      createdBy: actor.uid,
      createdAt: iso(now),
      confirmedAt: null,
      invite: { state: 'prepared', ...list, preparedBy: actor.uid, preparedAt: iso(now) }
    });
    audit(db, tx, actor, 'prepared', now, { campaignId: id, round: 'invite', ...list.counts });
    return { id, ...list.counts, replayed: false };
  });
}
async function reminder(db, actor, input, { now = Date.now() } = {}) {
  await secretary(db, actor);
  if (!M.validId(input?.campaignId)) M.fail(400, 'Choose a campaign.');
  const ref = campaignRef(db, input.campaignId),
    usable = (c) => {
      if (c?.invite?.state !== 'confirmed')
        M.fail(409, 'Send the invitations before preparing a reminder.');
      if (c.reminder?.state === 'confirmed')
        M.fail(409, 'The reminder for this campaign was already confirmed.');
      return c;
    },
    c = usable((await ref.get()).data()),
    list = ready(
      await assess(db, c.invite.recipients, {
        round: 'reminder',
        campaignId: input.campaignId,
        now
      })
    );
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    usable((await tx.get(ref)).data());
    tx.update(ref, {
      reminder: { state: 'prepared', ...list, preparedBy: actor.uid, preparedAt: iso(now) }
    });
    audit(db, tx, actor, 'prepared', now, {
      campaignId: ref.id,
      round: 'reminder',
      ...list.counts
    });
    return { id: ref.id, ...list.counts };
  });
}
/** Queues exactly the prepared list. The count and time shown must be the ones confirmed. */
async function confirm(db, actor, input, { now = Date.now() } = {}) {
  await senders(db, actor);
  if (!sending()) M.fail(503, 'Sending invitations is not switched on.');
  const { campaignId, round, count, preparedAt } = input || {};
  if (!M.validId(campaignId) || !ROUNDS.includes(round) || input.confirmed !== true)
    M.fail(400, 'Check the list and the number of people, then confirm.');
  const ref = campaignRef(db, campaignId);
  return db.runTransaction(async (tx) => {
    await senders(db, actor, tx);
    const list = (await tx.get(ref)).data()?.[round];
    if (
      !list ||
      list.state === 'cancelled' ||
      list.preparedAt !== preparedAt ||
      list.recipients.length !== count
    )
      M.fail(409, 'The list changed since you opened it. Nothing was sent. Reload and check it.');
    if (list.state === 'confirmed') return { queued: count, replayed: true };
    if (now - Date.parse(list.preparedAt) > Model.RULES.preparedFor)
      M.fail(409, 'This list was prepared more than 7 days ago. Prepare it again first.');
    for (const personId of list.recipients)
      tx.create(db.doc(`${SENDS}/${sendId(campaignId, personId, round)}`), {
        campaignId,
        personId,
        round,
        state: 'pending',
        attempts: 0,
        nextAttempt: now,
        createdAt: iso(now)
      });
    tx.update(ref, {
      [round + '.state']: 'confirmed',
      [round + '.confirmedBy']: actor.uid,
      [round + '.confirmedAt']: iso(now),
      ...(round === 'invite' ? { confirmedAt: iso(now) } : {})
    });
    audit(db, tx, actor, 'confirmed', now, { campaignId, round, count });
    return { queued: count, replayed: false };
  });
}
/** Drops a prepared list that was never confirmed. */
async function cancel(db, actor, input, { now = Date.now() } = {}) {
  await secretary(db, actor);
  if (!M.validId(input?.campaignId) || !ROUNDS.includes(input.round))
    M.fail(400, 'Choose a campaign.');
  const ref = campaignRef(db, input.campaignId);
  return db.runTransaction(async (tx) => {
    await secretary(db, actor, tx);
    const list = (await tx.get(ref)).data()?.[input.round];
    if (list?.state === 'cancelled') return { cancelled: true };
    if (list?.state !== 'prepared') M.fail(409, 'This was already confirmed. Reload the page.');
    tx.update(ref, { [input.round + '.state']: 'cancelled' });
    audit(db, tx, actor, 'cancelled', now, { campaignId: ref.id, round: input.round });
    return { cancelled: true };
  });
}
async function list(db, actor, { now = Date.now() } = {}) {
  const seen = await seenBy(db, actor),
    who = await role(db, actor),
    canPrepare = who === 'secretary',
    canSend = ['secretary', 'president'].includes(who),
    [campaigns, people] = await Promise.all([
      all(db.collection('membershipCampaigns'), MAX_CAMPAIGNS, 'campaigns'),
      canSend ? all(db.collection('communityPeople'), 5000, 'community people') : []
    ]),
    profiles = new Map(people.map((p) => [p.id, p.profile])),
    round = (v) =>
      v && {
        state: v.state,
        ...v.counts,
        preparedAt: v.preparedAt,
        confirmedAt: v.confirmedAt || null,
        expired: v.state === 'prepared' && now - Date.parse(v.preparedAt) > Model.RULES.preparedFor,
        // Names only for the officers who confirm the send.
        ...(canSend && v.state === 'prepared'
          ? { names: v.recipients.map((id) => name(profiles.get(id)) || 'Name not recorded') }
          : {})
      },
    suburbs = new Map();
  for (const p of people) {
    const s = p.mergedInto ? '' : (p.profile?.suburb || '').trim();
    if (s && !suburbs.has(s.toLowerCase())) suburbs.set(s.toLowerCase(), s);
  }
  await db.runTransaction(async (tx) =>
    audit(db, tx, actor, 'list_viewed', now, { count: campaigns.length })
  );
  return {
    sendingEnabled: sending(),
    canPrepare,
    canSend,
    max: Model.RULES.maxRecipients,
    reasons: Model.REASONS,
    options: {
      suburbs: [...suburbs.values()].sort((a, b) => a.localeCompare(b, 'en-AU')),
      engagement: seen.engagement.map((id) => ({
        id,
        label: DirectoryModel.ENGAGEMENT[id].label
      })),
      membership: seen.membership
        ? Model.AUDIENCE.map((id) => ({ id, label: DirectoryModel.MEMBERSHIP[id] }))
        : []
    },
    items: campaigns
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((c) => ({
        id: c.id,
        name: c.name,
        filters: c.filters,
        createdAt: c.createdAt,
        invite: round(c.invite),
        reminder: round(c.reminder) || null
      }))
  };
}
/** Recruitment figures and campaign results: counts only, never names. */
async function report(db, actor, { now = Date.now() } = {}) {
  const drive = await Drive.report(db, actor, { now }),
    [campaigns, sends, applications, people, problems] = await Promise.all([
      all(db.collection('membershipCampaigns'), MAX_CAMPAIGNS, 'campaigns'),
      all(db.collection(SENDS), MAX_SENDS, 'invitations'),
      all(db.collection('membershipApplications'), MAX_SENDS, 'applications'),
      all(db.collection('communityPeople'), 5000, 'community people'),
      all(db.collection('_membershipEmailProblems'), MAX_SENDS, 'returned emails')
    ]),
    merged = new Map(people.filter((p) => p.mergedInto).map((p) => [p.id, p.mergedInto])),
    returned = new Map(problems.map((p) => [p.id, p.at])),
    canonical = (id) => {
      for (let i = 0; i < 10 && merged.has(id); i++) id = merged.get(id);
      return id;
    };
  return {
    ...drive,
    ...Model.results({
      campaigns: campaigns
        .filter((c) => c.confirmedAt)
        .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt)),
      sends: sends.map((s) => ({
        ...s,
        returned: !!s.sentAt && returned.get(s.emailKey) >= s.sentAt
      })),
      applications,
      canonical
    })
  };
}
async function deliver(
  db,
  id,
  { now = Date.now(), contacts, send = require('./enquiries-gmail').sendServiceNotice } = {}
) {
  const ref = db.doc(`${SENDS}/${id}`),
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
      const current = (await tx.get(ref)).data();
      if (current?.lease !== job.lease) return;
      const sent = change.state === 'sent',
        pre = sent ? await Drive.consentReads(db, tx, job.personId, now) : null;
      tx.update(ref, {
        lease: FieldValue.delete(),
        nextAttempt: FieldValue.delete(),
        completedAt: iso(now),
        ...(sent ? { sentAt: iso(now) } : {}),
        ...change
      });
      if (sent && job.round === 'invite')
        Drive.applyInvited(db, tx, job.personId, pre, { sendId: id, now });
    });
  try {
    const to = await check(db, job.personId, {
      round: job.round,
      campaignId: job.campaignId,
      contacts: contacts || (await Drive.canonicalContacts(db, reader)),
      now,
      except: id,
      waiting: false
    });
    if (to.reason) {
      await finish({ state: 'not-sent', reason: to.reason });
      return { sent: false, reason: to.reason };
    }
    // Only a fingerprint of the private link is kept. Links from earlier attempts keep working.
    const token = randomBytes(32).toString('base64url');
    await db
      .doc('_membershipUnsubscribe/' + M.hash(['unsubscribe', token]))
      .create({ sendId: id, personId: job.personId, createdAt: iso(now) });
    await ref.update({ emailKey: M.hash(['email', to.email]) });
    await send(db, {
      to: to.email,
      ...Model.message(to.profile, job.round, token),
      key: 'membership-drive:' + id,
      service: 'membership',
      unsubscribeUrl: Model.UNSUBSCRIBE + token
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
      .collection(SENDS)
      .where('nextAttempt', '<=', now)
      .orderBy('nextAttempt')
      .limit(20)
      .get();
  if (rows.empty) return { processed: 0 };
  const contacts = await Drive.canonicalContacts(db, reader);
  for (const doc of rows.docs) await deliver(db, doc.id, { ...options, now, contacts });
  return { processed: rows.size };
}
module.exports = { preview, prepare, reminder, confirm, cancel, list, report, deliver, run };
