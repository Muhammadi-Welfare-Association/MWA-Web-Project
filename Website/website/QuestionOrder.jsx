import React, { useEffect, useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';
import { moveFieldTo, FIELD_TYPES } from '../functions/registration-model.mjs';
const typeName = Object.fromEntries(FIELD_TYPES);
const EDGE = 90; // pixels from the top or bottom of the screen where the page starts to scroll
/** Every question as one short row, dragged with a mouse or finger (#447). Agreements stay last. */
export default function QuestionOrder({ fields, onChange, onDone }) {
  const list = useRef(null),
    latest = useRef(fields),
    drag = useRef(null);
  const [dragging, setDragging] = useState(''),
    [said, setSaid] = useState('');
  latest.current = fields;
  const say = (id) => {
    const at = latest.current.findIndex((field) => field.id === id);
    setSaid(`${latest.current[at].label} is now question ${at + 1}.`);
  };
  const move = (from, to) => {
    const next = moveFieldTo(latest.current, from, to);
    if (next === latest.current) return;
    latest.current = next;
    onChange(next);
  };
  // Puts the held question where the pointer is, past the middle of its neighbours.
  function follow() {
    const { id, y } = drag.current,
      rows = [...list.current.children],
      from = latest.current.findIndex((field) => field.id === id);
    let to = rows.findIndex((row) => {
      const { top, height } = row.getBoundingClientRect();
      return y < top + height;
    });
    if (to < 0) to = rows.length - 1;
    if (to === from) return;
    // Over the near half of a row, the question goes just before it, however far it has come.
    const { top, height } = rows[to].getBoundingClientRect(),
      past = y > top + height / 2;
    if (to < from && past) to++;
    if (to > from && !past) to--;
    move(from, to);
  }
  function scroll() {
    if (!drag.current) return;
    const { y } = drag.current,
      speed = y < EDGE ? (y - EDGE) / 6 : y > innerHeight - EDGE ? (y - innerHeight + EDGE) / 6 : 0;
    if (speed) {
      window.scrollBy({ top: speed, behavior: 'instant' });
      follow();
    }
    drag.current.frame = requestAnimationFrame(scroll);
  }
  function stop() {
    if (!drag.current) return;
    cancelAnimationFrame(drag.current.frame);
    say(drag.current.id);
    drag.current = null;
    setDragging('');
  }
  useEffect(
    () => () => {
      if (drag.current) cancelAnimationFrame(drag.current.frame);
    },
    []
  );
  return (
    <section className="registration-card question-order">
      <div className="question-order-head">
        <h2>Reorder questions</h2>
        <button type="button" className="btn small" onClick={onDone}>
          Done
        </button>
      </div>
      <p>
        Drag a question to its new place. With a keyboard, use the up and down arrow keys on its
        handle. Agreements always stay at the end. Save the form to keep the new order.
      </p>
      <ol
        ref={list}
        onPointerMove={(event) => {
          if (!drag.current) return;
          drag.current.y = event.clientY;
          follow();
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        {fields.map((field, index) => {
          const fixed = field.type === 'consent',
            source =
              field.showWhen && fields.findIndex((item) => item.id === field.showWhen.fieldId),
            early = field.showWhen && source > index;
          return (
            <li
              key={field.id}
              className={(field.id === dragging ? 'is-dragging ' : '') + (fixed ? 'is-fixed' : '')}
              onPointerDown={(event) => {
                // On a touch screen only the handle drags, so the rows can still be scrolled.
                if (
                  fixed ||
                  event.button ||
                  drag.current ||
                  (event.pointerType !== 'mouse' && !event.target.closest('.question-handle'))
                )
                  return;
                list.current.setPointerCapture(event.pointerId);
                drag.current = { id: field.id, y: event.clientY };
                drag.current.frame = requestAnimationFrame(scroll);
                setDragging(field.id);
              }}
            >
              {fixed ? (
                <span className="question-handle" aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  className="question-handle"
                  aria-label={`Move question ${index + 1}, ${field.label}`}
                  onKeyDown={(event) => {
                    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
                    if (!step) return;
                    event.preventDefault();
                    move(index, index + step);
                    say(field.id);
                  }}
                >
                  <GripVertical size={18} aria-hidden="true" />
                </button>
              )}
              <b>{index + 1}</b>
              <span className="question-name">
                <span>{field.label || 'Untitled question'}</span>
                <small>
                  {typeName[field.type] || field.type}
                  {field.perChild && ' · for each child'}
                </small>
                {early && (
                  <em>
                    Move this below question {source + 1}. It is shown only after that answer.
                  </em>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="registration-sr-only" role="status">
        {said}
      </p>
      <button type="button" className="btn" onClick={onDone}>
        Done
      </button>
    </section>
  );
}
