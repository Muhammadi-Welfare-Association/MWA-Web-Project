'use strict';
// Admin-only "program extras" for MWA Programs bookings: reciters, volunteers and
// expenses. They live on the event document (admin-read only per firestore.rules), are edited only
// through the updateProgramExtras callable, and are never part of the public projection.

// Volunteer calls can fill an event's list, so it holds more people than the other two.
const adminModules = require('./adminModules.json');
const LIMITS = { list: 50, volunteers: 500, name: 120, short: 60, notes: 500 };

function isExpensesModuleLive(modulesCatalog = adminModules) {
  const list = Array.isArray(modulesCatalog?.modules) ? modulesCatalog.modules : [];
  return list.some((m) => m?.id === 'expenses' && m.live === true);
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function itemId(v, i) {
  const s = text(v, 40).replace(/[^A-Za-z0-9_-]/g, '');
  return s || `i${Date.now().toString(36)}${i}`;
}

function sanitizeList(list, label, mapItem, max = LIMITS.list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error(`${label} must be a list.`);
  if (list.length > max) throw new Error(`${label}: at most ${max} entries.`);
  return list
    .filter((x) => x && typeof x === 'object')
    .map((x, i) => ({ id: itemId(x.id, i), ...mapItem(x) }))
    .filter((x) => x.name || x.description);
}

function parseAmount(v) {
  if (v === '' || v == null) return 0;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 10000000)
    throw new Error('Expense amount must be a positive number.');
  return Math.round(n * 100) / 100;
}

/**
 * Validates a partial extras patch. Only keys present in `input` are returned, so callers can
 * update one section at a time. Throws Error with a user-facing message on invalid input.
 */
function sanitizeProgramExtras(input, options = {}) {
  const src = input && typeof input === 'object' ? input : {};
  if ('niazSponsor' in src)
    throw new Error('Use Niaz assignments to manage sponsors for this event.');
  const expensesLive =
    typeof options.expensesLive === 'boolean' ? options.expensesLive : isExpensesModuleLive();
  if (expensesLive && 'expenses' in src) {
    throw new Error(
      'Use Expenses Management to submit and track expenses for this event. Historical inline expense notes remain read-only.'
    );
  }
  const out = {};
  if ('reciters' in src) {
    out.reciters = sanitizeList(src.reciters, 'Reciters', (x) => ({
      name: text(x.name, LIMITS.name),
      role: text(x.role, LIMITS.short),
      notes: text(x.notes, LIMITS.notes)
    }));
  }
  if ('volunteers' in src) {
    out.volunteers = sanitizeList(
      src.volunteers,
      'Volunteers',
      (x) => ({
        name: text(x.name, LIMITS.name),
        phone: text(x.phone, LIMITS.short),
        duty: text(x.duty, LIMITS.name)
      }),
      LIMITS.volunteers
    );
  }
  if ('expenses' in src) {
    out.expenses = sanitizeList(src.expenses, 'Expenses', (x) => ({
      description: text(x.description, LIMITS.name),
      amount: parseAmount(x.amount),
      paidBy: text(x.paidBy, LIMITS.name),
      notes: text(x.notes, LIMITS.notes)
    }));
  }
  return out;
}

// Entries from a volunteer call (#473). They change only when someone signs up, moves or drops out.
const FROM_CALL = 'vol_';
const fromCall = (item) => String(item?.id || '').startsWith(FROM_CALL);
/** Saves hand-typed volunteers and keeps the current sign-ups, even if the form was opened earlier. */
const keepSignups = (current, typed) => [
  ...typed.filter((item) => !fromCall(item)),
  ...(Array.isArray(current) ? current : []).filter(fromCall)
];

const expensesTotal = (expenses) =>
  Math.round((expenses || []).reduce((sum, e) => sum + (Number(e.amount) || 0), 0) * 100) / 100;

module.exports = {
  LIMITS,
  isExpensesModuleLive,
  sanitizeProgramExtras,
  fromCall,
  keepSignups,
  expensesTotal,
  PROGRAM_EXTRA_KEYS: ['reciters', 'volunteers', 'expenses']
};
