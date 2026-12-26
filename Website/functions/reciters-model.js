// Reciters (#453): the pure rules for expressions of interest (EOIs). No Firestore here.
'use strict';
const { createHash } = require('node:crypto');
const Identity = require('./community-identity');
const Niaz = require('./niaz-model');

// Kept in step with website/reciters-model.mjs (checked by a test).
const RECITATIONS = [
  'Soz',
  'Salam',
  'Marsiya',
  'Noha',
  'Manqabat',
  'Naat',
  'Quran Recitation',
  'Hadis-e-Kisa',
  'Dua e Kumail',
  'Dua e Tawassul',
  'Dua e Nudba',
  'Other'
];
const STATUSES = [
  'pending',
  'approved',
  'going',
  'not_going',
  'rejected',
  'withdrawn',
  'cancelled'
];
// The reciter has been selected, so they may answer Going or Not going.
const SELECTED = ['approved', 'going', 'not_going'];
const MAX_EVENTS = 60;
const { fault, id, text, email } = Niaz;
const hash = (value) => createHash('sha256').update(String(value)).digest('hex');

function mobile(value, required = true) {
  const clean = Identity.mobile(typeof value === 'string' ? value : '');
  if (!clean && (required || String(value || '').trim()))
    throw fault(
      400,
      'Enter a full mobile number, with the country code if it is outside Australia.'
    );
  return clean || '';
}
/** One person's recitations for one event: at least one, and "Other" needs a description. */
function recitations(list, other) {
  if (!Array.isArray(list) || !list.length || list.some((item) => !RECITATIONS.includes(item)))
    throw fault(400, 'Choose at least one recitation for each event.');
  const chosen = RECITATIONS.filter((item) => list.includes(item)),
    wantsOther = chosen.includes('Other');
  return {
    recitations: chosen,
    other: wantsOther ? text(other || '', 'the description for Other', 80, true) : ''
  };
}
function choices(input) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_EVENTS)
    throw fault(400, `Choose between 1 and ${MAX_EVENTS} events.`);
  const seen = new Set();
  return input.map((row) => {
    const eventId = id(row?.eventId);
    if (seen.has(eventId)) throw fault(400, 'Each event can be chosen once.');
    seen.add(eventId);
    return { eventId, ...recitations(row.recitations, row.other) };
  });
}
/** How many reciters an event needs: a total, and optionally a number for each recitation. */
function needed(input) {
  const count = (value) => {
    if (value === undefined || value === null || value === '') return 0;
    if (!Number.isInteger(value) || value < 0 || value > 50)
      throw fault(400, 'Numbers needed must be between 0 and 50.');
    return value;
  };
  const source = input && typeof input === 'object' ? input : {},
    byType = {};
  for (const [type, value] of Object.entries(source.byType || {})) {
    if (!RECITATIONS.includes(type)) throw fault(400, 'Choose a listed recitation.');
    if (count(value)) byType[type] = value;
  }
  return { total: count(source.total), byType };
}
// The mobile keeps one EOI per person per event, whether or not a community record exists yet.
// A number shared by a family also needs the name.
const personKey = (phone, sharedName = '') =>
  hash('reciter:' + phone + ':' + Identity.normalName(sharedName));
const eoiId = (key, eventId) => hash(key + ':' + eventId);
const label = (recited, other) =>
  recited.map((item) => (item === 'Other' && other ? other : item)).join(', ');
const EVENT_ITEM = 'eoi_';
const itemId = (eoi) => EVENT_ITEM + eoi.slice(0, 32);
/** An entry for the event's Reciters list. It never holds a mobile number. */
function eventItem(eoiKey, eoi) {
  const all = label(eoi.approved, eoi.other),
    short = all.length <= 60;
  return {
    id: itemId(eoiKey),
    name: eoi.name.slice(0, 120),
    role: short ? all : all.slice(0, 57) + '...',
    notes: short ? '' : all
  };
}
const NOT_GOING = 'Not going';
/** Marks or clears "Not going" on a finalised entry; returns null when nothing changes. */
function markAnswer(list, eoiKey, going) {
  const key = itemId(eoiKey);
  if (!Array.isArray(list) || !list.some((item) => item.id === key)) return null;
  let changed = false;
  const next = list.map((item) => {
    if (item.id !== key) return item;
    const notes = String(item.notes || '')
        .split(' · ')
        .filter((part) => part && part !== NOT_GOING),
      value = (going ? notes : [NOT_GOING, ...notes]).join(' · ');
    if (value === (item.notes || '')) return item;
    changed = true;
    return { ...item, notes: value };
  });
  return changed ? next : null;
}
const HOUR = 3600000;
/** When an event runs. One with no end time is taken to last two hours. */
const span = (event) => {
  const start = Date.parse(event.startAt),
    end = Date.parse(event.endAt);
  return [start, end > start ? end : start + 2 * HOUR];
};
/**
 * For each waiting or selected EOI, the events at the same time where this person is already
 * approved. A family can share a mobile, so people are matched by EOI key or community record.
 */
function clashes(eois, events) {
  const byId = new Map(events.filter(confirmed).map((event) => [event.id, event])),
    live = eois.filter((eoi) => byId.has(eoi.eventId)),
    found = new Map();
  for (const eoi of live) {
    if (!['pending', 'approved', 'going'].includes(eoi.status)) continue;
    const [start, end] = span(byId.get(eoi.eventId)),
      others = live.filter((other) => {
        if (other.eventId === eoi.eventId || !['approved', 'going'].includes(other.status))
          return false;
        if (other.key !== eoi.key && !(eoi.personId && other.personId === eoi.personId))
          return false;
        const [from, to] = span(byId.get(other.eventId));
        return from < end && start < to;
      });
    if (others.length)
      found.set(
        eoi.id,
        others.map((other) => byId.get(other.eventId).title || 'MWA programme')
      );
  }
  return found;
}
const upcoming = (event, now = Date.now()) => Date.parse(event?.startAt) > now;
/** A confirmed MWA programme, whatever its date. */
const confirmed = (event) => !!event && Niaz.eligible(event, event.id);
const open = (event, eventId, now) => Niaz.eligible(event, eventId) && upcoming(event, now);

module.exports = {
  RECITATIONS,
  STATUSES,
  SELECTED,
  MAX_EVENTS,
  EVENT_ITEM,
  NOT_GOING,
  fault,
  id,
  text,
  email,
  hash,
  mobile,
  recitations,
  choices,
  needed,
  personKey,
  eoiId,
  itemId,
  label,
  eventItem,
  markAnswer,
  clashes,
  upcoming,
  confirmed,
  open
};
