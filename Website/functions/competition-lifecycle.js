'use strict';
const { transition } = require('./competition-engine');
const Quiz = require('./competition-quiz');
const QuizAttempts = require('./competition-quiz-attempts');
const fault = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const phaseForStage = (stage) =>
  stage === 'registration-open'
    ? 'registration'
    : stage === 'submission-open'
      ? 'submission'
      : null;

function entryReadiness(config, stage, forms, now = Date.now()) {
  const phase = phaseForStage(stage);
  if (!phase) return;
  if (
    (phase === 'registration' &&
      !['online-submission', 'in-person', 'hybrid'].includes(config.method)) ||
    (phase === 'submission' &&
      !['online-submission', 'hybrid', 'online-assessment'].includes(config.method))
  )
    fault(409, 'This participation method needs its own entry workflow before opening.');
  if (config.eligibility.audience === 'members' || config.eligibility.membershipVerification)
    fault(409, 'Membership verification is not ready for competition entries.');
  if (config.eligibility.teamMode !== 'individual')
    fault(409, 'Team registration is not ready for competition entries.');
  if (
    config.fees.registration > 0 ||
    config.fees.entry > 0 ||
    config.fees.categoryFees.some((row) => row.amount > 0)
  )
    fault(409, 'Paid competition entries require the shared live payment workflow.');
  const open =
    phase === 'registration' ? config.schedule.registrationOpen : config.schedule.submissionOpen;
  const close =
    phase === 'registration' ? config.schedule.registrationClose : config.schedule.submissionClose;
  if (!open || !close || Date.parse(open) > now || Date.parse(close) <= now)
    fault(409, 'Set an active opening and future closing date before opening entries.');
  const matching = forms.filter(
    (form) =>
      form.competitionPhase === phase &&
      form.published === true &&
      form.expiresAt &&
      Date.parse(form.expiresAt) > now
  );
  if (!matching.length)
    fault(409, 'Publish a linked Form Builder form for this stage before opening entries.');
  if (config.method === 'online-assessment') {
    QuizAttempts.policy(config);
    Quiz.validate(config, matching);
  }
  if (!config.description || !config.instructions || !config.terms || !config.contactEmail)
    fault(
      409,
      'Complete the description, instructions, terms and contact email before opening entries.'
    );
}
function checkPublicationSchedule(config, now) {
  for (const [stage, start, end, label] of [
    ['registration-open', 'registrationOpen', 'registrationClose', 'registration'],
    ['submission-open', 'submissionOpen', 'submissionClose', 'submissions'],
    ['community-voting', 'votingOpen', 'votingClose', 'community voting']
  ]) {
    if (!config.stages.includes(stage)) continue;
    const opens = Date.parse(config.schedule?.[start]);
    const closes = Date.parse(config.schedule?.[end]);
    if (!(opens < closes && closes > now)) {
      fault(409, 'Set an opening and future closing date for ' + label + ' before publishing.');
    }
  }
}

function publishReadiness(config, forms, now = Date.now()) {
  const next = config.stages[1];
  if (!next) fault(409, 'Add a stage after Draft before publishing.');
  if (!['coming-soon', 'registration-open', 'submission-open'].includes(next))
    fault(
      409,
      'Choose Coming Soon, Registration Open or Submission Open as the first public stage.'
    );
  if (!config.name || !config.description || !config.contactEmail || !config.terms)
    fault(409, 'Complete the name, description, contact email and terms before publishing.');
  checkPublicationSchedule(config, now);
  entryReadiness(config, next, forms, now);
  return next;
}
function advance(
  config,
  current,
  next,
  forms,
  { reason = '', now = Date.now(), approvedPackets = 0, finalScores = 0, approved = false } = {}
) {
  if (
    ![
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
    ].includes(next)
  )
    fault(409, 'This competition stage is not enabled yet.');
  const change = transition(config, current, next, { reason, approved });
  entryReadiness(config, next, forms, now);
  if (
    ['preliminary-assessment', 'initial-judging', 'live-assessment'].includes(next) &&
    approvedPackets < 1
  )
    fault(409, 'Approve at least one anonymous judging packet before opening assessment.');
  if (
    ['shortlisting', 'final-judging', 'awaiting-approval'].includes(next) &&
    config.scoring.judging > 0 &&
    finalScores < 1
  )
    fault(409, 'A final judge assessment is required before advancing.');
  if (next === 'community-voting') {
    if (
      approvedPackets < 1 ||
      config.voting?.enabled !== true ||
      !['one-per-person', 'verified-public'].includes(config.voting.method) ||
      config.voting.limit !== 1 ||
      config.voting.verification !== true
    )
      fault(
        409,
        'Prepare approved entries and one verified vote per person before opening voting.'
      );
    if (
      !config.schedule?.votingOpen ||
      !config.schedule?.votingClose ||
      Date.parse(config.schedule.votingOpen) > now ||
      Date.parse(config.schedule.votingClose) <= now
    )
      fault(409, 'Voting must be within its configured opening and closing dates.');
  }
  return change;
}
module.exports = { entryReadiness, publishReadiness, advance, phaseForStage };
