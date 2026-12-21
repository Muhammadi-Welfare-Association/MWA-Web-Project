'use strict';
const Identity = require('./competition-identity');
const visible = (record) => record?.publicVisibility === true && record.status !== 'draft';
function summary(id, record) {
  const c = record.config || {};
  return {
    id,
    slug: record.slug,
    name: c.name || '',
    type: c.type || 'general',
    theme: c.theme || '',
    description: c.description || '',
    thumbnailUrl: c.thumbnailUrl || '',
    status: record.status,
    announcement: c.schedule?.announcement || null,
    registrationOpen: c.schedule?.registrationOpen || null,
    registrationClose: c.schedule?.registrationClose || null,
    submissionOpen: c.schedule?.submissionOpen || null,
    submissionClose: c.schedule?.submissionClose || null,
    updatedAt: record.updatedAt || null
  };
}
function detail(id, record) {
  const c = record.config || {};
  return {
    ...summary(id, record),
    bannerUrl: c.bannerUrl || '',
    instructions: c.instructions || '',
    contactEmail: c.contactEmail || '',
    faq: (c.faq || []).map(({ question, answer }) => ({ question, answer })),
    schedule: c.schedule || {},
    eligibility: {
      audience: c.eligibility?.audience || 'public',
      geography: c.eligibility?.geography || '',
      minAge: c.eligibility?.minAge ?? null,
      maxAge: c.eligibility?.maxAge ?? null,
      guardianConsent: c.eligibility?.guardianConsent === true,
      requiresVerifiedEmail: c.eligibility?.excludeAssignedJudges === true,
      teamMode: c.eligibility?.teamMode || 'individual',
      customRules: c.eligibility?.customRules || ''
    },
    categories: (c.categories || []).map(({ id, name, eligibilityOverride }) => ({
      id,
      name,
      ...(eligibilityOverride?.minAge != null ? { minAge: eligibilityOverride.minAge } : {}),
      ...(eligibilityOverride?.maxAge != null ? { maxAge: eligibilityOverride.maxAge } : {})
    })),
    prizes: (c.prizes || []).map(({ name, type, value, conditions }) => ({
      name,
      type,
      value,
      conditions
    })),
    terms: c.terms || '',
    method: c.method || 'online-submission'
  };
}
async function list(db) {
  const snap = await db
    .collection('competitions')
    .where('publicVisibility', '==', true)
    .limit(101)
    .get();
  return {
    items: snap.docs
      .filter((doc) => visible(doc.data()))
      .map((doc) => summary(doc.id, doc.data()))
      .sort((a, b) =>
        String(b.announcement || b.updatedAt).localeCompare(String(a.announcement || a.updatedAt))
      )
      .slice(0, 100),
    more: snap.size > 100
  };
}
async function get(db, slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,100}$/.test(slug)) return null;
  const snap = await db.collection('competitions').where('slug', '==', slug).limit(1).get(),
    doc = snap.docs[0];
  if (!doc || !visible(doc.data())) return null;
  const competition = doc.data(),
    forms =
      competition.configVersion > 0
        ? (
            await db
              .collection('registrationForms')
              .where('competitionId', '==', doc.id)
              .limit(31)
              .get()
          ).docs
            .filter(
              (row) =>
                row.data().published === true &&
                Identity.phaseOpen(competition, row.data().competitionPhase)
            )
            .map((row) => ({
              id: row.id,
              title: row.data().title,
              phase: row.data().competitionPhase,
              expiryDate: row.data().expiryDate
            }))
            .slice(0, 30)
        : [];
  return { ...detail(doc.id, competition), forms };
}
module.exports = { visible, summary, detail, list, get };
