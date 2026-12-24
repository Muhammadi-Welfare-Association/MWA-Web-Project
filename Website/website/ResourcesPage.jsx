import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ClipboardList,
  FileText,
  FolderOpen,
  GraduationCap,
  Landmark,
  Search,
  ShieldCheck,
  Users
} from 'lucide-react';
import { facts, safeDocument, searchDocuments } from './resource-format.mjs';
import { SISTANI_BOOKS } from './sistani-books.mjs';
import './help-centre.css';
import './resources-library.css';
export const CATEGORY_ICONS = {
  Governance: Landmark,
  Policies: ShieldCheck,
  Forms: ClipboardList,
  Religious: BookOpen,
  Education: GraduationCap,
  Youth: Users,
  Other: FolderOpen
};
function Cards({ documents }) {
  return (
    <div className="help-grid">
      {documents.map((d) => {
        const Icon = CATEGORY_ICONS[d.category] || FileText;
        return (
          <a
            key={d.id}
            className="help-card resource-card"
            href={d.href}
            target="_blank"
            rel="noopener"
            aria-label={`${d.title}. ${d.description} Opens ${d.source || 'a PDF'}.`}
          >
            <span className="help-card-art" aria-hidden="true">
              <Icon />
            </span>
            <span className="help-card-text">
              <strong>{d.title}</strong>
              <span>{d.description}</span>
              <small>{d.source ? `Opens on ${d.source}` : facts(d)}</small>
            </span>
          </a>
        );
      })}
    </div>
  );
}
export function ResourcesView({ documents, categories }) {
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState('');
  const shown = useMemo(
      () => searchDocuments(documents, query, category),
      [documents, query, category]
    ),
    used = categories.filter((c) => documents.some((d) => d.category === c));
  if (!documents.length)
    return (
      <p className="help-note">
        MWA’s documents are on the <a href="/#resources">home page</a>.
      </p>
    );
  return (
    <>
      <form className="help-search" role="search" onSubmit={(event) => event.preventDefault()}>
        <Search aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Try “constitution”, “form” or “hajj”"
          aria-label="Search the documents"
        />
      </form>
      {used.length > 1 && (
        <div className="resource-filter" role="group" aria-label="Choose a category">
          {['', ...used].map((c) => (
            <button
              key={c || 'all'}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
            >
              {c === 'Religious' ? 'Religious books' : c || 'All'}
            </button>
          ))}
        </div>
      )}
      <p className="sr-only" role="status">
        {shown.length} {shown.length === 1 ? 'document' : 'documents'} shown
      </p>
      {!shown.length ? (
        <section>
          <h2>Nothing found</h2>
          <p>Try fewer or simpler words, or ask MWA Khadim.</p>
        </section>
      ) : query.trim() ? (
        <section>
          <h2>{shown.length === 1 ? '1 document' : shown.length + ' documents'}</h2>
          <Cards documents={shown} />
        </section>
      ) : (
        used
          .filter((c) => !category || c === category)
          .map((c) => (
            <section key={c}>
              <h2>{c === 'Religious' ? 'Religious books' : c}</h2>
              <Cards documents={shown.filter((d) => d.category === c)} />
            </section>
          ))
      )}
    </>
  );
}
// Shown after MWA's own documents, and only when those are here too.
export const withBooks = (documents) =>
  documents.length ? [...documents, ...SISTANI_BOOKS] : documents;
export default function ResourcesPage() {
  const [state, setState] = useState({ loading: true }),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    fetch('/api/resources')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(
        (result) =>
          active &&
          setState({
            documents: withBooks(result.documents.filter((d) => safeDocument(d.href))),
            categories: result.categories
          })
      )
      .catch(() => active && setState({ error: true }))
      .finally(() => window.mwaPageReady?.());
    return () => {
      active = false;
    };
  }, [attempt]);
  return (
    <div className="wrap service-page help-centre">
      <section className="service-hero without-photo">
        <div>
          <div className="eyebrow">Resources</div>
          <h1>Documents and forms.</h1>
          <p className="service-lead">
            MWA’s constitution, policies, forms and guidance, with religious books to read on
            Sistani.org.
          </p>
        </div>
        <div className="help-hero-art" aria-hidden="true">
          <FolderOpen />
        </div>
      </section>
      {state.error ? (
        <p className="help-note" role="alert">
          The documents could not be opened. Please try again.{' '}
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
        <p role="status">Opening the documents…</p>
      ) : (
        <ResourcesView {...state} />
      )}
      <p className="help-contact">
        Looking for something else? <a href="/#contact">Contact MWA</a>.
      </p>
    </div>
  );
}
