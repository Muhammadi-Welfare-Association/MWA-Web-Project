import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, CheckCircle2, MicVocal, Phone } from 'lucide-react';
import { startBookingVerification, verifyBookingMobile } from '@calendar/services/eventsService.js';
import { contactError, verificationPhone } from '@calendar/utils/contactVerification.mjs';
import { recitersApi } from './reciters-client.js';
import {
  AFTER_NOTE,
  RECITATIONS,
  completeMobile,
  eventWhen,
  mobileText
} from './reciters-model.mjs';
import './registrations.css';
import './niaz.css';
import './reciters.css';

const EMPTY = { recitations: [], other: '' };
export function RecitationPicker({ value, onChange, name }) {
  return (
    <fieldset className="reciter-picker">
      <legend>What will you recite?</legend>
      <div className="reciter-options">
        {RECITATIONS.map((item) => (
          <label key={item} className="reciter-option">
            <input
              type="checkbox"
              checked={value.recitations.includes(item)}
              onChange={(e) =>
                onChange({
                  ...value,
                  recitations: e.target.checked
                    ? [...value.recitations, item]
                    : value.recitations.filter((x) => x !== item)
                })
              }
            />
            <span>{item}</span>
          </label>
        ))}
      </div>
      {value.recitations.includes('Other') && (
        <label>
          Describe Other
          <input
            maxLength={80}
            name={name + '-other'}
            value={value.other}
            onChange={(e) => onChange({ ...value, other: e.target.value })}
          />
        </label>
      )}
    </fieldset>
  );
}
export function EventChoices({ events, chosen, onChange }) {
  const ids = Object.keys(chosen),
    set = (id, value) => {
      const next = { ...chosen };
      if (value) next[id] = value;
      else delete next[id];
      onChange(next);
    };
  return (
    <div>
      {events.map((event) => (
        <div key={event.id} className={'reciter-event' + (chosen[event.id] ? ' is-chosen' : '')}>
          <label className="registration-check">
            <input
              type="checkbox"
              checked={!!chosen[event.id]}
              onChange={(e) => set(event.id, e.target.checked ? { ...EMPTY } : null)}
            />
            <span>
              <strong>{event.title}</strong>
              <small>
                {eventWhen(event.startAt)}
                {event.venueName ? ' · ' + event.venueName : ''}
              </small>
              {event.closesAt && (
                <small className={event.late ? 'reciter-urgent' : ''}>
                  {event.late ? 'Urgent: closes soon, ' : 'Closes '}
                  {eventWhen(event.closesAt)}
                </small>
              )}
            </span>
          </label>
          {chosen[event.id] && (
            <>
              <RecitationPicker
                name={event.id}
                value={chosen[event.id]}
                onChange={(value) => set(event.id, value)}
              />
              {ids.length > 1 && chosen[event.id].recitations.length > 0 && (
                <button
                  type="button"
                  className="btn alt"
                  onClick={() =>
                    onChange(Object.fromEntries(ids.map((id) => [id, { ...chosen[event.id] }])))
                  }
                >
                  Copy to all selected events
                </button>
              )}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
function useTask() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const run = async (action) => {
    setBusy(true);
    setError('');
    try {
      return await action();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
function Message({ error, children }) {
  return (
    <p className={'niaz-message' + (error ? ' niaz-error' : '')} role={error ? 'alert' : 'status'}>
      {error || children}
    </p>
  );
}
/** Mobile search: a complete number is looked up and offered for selection. No name is shown. */
function MobileStep({ person, setPerson }) {
  const [digits, setDigits] = useState(''),
    [match, setMatch] = useState(null),
    [code, setCode] = useState(''),
    [challenge, setChallenge] = useState(null),
    { busy, error, run } = useTask(),
    session = useRef(null),
    phone = useRef(null),
    latest = useRef('');
  if (!session.current && typeof window !== 'undefined')
    session.current = crypto.randomUUID().replace(/-/g, '');
  const find = (value) =>
    run(async () => {
      const found = await recitersApi('/lookup', { mobile: verificationPhone(value) });
      if (latest.current === value) setMatch(found);
    });
  function change(raw) {
    const value = raw.replace(/\D/g, '').slice(0, 15);
    latest.current = value;
    setDigits(value);
    setMatch(null);
    setChallenge(null);
    setCode('');
    setPerson(null);
    if (completeMobile(value)) find(value);
  }
  const sendCode = () =>
    run(async () => {
      const started = await startBookingVerification({
        method: 'mobile',
        sessionId: session.current,
        contactEmail: '',
        contactPhone: match.mobile
      });
      const service = await import('@calendar/services/phoneBookingAuth.js');
      phone.current = await service.sendBookingPhoneCode(match.mobile);
      setChallenge(started);
    });
  const confirmCode = () =>
    run(async () => {
      const service = await import('@calendar/services/phoneBookingAuth.js'),
        idToken = await service.confirmBookingPhoneCode(phone.current, code),
        proof = { challengeId: challenge.challengeId, sessionId: session.current };
      await verifyBookingMobile({ ...proof, idToken });
      setPerson({ mobile: match.mobile, isNew: true, verification: proof });
    });
  return (
    <section className="niaz-panel" aria-labelledby="reciter-mobile-title">
      <h2 id="reciter-mobile-title">
        <Phone size={22} aria-hidden="true" />
        1. Find your mobile number
      </h2>
      <label>
        Your mobile number
        <input
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="0412345678"
          value={digits}
          aria-describedby="reciter-mobile-help"
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <p className="niaz-hint" id="reciter-mobile-help">
        Enter the whole number. For a number outside Australia, start with the country code.
      </p>
      {digits.length > 7 && !completeMobile(digits) && !match && (
        <button
          type="button"
          className="btn alt"
          disabled={busy || !!contactError('mobile', digits)}
          onClick={() => find(digits)}
        >
          Find this number
        </button>
      )}
      {busy && <p role="status">Please wait…</p>}
      {error && <Message error={error} />}
      {match?.known && !person && (
        <button
          type="button"
          className="reciter-match"
          onClick={() => setPerson({ mobile: match.mobile, shared: match.shared })}
        >
          <Phone size={18} aria-hidden="true" />
          <span>{mobileText(match.mobile)}</span>
          <strong>Select</strong>
        </button>
      )}
      {match && !match.known && !person && (
        <>
          <Message>
            This number is new to us. Verify it once with a code; next time you only need the
            number.
          </Message>
          <button type="button" className="btn alt" disabled={busy} onClick={sendCode}>
            {challenge ? 'Send a new code' : 'Send code by SMS'}
          </button>
          {challenge && (
            <>
              <label>
                6-digit code
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </label>
              <button
                type="button"
                className="btn"
                disabled={busy || code.length !== 6}
                onClick={confirmCode}
              >
                Verify
              </button>
            </>
          )}
        </>
      )}
      <div id="booking-phone-recaptcha" />
      {person && (
        <p className="niaz-message niaz-verified" role="status">
          <CheckCircle2 size={19} aria-hidden="true" />
          {mobileText(person.mobile)} selected.
        </p>
      )}
      {person?.shared && (
        <label>
          Your full name
          <input
            autoComplete="name"
            maxLength={160}
            value={person.name || ''}
            onChange={(e) => setPerson({ ...person, name: e.target.value })}
          />
          <small>More than one person uses this number, so please tell us who you are.</small>
        </label>
      )}
      {person?.isNew && (
        <div className="reciter-names">
          <label>
            First name
            <input
              autoComplete="given-name"
              maxLength={80}
              value={person.firstName || ''}
              onChange={(e) => setPerson({ ...person, firstName: e.target.value })}
            />
          </label>
          <label>
            Last name
            <input
              autoComplete="family-name"
              maxLength={80}
              value={person.lastName || ''}
              onChange={(e) => setPerson({ ...person, lastName: e.target.value })}
            />
          </label>
        </div>
      )}
    </section>
  );
}
export function problemWith(person, chosen) {
  const rows = Object.values(chosen);
  if (!person) return 'Select your mobile number first.';
  if (person.shared && !person.name?.trim()) return 'Enter your full name.';
  if (person.isNew && !(person.firstName?.trim() && person.lastName?.trim()))
    return 'Enter your first and last name.';
  if (!rows.length) return 'Choose at least one event.';
  if (rows.some((row) => !row.recitations.length))
    return 'Choose at least one recitation for each event.';
  if (rows.some((row) => row.recitations.includes('Other') && !row.other.trim()))
    return 'Describe Other for each event where you chose it.';
  return '';
}
function EoiForm({ inviteId }) {
  const [invite, setInvite] = useState(null),
    [person, setPerson] = useState(null),
    [chosen, setChosen] = useState({}),
    [done, setDone] = useState(0),
    { busy, error, run } = useTask();
  useEffect(() => {
    run(async () => setInvite(await recitersApi('/invite?id=' + encodeURIComponent(inviteId))));
  }, [inviteId]);
  if (done)
    return (
      <section className="niaz-panel" role="status">
        <h2>
          <CheckCircle2 size={22} aria-hidden="true" />
          Thank you
        </h2>
        <p>
          We received your offer to recite at {done} event{done === 1 ? '' : 's'}.
        </p>
        <p>{AFTER_NOTE}</p>
      </section>
    );
  if (!invite) return error ? <Message error={error} /> : <Message>Loading events…</Message>;
  const problem = problemWith(person, chosen);
  return (
    <>
      <h2>{invite.title}</h2>
      {invite.note && <p className="reciter-note">{invite.note}</p>}
      {!invite.events.length ? (
        <Message>
          No events on this invitation are open now. To offer to recite, contact the MWA reciter
          coordinator.
        </Message>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (problem) return;
            run(async () => {
              const saved = await recitersApi('/submit', {
                inviteId: invite.id,
                mobile: person.mobile,
                name: person.name,
                firstName: person.firstName,
                lastName: person.lastName,
                verification: person.verification,
                choices: Object.entries(chosen).map(([eventId, value]) => ({ eventId, ...value }))
              });
              setDone(saved.received);
            });
          }}
        >
          <MobileStep person={person} setPerson={setPerson} />
          <section className="niaz-panel" aria-labelledby="reciter-events-title">
            <h2 id="reciter-events-title">
              <CalendarDays size={22} aria-hidden="true" />
              2. Choose events
            </h2>
            <EventChoices events={invite.events} chosen={chosen} onChange={setChosen} />
          </section>
          {error && <Message error={error} />}
          <p className="niaz-hint">{problem || AFTER_NOTE}</p>
          <button className="btn" disabled={busy || !!problem}>
            {busy ? 'Sending…' : 'Submit'}
          </button>
        </form>
      )}
    </>
  );
}
export function ReplyList({ events, busy, onAnswer }) {
  if (!events.length)
    return <Message>None of your approved events is still coming up. Thank you.</Message>;
  return events.map((event) => (
    <section key={event.id} className="niaz-panel">
      <h2>{event.title}</h2>
      <p>
        {eventWhen(event.startAt)}
        {event.venueName ? ' · ' + event.venueName : ''}
      </p>
      <p>
        <strong>Reciting:</strong> {event.recitations}
      </p>
      <div className="reciter-answers" role="group" aria-label={'Your answer for ' + event.title}>
        {[
          ['going', 'Going'],
          ['not_going', 'Not going']
        ].map(([value, text]) => (
          <button
            key={value}
            type="button"
            className={'btn' + (event.answer === value ? '' : ' alt')}
            aria-pressed={event.answer === value}
            disabled={busy}
            onClick={() => onAnswer(event.id, value)}
          >
            {text}
          </button>
        ))}
      </div>
      <p className="niaz-hint" role="status">
        {event.answer
          ? 'Your answer is saved. You can change it until the event starts.'
          : 'Please choose one.'}
      </p>
    </section>
  ));
}
function Reply({ token }) {
  const [events, setEvents] = useState(null),
    { busy, error, run } = useTask();
  useEffect(() => {
    run(async () => setEvents((await recitersApi('/reply-view', { token })).events));
  }, [token]);
  return (
    <>
      <h2>Will you be there?</h2>
      {error && <Message error={error} />}
      {!events && !error && <Message>Loading your events…</Message>}
      {events && (
        <ReplyList
          events={events}
          busy={busy}
          onAnswer={(eventId, answer) =>
            run(async () => {
              const saved = await recitersApi('/reply', { token, eventId, answer });
              setEvents((rows) =>
                rows.map((row) => (row.id === eventId ? { ...row, answer: saved.answer } : row))
              );
            })
          }
        />
      )}
    </>
  );
}
export default function RecitersPublic() {
  const [route] = useState(() => ({
    // The private link stays after the #, so it is never sent in a web address.
    token: /^#reply=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1] || '',
    invite: new URLSearchParams(location.search).get('invite') || ''
  }));
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  return (
    <section
      className="registrations-page wrap niaz-page niaz-public reciters-page"
      aria-labelledby="reciters-title"
    >
      <div className="eyebrow">MWA COMMUNITY PROGRAMMES</div>
      <h1 id="reciters-title">
        <MicVocal size={34} aria-hidden="true" /> Reciters
      </h1>
      {route.token ? (
        <Reply token={route.token} />
      ) : route.invite ? (
        <EoiForm inviteId={route.invite} />
      ) : (
        <Message>
          Open this page from an MWA invitation link. To offer to recite, contact the MWA reciter
          coordinator.
        </Message>
      )}
    </section>
  );
}
