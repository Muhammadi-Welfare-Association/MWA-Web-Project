'use strict';
// Old member records to people (#260, agreed 17 December 2026). One row per old record. Rows whose
// name, email and mobile all match are one person; one or two matches need an officer's decision;
// no match is a separate person. Status comes from the latest fee paid date. Pure: no database.
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model');
const VERSION = 'membership-historical-v3',
  SHEET = 'Members',
  COLUMNS = [
    ['oldId', 'Old member ID', 40],
    ['firstName', 'First name', 80],
    ['lastName', 'Last name', 80],
    ['preferredName', 'Preferred name', 80],
    ['email', 'Email', 254],
    ['mobile', 'Mobile', 40],
    ['otherPhone', 'Other phone', 40],
    ['address', 'Street address', 254],
    ['suburb', 'Suburb', 100],
    ['state', 'State', 40],
    ['postcode', 'Postcode', 20],
    ['category', 'Category', 20],
    ['joinDate', 'Joining date', 10],
    ['lastFeePaid', 'Last fee paid date', 10],
    ['notes', 'Notes', 1200]
  ],
  STATUSES = ['active', 'active-fee-due', 'suspended', 'lapsed', 'review-required'],
  // How each status is recorded by the existing historical import (membership-import-schema.json).
  RECORDED = {
    active: 'active',
    'active-fee-due': 'active',
    suspended: 'suspended',
    lapsed: 'former',
    'review-required': 'review-required'
  };
