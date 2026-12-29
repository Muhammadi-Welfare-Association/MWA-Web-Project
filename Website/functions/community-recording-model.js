// Automatic community recording (B6): the pure rules. No Firestore here.
'use strict';
const M = require('./community-identity');

const EDUCATION_TOPICS = ['Tutoring', 'Saturday School'];
// Each source names where it lives, the module that owns it and whether it is recorded
// automatically or always sent to the Secretary's review queue.
const SOURCES = {
  'niaz-sponsor': {
    collection: 'niazSponsors',
    module: 'niaz',
    role: 'sponsor',
    grants: ['niaz'],
    mode: 'auto',
    label: 'Niaz sponsor'
  },
  'niaz-eoi': {
    collection: 'niazEOIs',
    module: 'niaz',
    role: 'applicant',
    grants: ['niaz'],
    mode: 'auto',
    label: 'Niaz application'
  },
  'registration-response': {
    collection: 'registrationForms',
    module: 'form-insights',
    role: 'registrant',
    grants: ['form-insights-people'],
    mode: 'auto',
    label: 'Registration form'
  },
  'education-enquiry': {
    collection: 'enquiries',
    module: 'enquiries',
    role: 'education-enquirer',
    grants: ['enquiries'],
    mode: 'auto',
    label: 'Tutoring or Saturday School enquiry'
  },
  enquiry: {
    collection: 'enquiries',
    module: 'enquiries',
    role: 'enquirer',
    grants: ['enquiries'],
    mode: 'queue',
    label: 'Enquiry'
  },
  'event-contact': {
    collection: 'events',
    module: 'events-bookings',
    role: 'contact',
    grants: ['events-bookings'],
    mode: 'queue',
    label: 'Venue or event booking'
  },
  // Recorded when a new reciter verifies their mobile (#453).
  reciter: {
    collection: 'reciterProfiles',
    module: 'speakers-reciters',
    role: 'reciter',
    grants: ['speakers-reciters'],
    mode: 'auto',
    label: 'Reciter'
  },
  // Recorded when a new volunteer aged 18 or over verifies their mobile (#473).
  volunteer: {
    collection: 'volunteerProfiles',
    module: 'volunteers',
    role: 'volunteer',
    grants: ['volunteers'],
    mode: 'auto',
    label: 'Volunteer'
  }
};
// Real donations connect here once live payments exist. Test donations never count.
const DONATION = {
  module: 'donations',
  role: 'donor',
  grants: ['donations'],
  mode: 'auto',
  label: 'Donation',
  funds: ['General Donation', 'Niaz Contribution', 'Khums Contribution', 'Fitra']
};
const REASONS = {
  'contact-conflict': 'The email and mobile belong to different people.',
  'name-differs': 'The email or mobile belongs to someone with a different name.',
  'shared-contact': 'The email or mobile is shared by more than one person.',
  'staff-contact': 'The email belongs to an officer account.',
  'account-contact': 'The email or mobile is tied to another person’s My MWA sign-in.',
  'merged-person': 'The email or mobile belongs to a merged record.',
  'single-name': 'Only one name was given, so a person cannot be created.',
  'source-review': 'The original record needs checking in its own module.',
  'needs-confirmation': 'Confirm whether this person is part of the community.',
  'possible-duplicate': 'A new person was created who has the same name as someone else.',
  'new-contact': 'The person gave contact details that differ from their profile.'
};
const DISMISS = {
  'not-community': 'Not a community member',
  spam: 'Spam or nonsense',
  'officer-or-test': 'Officer or test entry',
  duplicate: 'Already recorded',
  other: 'Other'
};
const QUEUE_MODES = ['open', 'closed'];

function kindOf(type, source) {
  if (type === 'enquiries')
    return EDUCATION_TOPICS.includes(source?.topic) ? 'education-enquiry' : 'enquiry';
  return type;
}
const sourceKey = (kind, sourceId) => M.hash(['community-recording', kind, sourceId]);
const linkKey = (kind, sourceId) => M.hash([kind, sourceId, SOURCES[kind].role]);
// A registration response lives under its form: the id carries both parts.
const responseId = (formId, id) => formId + '__' + id;
function splitResponse(sourceId) {
  const at = typeof sourceId === 'string' ? sourceId.indexOf('__') : -1;
  if (at < 1) return null;
  const formId = sourceId.slice(0, at),
    id = sourceId.slice(at + 2);
  return M.validId(formId) && M.validId(id) && !formId.includes('_') ? { formId, id } : null;
}
function splitName(name) {
  const clean = typeof name === 'string' ? name.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
  const parts = clean.split(' ');
  if (!clean || parts.length < 2) return null;
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts.at(-1) };
}
function text(value, max) {
  return typeof value === 'string' && value.trim() && value.length <= max && !M.hasControl(value)
    ? value.trim()
    : '';
}
// The contact a source carries, or a skip/queue reason. Never throws.
function contact(kind, source, extra = {}) {
  if (!source) return { skip: 'missing' };
  if (kind === 'niaz-sponsor') {
    // An EOI creates its own sponsor record: only coordinator-added sponsors count here.
    if (source.verification !== 'coordinator-recorded') return { skip: 'not-coordinator' };
    if (source.active === false) return { skip: 'archived' };
    return person(source.name, source.email, source.phone);
  }
  if (kind === 'niaz-eoi') {
    const sponsor = extra.sponsor;
    if (!sponsor) return { queue: 'source-review' };
    if (
      sponsor.nameReviewRequired ||
      (source.applicantName && M.normalName(source.applicantName) !== M.normalName(sponsor.name))
    )
      return { queue: 'source-review' };
    return person(sponsor.name, sponsor.email, sponsor.phone);
  }
  if (kind === 'registration-response') {
    const e = extra.evidence;
    if (!e) return { skip: 'no-contact-mapping' };
    return person(e.names[0], e.emails[0], e.mobiles[0], extra.suburb);
  }
  if (kind === 'education-enquiry' || kind === 'enquiry') {
    if (source.status === 'spam') return { skip: 'spam' };
    return person(source.name, source.email, '');
  }
  if (kind === 'event-contact') {
    // A repeating booking is one request: only its first date is recorded.
    if (Number.isSafeInteger(source.seriesIndex) && source.seriesIndex > 0)
      return { skip: 'repeat-date' };
    return person(source.contactName, source.contactEmail, source.contactPhone);
  }
  // The email a volunteer types is not proven, so it is not used to match or fill a record.
  if (kind === 'reciter' || kind === 'volunteer') return person(source.name, '', source.mobile);
  if (kind === 'donation') {
    if (source.sandbox === true || source.livemode !== true) return { skip: 'test' };
    if (source.anonymous === true) return { skip: 'anonymous' };
    return person(source.name, source.email, source.mobile);
  }
  return { skip: 'unsupported' };
}
function person(name, email, mobile, suburb = '') {
  const clean = text(name, 160);
  if (!clean) return { skip: 'anonymous' };
  const e = M.email(email),
    m = M.mobile(mobile);
  if ((email && !e && String(email).trim()) || (mobile && !m && String(mobile).trim()))
    return { queue: 'source-review', name: clean };
  if (!e && !m) return { skip: 'no-contact' };
  return { name: clean, email: e || '', mobile: m || '', suburb: text(suburb, 100) };
}
const fullName = (profile) =>
  M.normalName([profile?.firstName, profile?.lastName].filter(Boolean).join(' '));
