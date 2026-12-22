import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Trophy } from 'lucide-react';
import CompetitionEntry from './CompetitionEntry.jsx';
import CompetitionJudgeRegistration from './CompetitionJudgeRegistration.jsx';
import CompetitionVoting from './CompetitionVoting.jsx';
import CompetitionResultsPublic from './CompetitionResultsPublic.jsx';
import CompetitionMyEntries from './CompetitionMyEntries.jsx';
import './competition-public.css';
const date = (value, zone = 'Australia/Sydney') =>
  value
    ? new Date(value).toLocaleString('en-AU', {
        timeZone: zone,
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      })
    : '';
export default function CompetitionPublic() {
  const logo =
    typeof document !== 'undefined'
      ? document.querySelector('img.official-logo')?.getAttribute('src') || ''
      : '';
  return (
    <div className="competition-portal">
      <header className="competition-portal-header">
        <div className="wrap competition-portal-brand">
          {logo && <img data-cms-image="logo" src={logo} alt="" />}
          <div>
            <strong>Muhammadi Welfare Association</strong>
            <span>Competitions</span>
          </div>
        </div>
      </header>
      {location.pathname.replace(/\/$/, '') === '/competitions/judge' ? (
        <CompetitionJudgeRegistration />
      ) : (
        <CompetitionPublicPage />
      )}
      <footer className="competition-portal-footer">
        <div className="wrap">
          Muhammadi Welfare Association · Competition enquiries are handled through the contact
          details on the competition page.
        </div>
      </footer>
    </div>
  );
}
function CompetitionPublicPage() {
  const entryRef = useRef(null);
  const slug = location.pathname.replace(/^\/competitions\/?/, '').replace(/\/$/, '');
  const [data, setData] = useState(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [selectedForm, setSelectedForm] = useState(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch('/api/competitions/public' + (slug ? '/' + encodeURIComponent(slug) : ''), {
      cache: 'no-store'
    })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw Error(body.error || 'Competitions are unavailable.');
        return body;
      })
      .then((body) => {
        if (active) setData(body);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          window.mwaPageReady?.();
        }
      });
    return () => {
      active = false;
    };
  }, [slug]);
  useEffect(() => {
    if (selectedForm)
      requestAnimationFrame(() =>
        entryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      );
  }, [selectedForm]);
  const c = data?.competition;
  return (
    <main id="competitions-main" className="competition-public wrap">
      <div className="eyebrow">TAKE PART WITH MWA</div>
      <h1>{c?.name || 'Competitions'}</h1>
      {loading && <p role="status">Loading competitions…</p>}
      {error && <p role="alert">{error}</p>}
      {!slug && data && (
        <>
          <p>Discover current and upcoming MWA competitions and see past results.</p>
          {data.items.length ? (
            <div className="competition-public-grid">
              {data.items.map((item) => (
                <a
                  href={'/competitions/' + encodeURIComponent(item.slug)}
                  className="competition-public-card"
                  key={item.id}
                >
                  {item.thumbnailUrl && <img src={item.thumbnailUrl} alt="" loading="lazy" />}
                  <span className="competition-public-status">
                    {item.status.replaceAll('-', ' ')}
                  </span>
                  <h2>{item.name}</h2>
                  <p>{item.description}</p>
                  {item.announcement && <small>Announced {date(item.announcement)}</small>}
                  <ChevronRight aria-hidden="true" />
                </a>
              ))}
            </div>
          ) : (
            <div className="competition-public-empty">
              <Trophy size={32} />
              <h2>Competitions will appear here</h2>
              <p>There are no published competitions at present.</p>
            </div>
          )}
        </>
      )}
      {c && (
        <article className="competition-public-detail">
          {c.bannerUrl && <img className="competition-public-banner" src={c.bannerUrl} alt="" />}
          <div className="competition-public-status">{c.status.replaceAll('-', ' ')}</div>
          <p className="competition-public-lede">{c.description}</p>
          {c.theme && (
            <p>
              <strong>Theme:</strong> {c.theme}
            </p>
          )}
          {c.instructions && (
            <section>
              <h2>How to take part</h2>
              <p>{c.instructions}</p>
            </section>
          )}
          <section>
            <h2>Important dates</h2>
            <dl>
              {[
                ['announcement', 'Announcement'],
                ['registrationOpen', 'Registration opens'],
                ['registrationClose', 'Registration closes'],
                ['submissionOpen', 'Submissions open'],
                ['submissionClose', 'Submissions close'],
                ['votingOpen', 'Voting opens'],
                ['votingClose', 'Voting closes'],
                ['winnerAnnouncement', 'Winner announcement']
              ]
                .filter(([key]) => c.schedule[key])
                .map(([key, label]) => (
                  <React.Fragment key={key}>
                    <dt>
                      <CalendarDays size={16} /> {label}
                    </dt>
                    <dd>
                      {date(c.schedule[key], c.timezone)} {c.timezone}
                    </dd>
                  </React.Fragment>
                ))}
            </dl>
          </section>
          <section>
            <h2>Eligibility</h2>
            <p>{c.eligibility.geography || 'See competition terms for eligibility.'}</p>
            {c.eligibility.customRules && <p>{c.eligibility.customRules}</p>}
          </section>
          {c.prizes.length > 0 && (
            <section>
              <h2>Prizes</h2>
              {c.prizes.map((prize, index) => (
                <p key={index}>
                  <strong>{prize.name}</strong>
                  {prize.value ? ` · AUD $${prize.value}` : ''}
                  {prize.conditions ? ` · ${prize.conditions}` : ''}
                </p>
              ))}
            </section>
          )}
          {c.faq.length > 0 && (
            <section>
              <h2>Questions</h2>
              {c.faq.map((row, index) => (
                <details key={index}>
                  <summary>{row.question}</summary>
                  <p>{row.answer}</p>
                </details>
              ))}
            </section>
          )}
          {c.terms && (
            <section>
              <h2>Terms</h2>
              <p>{c.terms}</p>
            </section>
          )}
          {c.forms?.length > 0 && (
            <section>
              <h2>Take part</h2>
              <div className="competition-public-form-links">
                {c.forms.map((form) => (
                  <button
                    key={form.id}
                    type="button"
                    className="btn"
                    onClick={() => setSelectedForm(form)}
                  >
                    {form.phase === 'registration'
                      ? 'Register'
                      : c.method === 'online-assessment'
                        ? 'Start quiz'
                        : 'Submit an entry'}{' '}
                    · {form.title}
                  </button>
                ))}
              </div>
              {selectedForm && (
                <div ref={entryRef} className="competition-entry-anchor">
                  <CompetitionEntry
                    key={selectedForm.id}
                    competition={c}
                    formMeta={selectedForm}
                    onClose={() => setSelectedForm(null)}
                  />
                </div>
              )}
            </section>
          )}
          {c.status === 'community-voting' && <CompetitionVoting competition={c} />}
          {['results-published', 'award-distribution', 'completed', 'archived'].includes(
            c.status
          ) && <CompetitionResultsPublic competitionId={c.id} />}
          <CompetitionMyEntries competition={c} />
          {c.contactEmail && (
            <p>
              Questions? <a href={'mailto:' + c.contactEmail}>{c.contactEmail}</a>
            </p>
          )}
          <p className="competition-judge-link">
            Invited to judge this competition?{' '}
            <a href={'/competitions/judge?competition=' + encodeURIComponent(c.id)}>
              Judge sign-in
            </a>
          </p>
          {!c.forms?.length && (
            <p className="competition-public-note">
              Registration and submissions are not open at present. Check the listed dates for
              updates.
            </p>
          )}
        </article>
      )}
    </main>
  );
}