const fold = (value) =>
  String(value || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
/** The membership year (1 July to 30 June) a date falls in, by the year it starts. */
const yearOf = (date) => {
  const [y, m] = date.split('-').map(Number);
  return m >= 7 ? y : y - 1;
};
/** Status on `today` from the last fee paid date, using the website's renewal rules. */
function status(lastFeePaid, today) {
  if (!lastFeePaid) return 'review-required';
  const covered = yearOf(lastFeePaid),
    current = yearOf(today),
    month = Number(today.slice(5, 7));
  if (covered >= current) return 'active';
  if (covered === current - 1)
    return month === 7 ? 'active-fee-due' : month === 8 || month === 9 ? 'suspended' : 'lapsed';
  return 'lapsed';
}
/** One worksheet row, cleaned. Problems are returned, not thrown, so all can be shown at once. */
function record(raw, today) {
  const issues = [],
    v = {};
  for (const [key, label, max] of COLUMNS) {
    const value = typeof raw[key] === 'string' ? raw[key].trim() : '';
    if (value.length > max || M.hasControl(value, key === 'notes'))
      issues.push(`${label} is too long or has unusual characters.`);
    v[key] = value;
  }
  for (const [key, label] of [
    ['oldId', 'Old member ID'],
    ['firstName', 'First name'],
    ['lastName', 'Last name'],
    ['joinDate', 'Joining date']
  ])
    if (!v[key]) issues.push(`${label} is required.`);
  if (/^example/i.test(v.oldId))
    issues.push('This is the example row. Delete it before uploading.');
  if (v.email && !M.email(v.email)) issues.push('Email is not a valid email address.');
  if (v.mobile && !M.mobile(v.mobile)) issues.push('Mobile is not a valid phone number.');
  if (v.otherPhone && !/^\+?[\d\s().-]{6,40}$/.test(v.otherPhone))
    issues.push('Other phone is not a valid phone number.');
  for (const [key, label] of [
    ['joinDate', 'Joining date'],
    ['lastFeePaid', 'Last fee paid date']
  ])
    if (v[key] && (!Dates.validDate(v[key]) || v[key] > today || v[key] < '1950-01-01'))
      issues.push(`${label} must be a real date, not in the future.`);
  if (v.joinDate && v.lastFeePaid && v.lastFeePaid < v.joinDate)
    issues.push('Last fee paid date is before the joining date.');
  const category = fold(v.category);
  if (category && !['ordinary', 'honorary'].includes(category))
    issues.push('Category must be Ordinary or Honorary.');
  return {
    ...v,
    email: M.email(v.email) || '',
    mobile: M.mobile(v.mobile) || '',
    category: category || 'ordinary',
    state: v.state || 'NSW',
    worksheetRow: raw.worksheetRow,
    issues
  };
}
const pairId = (a, b) => [a, b].sort().join('|');
function matching(a, b) {
  const same = [];
  if (fold(a.firstName + ' ' + a.lastName) === fold(b.firstName + ' ' + b.lastName))
    same.push('name');
  if (a.email && a.email === b.email) same.push('email');
  if (a.mobile && a.mobile === b.mobile) same.push('mobile');
  return same;
}
/**
 * Groups records into people. `decisions` maps a conflict id to 'merge' or 'separate'; `corrections`
 * maps a person key to { lastFeePaid?, status?, reason }. Returns everything the preview shows.
 */
function plan(rawRows, { decisions = {}, corrections = {}, keepers = {}, today }) {
  const records = rawRows.map((r) => record(r, today)),
    seen = new Map();
  for (const r of records)
    if (r.oldId) {
      if (seen.has(fold(r.oldId)))
        r.issues.push(`Old member ID ${r.oldId} appears on more than one row.`);
      seen.set(fold(r.oldId), r);
    }
  const usable = records.filter((r) => !r.issues.length),
    parent = new Map(usable.map((r) => [r.oldId, r.oldId])),
    root = (x) => (parent.get(x) === x ? x : root(parent.get(x))),
    join = (a, b) => parent.set(root(a), root(b)),
    pairs = [];
  for (let i = 0; i < usable.length; i++)
    for (let j = i + 1; j < usable.length; j++) {
      const same = matching(usable[i], usable[j]);
      if (same.length === 3) join(usable[i].oldId, usable[j].oldId);
      else if (same.length) pairs.push([usable[i].oldId, usable[j].oldId, same]);
    }
  // One question per pair of people: rows already joined automatically are asked about once.
  const first = new Map();
  for (const r of usable) {
    const g = root(r.oldId);
    if (!first.has(g) || r.oldId < first.get(g)) first.set(g, r.oldId);
  }
  const byId = new Map();
  for (const [a, b, same] of pairs) {
    const ga = root(a),
      gb = root(b);
    if (ga === gb) continue;
    const ids = [first.get(ga), first.get(gb)].sort(),
      id = pairId(ids[0], ids[1]),
      old = byId.get(id);
    byId.set(id, {
      id,
      oldIds: ids,
      matches: ['name', 'email', 'mobile'].filter(
        (m) => same.includes(m) || old?.matches.includes(m)
      ),
      decision: decisions[id] || null
    });
  }
  const conflicts = [...byId.values()].sort((x, y) => x.id.localeCompare(y.id));
  for (const c of conflicts) if (c.decision === 'merge') join(c.oldIds[0], c.oldIds[1]);
  const groups = new Map();
  for (const r of usable) {
    const key = root(r.oldId);
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  const people = [...groups.values()].map((rows) => {
    rows.sort((a, b) => a.joinDate.localeCompare(b.joinDate) || a.oldId.localeCompare(b.oldId));
    const latest = rows.at(-1),
      key = rows
        .map((r) => r.oldId)
        .sort()
        .join('|'),
      paid =
        rows
          .map((r) => r.lastFeePaid)
          .filter(Boolean)
          .sort()
          .at(-1) || '',
      fix = corrections[key] || null,
      lastFeePaid = fix && 'lastFeePaid' in fix ? fix.lastFeePaid : paid,
      flags = [];
    if (lastFeePaid && [4, 5, 6].includes(Number(lastFeePaid.slice(5, 7))))
      flags.push('paid-april-to-june');
    for (const field of ['firstName', 'lastName', 'email', 'mobile', 'address', 'suburb'])
      if (new Set(rows.map((r) => fold(r[field])).filter(Boolean)).size > 1)
        flags.push('details-differ');
    return {
      key,
      legacyIds: rows.map((r) => r.oldId),
      rows: rows.map((r) => r.worksheetRow),
      firstName: latest.firstName,
      lastName: latest.lastName,
      preferredName: latest.preferredName,
      email: latest.email,
      mobile: latest.mobile,
      otherPhone: latest.otherPhone,
      address: latest.address,
      suburb: latest.suburb,
      state: latest.state,
      postcode: latest.postcode,
      category: rows.some((r) => r.category === 'honorary') ? 'honorary' : 'ordinary',
      firstJoined: rows[0].joinDate,
      lastFeePaid,
      status: fix?.status || status(lastFeePaid, today),
      corrected: fix ? { reason: fix.reason, by: fix.byName || '', at: fix.at || '' } : null,
      notes: rows
        .filter((r) => r.notes)
        .map((r) => `${r.oldId}: ${r.notes}`)
        .join('\n')
        .slice(0, 1200),
      flags: [...new Set(flags)]
    };
  });
  const errors = records.filter((r) => r.issues.length);
  // Two people cannot share a sign-in email or mobile: the officer chooses who keeps it.
  const shared = [];
  for (const field of ['email', 'mobile']) {
    const holders = new Map();
    for (const p of people)
      if (p[field]) holders.set(p[field], [...(holders.get(p[field]) || []), p]);
    for (const [value, list] of holders)
      if (list.length > 1) {
        const id = M.hash(['shared', field, value]).slice(0, 24),
          keeper = list.find((p) => p.legacyIds.includes(keepers[id])) || null;
        shared.push({
          id,
          field,
          value,
          people: list.map((p) => ({
            oldId: p.legacyIds[0],
            name: p.firstName + ' ' + p.lastName
          })),
          keeper: keeper ? keeper.legacyIds[0] : null
        });
        if (keeper)
          for (const p of list)
            if (p !== keeper) {
              p[field] = '';
              p.flags.push(field === 'email' ? 'email-left-off' : 'mobile-left-off');
            }
      }
  }
  people.sort(
    (a, b) =>
      a.firstJoined.localeCompare(b.firstJoined) ||
      fold(a.lastName).localeCompare(fold(b.lastName)) ||
      fold(a.firstName).localeCompare(fold(b.firstName)) ||
      a.key.localeCompare(b.key)
  );
  return {
    people,
    conflicts,
    shared,
    errors: errors.map((r) => ({ worksheetRow: r.worksheetRow, oldId: r.oldId, issues: r.issues })),
    ready:
      !errors.length &&
      conflicts.every((c) => c.decision) &&
      shared.every((x) => x.keeper) &&
      people.length > 0,
    counts: {
      rows: records.length,
      people: people.length,
      merged: people.filter((p) => p.legacyIds.length > 1).length,
      conflicts: conflicts.length,
      undecided: conflicts.filter((c) => !c.decision).length,
      shared: shared.filter((x) => !x.keeper).length,
      errors: errors.length,
      ...Object.fromEntries(STATUSES.map((s) => [s, people.filter((p) => p.status === s).length]))
    }
  };
}
const number = (n) => 'MWA-' + String(n).padStart(4, '0');
/** The rows the existing historical import takes, one per person, in numbering order. */
function rows(people, first) {
  return people.map((p, i) => ({
    personId: '',
    membershipId: '',
    membershipNumber: number(first + i),
    migrationReference: 'legacy:' + M.hash(['legacy', p.key]),
    firstName: p.firstName,
    lastName: p.lastName,
    preferredName: p.preferredName,
    email: p.email,
    mobile: p.mobile,
    suburb: p.suburb,
    alternatePhone: p.otherPhone,
    address: p.address,
    state: p.state,
    postcode: p.postcode,
    membershipCategory: p.category,
    joinDate: p.firstJoined,
    membershipStatus: RECORDED[p.status],
    periodStart: '',
    periodEnd: '',
    paymentStatus: 'unknown',
    notes: p.notes,
    legacyIds: p.legacyIds,
    importedStatus: p.status,
    lastFeePaid: p.lastFeePaid
  }));
}
module.exports = {
  VERSION,
  SHEET,
  COLUMNS,
  STATUSES,
  RECORDED,
  fold,
  status,
  yearOf,
  record,
  plan,
  rows,
  number
};
