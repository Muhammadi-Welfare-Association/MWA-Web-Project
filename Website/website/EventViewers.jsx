import React, { useState } from 'react';
export default function EventViewers({ forms, api }) {
  const [email, setEmail] = useState(''),
    [event, setEvent] = useState(''),
    [expiry, setExpiry] = useState(''),
    [selected, setSelected] = useState({}),
    [grants, setGrants] = useState([]),
    [next, setNext] = useState(null),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const linked = forms.filter((f) => f.eventId),
    events = [...new Set(linked.map((f) => f.eventId))];
  async function load(after = '') {
    try {
      const data = await api('/viewers' + (after ? '?after=' + encodeURIComponent(after) : ''));
      setGrants((old) => (after ? [...old, ...data.items] : data.items));
      setNext(data.next);
    } catch (e) {
      setMessage(e.message);
    }
  }
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const formIds = Object.keys(selected).filter((id) => selected[id].length);
      await api('/viewers', {
        method: 'POST',
        body: JSON.stringify({
          email,
          eventId: event,
          formIds,
          fields: selected,
          expiresAt: new Date(expiry).toISOString(),
          revision: grants.find((g) => g.email === email.trim().toLowerCase())?.revision || 0
        })
      });
      setMessage('Viewer access saved.');
      await load();
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="registration-card"
      onToggle={(e) => {
        if (e.currentTarget.open) load();
      }}
    >
      <summary>Super Admin · Event Response Viewers</summary>
      <p>
        Assign one event and explicitly selected response fields. Existing admins use module
        permissions. Load more forms above if the required event is not listed.
      </p>
      <form onSubmit={save}>
        <fieldset disabled={busy}>
          <label>
            Volunteer email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Assigned event
            <select
              required
              value={event}
              onChange={(e) => {
                setEvent(e.target.value);
                setSelected({});
              }}
            >
              <option value="">Choose an event</option>
              {events.map((id) => (
                <option key={id} value={id}>
                  {linked.find((f) => f.eventId === id)?.title} · {id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Access expires (your local time)
            <input
              type="datetime-local"
              required
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
            />
          </label>
          {linked
            .filter((f) => f.eventId === event)
            .map((f) => (
              <fieldset key={f.id}>
                <legend>{f.title}</legend>
                {f.fields.map((field) => (
                  <label key={field.id}>
                    <input
                      type="checkbox"
                      checked={selected[f.id]?.includes(field.id) || false}
                      onChange={(e) =>
                        setSelected((old) => ({
                          ...old,
                          [f.id]: e.target.checked
                            ? [...(old[f.id] || []), field.id]
                            : (old[f.id] || []).filter((id) => id !== field.id)
                        }))
                      }
                    />
                    {field.label}
                  </label>
                ))}
              </fieldset>
            ))}
          <button className="btn" type="submit">
            Save viewer access
          </button>
        </fieldset>
        <div className="registration-actions">
          <button
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() => {
              setEmail('');
              setEvent('');
              setExpiry('');
              setSelected({});
            }}
          >
            Clear
          </button>
          <button
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() => {
              setEmail('');
              setEvent('');
              setExpiry('');
              setSelected({});
              setMessage('Unsaved assignment cancelled.');
            }}
          >
            Cancel
          </button>
        </div>
      </form>
      <p role="status">{message}</p>
      {grants.map((g) => (
        <div key={g.email}>
          <strong>{g.email}</strong> ·{' '}
          {g.revoked ? 'Revoked' : new Date(g.expiresAt).toLocaleString()}{' '}
          <button
            className="btn alt"
            disabled={busy || g.revoked}
            onClick={async () => {
              setBusy(true);
              try {
                await api('/viewers', {
                  method: 'POST',
                  body: JSON.stringify({ email: g.email, revoke: true, revision: g.revision })
                });
                await load();
              } catch (e) {
                setMessage(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Revoke
          </button>
        </div>
      ))}
      {next && (
        <button type="button" className="btn alt" disabled={busy} onClick={() => load(next)}>
          Load more viewers
        </button>
      )}
    </details>
  );
}
