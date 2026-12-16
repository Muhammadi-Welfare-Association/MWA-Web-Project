'use strict';
const { createHash } = require('node:crypto');
// Reuse Form Insights' established contact rules without changing its records.
const { email, mobile } = require('./insights-respondent');
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalName = (value) =>
  typeof value === 'string'
    ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
    : '';
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
function hasControl(value, allowLineBreaks = false) {
  return (
    typeof value !== 'string' ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 && !(allowLineBreaks && [9, 10, 13].includes(code));
    })
  );
}
function text(value, label, max = 160) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max || hasControl(value))
    fail(400, `Choose a valid ${label}.`);
  return value.trim();
}
function cleanProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail(400, 'Provide a person profile.');
  const profile = {
    firstName: text(input.firstName, 'first name'),
    lastName: text(input.lastName, 'last name'),
    preferredName: text(input.preferredName, 'preferred name'),
    email: text(input.email, 'email', 254),
    mobile: text(input.mobile, 'mobile', 40),
    suburb: text(input.suburb, 'suburb', 100)
  };
  if (!profile.firstName || !profile.lastName)
    fail(400, 'First and last name are required for this initial directory.');
  if (profile.email && !email(profile.email)) fail(400, 'Choose a valid email.');
  if (profile.mobile && !mobile(profile.mobile))
    fail(400, 'Use an Australian mobile or an international number with country code.');
  return profile;
}
function keys(profile) {
  return {
    name: normalName([profile.firstName, profile.lastName].filter(Boolean).join(' ')),
    email: email(profile.email),
    mobile: mobile(profile.mobile)
  };
}
function contactHashes(profile) {
  const k = keys(profile);
  return ['email', 'mobile']
    .filter((type) => k[type])
    .map((type) => hash([type, k[type]]))
    .sort();
}
function candidateMatches(row, people, memberships = []) {
  const k = keys(row),
    explicit = row.personId || '',
    number = row.membershipNumber || '';
  const members = number ? memberships.filter((m) => m.membershipNumber === number) : [];
  const candidates = new Map();
  for (const person of people) {
    const p = keys(person.profile || {}),
      reasons = [];
    if (explicit === person.id) reasons.push('person-id');
    if (members.some((m) => m.personId === person.id)) reasons.push('membership-number');
    if (k.email && k.email === p.email) reasons.push('email');
    if (k.mobile && k.mobile === p.mobile) reasons.push('mobile');
    if (reasons.length) {
      const conflicts = [];
      if (person.mergedInto) conflicts.push('merged-person');
      if (explicit && explicit !== person.id) conflicts.push('person-id');
      if (k.name && p.name && k.name !== p.name) conflicts.push('name');
      for (const type of ['email', 'mobile'])
        if (k[type] && p[type] && k[type] !== p[type]) conflicts.push(type);
      if (
        number &&
        memberships.some((m) => m.personId === person.id && m.membershipNumber !== number)
      )
        conflicts.push('membership-number');
      candidates.set(person.id, {
        personId: person.id,
        reasons,
        conflicts,
        nameMatches: !!k.name && k.name === p.name
      });
    }
  }
  const list = [...candidates.values()].sort((a, b) => a.personId.localeCompare(b.personId));
  const missingExplicit = !!explicit && !people.some((p) => p.id === explicit);
  const missingMemberPerson = members.some((m) => !people.some((p) => p.id === m.personId));
  let status = 'no-match';
  if (missingExplicit || missingMemberPerson || members.length > 1 || list.length > 1)
    status = 'review-required';
  else if (list.length) {
    const c = list[0];
    status =
      !c.conflicts.length &&
      (c.reasons.includes('person-id') || c.reasons.includes('membership-number') || c.nameMatches)
        ? 'proposed-match'
        : 'review-required';
  }
  return {
    status,
    candidates: list,
    issues: [
      ...(missingExplicit ? ['Unknown person ID'] : []),
      ...(missingMemberPerson ? ['Membership has an unavailable person'] : []),
      ...(members.length > 1 ? ['Duplicate membership number in register'] : [])
    ]
  };
}
function preview(rows, people, memberships) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500)
    fail(400, 'Preview between 1 and 500 rows at a time.');
  const prepared = rows.map((row, index) => {
    try {
      const profile = cleanProfile(row),
        personId = text(row.personId, 'person ID', 128),
        membershipNumber = text(row.membershipNumber, 'membership number', 80),
        migrationReference = text(row.migrationReference, 'migration reference', 160);
      if (personId && !validId(personId)) fail(400, 'Choose a valid person ID.');
      return {
        row: index + 1,
        input: { ...profile, personId, membershipNumber, migrationReference },
        ...candidateMatches({ ...profile, personId, membershipNumber }, people, memberships)
      };
    } catch (e) {
      return { row: index + 1, status: 'invalid', issues: [e.message], candidates: [] };
    }
  });
  const buckets = new Map();
  for (const row of prepared) {
    if (!row.input) continue;
    const p = row.input,
      k = keys(p),
      tokens = [
        p.personId && 'person:' + p.personId,
        p.membershipNumber && 'member:' + p.membershipNumber,
        p.migrationReference && 'migration:' + p.migrationReference,
        k.email && 'email:' + k.email,
        k.mobile && 'mobile:' + k.mobile,
        row.status === 'proposed-match' && 'target:' + row.candidates[0].personId
      ].filter(Boolean);
    for (const token of tokens) {
      const matches = buckets.get(token) || [];
      matches.push(row);
      buckets.set(token, matches);
    }
  }
  for (const group of buckets.values())
    if (group.length > 1)
      for (const row of group) {
        row.status = 'review-required';
        row.issues = [
          ...new Set([...row.issues, 'Repeated identifier or shared contact within upload'])
        ];
      }
  const items = prepared.map((row) => ({
    ...row,
    differences:
      row.status === 'proposed-match'
        ? Object.entries(row.input)
            .filter(
              ([key, value]) =>
                !['personId', 'membershipNumber', 'migrationReference'].includes(key) &&
                value &&
                value !==
                  (people.find((p) => p.id === row.candidates[0].personId)?.profile?.[key] || '')
            )
            .map(([field, value]) => ({
              field,
              existing:
                people.find((p) => p.id === row.candidates[0].personId)?.profile?.[field] || '',
              proposed: value
            }))
        : []
  }));
  return {
    items,
    counts: Object.fromEntries(
      ['proposed-match', 'review-required', 'no-match', 'invalid'].map((status) => [
        status,
        items.filter((row) => row.status === status).length
      ])
    ),
    notice:
      'Preview only. No people, memberships, payments, account identifiers or source records have changed. Proposed matches still require authorised confirmation. Historical financial status requires separate evidence.'
  };
}
module.exports = {
  hasControl,
  text,
  email,
  mobile,
  normalName,
  validId,
  cleanProfile,
  keys,
  hash,
  contactHashes,
  candidateMatches,
  preview,
  fail
};
