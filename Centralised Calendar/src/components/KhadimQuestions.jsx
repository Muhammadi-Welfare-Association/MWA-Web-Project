import { useCallback, useEffect, useState } from 'react';
import { auth } from '../firebase/firebase.js';
import './notification-settings.css';
// What visitors asked Khadim in the last 30 days, so officers can see what he could not answer.
async function api(body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/khadim-questions', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'The questions could not be loaded.');
  return result;
}
export const RESULTS = {
  answered: 'Answered',
  unsure: 'May not have been answered',
  not_found: 'Not found on Sistani.org',
  aalim: 'Sent to the Resident Aalim',
  problem: 'Something went wrong'
};
const when = (at) =>
  new Date(at).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit'
  });
export function KhadimQuestionList({ questions, limits, busy, show, onShow, onDelete }) {
  const shown = questions.filter((q) => !show || q.result === show);
  return (
    <>
      <label>
        Show{' '}
        <select value={show} onChange={(e) => onShow(e.target.value)}>
          <option value="">All questions ({questions.length})</option>
          {Object.entries(RESULTS).map(([key, label]) => (
            <option key={key} value={key}>
              {label} ({questions.filter((q) => q.result === key).length})
            </option>
          ))}
        </select>
      </label>
      {shown.length ? (
        <ul className="khadim-notes">
          {shown.map((q) => (
            <li key={q.id} className="notification-rule">
              <p dir="auto">{q.question}</p>
              <div className="notification-row">
                <small>
                  {when(q.at)} · {RESULTS[q.result] || 'Unknown'}
                  {q.spoken ? ' · Spoken' : ''}
                </small>
                <button
                  type="button"
                  className="lb lb-outline"
                  disabled={busy}
                  aria-label={'Delete the question asked on ' + when(q.at)}
                  onClick={() => onDelete(q)}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {questions.length
            ? 'No questions with this result.'
            : 'No questions yet. They appear here once “Keep questions” is on and a visitor asks something.'}
        </p>
      )}
      {questions.length >= limits.shown && <p>Only the latest {limits.shown} are shown.</p>}
    </>
  );
}
export default function KhadimQuestions({ request = api }) {
  const [data, setData] = useState(null),
    [show, setShow] = useState(''),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const run = useCallback(
    async (body) => {
      setBusy(true);
      setError('');
      setMessage('');
      try {
        setData(await request(body));
        if (body) setMessage('Deleted.');
      } catch (e) {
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
  return (
    <section className="notification-settings" aria-busy={busy} aria-labelledby="khadim-questions">
      <h2 id="khadim-questions">Questions asked</h2>
      <p>
        What visitors asked Khadim in the last 30 days, newest first. Names, accounts, recordings
        and answers are not kept, and email addresses and phone numbers are removed. If a visitor
        typed other personal details, delete that question.
      </p>
      {error && <p role="alert">{error}</p>}
      <p role="status">{message || (busy && !data ? 'Loading…' : '')}</p>
      {data && (
        <KhadimQuestionList
          {...data}
          show={show}
          busy={busy}
          onShow={setShow}
          onDelete={(q) => {
            if (window.confirm('Delete this question? This cannot be undone.'))
              run({ remove: q.id });
          }}
        />
      )}
      <button type="button" className="lb lb-outline" disabled={busy} onClick={() => run()}>
        Refresh
      </button>
    </section>
  );
}
