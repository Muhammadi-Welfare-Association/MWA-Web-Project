import React, { useEffect, useState } from 'react';
import { registrationApi } from './registration-client.js';
import RegistrationFields from './RegistrationFields.jsx';
import { fieldVisible } from '../functions/registration-model.mjs';

export default function CompetitionFormPreview({ competitionId, formId, eligibility, onClose }) {
  const [form, setForm] = useState(null),
    [answers, setAnswers] = useState({}),
    [screen, setScreen] = useState('verify'),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setForm(null);
    setError('');
    registrationApi('/admin/' + formId, {}, true)
      .then((data) => {
        if (!active) return;
        if (data.form.competitionId !== competitionId)
          throw Error('This form is no longer linked to this competition.');
        setForm(data.form);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      });
    return () => {
      active = false;
    };
  }, [competitionId, formId]);
  const ageRequired =
    eligibility?.guardianConsent || eligibility?.minAge != null || eligibility?.maxAge != null;
  const locked = form
    ? Object.fromEntries(
        form.fields
          .filter((field) => field.type === 'email')
          .map((field) => [field.id, 'visitor@example.org'])
      )
    : {};
  return (
    <section
      className="competition-detail competition-form-preview"
      aria-label="Visitor form preview"
    >
      <div className="competition-entry-head">
        <div>
          <div className="eyebrow">VISITOR PREVIEW · NO DATA SENT</div>
          <h3>{form?.title || 'Loading form…'}</h3>
        </div>
        <button type="button" onClick={onClose}>
          Close preview
        </button>
      </div>
      {error && (
        <p role="alert" className="competition-error">
          {error}
        </p>
      )}
      {form && (
        <>
          <ol className="competition-entry-steps">
            <li className={screen === 'verify' ? 'is-current' : 'is-complete'}>
              <span>1</span> Verify contact
            </li>
            <li className={screen === 'form' ? 'is-current' : ''}>
              <span>2</span> Complete entry
            </li>
            <li>
              <span>3</span> Confirmation
            </li>
          </ol>
          {screen === 'verify' ? (
            <div>
              <p>
                Visitors verify their email or mobile before seeing the questions. Signed-in users
                with a verified contact skip this step.
              </p>
              <button
                type="button"
                onClick={() => {
                  setAnswers(locked);
                  setScreen('form');
                }}
              >
                Preview after verification
              </button>
            </div>
          ) : (
            <div>
              <p>{form.description}</p>
              <p>{form.purpose}</p>
              <p>
                Example verified email: visitor@example.org. This preview does not submit or upload
                files.
              </p>
              {ageRequired && (
                <div className="competition-guardian">
                  <label>
                    Participant date of birth *<input type="date" disabled />
                  </label>
                  {eligibility?.guardianConsent && (
                    <>
                      <p>
                        For entrants under 18, the form also asks for a parent or guardian name,
                        email and explicit consent. A six-digit email code verifies the guardian
                        contact before submission.
                      </p>
                      <label>
                        Parent or guardian name
                        <input disabled />
                      </label>
                      <label>
                        Parent or guardian email
                        <input disabled />
                      </label>
                    </>
                  )}
                </div>
              )}
              <RegistrationFields
                fields={form.fields}
                answers={answers}
                lockedValues={locked}
                onChange={(id, value) =>
                  setAnswers((current) => {
                    const next = { ...current, [id]: value };
                    for (const field of form.fields)
                      if (!fieldVisible(field, next)) delete next[field.id];
                    return next;
                  })
                }
              />
              <div className="registration-actions">
                <button type="button" onClick={() => setAnswers(locked)}>
                  Clear
                </button>
                <button type="button" onClick={onClose}>
                  Cancel
                </button>
                <button type="button" disabled>
                  Submit entry · preview only
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