/**
 * The agreed rule. facts: { contact, byEmail, byMobile (people sharing each contact),
 * staffEmail, loginOwners (personIds bound to sign-in for these contacts), sameName }.
 */
function decide(facts) {
  const c = facts.contact,
    name = M.normalName(c.name);
  if (facts.staffEmail) return { action: 'queue', reason: 'staff-contact' };
  const emailIds = new Set(facts.byEmail.map((p) => p.id)),
    mobileIds = new Set(facts.byMobile.map((p) => p.id)),
    all = new Map([...facts.byEmail, ...facts.byMobile].map((p) => [p.id, p]));
  if (emailIds.size > 1 || mobileIds.size > 1) return { action: 'queue', reason: 'shared-contact' };
  if (emailIds.size === 1 && mobileIds.size === 1 && [...emailIds][0] !== [...mobileIds][0])
    return { action: 'queue', reason: 'contact-conflict', candidates: [...all.keys()].sort() };
  if (all.size === 1) {
    const [match] = all.values();
    if (match.mergedInto)
      return { action: 'queue', reason: 'merged-person', candidates: [match.id] };
    if (fullName(match.profile) !== name)
      return { action: 'queue', reason: 'name-differs', candidates: [match.id] };
    if ((facts.loginOwners || []).some((id) => id !== match.id))
      return { action: 'queue', reason: 'account-contact', candidates: [match.id] };
    const keys = M.keys(match.profile || {}),
      suggestion = {};
    if (c.email && c.email !== keys.email) suggestion.email = c.email;
    if (c.mobile && c.mobile !== keys.mobile) suggestion.mobile = c.mobile;
    return {
      action: 'record',
      personId: match.id,
      ...(Object.keys(suggestion).length ? { suggestion } : {})
    };
  }
  if ((facts.loginOwners || []).length) return { action: 'queue', reason: 'account-contact' };
  const names = splitName(c.name);
  if (!names) return { action: 'queue', reason: 'single-name' };
  const duplicates = (facts.sameName || [])
    .filter((p) => !p.mergedInto && fullName(p.profile) === name)
    .map((p) => p.id)
    .sort();
  return {
    action: 'create',
    profile: {
      firstName: names.firstName,
      lastName: names.lastName,
      preferredName: '',
      email: c.email,
      mobile: c.mobile,
      suburb: c.suburb || ''
    },
    ...(duplicates.length ? { duplicates } : {})
  };
}
// Case spellings a typed surname is likely stored under (Firestore 'in' takes up to 10).
function surnameVariants(lastName) {
  const v = lastName.trim(),
    title = v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
  return [...new Set([v, title, v.toLowerCase(), v.toUpperCase()])];
}
// What an officer sees: never message text or donation amounts.
function queueView(item, id) {
  return {
    id,
    kind: item.kind,
    label: SOURCES[item.kind]?.label || DONATION.label,
    reason: item.reason,
    reasonText: REASONS[item.reason] || '',
    status: item.status,
    contact: {
      name: item.contact?.name || '',
      email: item.contact?.email || '',
      mobile: item.contact?.mobile || '',
      suburb: item.contact?.suburb || ''
    },
    topic: item.topic || null,
    fund: item.fund || null,
    sourceDate: item.sourceDate || null,
    candidates: Array.isArray(item.candidates) ? item.candidates : [],
    personId: item.personId || null,
    suggestion: item.suggestion || null,
    consentWaiting: !!item.consent && item.status === 'open',
    revision: item.revision || 1,
    createdAt: item.createdAt || null,
    closedAt: item.closedAt || null,
    outcome: item.outcome || null,
    dismissReason: item.dismissReason || null
  };
}
module.exports = {
  EDUCATION_TOPICS,
  SOURCES,
  DONATION,
  REASONS,
  DISMISS,
  QUEUE_MODES,
  kindOf,
  sourceKey,
  linkKey,
  responseId,
  splitResponse,
  splitName,
  contact,
  decide,
  fullName,
  surnameVariants,
  queueView
};
