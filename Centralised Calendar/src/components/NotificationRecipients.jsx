import React, { useId, useRef, useState } from 'react';
import { Mail, Plus, X } from 'lucide-react';

// One "Send to" list (#384). Only the Super Admin receives the addresses and can edit them;
// the server checks both again on every save.
export default function NotificationRecipients({ group, limit = 5, request, onSaved }) {
  const starting = group.custom ? group.emails || [] : [];
  const [editing, setEditing] = useState(false),
    [rows, setRows] = useState(starting),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    retry = useRef(null),
    titleId = useId();
  const value = rows.map((r) => r.trim()).filter(Boolean),
    builtIn = group.builtIn || [];
  function open() {
    setRows(starting.length ? starting : ['']);
    setError('');
    setEditing(true);
  }
  async function save(e) {
    e.preventDefault();
    const body = { recipientGroup: group.id, revision: group.revision, emails: value },
      key = JSON.stringify(body);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      onSaved(await request({ ...body, requestId: retry.current.id }), group);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <section className="send-to" aria-labelledby={titleId}>
      <div className="send-to-head">
        <span className="send-to-icon" aria-hidden="true">
          <Mail />
        </span>
        <div>
          <h4 id={titleId}>Send to · {group.name}</h4>
          <p>{group.help}</p>
        </div>
        {group.canManage && !editing && (
          <button type="button" className="lb lb-outline" onClick={open}>
            Edit<span className="sr-only"> {group.name}</span>
          </button>
        )}
      </div>
      {group.held && <p className="send-to-held">{group.held}</p>}
      {!editing &&
        (group.emails?.length ? (
          <ul className="send-to-list">
            {group.emails.map((email) => (
              <li key={email}>{email}</li>
            ))}
          </ul>
        ) : (
          <p className="send-to-empty">
            {group.emails
              ? 'No address is set, so nobody gets these alerts yet.'
              : group.count
                ? `${group.count} ${group.count === 1 ? 'address' : 'addresses'}, managed by the Super Admin.`
                : 'No address is set. The Super Admin can add one.'}
          </p>
        ))}
      {!editing && group.emails?.length > 0 && !group.custom && (
        <p className="send-to-note">Built-in address. Edit to choose your own.</p>
      )}
      {editing && (
        <form onSubmit={save}>
          <fieldset disabled={busy}>
            <legend className="sr-only">Email addresses for {group.name}</legend>
            {rows.map((row, i) => (
              <div className="send-to-row" key={i}>
                <input
                  type="email"
                  aria-label={`${group.name}, email ${i + 1}`}
                  placeholder="name@example.org"
                  autoComplete="off"
                  maxLength={254}
                  value={row}
                  onChange={(e) => setRows(rows.map((r, j) => (j === i ? e.target.value : r)))}
                />
                <button
                  type="button"
                  className="lb lb-outline lb-icon"
                  aria-label={`Remove email ${i + 1}`}
                  onClick={() => setRows(rows.filter((_, j) => j !== i))}
                >
                  <X />
                </button>
              </div>
            ))}
            {rows.length < limit ? (
              <button
                type="button"
                className="lb lb-outline"
                onClick={() => setRows([...rows, ''])}
              >
                <Plus /> Add an email
              </button>
            ) : (
              <p className="send-to-note">You can add up to {limit} addresses.</p>
            )}
            <p className="send-to-note">
              {value.length
                ? 'These emails can include names and contact details, so add only people who should see them.'
                : builtIn.length
                  ? `With no address here, alerts go to ${builtIn.join(', ')}.`
                  : 'With no address here, nobody gets these alerts.'}
            </p>
            {error && <p role="alert">{error}</p>}
            <div className="notification-actions">
              <button className="lb lb-default">{busy ? 'Saving…' : 'Save list'}</button>
              <button type="button" className="lb lb-outline" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </section>
  );
}
