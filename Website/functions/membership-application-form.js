'use strict';
// Online equivalent of the EC-approved manual form (v1.0, 4 July 2012). Eligibility wording follows
// clause 3.1 of the 2026 constitution. Answers are private officer evidence, never eligibility proof.
const M = require('./community-identity'),
  Meeting = require('./membership-meeting');
const VERSION = 'online-2026-12';
const DECLARATIONS = [
  'informationCorrect',
  'adult',
  'nswResident',
  'faith',
  'constitution',
  'keepInformed',
  'feeAfterApproval'
];
function text(value, label, max, { required = false, lines = false } = {}) {
  const clean = value == null ? '' : value;
  if (typeof clean !== 'string' || clean.length > max || M.hasControl(clean, lines))
    M.fail(400, `Check ${label} (up to ${max} characters).`);
  if (required && !clean.trim()) M.fail(400, `Enter ${label}.`);
  return clean.trim();
}
function yesNo(value, label) {
  if (typeof value !== 'boolean') M.fail(400, `Answer yes or no: ${label}.`);
  return value;
}
function year(value, label, thisYear) {
  if (value == null || value === '') return null;
  if (!Number.isInteger(value) || value < 1970 || value > thisYear)
    M.fail(400, `Enter ${label} as a four-digit year.`);
  return value;
}
function sixMonthsBefore(today) {
  const [y, m, d] = today.split('-').map(Number),
    first = new Date(Date.UTC(y, m - 1 - 6, 1)),
    last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
function clean(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    M.fail(400, 'Complete the membership application form.');
  const today = Meeting.sydneyToday(now),
    thisYear = Number(today.slice(0, 4)),
    address = input.address || {},
    homePhone = text(input.homePhone, 'the home phone', 20),
    alternateEmail = text(input.alternateEmail, 'the alternate email', 254),
    postcode = text(address.postcode, 'the postcode', 4, { required: true });
  if (!/^\d{4}$/.test(postcode)) M.fail(400, 'Enter a four-digit postcode.');
  if (homePhone && !/^[0-9+() -]{6,20}$/.test(homePhone)) M.fail(400, 'Check the home phone.');
  if (alternateEmail && !M.email(alternateEmail)) M.fail(400, 'Check the alternate email.');
  if (!Number.isInteger(input.age) || input.age > 120) M.fail(400, 'Enter your age in years.');
  if (input.age < 18) M.fail(400, 'Ordinary members must be 18 or over under clause 3.1.');
  if (!Meeting.validDate(input.nswResidentSince, now))
    M.fail(400, 'Enter the date you have lived in NSW since, not a future date.');
  if (input.nswResidentSince > sixMonthsBefore(today))
    M.fail(400, 'Ordinary members must have lived in NSW for at least 6 months under clause 3.1.');
  const previousMember = yesNo(input.previousMember, 'previous MWA membership'),
    expelled = yesNo(input.expelled, 'expulsion from MWA or a similar organisation'),
    fromYear = previousMember ? year(input.previousFromYear, 'the first year', thisYear) : null,
    toYear = previousMember ? year(input.previousToYear, 'the last year', thisYear) : null;
  if (fromYear && toYear && fromYear > toYear)
    M.fail(400, 'The first year of previous membership must not be after the last year.');
  const organisations = input.organisations ?? [];
  if (!Array.isArray(organisations) || organisations.length > 3)
    M.fail(400, 'List up to three other organisations.');
  if (DECLARATIONS.some((key) => input.declarations?.[key] !== true))
    M.fail(400, 'Confirm every declaration before submitting.');
  return {
    version: VERSION,
    address: {
      street: text(address.street, 'your street address', 160, { required: true }),
      suburb: text(address.suburb, 'your suburb', 100, { required: true }),
      state: 'NSW',
      postcode
    },
    homePhone,
    alternateEmail,
    age: input.age,
    nswResidentSince: input.nswResidentSince,
    previousMember,
    lapseReason: previousMember
      ? text(input.lapseReason, 'why your membership lapsed', 600, { required: true, lines: true })
      : '',
    previousFromYear: fromYear,
    previousToYear: toYear,
    expelled,
    expulsionReason: expelled
      ? text(input.expulsionReason, 'the reason for expulsion', 600, {
          required: true,
          lines: true
        })
      : '',
    organisations: organisations.map((row) => ({
      name: text(row?.name, 'the organisation name', 160, { required: true }),
      membershipNumber: text(row.membershipNumber, 'the organisation membership number', 80),
      joined: text(row.joined, 'the date joined', 40),
      period: text(row.period, 'the membership period', 80)
    })),
    declarations: [...DECLARATIONS],
    signedName: text(input.signedName, 'your full name as signature', 200, { required: true }),
    signedDate: today
  };
}
module.exports = { clean, sixMonthsBefore, DECLARATIONS, VERSION };
