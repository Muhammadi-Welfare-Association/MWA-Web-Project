import { useCallback, useEffect, useState } from 'react';
import { auth } from '../firebase/firebase.js';
import './notification-settings.css';
// Khadim notes (#364): officers keep Khadim's facts and contacts here; no code change or deploy.
async function api(body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/khadim-notes', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Khadim notes could not be loaded.');
  return result;
}
const newId = () => 'n-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function KhadimNotesList({ notes, limits, busy, onChange }) {
  const update = (i, change) =>
    onChange(notes.map((note, j) => (j === i ? { ...note, ...change } : note)));
  return (
    <>
      {notes.length ? (
        <ol className="khadim-notes">
          {notes.map((note, i) => (
            <li key={note.id} className="notification-rule">
              <label>
                <span>Note {i + 1}</span>
                <textarea
                  rows={2}
                  maxLength={limits.length}
                  value={note.text}
                  disabled={busy}
                  aria-describedby={'khadim-note-count-' + note.id}
                  onChange={(e) => update(i, { text: e.target.value })}
                />
              </label>
              <div className="notification-row">
                <small id={'khadim-note-count-' + note.id}>
                  {note.text.length} of {limits.length} characters
                </small>
                <label className="notification-check">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={'Khadim uses note ' + (i + 1)}
                    checked={note.enabled}
                    disabled={busy}
                    onChange={(e) => update(i, { enabled: e.target.checked })}
                  />{' '}
                  {note.enabled ? 'In use' : 'Turned off'}
                </label>
                <button
                  type="button"
                  className="lb lb-outline"
                  disabled={busy}
                  aria-label={'Delete note ' + (i + 1)}
                  onClick={() => onChange(notes.filter((_, j) => j !== i))}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p>There are no notes. Khadim will say he doesn’t have the information.</p>
      )}
      <button
        type="button"
        className="lb lb-outline"
        disabled={busy || notes.length >= limits.notes}
        onClick={() => onChange([...notes, { id: newId(), text: '', enabled: true }])}
      >
        Add a note
      </button>
      {notes.length >= limits.notes && <p>You can keep up to {limits.notes} notes.</p>}
    </>
  );
}
export default function KhadimNotes({ request = api }) {
  const [saved, setSaved] = useState(null),
    [draft, setDraft] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const run = useCallback(
    async (body) => {
      setBusy(true);
      setError('');
      setMessage(body ? 'Saving…' : '');
      try {
        const next = await request(body);
        setSaved(next);
        setDraft(next.notes);
        if (body) setMessage('Saved. Khadim uses these notes from the next question.');
      } catch (e) {
        setMessage('');
        setError(e.message || 'Please try again.');
      } finally {
        setBusy(false);
      }
    },
    [request]
  );
  useEffect(() => {
    run();
  }, [run]);
  const changed = saved && draft && !same(saved.notes, draft);
  return (
    <section className="notification-settings" aria-busy={busy} aria-labelledby="khadim-notes">
      <h2 id="khadim-notes">Khadim notes</h2>
      <p>
        Short facts and contacts Khadim can share, such as whom to contact for Niaz. Write one fact
        per note, in English or Urdu. A saved note is used from the next question.
      </p>
      <p>
        <strong>Notes are public.</strong> Khadim may repeat them to anyone. Only add a phone number
        or email if that person has agreed to it being public. Never add card, bank or member
        details. A contact named in a programme’s details is given first.
      </p>
      {error && <p role="alert">{error}</p>}
      <p role="status">{message}</p>
      {draft ? (
        <>
          <KhadimNotesList
            notes={draft}
            limits={saved.limits}
            busy={busy}
            onChange={(next) => {
              setDraft(next);
              setMessage('');
            }}
          />
          <div className="notification-actions" style={{ marginTop: '1em' }}>
            <button
              type="button"
              className="lb lb-default"
              disabled={busy || !changed}
              onClick={() => run({ notes: draft, revision: saved.revision })}
            >
              Save notes
            </button>
            <button
              type="button"
              className="lb lb-outline"
              disabled={busy || !changed}
              onClick={() => {
                setDraft(saved.notes);
                setError('');
              }}
            >
              Undo changes
            </button>
            {error && (
              <button type="button" className="lb lb-outline" disabled={busy} onClick={() => run()}>
                Reload
              </button>
            )}
          </div>
          {changed && <p className="notification-pending">You have changes that are not saved.</p>}
          {saved.updatedAt && (
            <p>
              Last saved{' '}
              {new Date(saved.updatedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}.
              See the Audit log for who changed them.
            </p>
          )}
        </>
      ) : (
        busy && <p role="status">Loading…</p>
      )}
    </section>
  );
}
