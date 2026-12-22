'use strict';
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
function validate(config, forms) {
  if (config.method !== 'online-assessment') return;
  if (
    config.assessment.method !== 'automatic-quiz' ||
    config.scoring.automatic !== 100 ||
    config.scoring.judging !== 0 ||
    config.scoring.voting !== 0
  )
    fail(409, 'Online assessments currently require 100% automatic quiz scoring.');
  const questions = config.quiz?.questions || [];
  if (!questions.length) fail(409, 'Configure at least one scored quiz question.');
  const linked = forms.filter(
    (form) => form.competitionPhase === 'submission' && form.published === true
  );
  if (!linked.length) fail(409, 'Publish a linked quiz form before opening.');
  for (const form of linked) {
    for (const item of questions) {
      const field = form.fields?.find((row) => row.id === item.fieldId);
      if (
        !field ||
        !['radio', 'select'].includes(field.type) ||
        !field.required ||
        !field.options?.includes(item.answer)
      )
        fail(409, 'Every quiz answer must match a required choice in the linked form.');
    }
  }
}
function score(config, form, answers) {
  validate(config, [form]);
  const questions = config.quiz.questions,
    total = questions.reduce((sum, row) => sum + row.points, 0);
  if (total <= 0) fail(409, 'Quiz point total is invalid.');
  const earned = questions.reduce(
    (sum, row) => sum + (answers[row.fieldId] === row.answer ? row.points : 0),
    0
  );
  return Number(((earned / total) * 100).toFixed(6));
}
module.exports = { validate, score };
