import React from 'react';
import { eventWhen } from './reciters-model.mjs';
/** Approved events with Going / Not going, used by the emailed link and by My MWA. */
export function ReplyList({ events, busy, onAnswer }) {
  if (!events.length)
    return (
      <p className="niaz-message" role="status">
        None of your approved events is still coming up. Thank you.
      </p>
    );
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
