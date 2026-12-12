'use strict';
const { createHash } = require('node:crypto');
const { STAGES, fail } = require('./competition-model');
function transition(config, current, next, { approved = false, reason = '' } = {}) {
  const stages = config?.stages;
  if (
    !Array.isArray(stages) ||
    !stages.length ||
    stages[0] !== 'draft' ||
    new Set(stages).size !== stages.length ||
    stages.some((s) => !STAGES.includes(s))
  )
    fail('Competition stages are invalid.');
  if (!stages.includes(current) || !stages.includes(next) || current === next)
    fail('Choose a configured next stage.');
  if (['archived', 'cancelled'].includes(current))
    fail('A closed competition cannot move to another stage.');
  if (next === 'cancelled') {
    if (!reason.trim()) fail('Record a cancellation reason.');
    return { from: current, to: next, reason: reason.trim() };
  }
  if (next === 'archived' && current !== 'completed')
    fail('Complete the competition before archiving.');
  if (next !== 'archived' && stages.indexOf(next) !== stages.indexOf(current) + 1)
    fail('Complete the current stage before moving forward.');
  if (
    (next === 'results-published' || (current === 'awaiting-approval' && next !== 'cancelled')) &&
    !approved
  )
    fail('An authorised results approval is required.');
  return { from: current, to: next, reason: reason.trim() };
}
function number(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)
    fail(`Check ${label}.`);
  return value;
}
function criterionScore(criteria, assessment) {
  if (!Array.isArray(criteria) || !criteria.length) fail('Weighted judging criteria are required.');
  let sum = 0;
  for (const criterion of criteria) {
    sum += (number(assessment?.[criterion.id], criterion.name) * criterion.weight) / 100;
  }
  return sum;
}
function judgeAggregate(config, assessments) {
  const method = config.assessment.method,
    finished = assessments.filter((a) => a && a.final === true);
  if (finished.length < config.assessment.minimumJudges)
    fail('Minimum completed assessments not met.');
  const unique = new Set();
  for (const assessment of finished) {
    if (
      typeof assessment.judgeId !== 'string' ||
      !assessment.judgeId ||
      unique.has(assessment.judgeId)
    )
      fail('A judge may assess an entry once.');
    unique.add(assessment.judgeId);
  }
  let scores;
  if (['weighted', 'combined'].includes(method))
    scores = finished.map((a) => criterionScore(config.assessment.criteria, a.criteria));
  else if (method === 'pass-fail')
    scores = finished.map((a) =>
      a.pass === true ? 100 : a.pass === false ? 0 : number(NaN, 'pass/fail assessment')
    );
  else if (method === 'ranking') scores = finished.map((a) => number(a.score, 'ranking score'));
  else if (method === 'checklist') scores = finished.map((a) => number(a.score, 'checklist score'));
  else if (method === 'manual') scores = finished.map((a) => number(a.score, 'manual score'));
  else if (method === 'automatic-quiz') scores = finished.map((a) => number(a.score, 'quiz score'));
  else fail('Unsupported assessment method.');
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}
function calculate(config, entries, { calculatedAt = new Date().toISOString() } = {}) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 5000)
    fail('Choose 1 to 5,000 eligible entries.');
  const w = config?.scoring;
  if (
    !w ||
    [w.judging, w.voting, w.automatic].some((v) => !Number.isInteger(v) || v < 0 || v > 100) ||
    w.judging + w.voting + w.automatic !== 100
  )
    fail('Result weights must total 100%.');
  if (w.voting && !config.voting?.enabled) fail('Voting is not enabled.');
  const seen = new Set(),
    maxVotes = Math.max(
      0,
      ...entries.map((e) => {
        if (!Number.isSafeInteger(e.votes) || e.votes < 0) fail('Check the verified vote totals.');
        return e.votes;
      })
    );
  const results = entries.map((entry) => {
    if (typeof entry.id !== 'string' || !entry.id || seen.has(entry.id))
      fail('Entries must have unique identifiers.');
    seen.add(entry.id);
    if (entry.eligible !== true) fail('Only eligible entries may be ranked.');
    const judging = w.judging ? judgeAggregate(config, entry.assessments || []) : 0,
      voting = w.voting && maxVotes ? (entry.votes / maxVotes) * 100 : 0,
      automatic = w.automatic ? number(entry.automaticScore, 'automatic score') : 0;
    const total =
      (judging * w.judging) / 100 + (voting * w.voting) / 100 + (automatic * w.automatic) / 100;
    return {
      entryId: entry.id,
      judging,
      verifiedVotes: entry.votes,
      voting,
      automatic,
      total: Number(total.toFixed(6))
    };
  });
  results.sort((a, b) => b.total - a.total || a.entryId.localeCompare(b.entryId));
  let rank = 0,
    previous = null;
  for (const [index, row] of results.entries()) {
    if (previous === null || Math.abs(row.total - previous) > 0.000001) rank = index + 1;
    row.rank = rank;
    previous = row.total;
  }
  const tieAtWinnerLine = results.filter((row) => row.rank <= w.winnerCount).length > w.winnerCount;
  const snapshot = {
    calculatedAt,
    method: config.assessment.method,
    weights: { judging: w.judging, voting: w.voting, automatic: w.automatic },
    normalisation: 'votes-relative-to-highest-verified-count',
    winnerCount: w.winnerCount,
    tieRule: w.tieRule,
    requiresTieDecision: tieAtWinnerLine,
    approvalRequired: true,
    rows: results
  };
  return {
    ...snapshot,
    digest: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
  };
}
module.exports = { transition, criterionScore, judgeAggregate, calculate };
