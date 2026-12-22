import React, { useEffect, useRef, useState } from 'react';
import { getToken } from 'firebase/app-check';
import { appCheckHeaders } from './app-check-headers.js';
import { appCheck, auth } from '@calendar/firebase/firebase.js';
import {
  clearBookingPhoneRecaptcha,
  confirmBookingPhoneCode,
  sendBookingPhoneCode
} from '@calendar/services/phoneBookingAuth.js';
import { validateAnswers, fieldVisible } from '../functions/registration-model.mjs';
import RegistrationFields from './RegistrationFields.jsx';
import { normaliseVerifiedContact, verifiedFields } from './competition-entry-contact.mjs';
import './registrations.css';

async function verification(action, body) {
  if (!appCheck)
    throw Error('The MWA security check is unavailable. Refresh the page and try again.');
  const attestation = await getToken(appCheck),
    response = await fetch('/api/competitions/verify/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': attestation.token },
      body: JSON.stringify(body)
    }),
    data = await response.json();
  if (!response.ok) throw Error(data.error || 'Contact verification could not be completed.');
  return data;
}
export default function CompetitionEntry({ competition, formMeta, onClose }) {
  const sessionId = useRef(crypto.randomUUID()),
    requestId = useRef(crypto.randomUUID()),
    signedIn = Boolean(
      auth.currentUser &&
      ((auth.currentUser.emailVerified && auth.currentUser.email) ||
        (!competition.eligibility?.requiresVerifiedEmail && auth.currentUser.phoneNumber))
    );
  const [verified, setVerified] = useState(null),
    [method, setMethod] = useState('email'),
    [contact, setContact] = useState(''),
    [code, setCode] = useState(''),
    [challenge, setChallenge] = useState(null),
    [phoneConfirmation, setPhoneConfirmation] = useState(null),
    [proof, setProof] = useState(null),
    [form, setForm] = useState(null),
    [answers, setAnswers] = useState({}),
    [errors, setErrors] = useState({}),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reference, setReference] = useState(''),
    [quiz, setQuiz] = useState(null),
    [clock, setClock] = useState(Date.now()),
    [dateOfBirth, setDateOfBirth] = useState(''),
    [categoryId, setCategoryId] = useState(''),
    [guardianName, setGuardianName] = useState(''),
    [guardianEmail, setGuardianEmail] = useState(''),
    [guardianConsent, setGuardianConsent] = useState(false),
    [guardianCode, setGuardianCode] = useState(''),
    [guardianChallenge, setGuardianChallenge] = useState(null),
    [guardianProof, setGuardianProof] = useState(null);
  const account = auth.currentUser,
    verifiedMethod = signedIn
      ? account?.emailVerified && account?.email
        ? 'email'
        : 'mobile'
      : verified?.method,
    verifiedValue = signedIn
      ? normaliseVerifiedContact(
          verifiedMethod,
          verifiedMethod === 'email' ? account?.email : account?.phoneNumber
        )
      : verified?.contact;
  const lockedFields = form ? verifiedFields(form.fields, verifiedMethod, verifiedValue) : {};
  const ageRequired =
    competition.eligibility?.guardianConsent ||
    competition.eligibility?.minAge != null ||
    competition.eligibility?.maxAge != null ||
    competition.categories?.some((row) => row.minAge != null || row.maxAge != null);
  const today = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
    .formatToParts(new Date())
    .filter((part) => part.type !== 'literal')
    .reduce((all, part) => ({ ...all, [part.type]: part.value }), {});
  const localToday = today.year + '-' + today.month + '-' + today.day;
  const age = dateOfBirth
    ? Number(today.year) -
      Number(dateOfBirth.slice(0, 4)) -
      (localToday.slice(5) < dateOfBirth.slice(5) ? 1 : 0)
    : null;
  const guardianRequired = competition.eligibility?.guardianConsent && age !== null && age < 18;
  useEffect(() => () => clearBookingPhoneRecaptcha(), []);
  useEffect(() => {
    if (!quiz) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [quiz?.deadlineAt]);
  const quizRemaining = quiz ? Math.max(0, Math.ceil((quiz.deadlineAt - clock) / 1000)) : null;
  useEffect(() => {
    if (!proof && !signedIn) return;
    let active = true;
    setBusy(true);
    setError('');
    (async () => {
      const headers = {},
        query = proof ? '?' + new URLSearchParams(proof) : '';
      if (signedIn) headers.Authorization = 'Bearer ' + (await auth.currentUser.getIdToken());
      const response = await fetch('/api/registrations/' + formMeta.id + query, {
          headers,
          cache: 'no-store'
        }),
        data = await response.json();
      if (!response.ok) throw Error(data.error || 'The entry form could not be opened.');
      if (active) {
        setForm(data.form);
        setQuiz(data.quiz || null);
        setClock(Date.now());
        setAnswers((current) => ({
          ...current,
          ...verifiedFields(data.form.fields, verifiedMethod, verifiedValue)
        }));
      }
    })()
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [proof, signedIn, formMeta.id, verified?.method, verified?.contact]);
  async function begin(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const next = await verification('start', {
        competitionId: competition.id,
        phase: formMeta.phase,
        method,
        contact,
        sessionId: sessionId.current
      });
      setChallenge(next);
      setCode('');
      if (method === 'mobile') setPhoneConfirmation(await sendBookingPhoneCode(contact));
    } catch (problem) {
      setChallenge(null);
      setPhoneConfirmation(null);
      clearBookingPhoneRecaptcha();
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (method === 'email')
        await verification('email', {
          challengeId: challenge.challengeId,
          sessionId: sessionId.current,
          code
        });
      else {
        const idToken = await confirmBookingPhoneCode(phoneConfirmation, code);
        await verification('mobile', {
          challengeId: challenge.challengeId,
          sessionId: sessionId.current,
          idToken
        });
      }
      setVerified({ method, contact: normaliseVerifiedContact(method, contact) });
      setProof({ challengeId: challenge.challengeId, sessionId: sessionId.current });
      setChallenge(null);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function sendGuardianCode() {
    setBusy(true);
    setError('');
    try {
      const next = await verification('guardian-start', {
        competitionId: competition.id,
        phase: formMeta.phase,
        email: guardianEmail,
        sessionId: sessionId.current
      });
      setGuardianChallenge(next);
      setGuardianProof(null);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmGuardianCode() {
    setBusy(true);
    setError('');
    try {
      await verification('guardian-email', {
        challengeId: guardianChallenge.challengeId,
        sessionId: sessionId.current,
        code: guardianCode
      });
      setGuardianProof({
        challengeId: guardianChallenge.challengeId,
        sessionId: sessionId.current
      });
      setGuardianChallenge(null);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (!form || busy) return;
    if (quiz && Date.now() > quiz.deadlineAt) {
      setError('This quiz attempt has expired. Refresh to start another attempt if available.');
      return;
    }
    if (competition.categories?.length && !categoryId) {
      setError('Choose a competition category.');
      return;
    }
    if (ageRequired && !dateOfBirth) {
      setError('Enter the participant date of birth.');
      return;
    }
    if (guardianRequired && (!guardianName.trim() || !guardianConsent || !guardianProof)) {
      setError('Complete and verify parent or guardian consent.');
      return;
    }
    const next = validateAnswers(form.fields, answers);
    setErrors(next);
    setError('');
    if (Object.keys(next).length) {
      setError('Check the highlighted answers.');
      return;
    }
    setBusy(true);
    try {
      const headers = { 'Content-Type': 'application/json', ...(await appCheckHeaders()) };
      if (signedIn) headers.Authorization = 'Bearer ' + (await auth.currentUser.getIdToken());
      const response = await fetch('/api/registrations/' + formMeta.id + '/submit', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            revision: form.revision,
            requestId: requestId.current,
            answers,
            verification: proof,
            eligibility:
              ageRequired || competition.categories?.length
                ? {
                    categoryId: categoryId || null,
                    ...(ageRequired ? { dateOfBirth } : {}),
                    ...(guardianRequired ? { guardianName, guardianEmail, guardianConsent } : {})
                  }
                : null,
            guardianVerification: guardianRequired ? guardianProof : null,
            website: ''
          })
        }),
        data = await response.json();
      if (!response.ok) throw Error(data.error || 'The entry could not be submitted.');
      setReference(data.reference);
      setAnswers({});
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-entry registration-card">
      <div className="competition-entry-head">
        <div>
          <div className="eyebrow">
            {formMeta.phase === 'registration' ? 'REGISTRATION' : 'ENTRY SUBMISSION'}
          </div>
          <h2>{formMeta.title}</h2>
        </div>
        <button type="button" className="btn alt small" onClick={onClose}>
          Close
        </button>
      </div>
      <ol className="competition-entry-steps" aria-label="Entry steps">
        <li className={signedIn || proof ? 'is-complete' : 'is-current'}>
          <span>1</span> Verify contact
        </li>
        <li className={form ? 'is-current' : ''}>
          <span>2</span> Complete entry
        </li>
        <li className={reference ? 'is-complete' : ''}>
          <span>3</span> Confirmation
        </li>
      </ol>
      {error && (
        <p role="alert" className="competition-error">
          {error}
        </p>
      )}
      {reference ? (
        <div role="status">
          <h3>Entry received</h3>
          <p>
            Your reference is <strong>{reference}</strong>. Keep it for future enquiries.
          </p>
        </div>
      ) : (
        <>
          {!signedIn && !proof && !challenge && (
            <form onSubmit={begin}>
              <p>
                {competition.eligibility?.requiresVerifiedEmail
                  ? 'Verify your email before the questions open.'
                  : 'Verify your email or mobile before the questions open.'}
              </p>
              <fieldset disabled={busy}>
                <legend>Verify your contact</legend>
                <label>
                  <input
                    type="radio"
                    name="verify-method"
                    checked={method === 'email'}
                    onChange={() => {
                      setMethod('email');
                      setContact('');
                      setError('');
                    }}
                  />{' '}
                  Email
                </label>
                {!competition.eligibility?.requiresVerifiedEmail && (
                  <label>
                    <input
                      type="radio"
                      name="verify-method"
                      checked={method === 'mobile'}
                      onChange={() => {
                        setMethod('mobile');
                        setContact('');
                        setError('');
                      }}
                    />{' '}
                    Mobile
                  </label>
                )}
                <label>
                  {method === 'email' ? 'Email address' : 'Mobile number'}
                  <input
                    required
                    type={method === 'email' ? 'email' : 'tel'}
                    autoComplete={method === 'email' ? 'email' : 'tel'}
                    value={contact}
                    onChange={(event) => setContact(event.target.value)}
                    placeholder={method === 'mobile' ? '04xx xxx xxx' : ''}
                  />
                </label>
                <button className="btn" type="submit">
                  Send verification code
                </button>
              </fieldset>
            </form>
          )}
          {!signedIn && challenge && (
            <form onSubmit={confirm}>
              <p>Enter the code sent to {challenge.maskedContact}.</p>
              <fieldset disabled={busy}>
                <label>
                  Verification code
                  <input
                    required
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </label>
                <button className="btn" type="submit">
                  Verify and continue
                </button>
                <button
                  className="btn alt"
                  type="button"
                  onClick={() => {
                    setChallenge(null);
                    setPhoneConfirmation(null);
                    setCode('');
                    clearBookingPhoneRecaptcha();
                  }}
                >
                  Start again
                </button>
              </fieldset>
            </form>
          )}
          <div id="booking-phone-recaptcha" />
          {busy && <p role="status">Please wait…</p>}
          {form && (
            <form className="competition-entry-fields" onSubmit={submit}>
              {quiz && (
                <p role="timer">
                  Quiz attempt {quiz.attemptNo} · {Math.floor(quizRemaining / 60)}:
                  {String(quizRemaining % 60).padStart(2, '0')} remaining
                  {quizRemaining === 0
                    ? ' · Time expired; refresh to start another attempt if available.'
                    : ''}
                </p>
              )}
              <p>{form.description}</p>
              <p>{form.purpose}</p>
              <p>Fields marked * are required. Your verified contact is used for this entry.</p>
              <fieldset disabled={busy || quizRemaining === 0}>
                <legend>Your details and entry</legend>
                {competition.categories?.length > 0 && (
                  <label>
                    Competition category *
                    <select
                      required
                      value={categoryId}
                      onChange={(event) => setCategoryId(event.target.value)}
                    >
                      <option value="">Choose a category</option>
                      {competition.categories.map((row) => (
                        <option key={row.id} value={row.id}>
                          {row.name}
                          {row.minAge != null || row.maxAge != null
                            ? ` · ages ${row.minAge ?? 0}–${row.maxAge ?? '+'}`
                            : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {ageRequired && (
                  <div className="competition-guardian">
                    <label>
                      Participant date of birth *
                      <input
                        type="date"
                        required
                        max={localToday}
                        value={dateOfBirth}
                        onChange={(event) => {
                          setDateOfBirth(event.target.value);
                          setGuardianProof(null);
                          setGuardianChallenge(null);
                        }}
                      />
                    </label>
                    {guardianRequired && (
                      <>
                        <p>
                          For an entrant under 18, a parent or guardian must consent and verify
                          their email.
                        </p>
                        <label>
                          Parent or guardian name *
                          <input
                            required
                            value={guardianName}
                            onChange={(event) => setGuardianName(event.target.value)}
                          />
                        </label>
                        <label>
                          Parent or guardian email *
                          <input
                            type="email"
                            required
                            value={guardianEmail}
                            onChange={(event) => {
                              setGuardianEmail(event.target.value);
                              setGuardianProof(null);
                              setGuardianChallenge(null);
                            }}
                          />
                        </label>
                        <label className="registration-check">
                          <input
                            type="checkbox"
                            required
                            checked={guardianConsent}
                            onChange={(event) => setGuardianConsent(event.target.checked)}
                          />{' '}
                          I confirm the parent or guardian has reviewed the competition terms and
                          consents to this entry. They must provide their email code.
                        </label>
                        {guardianProof ? (
                          <p role="status">Guardian email verified.</p>
                        ) : (
                          <div>
                            <button
                              type="button"
                              className="btn alt"
                              disabled={
                                busy || !guardianName.trim() || !guardianConsent || !guardianEmail
                              }
                              onClick={sendGuardianCode}
                            >
                              Send guardian code
                            </button>
                            {guardianChallenge && (
                              <label>
                                Guardian code sent to {guardianChallenge.maskedContact}
                                <input
                                  inputMode="numeric"
                                  pattern="[0-9]{6}"
                                  maxLength={6}
                                  value={guardianCode}
                                  onChange={(event) => setGuardianCode(event.target.value)}
                                />
                                <button
                                  type="button"
                                  className="btn alt"
                                  disabled={busy || !/^[0-9]{6}$/.test(guardianCode)}
                                  onClick={confirmGuardianCode}
                                >
                                  Verify guardian code
                                </button>
                              </label>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
                <RegistrationFields
                  fields={form.fields}
                  answers={answers}
                  errors={errors}
                  lockedValues={lockedFields}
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
                  <button
                    type="button"
                    className="btn alt"
                    onClick={() => {
                      setAnswers({ ...lockedFields });
                      setDateOfBirth('');
                      setCategoryId('');
                      setGuardianName('');
                      setGuardianEmail('');
                      setGuardianConsent(false);
                      setGuardianProof(null);
                      setGuardianChallenge(null);
                      setErrors({});
                      setError('');
                    }}
                  >
                    Clear
                  </button>
                  <button type="button" className="btn alt" onClick={onClose}>
                    Cancel
                  </button>
                  <button type="submit" className="btn">
                    Submit entry
                  </button>
                </div>
              </fieldset>
            </form>
          )}
        </>
      )}
    </section>
  );
}
