'use strict';
// Community Database tags, activity dates and filters (#277, B5). Everything here is worked out
// from linked records each time; nothing is typed in by officers. An officer only ever sees tags,
// dates and counts from sources their own access covers.
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model'),
  Fees = require('./membership-fees-model'),
  { verifiedContacts } = require('./contact-check');
const ENGAGEMENT = {
  'niaz-sponsor': { label: 'Niaz Sponsor', grant: 'niaz' },
  'niaz-applicant': { label: 'Niaz Applicant', grant: 'niaz' },
  'event-contact': { label: 'Event Contact', grant: 'events-bookings' },
  'form-respondent': { label: 'Form Respondent', grant: 'form-insights-people' },
  'education-enquirer': { label: 'Education Enquirer', grant: 'enquiries' },
  enquirer: { label: 'Enquirer', grant: 'enquiries' },
  reciter: { label: 'Reciter', grant: 'speakers-reciters' },
  donor: { label: 'Donor', grant: 'donations' },
  'website-user': { label: 'Registered Website User', grant: null }
};
const MEMBERSHIP = {
  financial: 'Financial Member',
  member: 'Member (not financial)',
  former: 'Lapsed or Former Member',
  applicant: 'Membership Applicant',
  never: 'Never Member'
};
const MEMBERSHIP_GRANT = 'membership-admin';
// Reviewed source links that count as engagement. Test donations are deliberately absent.
const SOURCE_TAG = {
  'niaz-sponsor': 'niaz-sponsor',
  'niaz-eoi': 'niaz-applicant',
  'event-contact': 'event-contact',
  'form-insights-respondent': 'form-respondent',
  'registration-response': 'form-respondent',
  'education-enquiry': 'education-enquirer',
  enquiry: 'enquirer',
  donation: 'donor',
  reciter: 'reciter'
};
const ACTIVITY = ['12-months', '2-years', 'none-2-years', 'none'];
const CLOSED = ['approved', 'rejected', 'withdrawn'];
const CURRENT = ['active', 'approved', 'suspended'];

