'use strict';
const { randomUUID, createHash } = require('node:crypto'),
  Runtime = require('./notification-runtime-policy'),
  Schedule = require('./notification-schedule');
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function process(
  db,
  key,
  ruleId,
  source,
  { notify, sendMail, getHijriOverrides, hijriInfoFor, now } = {}
) {
  const fixedNow = now,
    clock = () => fixedNow ?? Date.now();
  now = clock();
  const ref = db.doc('_bookingNotificationJobs/' + key),
    lease = randomUUID(),
    day = Schedule.local(now).date;
  let claimed = false;
  await db.runTransaction(async (tx) => {
    const previous = await tx.get(ref),
      p = previous.data(),
      rule = await Runtime.read(db, ruleId, { reader: tx });
    if (
      !rule.explicit ||
      !rule.enabled ||
      (p && (!['retry', 'sending'].includes(p.state) || p.leaseUntil > now || p.nextAttempt > now))
    )
      return;
    if (p?.state === 'sending') {
      tx.update(ref, { state: 'attention', leaseUntil: 0, reason: 'delivery-outcome-uncertain' });
      return;
    }
    tx.set(ref, {
      ruleId,
      sourceId: source?.id || null,
      occurrenceOn: day,
      state: 'sending',
      lease,
      leaseUntil: now + 180000,
      nextAttempt: now,
      attempts: (p?.attempts || 0) + 1,
      createdAt: p?.createdAt || new Date(now).toISOString(),
      policyRevision: rule.revision
    });
    claimed = true;
  });
  if (!claimed) return { ignored: true };
  async function finish(state, reason) {
    await db.runTransaction(async (tx) => {
      const p = await tx.get(ref);
      if (p.data()?.lease === lease)
        tx.update(ref, {
          state,
          reason: reason || null,
          leaseUntil: 0,
          nextAttempt: now + 900000,
          completedAt: new Date(now).toISOString()
        });
    });
    return { [state]: true };
  }
  try {
    let rule = await Runtime.read(db, ruleId),
      message,
      event;
    if (source) {
      event = (await db.doc('events/' + source.id).get()).data();
      if (
        !event ||
        event.status !== 'confirmed' ||
        event.startAt !== source.startAt ||
        Date.parse(event.startAt) <= now ||
        !event.contactEmail ||
        !Schedule.due(rule, Schedule.local(Date.parse(event.startAt)).date, { now })
      )
        return finish('suppressed', 'source-changed');
      message = notify.reminderRequester(
        event,
        hijriInfoFor(Schedule.local(Date.parse(event.startAt)).date, await getHijriOverrides())
      );
    } else {
      if (
        !Schedule.due(rule, Schedule.addDays(rule.schedule.startDate, rule.schedule.durationDays), {
          now
        })
      )
        return finish('suppressed', 'schedule-changed');
      const pending = await db
        .collection('events')
        .where('status', '==', 'pending')
        .limit(501)
        .get();
      if (pending.size > 500) return finish('attention', 'digest-requires-pagination');
      if (!pending.size) return finish('suppressed', 'no-pending-bookings');
      message = notify.pendingDigestAdmin(pending.docs.map((d) => d.data()));
    }
    rule = await Runtime.read(db, ruleId);
    const current = (await ref.get()).data();
    if (
      !rule.enabled ||
      !rule.explicit ||
      rule.revision !== current?.policyRevision ||
      current.lease !== lease ||
      current.leaseUntil <= clock()
    )
      return finish('suppressed', 'rule-or-lease-changed');
    if (Schedule.local(clock()).date !== day) return finish('suppressed', 'occurrence-expired');
    if (source) {
      const latest = (await db.doc('events/' + source.id).get()).data();
      if (
        !latest ||
        latest.status !== 'confirmed' ||
        latest.startAt !== source.startAt ||
        latest.contactEmail !== event.contactEmail ||
        Date.parse(latest.startAt) <= clock()
      )
        return finish('suppressed', 'source-changed');
    }
    const result = await sendMail(message);
    if (result.suppressed) return finish('suppressed', 'rule-disabled');
    if (result.sent) {
      if (source && rule.schedule.frequency === 'once' && rule.schedule.offsetDays === 2)
        await db
          .doc('events/' + source.id)
          .update({ reminderSentFor: Schedule.local(Date.parse(source.startAt)).date });
      return finish('sent');
    }
    return finish(
      ['not-configured', 'invalid-configuration'].includes(result.reason) ? 'retry' : 'attention',
      result.reason || 'delivery-outcome-needs-review'
    );
  } catch {
    return finish('attention', 'source-or-delivery-needs-review');
  }
}
async function run(db, options = {}) {
  const now = options.now ?? Date.now(),
    day = Schedule.local(now).date,
    reminder = await Runtime.read(db, 'booking.reminder'),
    digest = await Runtime.read(db, 'booking.pending-digest'),
    results = [];
  if (reminder.explicit && reminder.enabled) {
    const rows = await db
      .collection('events')
      .where('startAt', '>=', new Date(now).toISOString())
      .where(
        'startAt',
        '<',
        new Date(now + (reminder.schedule.offsetDays + 2) * 86400000).toISOString()
      )
      .orderBy('startAt')
      .limit(501)
      .get();
    if (rows.size > 500)
      throw Object.assign(Error('Configured booking reminders require pagination.'), {
        status: 422
      });
    for (const d of rows.docs) {
      const e = d.data(),
        anchor = Schedule.local(Date.parse(e.startAt)).date;
      if (e.status !== 'confirmed' || !e.contactEmail || !Schedule.due(reminder, anchor, { now }))
        continue;
      if (e.reminderSentFor === anchor && anchor === Schedule.addDays(day, 2)) continue;
      results.push(
        await process(
          db,
          hash(['booking.reminder', d.id, e.startAt, day]),
          'booking.reminder',
          { id: d.id, startAt: e.startAt },
          options
        )
      );
    }
  }
  if (
    digest.explicit &&
    digest.enabled &&
    Schedule.due(
      digest,
      Schedule.addDays(digest.schedule.startDate, digest.schedule.durationDays),
      { now }
    )
  )
    results.push(
      await process(
        db,
        hash(['booking.pending-digest', day]),
        'booking.pending-digest',
        null,
        options
      )
    );
  return { processed: results.length };
}
module.exports = { run, process };
