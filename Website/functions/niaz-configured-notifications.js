'use strict';
const Runtime = require('./notification-runtime-policy'),
  Schedule = require('./notification-schedule'),
  M = require('./niaz-model');
const ids = {
  'seven-day': 'niaz.coordinator-reminder',
  'three-day': 'niaz.sponsor-followup',
  decision: 'niaz.approval',
  eoi: 'niaz.eoi-alert'
};
async function policy(db, kind, { reader, config = {} } = {}) {
  const id = ids[kind];
  return id
    ? Runtime.read(db, id, {
        reader,
        fallback:
          config.notificationEnabled === true &&
          (kind !== 'three-day' || config.threeDayFollowup === true),
        legacyEnabledAt: config.enabledAt
      })
    : null;
}
async function allowed(db, job, config, { reader, now = Date.now() } = {}) {
  const rule = await policy(db, job.kind, { reader, config });
  if (!rule || !rule.explicit) return true;
  if (!config.notificationEnabled || !rule.enabled) return false;
  if (rule.enabledAt && Date.parse(job.createdAt || '') < Date.parse(rule.enabledAt)) return false;
  if (job.kind === 'decision' || job.kind === 'eoi') return true;
  if (
    !job.notificationId ||
    job.notificationId !== rule.id ||
    job.policyRevision !== rule.revision ||
    job.occurrenceOn !== Schedule.local(now).date
  )
    return false;
  return Schedule.due(rule, Schedule.local(Date.parse(job.eventStartAt)).date, { now });
}
async function prepare(db, time, config) {
  const entries = await Promise.all(
    ['seven-day', 'three-day'].map(async (kind) => ({
      kind,
      rule: await policy(db, kind, { config })
    }))
  );
  if (!entries.some((e) => e.rule.explicit)) return null;
  if (!config.notificationEnabled) return { disabled: true };
  const lead = Math.max(
      ...entries.filter((e) => e.rule.enabled).map((e) => e.rule.schedule?.offsetDays || 0),
      0
    ),
    events = await db
      .collection('events')
      .where('startAt', '>=', new Date(time.getTime() - 86400000).toISOString())
      .where('startAt', '<', new Date(time.getTime() + (lead + 2) * 86400000).toISOString())
      .orderBy('startAt')
      .limit(501)
      .get();
  if (events.size > 500)
    throw M.fault(
      413,
      'Configured reminder scan requires a paginated review; no partial scan was queued.'
    );
  let queued = 0;
  for (const event of events.docs) {
    if (!M.eligible(event.data(), event.id)) continue;
    for (const { kind, rule } of entries) {
      if (!rule.enabled || (kind === 'three-day' && !config.threeDayFollowup && !rule.explicit))
        continue;
      const day = Schedule.local(time).date,
        when = Schedule.local(Date.parse(event.data().startAt)).date;
      if (
        rule.explicit
          ? !Schedule.due(rule, when, { now: time.getTime() })
          : !M.dueNotices(event.data(), time, config.threeDayFollowup).includes(kind)
      )
        continue;
      const legacyKey = M.hash('reminder:' + kind + ':' + event.id + ':' + event.data().startAt),
        key = rule.explicit
          ? M.hash(JSON.stringify(['configured', rule.id, event.id, event.data().startAt, day]))
          : legacyKey,
        ref = db.doc('_niazOutbox/' + key);
      const added = await db.runTransaction(async (tx) => {
        const current = await tx.get(ref),
          old = key === legacyKey ? current : await tx.get(db.doc('_niazOutbox/' + legacyKey));
        if (current.exists) return false;
        if (
          old.data()?.state === 'sent' &&
          Schedule.local(Date.parse(old.data().completedAt || old.data().createdAt)).date === day
        )
          return false;
        const fresh = await policy(db, kind, { reader: tx, config });
        if (!fresh.enabled || fresh.revision !== rule.revision) return false;
        tx.create(ref, {
          kind,
          eventId: event.id,
          eventStartAt: event.data().startAt,
          state: 'pending',
          nextAttempt: 0,
          createdAt: time.toISOString(),
          ...(rule.explicit
            ? { notificationId: rule.id, policyRevision: rule.revision, occurrenceOn: day }
            : {})
        });
        return true;
      });
      if (added) queued++;
    }
  }
  return { queued };
}
module.exports = { policy, allowed, prepare };
