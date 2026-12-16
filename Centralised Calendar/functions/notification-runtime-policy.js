'use strict';
const Catalog = require('./notification-catalog.json'),
  Schedule = require('./notification-schedule');
const definition = (id) => Catalog.rules.find((r) => r.id === id) || null;
function defaults(def, fallback = def.defaultEnabled) {
  return {
    enabled: !!fallback,
    channels: ['email'],
    schedule:
      def.kind === 'recurring'
        ? {
            startDate: Schedule.addDays(Schedule.local().date, 1),
            offsetDays: 0,
            frequency: 'days',
            interval: 1,
            count: 366,
            durationDays: 365,
            timeOfDay: '08:00'
          }
        : def.kind === 'scheduled'
          ? {
              offsetDays: def.leadDays,
              frequency: 'once',
              interval: 1,
              count: 1,
              durationDays: 0,
              timeOfDay: '09:00'
            }
          : null
  };
}
async function read(db, id, { reader, fallback, legacyEnabledAt } = {}) {
  const def = definition(id);
  if (!def) return { enabled: false, channels: [], schedule: null, invalid: true, explicit: false };
  const snap = await (reader
      ? reader.get(db.doc('_notificationRules/' + id))
      : db.doc('_notificationRules/' + id).get()),
    value = snap.data();
  if (!snap.exists)
    return {
      ...defaults(def, fallback),
      id,
      revision: 0,
      explicit: false,
      enabledAt: legacyEnabledAt || null
    };
  try {
    if (!Number.isSafeInteger(value.revision) || value.revision < 1 || value.ruleId !== id)
      throw Error();
    return {
      ...Schedule.clean(value, def),
      id,
      revision: value.revision,
      explicit: true,
      enabledAt: value.enabledAt || null
    };
  } catch {
    return {
      id,
      enabled: false,
      channels: [],
      schedule: null,
      revision: value?.revision || 0,
      invalid: true,
      explicit: true
    };
  }
}
module.exports = { definition, defaults, read };
