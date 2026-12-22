import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import MembershipConsentBox from './MembershipConsentBox.jsx';
import { consentFields } from './membership-consent-prompt.js';
import React, { useEffect, useRef, useState } from 'react';
import { registrationApi, expiryLabel, isFormOpen } from './registration-client.js';
import { validateAnswers, fieldVisible } from '../functions/registration-model.mjs';
import RegistrationFields from './RegistrationFields.jsx';
import { RegistrationIntroduction } from './RegistrationIntroduction.jsx';
import RegistrationPoster from './RegistrationPoster.jsx';
import { registrationReturn } from './learning-links.mjs';
import { serviceReturn } from './service-contact.mjs';
import './registrations.css';

export function RegistrationList({ panel = false }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [time, setTime] = useState(Date.now());
  const request = useRef(0);
  async function load(after = '') {
    const ticket = ++request.current;
    setBusy(true);
    setError('');
    try {
      const data = await registrationApi(after ? '?after=' + encodeURIComponent(after) : '');
      if (ticket !== request.current) return;
      setItems((current) =>
        after
          ? [...current, ...data.items.filter((item) => !current.some((old) => old.id === item.id))]
          : data.items
      );
      setNext(data.next);
    } catch (problem) {
      if (ticket === request.current) setError(problem.message);
    } finally {
      if (ticket === request.current) setBusy(false);
    }
  }
  useEffect(() => {
    load();
    const timer = setInterval(() => setTime(Date.now()), 60000);
    const refresh = () => {
      if (!document.hidden) {
        setTime(Date.now());
        load();
      }
    };
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request.current++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const visible = items.filter((form) => isFormOpen(form, time));
  return (
    <div className={'registration-list' + (panel ? ' is-panel' : '')}>
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="btn alt small" disabled={busy} onClick={() => load()}>
            Retry
          </button>
        </p>
      )}
      {!busy && !error && !visible.length && <p>No registrations are open at the moment.</p>}
      {visible.map((form) =>
        panel ? (
          // #353: the Home panel shows a compact row per form; details are on the form page.
          <a
            key={form.id}
            className="registration-list-item is-compact"
            href={'/registrations/?form=' + form.id}
          >
            <strong>{form.title}</strong>
            <span className="registration-list-arrow" aria-hidden="true">
              &rarr;
            </span>
          </a>
        ) : (
          <a
            key={form.id}
            className="registration-list-item"
            href={'/registrations/?form=' + form.id}
          >
            <strong>{form.title}</strong>
            <RegistrationIntroduction
              description={form.description}
              descriptionRuns={form.descriptionRuns}
              className="registration-introduction-content"
              as="span"
            />
            <small>Closes {expiryLabel(form.expiryDate)} (Sydney)</small>
            <b>Open form &rarr;</b>
          </a>
        )
      )}
      {busy && <p role="status">Loading registrations...</p>}
      {next && (
        <button type="button" className="btn alt small" disabled={busy} onClick={() => load(next)}>
          Load more forms
        </button>
      )}
    </div>
  );
}
export default function Registrations() {
  const params = new URLSearchParams(location.search),
    id = params.get('form'),
    shared = !!id && params.get('shared') === '1',
    from = params.get('from'),
    returnTo = id ? registrationReturn(from) || serviceReturn(from) : null;
  const [form, setForm] = useState(null),
    [answers, setAnswers] = useState({}),
    [errors, setErrors] = useState({}),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(!!id),
    [busy, setBusy] = useState(false),
    [reference, setReference] = useState(''),
    [time, setTime] = useState(Date.now()),
    [membershipConsent, setMembershipConsent] = useState(false);
  const requestId = useRef(crypto.randomUUID()),
    honeypot = useRef(null);
  useEffect(() => {
    window.mwaPageReady?.();
    if (!id) return;
    let active = true;
    if (!/^[a-f0-9-]{36}$/.test(id)) {
      setError('This form link is invalid.');
      setLoading(false);
      return;
    }
    registrationApi('/' + id)
      .then((data) => {
        if (active) setForm(data.form);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const timer = setInterval(() => setTime(Date.now()), 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id]);
  async function submit(event) {
    event.preventDefault();
    if (busy || reference) return;
    const problems = validateAnswers(form.fields, answers);
    setErrors(problems);
    setError('');
    if (Object.keys(problems).length) {
      setError('Check the highlighted answers before submitting.');
      return;
    }
    setBusy(true);
    try {
      const data = await registrationApi('/' + id + '/submit', {
        method: 'POST',
        body: JSON.stringify({
          revision: form.revision,
          requestId: requestId.current,
          answers,
          ...consentFields(membershipConsent),
          website: honeypot.current.value
        })
      });
      setReference(data.reference);
      setAnswers({});
      setMembershipConsent(false);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  const ConfirmationHeading = shared ? 'h1' : 'h2';
  const logo =
    typeof document !== 'undefined'
      ? document.querySelector('img.official-logo')?.getAttribute('src')
      : '';
  return (
    <section
      className={
        'registrations-page wrap' + (id && form?.poster && !reference ? ' has-poster' : '')
      }
    >
      {!shared && (
        <AdminBackButton
          label={returnTo ? returnTo.label : id ? 'All registrations' : 'Back to Home'}
          onBack={() =>
            location.assign(returnTo ? returnTo.href : id ? '/registrations/' : '/#today-panels')
          }
        />
      )}
      {(!shared || !reference) && (
        <>
          <div className="registration-brand">
            {logo && (
              <img
                className="registration-logo"
                data-cms-image="logo"
                src={logo}
                alt="Muhammadi Welfare Association logo"
              />
            )}
            <div className="eyebrow">
              {shared ? 'MUHAMMADI WELFARE ASSOCIATION' : 'MWA COMMUNITY'}
            </div>
          </div>
          <h1>{form?.title || 'Registrations'}</h1>
        </>
      )}

      {!id ? (
        <RegistrationList />
      ) : (
        <>
          {loading && <p role="status">Loading form...</p>}
          {error && <p role="alert">{error}</p>}
          {reference ? (
            <div role="status" className="registration-card">
              <ConfirmationHeading>Thank you.</ConfirmationHeading>
              <p>
                We have received your response. Your reference number is{' '}
                <strong>{reference}</strong>.
              </p>
            </div>
          ) : (
            form && (
              <>
                <RegistrationPoster form={form} />
                <RegistrationIntroduction
                  description={form.description}
                  descriptionRuns={form.descriptionRuns}
                  className="registration-introduction"
                  as="p"
                />
                <p>Closes at the end of {expiryLabel(form.expiryDate)} (Sydney time).</p>
                {form.event && (
                  <p>
                    Linked event:{' '}
                    {shared ? (
                      form.event.title
                    ) : (
                      <a
                        className="text-link"
                        href={
                          '/calendar/?date=' +
                          new Intl.DateTimeFormat('en-CA', {
                            timeZone: 'Australia/Sydney',
                            year: 'numeric',
                            month: '2-digit',
                            day: '2-digit'
                          }).format(new Date(form.event.startAt))
                        }
                      >
                        {form.event.title}
                      </a>
                    )}
                  </p>
                )}
                <p className="registration-purpose">{form.purpose}</p>
                <p>
                  Responses are private to authorised MWA Form Builder administrators. No sign-in is
                  required.
                </p>
                {!isFormOpen(form, time) ? (
                  <p role="status">This form has expired and no longer accepts responses.</p>
                ) : (
                  <form onSubmit={submit} noValidate>
                    <fieldset disabled={busy}>
                      <legend className="registration-sr-only">Your answers</legend>
                      <p>Fields marked * are required.</p>
                      <RegistrationFields
                        fields={form.fields}
                        answers={answers}
                        errors={errors}
                        onChange={(key, value) =>
                          setAnswers((current) => {
                            const next = { ...current, [key]: value };
                            for (const field of form.fields)
                              if (!fieldVisible(field, next)) delete next[field.id];
                            return next;
                          })
                        }
                      />
                      <MembershipConsentBox
                        checked={membershipConsent}
                        onChange={setMembershipConsent}
                      />
                      <label className="registration-honeypot" aria-hidden="true">
                        Leave this blank
                        <input ref={honeypot} tabIndex={-1} autoComplete="off" name="website" />
                      </label>
                      <button
                        type="button"
                        className="btn alt"
                        disabled={busy}
                        onClick={() => {
                          setAnswers({});
                          setErrors({});
                          setError('');
                        }}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        className="btn alt"
                        disabled={busy}
                        onClick={() => {
                          if (confirm('Cancel this response? Unsaved answers will be lost.'))
                            location.assign(returnTo ? returnTo.href : '/registrations/');
                        }}
                      >
                        Cancel
                      </button>
                      <button className="btn" type="submit">
                        {busy ? 'Submitting...' : 'Submit response'}
                      </button>
                    </fieldset>
                  </form>
                )}
              </>
            )
          )}
        </>
      )}
    </section>
  );
}
