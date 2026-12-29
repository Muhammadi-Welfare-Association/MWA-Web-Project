import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, CheckCircle2, MicVocal, Phone } from 'lucide-react';
import { startBookingVerification, verifyBookingMobile } from '@calendar/services/eventsService.js';
import { contactError, verificationPhone } from '@calendar/utils/contactVerification.mjs';
import { recitersApi } from './reciters-client.js';
import { ReplyList } from './ReciterReplies.jsx';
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
export function useTask() {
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
export function Message({ error, children }) {
  return (
    <p className={'niaz-message' + (error ? ' niaz-error' : '')} role={error ? 'alert' : 'status'}>
      {error || children}
    </p>
  );
}
/** The My MWA account signed in on this device, if it is ready to use and has a mobile number. */
export function useMember(api = recitersApi) {
  const [member, setMember] = useState(null);
  useEffect(() => {
    let live = true,
      off;
    (async () => {
      try {
        const [{ communityAuth, communityReady }, { onAuthStateChanged }] = await Promise.all([
          import('./community-auth.js'),
          import('firebase/auth')
        ]);
        await communityReady;
        if (!live || !communityAuth) return;
        off = onAuthStateChanged(communityAuth, async (user) => {
          setMember(null);
          if (!user) return;
          try {
            const found = await api('/me', {}, await user.getIdToken());
            if (live && communityAuth.currentUser?.uid === user.uid && found.mobile)
              setMember({ ...found, token: () => user.getIdToken() });
          } catch {
            // Not a ready My MWA account: the form asks for a mobile number as usual.
          }
        });
      } catch {
        // My MWA sign-in is unavailable: the form still works with a mobile number.
      }
    })();
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return member;
}
/** Signed in to My MWA: no search or code is needed. */
export function MemberStep({ member, onOther }) {
  return (
    <section className="niaz-panel" aria-labelledby="reciter-member-title">
      <h2 id="reciter-member-title">
        <CheckCircle2 size={22} aria-hidden="true" />
        1. Your details
      </h2>
      <p>
        You are signed in to My MWA as <strong>{member.name}</strong>, {mobileText(member.mobile)}.
      </p>
      <button type="button" className="btn alt" onClick={onOther}>
        Use another mobile number
      </button>
    </section>
  );
}
/**
 * Mobile search: a complete number is looked up and offered for selection. No name is shown.
 * Volunteers (#473) use it too, with their own `api` and an optional email for a new number.
 */
export function MobileStep({ person, setPerson, api = recitersApi, askEmail = false }) {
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
      const found = await api('/lookup', { mobile: verificationPhone(value) });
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
          onClick={() =>
            setPerson({ mobile: match.mobile, shared: match.shared, adult: match.adult })
          }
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
          {askEmail && (
            <label>
              Email (optional)
              <input
                type="email"
                autoComplete="email"
                maxLength={254}
                value={person.email || ''}
                onChange={(e) => setPerson({ ...person, email: e.target.value })}
              />
              <small>For your confirmation and a private link to change your jobs.</small>
            </label>
          )}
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
    [other, setOther] = useState(false),
    member = useMember(),
    account = other ? null : member,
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
          Your offer to recite at {done} event{done === 1 ? '' : 's'} has been submitted.
        </p>
        <p>{AFTER_NOTE}</p>
      </section>
    );
  if (!invite) return error ? <Message error={error} /> : <Message>Loading events…</Message>;
  const problem = problemWith(account || person, chosen);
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
              const choices = Object.entries(chosen).map(([eventId, value]) => ({
                  eventId,
                  ...value
                })),
                saved = account
                  ? await recitersApi(
                      '/submit',
                      { inviteId: invite.id, choices },
                      await account.token()
                    )
                  : await recitersApi('/submit', {
                      inviteId: invite.id,
                      mobile: person.mobile,
                      name: person.name,
                      firstName: person.firstName,
                      lastName: person.lastName,
                      verification: person.verification,
                      choices
                    });
              setDone(saved.received);
            });
          }}
        >
          {account ? (
            <MemberStep member={account} onOther={() => setOther(true)} />
          ) : (
            <MobileStep person={person} setPerson={setPerson} />
          )}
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
    token: /^#r=([A-Za-z0-9_-]{22})$/.exec(location.hash)?.[1] || '',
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
