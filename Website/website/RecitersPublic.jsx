import React, { useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, MicVocal } from 'lucide-react';
import {
  contactFields,
  contactProblem,
  MemberStep,
  Message,
  MobileStep,
  useMember,
  useTask
} from './ContactCheck.jsx';
import { recitersApi } from './reciters-client.js';
import { ReplyList } from './ReciterReplies.jsx';
import { AFTER_NOTE, RECITATIONS, eventWhen } from './reciters-model.mjs';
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
export function problemWith(person, chosen) {
  const rows = Object.values(chosen),
    contact = contactProblem(person);
  if (contact) return contact;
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
    [noEmail, setNoEmail] = useState(false),
    member = useMember(),
    account = other || !member ? null : { ...member, noEmail },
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
                      { inviteId: invite.id, choices, noEmail: !account.email && noEmail },
                      await account.token()
                    )
                  : await recitersApi('/submit', {
                      inviteId: invite.id,
                      ...contactFields(person),
                      choices
                    });
              setDone(saved.received);
            });
          }}
        >
          {account ? (
            <MemberStep
              member={account}
              noEmail={noEmail}
              onNoEmail={setNoEmail}
              onOther={() => setOther(true)}
            />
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
