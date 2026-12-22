import React, { useEffect, useState } from 'react';

const date = (value) =>
  new Date(value).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit'
  });
const monthOf = (value) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit'
    })
      .formatToParts(new Date(value))
      .map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}`;
};

export default function FormTargetPicker({ draft, onChange, api, canLinkCompetition }) {
  const [kind, setKind] = useState(
      draft.competitionId ? 'competition' : draft.eventId ? 'event' : draft.id ? 'none' : ''
    ),
    [month, setMonth] = useState(''),
    [events, setEvents] = useState([]),
    [competitions, setCompetitions] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [more, setMore] = useState(false),
    [currentEvent, setCurrentEvent] = useState(null);
  useEffect(() => {
    if (!draft.eventId) return;
    let active = true;
    api('/events?eventId=' + encodeURIComponent(draft.eventId))
      .then((result) => {
        if (!active) return;
        const item = result.items[0];
        if (item) {
          setCurrentEvent(item);
          setMonth(monthOf(item.startAt));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [draft.id]);
  useEffect(() => {
    if (kind !== 'competition' || !canLinkCompetition) return;
    let active = true;
    setBusy(true);
    setError('');
    api('/competition-targets?currentFormId=' + encodeURIComponent(draft.id || ''))
      .then((result) => {
        if (active) {
          setCompetitions(result.items);
          setMore(result.more);
        }
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [kind, draft.id, canLinkCompetition]);
  useEffect(() => {
    if (kind !== 'event' || !month) return;
    let active = true;
    setBusy(true);
    setError('');
    setEvents([]);
    api(
      '/events?month=' +
        encodeURIComponent(month) +
        '&currentFormId=' +
        encodeURIComponent(draft.id || '')
    )
      .then((result) => {
        if (active) {
          setEvents(result.items);
          setMore(result.more);
        }
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [kind, month, draft.id]);
  function chooseKind(next) {
    setKind(next);
    setError('');
    setMore(false);
    onChange({ eventId: '', competitionId: '', competitionPhase: '' });
  }
  const availableEvents = events.length
    ? events
    : currentEvent && draft.eventId
      ? [currentEvent]
      : [];
  return (
    <section className="registration-card form-target-picker">
      <h2>Connect this form</h2>
      <p>
        Optional. Link the form to an event or competition, or choose “No connection” for a
        standalone form such as an enrolment. An event or competition can have one linked form.
        Existing links stay with their current form.
      </p>
      <label>
        Form target type
        <select
          required={!draft.id}
          value={kind}
          onChange={(event) => chooseKind(event.target.value)}
        >
          <option value="">Choose a connection</option>
          <option value="none">No connection (standalone form)</option>
          <option value="event">Event</option>
          {canLinkCompetition && <option value="competition">Competition</option>}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {busy && (
        <p role="status">Finding available {kind === 'event' ? 'events' : 'competitions'}…</p>
      )}
      {kind === 'competition' && (
        <>
          <h3>Available competitions</h3>
          <div className="form-target-list" role="group" aria-label="Available competitions">
            {competitions.map((item) => (
              <button
                type="button"
                className="form-target-option"
                aria-pressed={draft.competitionId === item.id}
                key={item.id}
                onClick={() =>
                  onChange({
                    competitionId: item.id,
                    eventId: '',
                    competitionPhase: draft.competitionPhase || 'submission'
                  })
                }
              >
                <strong>{item.name}</strong>
                <small>{item.status.replaceAll('-', ' ')}</small>
              </button>
            ))}
          </div>
          {!busy && !competitions.length && <p>No unlinked competition is available.</p>}
          {draft.competitionId && (
            <label>
              Competition stage
              <select
                value={draft.competitionPhase || ''}
                onChange={(event) => onChange({ competitionPhase: event.target.value })}
              >
                <option value="">Choose a stage</option>
                <option value="registration">Registration</option>
                <option value="submission">Entry submission</option>
              </select>
            </label>
          )}
        </>
      )}
      {kind === 'event' && (
        <>
          <label>
            Event month
            <input
              required
              type="month"
              value={month}
              onChange={(event) => {
                setMonth(event.target.value);
                setCurrentEvent(null);
                onChange({ eventId: '' });
              }}
            />
          </label>
          <h3>Available events</h3>
          <div className="form-target-list" role="group" aria-label="Available events">
            {availableEvents.map((item) => (
              <button
                type="button"
                className="form-target-option"
                aria-pressed={draft.eventId === item.id}
                key={item.id}
                onClick={() =>
                  onChange({ eventId: item.id, competitionId: '', competitionPhase: '' })
                }
              >
                <strong>{item.title}</strong>
                <small>
                  {date(item.startAt)}
                  {item.venueName ? ' · ' + item.venueName : ''}
                </small>
              </button>
            ))}
          </div>
          {month && !busy && !availableEvents.length && (
            <p>No unlinked public event was found in this month.</p>
          )}
        </>
      )}
      {more && (
        <p className="tiny">
          More results exist. Narrow the month or ask the MWA administrator to review older records.
        </p>
      )}
    </section>
  );
}