// Any stored date (YYYY-MM-DD, ISO text, Firestore Timestamp or Date) as a Sydney calendar day.
function when(value) {
  if (!value) return null;
  if (typeof value === 'string') return Dates.day(value);
  const ms =
    typeof value.toMillis === 'function'
      ? value.toMillis()
      : value instanceof Date
        ? value.getTime()
        : NaN;
  return Number.isFinite(ms) ? Fees.sydneyDate(ms) : null;
}
function access(modules = []) {
  return {
    engagement: Object.keys(ENGAGEMENT).filter(
      (tag) => !ENGAGEMENT[tag].grant || modules.includes(ENGAGEMENT[tag].grant)
    ),
    membership: modules.includes(MEMBERSHIP_GRANT)
  };
}
// One person's membership tag from their own memberships and applications.
// `financial(m)` says whether a membership is paid for the current year.
function membershipTag(memberships, applications, financial) {
  const real = memberships.filter((m) => !m.syntheticTestActivation);
  const current = real.filter((m) => CURRENT.includes(m.status));
  if (current.some((m) => financial(m))) return 'financial';
  if (current.length) return 'member';
  if (applications.some((a) => !CLOSED.includes(a.state))) return 'applicant';
  if (real.length) return 'former';
  return 'never';
}
// Full facts for every canonical person, before any access is applied.
// sources: [{personId, tag, date}]; memberships/applications: grouped by personId.
function facts({ people, sources, accounts, memberships, applications, financial }) {
  const bySource = new Map();
  for (const s of sources) {
    if (!bySource.has(s.personId)) bySource.set(s.personId, []);
    bySource.get(s.personId).push(s);
  }
  return people
    .filter((p) => !p.mergedInto)
    .map((p) => {
      const own = memberships.get(p.id) || [],
        apps = applications.get(p.id) || [],
        activity = (bySource.get(p.id) || []).map((s) => ({ tag: s.tag, date: s.date }));
      for (const m of own)
        if (!m.syntheticTestActivation)
          activity.push({ tag: 'membership', date: when(m.joinedAt) });
      for (const a of apps) activity.push({ tag: 'membership', date: when(a.submittedAt) });
      const engagement = new Set(activity.map((a) => a.tag).filter((t) => t !== 'membership'));
      if (accounts.has(p.id)) engagement.add('website-user');
      return {
        personId: p.id,
        profile: p.profile || {},
        verified: verifiedContacts(p),
        revision: p.revision,
        createdAt: p.createdAt,
        engagement,
        membership: membershipTag(own, apps, financial),
        activity
      };
    });
}
// What one officer may see of a person.
function project(person, seen) {
  const tags = new Set(seen.engagement),
    dates = person.activity
      .filter((a) => (a.tag === 'membership' ? seen.membership : tags.has(a.tag)))
      .map((a) => a.date)
      .filter((d) => Dates.validDate(d))
      .sort();
  return {
    personId: person.personId,
    profile: Object.fromEntries(
      ['firstName', 'lastName', 'preferredName', 'email', 'mobile', 'suburb'].map((key) => [
        key,
        typeof person.profile?.[key] === 'string' ? person.profile[key] : ''
      ])
    ),
    verified: person.verified,
    revision: person.revision,
    mergedInto: null,
    createdAt: person.createdAt,
    engagement: seen.engagement.filter((tag) => person.engagement.has(tag)),
    membership: seen.membership ? person.membership : null,
    firstActivity: dates[0] || null,
    lastActivity: dates.at(-1) || null
  };
}
const suburbKey = (s) => (typeof s === 'string' ? s.trim().toLowerCase().replace(/\s+/g, ' ') : '');
function clean(v, seen) {
  const tags = v?.tags ?? [];
  if (
    (v?.q !== undefined && (typeof v.q !== 'string' || v.q.length > 160)) ||
    (v?.suburb !== undefined && (typeof v.suburb !== 'string' || v.suburb.length > 100)) ||
    !Array.isArray(tags) ||
    tags.length > 10 ||
    new Set(tags).size !== tags.length ||
    tags.some((t) => !seen.engagement.includes(t)) ||
    (v?.membership !== undefined &&
      v.membership !== '' &&
      (!seen.membership || !Object.hasOwn(MEMBERSHIP, v.membership))) ||
    (v?.activity !== undefined && v.activity !== '' && !ACTIVITY.includes(v.activity)) ||
    (v?.after !== undefined && v.after !== '' && !M.validId(v.after))
  )
    M.fail(400, 'Choose filters from the lists shown.');
  return {
    q: (v?.q || '').trim(),
    suburb: suburbKey(v?.suburb),
    tags,
    membership: v?.membership || '',
    activity: v?.activity || '',
    after: v?.after || ''
  };
}
function matches(row, f, today) {
  if (f.q) {
    const k = M.keys(row.profile),
      needle = M.normalName(f.q),
      mail = M.email(f.q),
      phone = M.mobile(f.q);
    if (!(
      (needle && k.name.includes(needle)) ||
      (mail && k.email === mail) ||
      (phone && k.mobile === phone)
    ))
      return false;
  }
  if (f.suburb && suburbKey(row.profile.suburb) !== f.suburb) return false;
  if (f.tags.some((t) => !row.engagement.includes(t))) return false;
  if (f.membership && row.membership !== f.membership) return false;
  if (f.activity) {
    const last = row.lastActivity,
      since = (years) => Dates.anniversary(today, -years);
    if (f.activity === 'none') return !last;
    if (f.activity === 'none-2-years') return !!last && last < since(2);
    return !!last && last >= since(f.activity === '12-months' ? 1 : 2);
  }
  return true;
}
// Filter, count and page. Counts cover every match, not only the page shown.
function view(rows, f, seen, { today, size = 50 } = {}) {
  const hits = rows
    .filter((r) => matches(r, f, today))
    .sort((a, b) => a.personId.localeCompare(b.personId));
  const page = hits.filter((r) => !f.after || r.personId > f.after),
    items = page.slice(0, size);
  const engagement = Object.fromEntries(
    seen.engagement.map((t) => [t, hits.filter((r) => r.engagement.includes(t)).length])
  );
  const membership = seen.membership
    ? Object.fromEntries(
        Object.keys(MEMBERSHIP).map((t) => [t, hits.filter((r) => r.membership === t).length])
      )
    : null;
  // One entry per suburb, spelt as it was first seen.
  const named = new Map();
  for (const r of rows) {
    const s = typeof r.profile.suburb === 'string' ? r.profile.suburb.trim() : '';
    if (s && !named.has(suburbKey(s))) named.set(suburbKey(s), s);
  }
  const suburbs = [...named.values()].sort((a, b) => a.localeCompare(b, 'en-AU'));
  return {
    items,
    next: page.length > size ? items.at(-1).personId : null,
    summary: { total: hits.length, membership, engagement },
    options: {
      suburbs,
      engagement: seen.engagement.map((id) => ({ id, label: ENGAGEMENT[id].label })),
      membership: seen.membership
        ? Object.entries(MEMBERSHIP).map(([id, label]) => ({ id, label }))
        : []
    }
  };
}
module.exports = {
  ENGAGEMENT,
  MEMBERSHIP,
  SOURCE_TAG,
  ACTIVITY,
  when,
  access,
  membershipTag,
  facts,
  project,
  clean,
  matches,
  view
};
