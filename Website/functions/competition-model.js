'use strict';
const { randomUUID } = require('node:crypto');
const TYPES = [
  'logo-design',
  'art',
  'photography',
  'quran-recitation',
  'islamic-knowledge',
  'essay',
  'speech',
  'poetry',
  'quiz',
  'video',
  'talent',
  'children',
  'community-awards',
  'general',
  'custom'
];
const METHODS = ['online-submission', 'in-person', 'online-assessment', 'hybrid'];
const STAGES = [
  'draft',
  'coming-soon',
  'registration-open',
  'registration-closed',
  'submission-open',
  'submission-closed',
  'eligibility-review',
  'preliminary-assessment',
  'initial-judging',
  'shortlisting',
  'community-voting',
  'live-assessment',
  'final-judging',
  'awaiting-approval',
  'results-published',
  'award-distribution',
  'completed',
  'archived',
  'cancelled'
];
const AI_POLICIES = [
  'prohibited',
  'limited-disclosed',
  'permitted-disclosed',
  'unrestricted',
  'not-applicable',
  'custom'
];
const FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'date',
  'email',
  'phone',
  'select',
  'radio',
  'checkboxes',
  'multi-select',
  'address',
  'image',
  'document',
  'audio',
  'video',
  'files',
  'url',
  'consent',
  'acknowledgement',
  'heading'
];
const SCHEDULE_KEYS = [
  'announcement',
  'registrationOpen',
  'registrationClose',
  'submissionOpen',
  'submissionClose',
  'eligibilityReviewStart',
  'eligibilityReviewEnd',
  'judgingStart',
  'judgingEnd',
  'shortlist',
  'votingOpen',
  'votingClose',
  'finalApproval',
  'winnerAnnouncement',
  'awardCeremony',
  'certificateIssue'
];
function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}
function str(value, max = 500, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    fail('Check the competition text fields.');
  return value.trim();
}
function bool(value) {
  if (typeof value !== 'boolean') fail('Choose a valid yes or no setting.');
  return value;
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail('Choose a valid number within the allowed range.');
  return value;
}
function list(value, max = 50) {
  if (!Array.isArray(value) || value.length > max) fail('Check the list length.');
  return value;
}
function date(value) {
  if (value === null || value === '') return null;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    fail('Use an ISO date and time with a timezone.');
  return new Date(value).toISOString();
}
function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value))
    fail('Use a valid identifier.');
  return value;
}
function money(value) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1000000 ||
    Math.round(value * 100) !== value * 100
  )
    fail('Choose a valid amount.');
  return value;
}
function uniqueRows(rows, max, clean) {
  const seen = new Set();
  return list(rows, max).map((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('Check list entries.');
    const value = clean(row, i);
    if (seen.has(value.id)) fail('Identifiers must be unique.');
    seen.add(value.id);
    return value;
  });
}
function cleanFields(fields) {
  const cleaned = uniqueRows(fields, 80, (row) => {
    const field = {
      id: id(row.id),
      type: str(row.type, 30),
      label: str(row.label, 200, true),
      helpText: str(row.helpText || '', 500),
      required: bool(row.required),
      visibility: row.visibility === 'private' ? 'private' : 'public',
      options: list(row.options || [], 50).map((v) => str(v, 200, true)),
      min: row.min == null ? null : integer(row.min, 0, 100000),
      max: row.max == null ? null : integer(row.max, 0, 100000),
      showWhen:
        row.showWhen == null
          ? null
          : { fieldId: id(row.showWhen.fieldId), equals: str(row.showWhen.equals, 200) }
    };
    if (
      !FIELD_TYPES.includes(field.type) ||
      (field.min != null && field.max != null && field.max < field.min)
    )
      fail('Check the form field type and limits.');
    if (
      ['select', 'radio', 'checkboxes', 'multi-select'].includes(field.type) &&
      field.options.length < 2
    )
      fail('Choice fields need at least two options.');
    return field;
  });
  for (const [i, field] of cleaned.entries()) {
    if (
      field.showWhen &&
      !cleaned.slice(0, i).some((previous) => previous.id === field.showWhen.fieldId)
    )
      fail('Conditional fields must refer to an earlier field.');
  }
  return cleaned;
}
function cleanConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('Provide a competition configuration.');
  const c = {};
  c.name = str(input.name, 180, true);
  c.type = str(input.type, 80, true);
  if (!TYPES.includes(c.type)) fail('Choose a competition type.');
  c.customType = c.type === 'custom' ? str(input.customType, 100, true) : '';
  c.method = str(input.method, 40, true);
  if (!METHODS.includes(c.method)) fail('Choose a participation method.');
  c.description = str(input.description || '', 10000);
  c.objectives = str(input.objectives || '', 4000);
  c.theme = str(input.theme || '', 300);
  c.department = str(input.department || '', 160);
  c.coordinator = str(input.coordinator || '', 160);
  c.instructions = str(input.instructions || '', 10000);
  c.contactEmail = str(input.contactEmail || '', 200);
  if (c.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.contactEmail))
    fail('Check the contact email.');
  c.bannerUrl = str(input.bannerUrl || '', 500);
  c.thumbnailUrl = str(input.thumbnailUrl || '', 500);
  for (const url of [c.bannerUrl, c.thumbnailUrl])
    if (url && !/^https:\/\/[^\s]+$/i.test(url)) fail('Images must use secure HTTPS URLs.');
  c.faq = uniqueRows(input.faq || [], 30, (row) => ({
    id: id(row.id),
    question: str(row.question, 300, true),
    answer: str(row.answer, 2000, true)
  }));
  c.timezone = str(input.timezone || 'Australia/Sydney', 80, true);
  try {
    new Intl.DateTimeFormat('en-AU', { timeZone: c.timezone });
  } catch {
    fail('Choose a valid timezone.');
  }
  c.schedule = {};
  for (const key of SCHEDULE_KEYS) c.schedule[key] = date(input.schedule?.[key] ?? null);
  for (const [a, b] of [
    ['registrationOpen', 'registrationClose'],
    ['submissionOpen', 'submissionClose'],
    ['votingOpen', 'votingClose'],
    ['judgingStart', 'judgingEnd']
  ])
    if (c.schedule[a] && c.schedule[b] && c.schedule[a] >= c.schedule[b])
      fail(`${b} must follow ${a}.`);
  const e = input.eligibility || {};
  c.eligibility = {
    audience: e.audience === 'members' ? 'members' : 'public',
    geography: str(e.geography || '', 200),
    minAge: e.minAge == null ? null : integer(e.minAge, 0, 120),
    maxAge: e.maxAge == null ? null : integer(e.maxAge, 0, 120),
    teamMode: ['individual', 'team', 'both'].includes(e.teamMode) ? e.teamMode : 'individual',
    minTeamSize: integer(e.minTeamSize ?? 1, 1, 100),
    maxTeamSize: integer(e.maxTeamSize ?? 1, 1, 100),
    maxEntries: integer(e.maxEntries ?? 1, 1, 100),
    guardianConsent: bool(e.guardianConsent ?? false),
    membershipVerification: bool(e.membershipVerification ?? false),
    excludeAssignedJudges: bool(e.excludeAssignedJudges ?? false),
    declarations: list(e.declarations || [], 30).map((v) => str(v, 500, true)),
    customRules: str(e.customRules || '', 4000)
  };
  if (
    c.eligibility.minAge != null &&
    c.eligibility.maxAge != null &&
    c.eligibility.minAge > c.eligibility.maxAge
  )
    fail('Minimum age exceeds maximum age.');
  if (c.eligibility.minTeamSize > c.eligibility.maxTeamSize)
    fail('Minimum team size exceeds maximum team size.');
  c.categories = uniqueRows(input.categories || [], 30, (row) => ({
    id: id(row.id),
    name: str(row.name, 120, true),
    eligibilityOverride: row.eligibilityOverride
      ? {
          minAge:
            row.eligibilityOverride.minAge == null
              ? null
              : integer(row.eligibilityOverride.minAge, 0, 120),
          maxAge:
            row.eligibilityOverride.maxAge == null
              ? null
              : integer(row.eligibilityOverride.maxAge, 0, 120),
          membersOnly: bool(row.eligibilityOverride.membersOnly ?? false),
          maxEntries: integer(
            row.eligibilityOverride.maxEntries ?? c.eligibility.maxEntries,
            1,
            100
          )
        }
      : null,
    participantLimit: row.participantLimit == null ? null : integer(row.participantLimit, 1, 100000)
  }));
  for (const category of c.categories)
    if (
      category.eligibilityOverride?.minAge != null &&
      category.eligibilityOverride?.maxAge != null &&
      category.eligibilityOverride.minAge > category.eligibilityOverride.maxAge
    )
      fail('Category minimum age exceeds maximum age.');
  c.form = {
    registration: cleanFields(input.form?.registration || []),
    submission: cleanFields(input.form?.submission || [])
  };
  c.ai = {
    policy: AI_POLICIES.includes(input.ai?.policy) ? input.ai.policy : 'not-applicable',
    permitted: str(input.ai?.permitted || '', 2000),
    prohibited: str(input.ai?.prohibited || '', 2000),
    evidence: str(input.ai?.evidence || '', 2000)
  };
  c.fees = {
    currency: 'AUD',
    registration: money(input.fees?.registration ?? 0),
    entry: money(input.fees?.entry ?? 0),
    categoryFees: uniqueRows(input.fees?.categoryFees || [], 30, (row) => ({
      id: id(row.id),
      amount: money(row.amount)
    })),
    refundPolicy: str(input.fees?.refundPolicy || '', 2000)
  };
  c.stages = list(
    input.stages || ['draft', 'registration-open', 'registration-closed', 'completed'],
    STAGES.length
  ).map((v) => str(v, 40, true));
  if (
    new Set(c.stages).size !== c.stages.length ||
    c.stages.some((s) => !STAGES.includes(s)) ||
    c.stages[0] !== 'draft'
  )
    fail('Choose unique valid stages beginning with draft.');
  if (
    (c.stages.includes('cancelled') && c.stages.at(-1) !== 'cancelled') ||
    (c.stages.includes('archived') &&
      (!c.stages.includes('completed') ||
        c.stages.indexOf('archived') < c.stages.indexOf('completed'))) ||
    (c.stages.includes('completed') &&
      c.stages
        .slice(c.stages.indexOf('completed') + 1)
        .some((s) => !['archived', 'cancelled'].includes(s)))
  )
    fail('Completed, archived and cancelled must be terminal workflow stages.');
  c.assessment = {
    anonymous: bool(input.assessment?.anonymous ?? false),
    criteria: uniqueRows(input.assessment?.criteria || [], 30, (row) => ({
      id: id(row.id),
      name: str(row.name, 200, true),
      weight: integer(row.weight, 0, 100)
    })),
    minimumJudges: integer(input.assessment?.minimumJudges ?? 1, 1, 100),
    method: [
      'weighted',
      'pass-fail',
      'ranking',
      'checklist',
      'automatic-quiz',
      'manual',
      'combined'
    ].includes(input.assessment?.method)
      ? input.assessment.method
      : 'weighted'
  };
  if (
    c.assessment.criteria.length &&
    c.assessment.criteria.reduce((s, r) => s + r.weight, 0) !== 100
  )
    fail('Judging criteria weights must total 100%.');
  c.voting = {
    enabled: bool(input.voting?.enabled ?? false),
    method: [
      'one-per-person',
      'multiple',
      'one-per-category',
      'ranked',
      'multiple-entries',
      'judges-only',
      'members-only',
      'participants-only',
      'verified-public'
    ].includes(input.voting?.method)
      ? input.voting.method
      : 'one-per-person',
    limit: integer(input.voting?.limit ?? 1, 1, 100),
    verification: bool(input.voting?.verification ?? true)
  };
  c.scoring = {
    judging: integer(input.scoring?.judging ?? 100, 0, 100),
    voting: integer(input.scoring?.voting ?? 0, 0, 100),
    automatic: integer(input.scoring?.automatic ?? 0, 0, 100),
    tieRule: str(input.scoring?.tieRule || 'approver-decision', 80, true),
    winnerCount: integer(input.scoring?.winnerCount ?? 1, 1, 100),
    automaticPublish: bool(input.scoring?.automaticPublish ?? false),
    allowNoAward: bool(input.scoring?.allowNoAward ?? false)
  };
  if (
    c.scoring.judging + c.scoring.voting + c.scoring.automatic !== 100 ||
    (!c.voting.enabled && c.scoring.voting > 0)
  )
    fail('Scoring weights must total 100%, with voting enabled when weighted.');
  c.quiz = {
    timeLimitMinutes: integer(input.quiz?.timeLimitMinutes ?? 20, 1, 180),
    questions: uniqueRows(input.quiz?.questions || [], 30, (row) => ({
      id: id(row.id),
      fieldId: id(row.fieldId),
      answer: str(row.answer, 100, true),
      points: integer(row.points, 1, 100)
    }))
  };
  if (new Set(c.quiz.questions.map((row) => row.fieldId)).size !== c.quiz.questions.length)
    fail('A quiz question may be scored once.');
  c.certificateTemplate = {
    message: str(input.certificateTemplate?.message || '', 100),
    signatoryName: str(input.certificateTemplate?.signatoryName || '', 60),
    signatoryTitle: str(input.certificateTemplate?.signatoryTitle || '', 60),
    footer: str(input.certificateTemplate?.footer || '', 120)
  };
  for (const value of Object.values(c.certificateTemplate))
    // eslint-disable-next-line no-control-regex -- Reject control bytes in the public configuration text.
    if (/[\x00-\x1f\x7f<>]/.test(value))
      fail('Certificate wording contains unsupported characters.');
  c.prizes = uniqueRows(input.prizes || [], 50, (row) => ({
    id: id(row.id),
    name: str(row.name, 120, true),
    type: str(row.type, 80, true),
    value: money(row.value ?? 0),
    conditions: str(row.conditions || '', 2000)
  }));
  c.deliverables = uniqueRows(input.deliverables || [], 50, (row) => ({
    id: id(row.id),
    name: str(row.name, 160, true),
    description: str(row.description || '', 2000),
    required: bool(row.required),
    formats: list(row.formats || [], 20).map((v) => str(v, 30, true))
  }));
  c.terms = str(input.terms || '', 20000);
  return c;
}
function slug(name) {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || randomUUID()
  );
}
module.exports = { TYPES, METHODS, STAGES, FIELD_TYPES, SCHEDULE_KEYS, cleanConfig, slug, fail };
