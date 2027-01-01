import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Answer } from './AalimBoard.jsx';
import { SISTANI, dateOf } from './aalim-board.mjs';
import * as account from './aalim-board-auth.js';
import './help-centre.css';
import './resources-library.css';
import './aalim-board.css';
const LISTS = [
  ['waiting', 'Waiting', 'No questions are waiting.'],
  ['published', 'Published', 'Nothing is published yet.'],
  ['off', 'Not on the board', 'No questions here.']
];
const BY_ADMIN = 'Last changed by the Super Admin.';
export function AnswerForm({ item, topics, live, busy, onSave, onCancel }) {
  const other = item.scholar && item.scholar !== SISTANI;
  const [form, setForm] = useState({
      question: item.question,
      answer: item.answer || '',
      topic: item.topic || '',
      follows: item.scholar ? (other ? 'other' : 'sistani') : '',
      name: other ? item.scholar : '',
      reference: item.reference || ''
    }),
    [error, setError] = useState('');
  const field = (key) => ({
    value: form[key],
    onChange: (event) => {
      setError('');
      setForm((before) => ({ ...before, [key]: event.target.value }));
    }
  });
  const scholar = form.follows === 'sistani' ? SISTANI : form.follows ? form.name.trim() : '';
  const words = (action) => ({
    action,
    question: form.question,
    answer: form.answer,
    topic: form.topic,
    scholar,
    reference: form.reference
  });
  function submit(event) {
    event.preventDefault();
    const problem = !form.question.trim()
      ? 'Write the question.'
      : !form.topic
        ? 'Choose a topic.'
        : !form.follows || !scholar
          ? 'Say whose ruling the answer follows.'
          : !form.answer.trim()
            ? 'Write your answer.'
            : '';
    if (problem) return setError(problem);
    onSave(words('publish'));
  }
  return (
    <form className="aalim-item aalim-form" onSubmit={submit} noValidate>
      <h2>
        {item.answer ? 'Edit' : 'Answer'} question {item.number}
      </h2>
      <label>
        Question, as everyone will see it
        <textarea rows="3" maxLength="500" dir="auto" {...field('question')} />
      </label>
      <p className="aalim-hint">
        Please remove names and anything that could show who asked. Keep the meaning the same.
      </p>
      <label>
        Topic
        <select {...field('topic')}>
          <option value="">Choose</option>
          {topics.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <label>
        Whose ruling does the answer follow?
        <select {...field('follows')}>
          <option value="">Choose</option>
          <option value="sistani">{SISTANI}</option>
          <option value="other">Another scholar</option>
        </select>
      </label>
      {form.follows === 'other' && (
        <label>
          Scholar’s name
          <input maxLength="80" {...field('name')} />
        </label>
      )}
      <label>
        Your answer
        <textarea rows="8" maxLength="3000" dir="auto" {...field('answer')} />
      </label>
      <label>
        Link to a reference (optional)
        <input type="url" maxLength="500" placeholder="https://" {...field('reference')} />
      </label>
      <p className="aalim-error" role="alert">
        {error}
      </p>
      <div className="aalim-actions">
        <button className="btn" disabled={busy}>
          {busy ? 'Saving…' : 'Publish on the board'}
        </button>
        {!live && (
          <button
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() =>
              form.question.trim() ? onSave(words('save')) : setError('Write the question.')
            }
          >
            Save, keep private
          </button>
        )}
        <button type="button" className="btn alt" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function DeskView({ data, busy, status, onChange }) {
  const [list, setList] = useState('waiting'),
    [open, setOpen] = useState(null),
    [asking, setAsking] = useState(null);
  const [, , empty] = LISTS.find(([id]) => id === list);
  const send = async (item, body) => {
    const done = await onChange({ number: item.number, revision: item.revision, ...body });
    if (done) {
      setOpen(null);
      setAsking(null);
    }
  };
  const actions = (item) => (
    <div className="aalim-actions">
      {asking === item.number ? (
        <>
          <p>
            {list === 'published'
              ? 'Take this answer off the board? Visitors and Khadim will no longer see it.'
              : 'Discard this question? It never goes on the board, and the visitor is not told.'}{' '}
            It is deleted after 90 days.
          </p>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => send(item, { action: 'off' })}
          >
            {list === 'published' ? 'Yes, take it off' : 'Yes, discard it'}
          </button>
          <button type="button" className="btn alt" onClick={() => setAsking(null)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setOpen(item.number);
              setAsking(null);
            }}
          >
            {item.answer ? 'Edit answer' : 'Write an answer'}
          </button>
          {list !== 'off' && (
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => setAsking(item.number)}
            >
              {list === 'published' ? 'Take off the board' : 'Discard'}
            </button>
          )}
        </>
      )}
    </div>
  );
  return (
    <>
      <div className="resource-filter" role="group" aria-label="Choose a list">
        {LISTS.map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={list === id}
            onClick={() => {
              setList(id);
              setOpen(null);
              setAsking(null);
            }}
          >
            {name} ({data[id].length})
          </button>
        ))}
      </div>
      <p className="aalim-status" role="status">
        {status}
      </p>
      {!data[list].length && <p className="help-note">{empty}</p>}
      {data[list].map((item) =>
        open === item.number ? (
          <AnswerForm
            key={item.number}
            item={item}
            topics={data.topics}
            live={list === 'published'}
            busy={busy}
            onSave={(change) => send(item, change)}
            onCancel={() => setOpen(null)}
          />
        ) : list === 'published' ? (
          <Answer key={item.number} item={item}>
            {item.changedBy === 'admin' && <p className="aalim-hint">{BY_ADMIN}</p>}
            {actions(item)}
          </Answer>
        ) : (
          <article key={item.number} className="aalim-item">
            <p className="aalim-facts">
              <span>Question {item.number}</span>
              <span>Sent {dateOf(item.askedAt)}</span>
              {item.deleteAfter && <span>Deleted after {dateOf(item.deleteAfter)}</span>}
            </p>
            <h2 dir="auto">{item.question}</h2>
            {item.answer && (
              <>
                <p className="aalim-scholar">Saved answer. It is not public.</p>
                <p className="aalim-answer" dir="auto">
                  {item.answer}
                </p>
              </>
            )}
            {item.changedBy === 'admin' && <p className="aalim-hint">{BY_ADMIN}</p>}
            {item.followsSistani === false && (
              <p className="aalim-scholar">This visitor does not follow Ayatullah Sistani.</p>
            )}
            {actions(item)}
          </article>
        )
      )}
    </>
  );
}
export default function AalimDesk() {
  const [user, setUser] = useState(undefined),
    [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [status, setStatus] = useState('');
  const turn = useRef(0);
  const load = useCallback(async (body) => {
    const mine = ++turn.current;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await account.desk(body);
      if (mine !== turn.current) return false;
      setData(result);
      if (body)
        setStatus(
          body.action === 'publish'
            ? `Saved. Question ${body.number} is on the public board.`
            : body.action === 'save'
              ? `Saved. Question ${body.number} is not public.`
              : `Saved. Question ${body.number} is not on the board.`
        );
      return true;
    } catch (problem) {
      if (mine !== turn.current) return false;
      setError(problem.message);
      // The wrong account is signed out again, so that the right one can be chosen.
      if ([401, 403].includes(problem.status)) {
        setData(null);
        await account.leave().catch(() => {});
      }
      return false;
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    document.title = 'Resident Aalim sign-in | Muhammadi Welfare Association';
    window.mwaPageReady?.();
    return account.watch((next) => {
      setUser(next);
      if (next) load();
      else {
        turn.current += 1;
        setData(null);
        setBusy(false);
      }
    });
  }, [load]);
  async function signIn() {
    setError('');
    try {
      await account.signIn();
    } catch (problem) {
      if (!/popup-closed|cancelled-popup/.test(problem.code || ''))
        setError(
          problem.code === 'auth/popup-blocked'
            ? 'Your browser blocked the Google window. Allow pop-ups for this site and try again.'
            : 'Google sign-in did not finish. Please try again.'
        );
    }
  }
  return (
    <div className="wrap service-page help-centre aalim-board">
      <div className="aalim-head">
        <div>
          <div className="eyebrow">Resident Aalim</div>
          <h1>{data ? 'Questions' : 'Sign in'}</h1>
        </div>
        {user && (
          <button type="button" className="btn alt" onClick={() => account.leave()}>
            Sign out
          </button>
        )}
      </div>
      {error && (
        <p className="help-note" role="alert">
          {error}{' '}
          {data && (
            <button type="button" className="btn alt" disabled={busy} onClick={() => load()}>
              Reload
            </button>
          )}
        </p>
      )}
      {data ? (
        <DeskView data={data} busy={busy} status={status} onChange={load} />
      ) : user === undefined || (user && busy) ? (
        <p role="status">Opening…</p>
      ) : user ? (
        <button type="button" className="btn" onClick={() => load()}>
          Try again
        </button>
      ) : (
        <section className="aalim-item">
          <p>
            This page is only for the Resident Aalim and the Super Admin. Please use your MWA Google
            account.
          </p>
          <div className="aalim-actions">
            <button type="button" className="btn" onClick={signIn}>
              Continue with Google
            </button>
            <a className="btn alt" href="/aalim-board/">
              Read the public board
            </a>
          </div>
        </section>
      )}
    </div>
  );
}
