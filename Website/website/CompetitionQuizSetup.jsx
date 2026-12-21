import React, { useEffect, useState } from 'react';
export default function CompetitionQuizSetup({ competitionId, config, onChange, api }) {
  const [forms, setForms] = useState([]),
    [formId, setFormId] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    if (!competitionId) return;
    let active = true;
    api('/forms?id=' + encodeURIComponent(competitionId))
      .then((data) => {
        if (active) {
          const linked = data.items.filter((row) => row.competitionPhase === 'submission');
          setForms(linked);
          setFormId((current) =>
            linked.some((row) => row.id === current) ? current : linked[0]?.id || ''
          );
        }
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      });
    return () => {
      active = false;
    };
  }, [competitionId]);
  const form = forms.find((row) => row.id === formId),
    questions = (form?.fields || []).filter(
      (field) => field.required && ['radio', 'select'].includes(field.type)
    );
  function setAnswer(fieldId, patch) {
    const old = config.quiz?.questions || [],
      current = old.find((item) => item.fieldId === fieldId),
      next = current
        ? old.map((item) => (item.fieldId === fieldId ? { ...item, ...patch } : item))
        : [...old, { id: fieldId, fieldId, answer: '', points: 1, ...patch }];
    onChange({ ...config, quiz: { questions: next } });
  }
  function remove(fieldId) {
    onChange({
      ...config,
      quiz: { questions: (config.quiz?.questions || []).filter((item) => item.fieldId !== fieldId) }
    });
  }
  return (
    <section className="competition-detail competition-quiz-setup">
      <h3>Automatic quiz answers</h3>
      <p>
        Build and link the quiz in the shared Form Builder first. Required dropdown or
        multiple-choice questions can be scored here. Correct answers stay private.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {!competitionId ? (
        <p>Save the competition draft before linking a form.</p>
      ) : (
        <>
          <label className="competition-field">
            Time limit per attempt (minutes)
            <input
              type="number"
              min="1"
              max="180"
              value={config.quiz?.timeLimitMinutes ?? 20}
              onChange={(event) =>
                onChange({
                  ...config,
                  quiz: { ...config.quiz, timeLimitMinutes: Number(event.target.value) }
                })
              }
            />
          </label>
          <p>
            Each verified contact may start at most the configured maximum entries. Opening the quiz
            starts an attempt; leaving or timing out uses that attempt.
          </p>
          {forms.length ? (
            <label className="competition-field">
              Linked quiz form
              <select value={formId} onChange={(event) => setFormId(event.target.value)}>
                {forms.map((form) => (
                  <option key={form.id} value={form.id}>
                    {form.title}
                    {form.published ? ' · published' : ' · draft'}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>No submission form is linked. Open Forms to create one.</p>
          )}
          {questions.map((field) => {
            const answer = (config.quiz?.questions || []).find((row) => row.fieldId === field.id);
            return (
              <div className="competition-quiz-question" key={field.id}>
                <strong>{field.label}</strong>
                <label className="competition-field">
                  Correct answer
                  <select
                    value={answer?.answer || ''}
                    onChange={(event) => setAnswer(field.id, { answer: event.target.value })}
                  >
                    <option value="">Not scored</option>
                    {field.options.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                {answer && (
                  <>
                    <label className="competition-field">
                      Points
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={answer.points}
                        onChange={(event) =>
                          setAnswer(field.id, { points: Number(event.target.value) })
                        }
                      />
                    </label>
                    <button type="button" onClick={() => remove(field.id)}>
                      Remove scoring
                    </button>
                  </>
                )}
              </div>
            );
          })}
          {form && !questions.length && (
            <p>
              Add at least one required dropdown or multiple-choice question to this linked form.
            </p>
          )}
          <p>
            {(config.quiz?.questions || []).length} scored questions configured. Set assessment
            method to Automatic Quiz and automatic score weight to 100% before opening.
          </p>
        </>
      )}
    </section>
  );
}
