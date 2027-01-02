import React, { useEffect, useRef, useState } from 'react';
import { appCheckHeaders } from './app-check-headers.js';
import './help-centre.css';
import './aalim-board.css';
async function sendQuestion(body) {
  const response = await fetch('/api/aalim-board/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await appCheckHeaders()) },
      body: JSON.stringify(body)
    }),
    result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Error(result.error || 'Your question could not be sent. Please try again.');
  return result;
}
export function Sent({ number, already, onAnother }) {
  const box = useRef(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <section className="aalim-item" ref={box} tabIndex={-1} role="status">
      <h2>{already ? 'This question was already sent' : 'Your question was sent'}</h2>
      <p>Please write down the question number:</p>
      <p className="aalim-number">{number}</p>
      <p>
        If the Resident Aalim publishes an answer, you will find it on the board under this number.
        We cannot send you a message, because we did not ask for your name or contact details.
      </p>
      <div className="aalim-actions">
        <a className="btn" href="/aalim-board/">
          Open the Q&amp;A board
        </a>
        <button type="button" className="btn alt" onClick={onAnother}>
          Ask another question
        </button>
      </div>
    </section>
  );
}
export function AskForm({ onSent, send = sendQuestion }) {
  const [form, setForm] = useState({ question: '', follows: '', agreed: false, website: '' }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const set = (change) => {
    setError('');
    setForm((before) => ({ ...before, ...change }));
  };
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const problem =
      form.question.trim().length < 5
        ? 'Write your question.'
        : !form.follows
          ? 'Say whose rulings you follow.'
          : !form.agreed
            ? 'Tick the box to confirm that your question may appear on the board.'
            : '';
    if (problem) return setError(problem);
    setBusy(true);
    try {
      onSent(await send(form));
    } catch (failed) {
      setError(failed.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="aalim-item aalim-form" onSubmit={submit} noValidate>
      <label>
        Your religious question
        <textarea
          rows="5"
          maxLength="500"
          dir="auto"
          value={form.question}
          onChange={(event) => set({ question: event.target.value })}
        />
      </label>
      <p className="aalim-hint">English or Urdu.</p>
      <fieldset>
        <legend>Whose rulings do you follow?</legend>
        {[
          ['sistani', 'Ayatullah Sistani'],
          ['other', 'Another scholar, or I am not sure']
        ].map(([value, name]) => (
          <label key={value} className="aalim-choice">
            <input
              type="radio"
              name="follows"
              checked={form.follows === value}
              onChange={() => set({ follows: value })}
            />
            {name}
          </label>
        ))}
      </fieldset>
      <label className="aalim-choice">
        <input
          type="checkbox"
          checked={form.agreed}
          onChange={(event) => set({ agreed: event.target.checked })}
        />
        My question is not a private matter. The question and its answer may appear on the public
        board, without my name.
      </label>
      {/* Hidden from visitors; scripts fill it in and are refused. */}
      <div className="aalim-trap" aria-hidden="true">
        <label>
          Website
          <input
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={form.website}
            onChange={(event) => set({ website: event.target.value })}
          />
        </label>
      </div>
      <p className="aalim-error" role="alert">
        {error}
      </p>
      <button className="btn" disabled={busy}>
        {busy ? 'Sending…' : 'Send question'}
      </button>
      <p className="aalim-hint">
        We do not ask for your name, email or phone number. Please do not write them in your
        question. The Resident Aalim and the MWA Super Admin can read it. If it is published,
        everyone can read the question and answer, and Khadim may use them. Questions that are not
        published are deleted after 90 days.
      </p>
    </form>
  );
}
export default function AalimAsk() {
  const [open, setOpen] = useState(null),
    [sent, setSent] = useState(null);
  useEffect(() => {
    let active = true;
    document.title = 'Ask Resident Aalim | Muhammadi Welfare Association';
    fetch('/api/aalim-board/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((board) => active && setOpen(board.enabled))
      // Sending still says plainly if something is wrong.
      .catch(() => active && setOpen(true))
      .finally(() => window.mwaPageReady?.());
    return () => {
      active = false;
    };
  }, []);
  return (
    <div className="wrap service-page help-centre aalim-board">
      <div className="aalim-head">
        <div>
          <div className="eyebrow">Resident Aalim</div>
          <h1>Ask Resident Aalim</h1>
        </div>
        <a className="btn alt" href="/aalim-board/">
          Read earlier answers
        </a>
      </div>
      {open === null ? (
        <p role="status">Opening…</p>
      ) : !open ? (
        <p className="help-note">Questions cannot be sent here at the moment.</p>
      ) : sent ? (
        <Sent {...sent} onAnother={() => setSent(null)} />
      ) : (
        <AskForm onSent={setSent} />
      )}
      <section className="help-contact">
        <h2>Is your question personal?</h2>
        <p>
          For your own marriage, family, money or health matters, please speak to the Resident Aalim
          directly.
        </p>
        <a className="btn alt" href="/services/resident-aalim/">
          Contact the Resident Aalim
        </a>
      </section>
    </div>
  );
}
