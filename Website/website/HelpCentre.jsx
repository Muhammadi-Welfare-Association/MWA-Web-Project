import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  CalendarRange,
  ClipboardList,
  Download,
  Globe,
  GraduationCap,
  HeartHandshake,
  Images,
  LifeBuoy,
  Megaphone,
  PanelsTopLeft,
  Receipt,
  Search,
  Trophy,
  Users,
  MicVocal,
  UtensilsCrossed,
  Workflow
} from 'lucide-react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { guidesFor, searchGuides } from './help-access.mjs';
import './help-centre.css';

const ICONS = {
  website: Globe,
  'venue-booking': CalendarDays,
  'my-mwa': Users,
  donations: HeartHandshake,
  'niaz-offer': UtensilsCrossed,
  learning: GraduationCap,
  registrations: ClipboardList,
  'events-bookings': CalendarDays,
  enquiries: Megaphone,
  'calendar-management': CalendarRange,
  'niaz-admin': UtensilsCrossed,
  reciting: MicVocal,
  'speakers-reciters': MicVocal,
  membership: Users,
  'donations-admin': HeartHandshake,
  expenses: Receipt,
  tools: Workflow,
  'social-media': Megaphone,
  'website-cms': PanelsTopLeft,
  media: Images,
  'form-builder': ClipboardList,
  competitions: Trophy,
  'form-insights': ClipboardList
};
const ORDER = Object.keys(ICONS);
const inOrder = (guides) => [...guides].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
async function load(audience) {
  const response = await fetch(`/help-data/${audience}.json`, { cache: 'no-cache' });
  if (!response.ok) throw Error('The guides could not be opened. Please try again.');
  return inOrder(await response.json());
}
function useGuides(officer) {
  const [state, setState] = useState({ loading: true, guides: [], officers: [], error: '' }),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setState((s) => ({ ...s, loading: true, error: '' }));
    Promise.all([load('public'), officer ? load('officers') : []])
      .then(
        ([guides, officers]) => active && setState({ loading: false, guides, officers, error: '' })
      )
      .catch(() => {
        if (active)
          setState({
            loading: false,
            guides: [],
            officers: [],
            error: 'The guides could not be opened. Please try again.'
          });
      })
      .finally(() => window.mwaPageReady?.());
    return () => {
      active = false;
    };
  }, [officer, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}
