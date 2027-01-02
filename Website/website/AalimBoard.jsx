import React, { useEffect, useMemo, useState } from 'react';
import { MessageCircleQuestion, Search } from 'lucide-react';
import { dateOf, numberIn, safeReference, searchBoard } from './aalim-board.mjs';
import './help-centre.css';
import './resources-library.css';
import './aalim-board.css';
export function Answer({ item, children }) {
  const reference = safeReference(item.reference);
  return (
    <article className="aalim-item">
      <p className="aalim-facts">
        <span className="aalim-topic">{item.topic}</span>
        <span>Question {item.number}</span>
        <span>{dateOf(item.publishedAt)}</span>
      </p>
      <h2 dir="auto">{item.question}</h2>
      <p className="aalim-scholar">According to {item.scholar}</p>
      <p className="aalim-answer" dir="auto">
        {item.answer}
      </p>
      <p className="aalim-facts">
        <span>Answered by the Resident Aalim</span>
        {reference && (
          <a href={reference} target="_blank" rel="noopener noreferrer">
            Open the reference
          </a>
        )}
      </p>
      {children}
    </article>
  );
}
export function BoardView({ items, topics, initialQuery = '' }) {
  const [query, setQuery] = useState(initialQuery),
    [topic, setTopic] = useState('');
  const shown = useMemo(() => searchBoard(items, query, topic), [items, query, topic]),
    used = topics.filter((t) => items.some((item) => item.topic === t)),
    number = numberIn(query);
  return (
    <>
      <form className="help-search" role="search" onSubmit={(event) => event.preventDefault()}>
        <Search aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by words or question number"
          aria-label="Search questions and answers by words or question number"
        />
      </form>
      {used.length > 1 && (
        <div className="resource-filter" role="group" aria-label="Choose a topic">
          {['', ...used].map((t) => (
            <button
              key={t || 'all'}
              type="button"
              aria-pressed={topic === t}
              onClick={() => setTopic(t)}
            >
              {t || 'All'}
            </button>
          ))}
        </div>
      )}
      <p className="sr-only" role="status">
        {shown.length} {shown.length === 1 ? 'answer' : 'answers'} shown
      </p>
      {shown.map((item) => (
        <Answer key={item.number} item={item} />
      ))}
      {!shown.length && (
        <p className="help-note">
          {number
            ? `Question ${number} has no published answer. It may still be waiting, or the Resident Aalim may have chosen not to publish it.`
            : items.length
              ? 'No answers match. Try fewer or simpler words, or ask MWA Khadim.'
              : 'No answers have been published yet.'}
        </p>
      )}
      {(query || topic) && (
        <p>
          <button
            type="button"
            className="btn alt"
            onClick={() => {
              setQuery('');
              setTopic('');
            }}
          >
            Show all answers
          </button>
        </p>
      )}
    </>
  );
}
export default function AalimBoard() {
  const [state, setState] = useState({ loading: true }),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    document.title = 'Aalim Q&A Board | Muhammadi Welfare Association';
    fetch('/api/aalim-board', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((result) => active && setState(result))
      .catch(() => active && setState({ error: true }))
      .finally(() => window.mwaPageReady?.());
    return () => {
      active = false;
    };
  }, [attempt]);
  return (
    <div className="wrap service-page help-centre aalim-board">
      <section className="service-hero without-photo">
        <div>
          <div className="eyebrow">Resident Aalim</div>
          <h1>Questions and answers.</h1>
          <p className="service-lead">
            Religious questions from our community, answered by MWA’s Resident Aalim. Each answer
            says whose ruling it follows.
          </p>
        </div>
        <div className="help-hero-art" aria-hidden="true">
          <MessageCircleQuestion />
        </div>
      </section>
      {state.error ? (
        <p className="help-note" role="alert">
          The answers could not be opened.{' '}
          <button
            className="btn alt"
            type="button"
            onClick={() => {
              setState({ loading: true });
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </p>
      ) : state.loading ? (
        <p role="status">Opening the answers…</p>
      ) : state.enabled ? (
        <>
          <p className="aalim-actions">
            <a className="btn" href="/aalim-board/ask/">
              Ask Resident Aalim
            </a>
          </p>
          <BoardView
            items={state.items}
            topics={state.topics}
            initialQuery={(new URLSearchParams(location.search).get('q') || '').slice(0, 60)}
          />
        </>
      ) : (
        <p className="help-note">This board is not open at the moment.</p>
      )}
      <section className="help-contact">
        <h2>Is your question personal?</h2>
        <p>
          Please speak to the Resident Aalim directly, so that it is not put on the public board.
        </p>
        <a className="btn" href="/services/resident-aalim/">
          Contact the Resident Aalim
        </a>
      </section>
    </div>
  );
}
