import React, { useState } from 'react';
import { portalApi } from './community-auth.js';
import { ReplyList } from './ReciterReplies.jsx';
import { eventWhen } from './reciters-model.mjs';
import './niaz.css';
import './reciters.css';
/** Approved programmes and past recitations (#455). A pending or rejected offer never reaches here. */
export default function MyMwaReciting({ data, onChange }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function answer(eventId, value) {
    setBusy(true);
    setError('');
    try {
      const saved = await portalApi('/reciting', {
        accountUid: data.accountUid,
        eventId,
        answer: value
      });
      onChange({
        ...data,
        events: data.events.map((row) =>
          row.id === eventId ? { ...row, answer: saved.answer } : row
        )
      });
    } catch (problem) {
      setError(problem.message || 'Your answer could not be saved. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="membership-embedded">
      <h2>Reciting</h2>
      {error && <p role="alert">{error}</p>}
      {data.events.length > 0 ? (
        <ReplyList events={data.events} busy={busy} onAnswer={answer} />
      ) : (
        <p>You have no approved programmes coming up.</p>
      )}
      {data.past.length > 0 && (
        <>
          <h2>Past recitations</h2>
          <ul className="membership-activity-list">
            {data.past.map((row) => (
              <li key={row.id}>
                <strong>{row.title}</strong>
                <span>
                  {row.recitations}, {eventWhen(row.startAt)}
                </span>
              </li>
            ))}
          </ul>
          {data.more && <p>Some older recitations are not listed here.</p>}
        </>
      )}
    </section>
  );
}
