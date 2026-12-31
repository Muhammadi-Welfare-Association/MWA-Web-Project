// Who gets an email and who gets a text, for each message (#490). The Super Admin changes it in
// Notification Settings; until then these are the values the owner agreed on 31 December 2026.
// To connect another module: add its section here, its switch to sms-service, and call `decide`.
'use strict';
const { dateKey } = require('./donation-records'),
  { addDays } = require('./notification-schedule');
const DAY = 86400000,
  YES = 'yes',
  NO = 'no',
  LATE = 'late',
  BEFORE = 'day-before';
/** email, text when they have an email, and text when they have none (null: they always have one). */
const row = (id, name, text, noEmail, note = '') => ({
  id,
  name,
  note,
  defaults: { email: YES, text, noEmail }
});
const SECTIONS = [
  {
    id: 'reciters',
    module: 'speakers-reciters',
    name: 'Speakers & Reciters',
    messages: [
      row('received', 'Offer to recite received', NO, YES),
      row('approved', 'Please confirm', LATE, YES),
      row('reply', 'Not replied yet, day before', YES, YES),
      row('soon', 'Reminder, day before', NO, YES),
      row('moved', 'New date or time', LATE, YES),
      row('venue', 'New venue', LATE, YES),
      row('cancelled', 'Cancelled', YES, YES),
      row('dropout', 'Coordinators: someone drops out', LATE, null),
      row('short', 'Coordinators: final list, and reciters still needed', BEFORE, null)
    ]
  },
  {
    id: 'volunteers',
    module: 'volunteers',
    name: 'Volunteers',
    messages: [
      row('signed', 'Signed up', NO, YES),
      row('parent', 'Parent: their child has signed up', NO, YES),
      row('changed', 'Jobs changed by the Lead', NO, YES),
      row('removed', 'Taken off the list', NO, YES),
      row(
        'reminder',
        'Reminder, day before',
        LATE,
        YES,
        'Goes at 5 pm the day before, so "Late only" texts people only when it starts by 5 pm.'
      ),
      row('moved', 'New date or time', LATE, YES),
      row('details', 'New venue or finish time', LATE, YES),
      row('cancelled', 'Cancelled', YES, YES),
      row('dropout', 'Leads: someone drops out', LATE, null),
      row('short', 'Leads: jobs still short', BEFORE, null),
      row('event', 'Leads: event changed or cancelled', LATE, null)
    ]
  }
];
const section = (id) => SECTIONS.find((item) => item.id === id) || null;
/** The choices each cell allows. "Day before" only makes sense for the alert sent on two days. */
const choices = (message) => ({
  email: [YES, NO],
  text: [YES, LATE, ...(message.defaults.text === BEFORE ? [BEFORE] : []), NO],
  noEmail: message.defaults.noEmail === null ? [] : [YES, LATE, NO]
});
const ref = (db, id) => db.doc('_notificationRules/matrix-' + id);
/** Every message, with the default wherever nothing valid is saved. */
function values(def, saved) {
  return Object.fromEntries(
    def.messages.map((message) => {
      const allowed = choices(message),
        kept = saved?.[message.id] || {};
      return [
        message.id,
        Object.fromEntries(
          Object.entries(message.defaults).map(([key, value]) => [
            key,
            value !== null && allowed[key].includes(kept[key]) ? kept[key] : value
          ])
        )
      ];
    })
  );
}
async function read(db, id, reader = db) {
  const doc = ref(db, id),
    saved = (await (reader === db ? doc.get() : reader.get(doc))).data();
  return {
    values: values(section(id), saved?.values),
    revision: Number.isSafeInteger(saved?.revision) ? saved.revision : 0,
    updatedAt: saved?.updatedAt || null
  };
}
/** Exactly one allowed choice for every cell, or null. */
function clean(def, input) {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== def.messages.length)
    return null;
  const out = values(def, input);
  return def.messages.every((message) =>
    Object.keys(message.defaults).every(
      (key) => (input[message.id]?.[key] ?? null) === out[message.id][key]
    )
  )
    ? out
    : null;
}
function due(choice, startAt, now) {
  const start = Date.parse(startAt);
  if (choice === YES) return true;
  if (!Number.isFinite(start)) return false;
  if (choice === LATE) return start - now <= DAY;
  if (choice === BEFORE)
    return dateKey(startAt) <= addDays(dateKey(new Date(now).toISOString()), 1);
  return false;
}
/** What to send one person now. Whether the module's texts are switched on is checked separately. */
const decide = (rule, { hasEmail, startAt, now }) => ({
  email: hasEmail && rule.email === YES,
  text: due(hasEmail ? rule.text : rule.noEmail, startAt, now)
});
module.exports = { SECTIONS, section, choices, ref, values, read, clean, decide };