/** The address holds the guide and page, so Back works and a page can be shared. */
function usePlace() {
  const read = () => {
    const query = new URLSearchParams(location.search);
    return { guide: query.get('guide') || '', page: Number(query.get('page')) || 1 };
  };
  const [place, setPlace] = useState(read);
  useEffect(() => {
    const back = () => setPlace(read());
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const href = (guide, page = 1) => {
    const query = new URLSearchParams(location.search);
    query.delete('guide');
    query.delete('page');
    if (guide) query.set('guide', guide);
    if (guide && page > 1) query.set('page', page);
    const text = query.toString();
    return location.pathname + (text ? '?' + text : '');
  };
  const link = (guide, page) => ({
    href: href(guide, page),
    onClick: (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button) return;
      event.preventDefault();
      history.pushState(null, '', href(guide, page));
      setPlace(read());
    }
  });
  return [place, link];
}
function GuideCards({ guides, link }) {
  return (
    <div className="help-grid">
      {guides.map((guide) => {
        const Icon = ICONS[guide.id] || BookOpen;
        return (
          <a key={guide.id} className="help-card" {...link(guide.id)}>
            <span className="help-card-art" aria-hidden="true">
              <Icon />
            </span>
            <span className="help-card-text">
              <strong>{guide.name}</strong>
              <span>{guide.sub}</span>
              <small>In brief, or all {guide.pages.length + 1} pages</small>
            </span>
          </a>
        );
      })}
    </div>
  );
}
export function GuideReader({ guide, page, link }) {
  const heading = useRef(null),
    brief = page < 2,
    current = guide.pages.find((p) => p.page === page),
    index = guide.pages.indexOf(current),
    before = guide.pages[index - 1],
    after = guide.pages[index + 1];
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest('.help-reader')?.scrollIntoView({ block: 'start' });
  }, [guide.id, page]);
  return (
    <article className="help-reader">
      <a className="help-back" {...link('')}>
        ← All guides
      </a>
      <header className="help-reader-head">
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {guide.name}
          </h2>
          <p>{guide.sub}</p>
        </div>
        <a className="btn alt" href={`/guides/${guide.id}.pdf`} target="_blank" rel="noopener">
          <Download aria-hidden="true" /> PDF to print
        </a>
      </header>
      <nav className="help-views" aria-label="Brief or detailed">
        <a {...link(guide.id)} aria-current={brief ? 'page' : undefined}>
          Brief
        </a>
        <a {...link(guide.id, 2)} aria-current={!brief ? 'page' : undefined}>
          Detailed
        </a>
      </nav>
      <div className={'help-layout' + (brief ? ' is-brief' : '')}>
        {!brief && (
          <nav className="help-pages" aria-label="Pages in this guide">
            {guide.pages.map((p) => (
              <a
                key={p.page}
                {...link(guide.id, p.page)}
                aria-current={p === current ? 'page' : undefined}
              >
                {p.title}
              </a>
            ))}
          </nav>
        )}
        <div className="help-sheet">
          {brief ? (
            <>
              <div className="help-body" dangerouslySetInnerHTML={{ __html: guide.brief }} />
              <h3 className="help-more">Need more detail?</h3>
              <ul className="help-topics">
                {guide.pages.map((p) => (
                  <li key={p.page}>
                    <a {...link(guide.id, p.page)}>{p.title}</a>
                  </li>
                ))}
              </ul>
            </>
          ) : current ? (
            <>
              <h3 className="help-page-title">{current.title}</h3>
              <div className="help-body" dangerouslySetInnerHTML={{ __html: current.body }} />
              <div className="help-turn">
                {before ? <a {...link(guide.id, before.page)}>← {before.title}</a> : <span />}
                {after && <a {...link(guide.id, after.page)}>{after.title} →</a>}
              </div>
            </>
          ) : (
            <p>
              This guide has no such page. <a {...link(guide.id)}>Open it in brief</a>.
            </p>
          )}
        </div>
      </div>
    </article>
  );
}
export function HelpView({ guides, officers = null, link, place, query, setQuery }) {
  const all = useMemo(() => [...(officers || []), ...guides], [guides, officers]),
    guide = all.find((g) => g.id === place.guide),
    found = useMemo(() => searchGuides(all, query), [all, query]);
  if (guide) return <GuideReader guide={guide} page={place.page} link={link} />;
  return (
    <>
      {place.guide && (
        <p className="help-note" role="status">
          {officers
            ? 'That guide is not available. It may belong to a module you do not have access to.'
            : 'That guide is not available here. Please choose one below.'}
        </p>
      )}
      <form className="help-search" role="search" onSubmit={(event) => event.preventDefault()}>
        <Search aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={officers ? 'What do you need help with?' : 'Try “receipt” or “book a hall”'}
          aria-label="Search the guides"
        />
      </form>
      {query.trim() ? (
        <section aria-live="polite">
          <h2>
            {found.length
              ? `${found.length} ${found.length === 1 ? 'page' : 'pages'} found`
              : 'Nothing found'}
          </h2>
          {!found.length && <p>Try fewer or simpler words, or ask MWA Khadim.</p>}
          <ul className="help-results">
            {found.map((r) => (
              <li key={r.guide.id + r.page}>
                <a {...link(r.guide.id, r.page)}>
                  <small>{r.guide.name}</small>
                  <strong>{r.title}</strong>
                  <span>{r.snippet}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <>
          {officers && (
            <section>
              <h2>Guides for your modules</h2>
              {officers.length ? (
                <GuideCards guides={officers} link={link} />
              ) : (
                <p>
                  You have no modules with a guide yet. Please ask the Super Admin or Secretary if
                  you need one.
                </p>
              )}
            </section>
          )}
          <section>
            <h2>{officers ? 'Guides for everyone' : 'Choose a guide'}</h2>
            <GuideCards guides={guides} link={link} />
          </section>
        </>
      )}
    </>
  );
}
function Status({ loading, error, retry }) {
  return error ? (
    <p className="help-note" role="alert">
      {error}{' '}
      <button className="btn alt" type="button" onClick={retry}>
        Try again
      </button>
    </p>
  ) : loading ? (
    <p role="status">Opening the guides…</p>
  ) : null;
}
export default function HelpCentre() {
  const state = useGuides(false),
    [place, link] = usePlace(),
    [query, setQuery] = useState('');
  const reading = state.guides.some((g) => g.id === place.guide);
  return (
    <div className="wrap service-page help-centre">
      {!reading && (
        <section className="service-hero without-photo">
          <div>
            <div className="eyebrow">Help Centre</div>
            <h1>How can we help?</h1>
            <p className="service-lead">
              Short answers when you are in a hurry, and every step when you need it.
            </p>
          </div>
          <div className="help-hero-art" aria-hidden="true">
            <LifeBuoy />
          </div>
        </section>
      )}
      <Status {...state} />
      {!state.loading && !state.error && (
        <HelpView guides={state.guides} {...{ place, link, query, setQuery }} />
      )}
      {!reading && (
        <p className="help-contact">
          Still need help? <a href="/#contact">Contact MWA</a>.
        </p>
      )}
    </div>
  );
}
export function AdminHelpCentre() {
  const { canAccess } = useAuth(),
    state = useGuides(true),
    [place, link] = usePlace(),
    [query, setQuery] = useState('');
  const officers = guidesFor(state.officers, canAccess);
  return (
    <section className="admin-console help-centre" aria-labelledby="help-title">
      <AdminBackButton />
      <div className="admin-console-intro">
        <div className="eyebrow">MWA · ADMINISTRATION</div>
        <h1 id="help-title">Help Centre</h1>
        <p>Guides for the modules you can open, brief or detailed.</p>
      </div>
      <Status {...state} />
      {!state.loading && !state.error && (
        <HelpView guides={state.guides} {...{ officers, place, link, query, setQuery }} />
      )}
    </section>
  );
}
