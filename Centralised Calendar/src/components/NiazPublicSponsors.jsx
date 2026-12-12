import { useEffect, useState } from 'react';
import { niazOfferUrl } from '../utils/niazProgramme.mjs';
import { niazCardApi } from '../services/niazCardService.js';

const publicCache = new Map();
function fetchPublicSponsorsCached(eventId) {
  const now = Date.now();
  const cached = publicCache.get(eventId);
  if (cached && now - cached.at < 60000) return cached.promise;
  const promise = fetch('/api/niaz/public?eventId=' + encodeURIComponent(eventId), {
    cache: 'no-store'
  })
    .then(async (response) => {
      const value = await response.json();
      if (!response.ok) throw Error('Sponsorship details are unavailable.');
      return value;
    })
    .catch((err) => {
      publicCache.delete(eventId);
      throw err;
    });
  publicCache.set(eventId, { at: now, promise });
  return promise;
}

export default function NiazPublicSponsors({ eventId, startAt, compact = false, isAdmin = false }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let controller = null,
      disposed = false;
    setData(null);
    setError('');
    let request = 0;
    function refresh(forceFresh = false) {
      controller?.abort();
      controller = new AbortController();
      const current = controller;
      const ticket = ++request;
      const timeout = setTimeout(() => current.abort(), 15000);
      const path = '?eventId=' + encodeURIComponent(eventId);
      if (forceFresh) publicCache.delete(eventId);
      const load = isAdmin
        ? niazCardApi('/admin-event-sponsors' + path)
        : compact
          ? fetchPublicSponsorsCached(eventId)
          : fetch('/api/niaz/public' + path, { cache: 'no-store', signal: current.signal }).then(
              async (response) => {
                const value = await response.json();
                if (!response.ok) throw Error('Sponsorship details are unavailable.');
                return value;
              }
            );
      load
        .then((value) => {
          if (!disposed && ticket === request) {
            setData(value);
            setError('');
          }
        })
        .catch((problem) => {
          if (!disposed && ticket === request) {
            setData(null);
            setError(
              current.signal.aborted
                ? 'Sponsorship details timed out. Retry or contact the coordinator.'
                : problem.message
            );
          }
        })
        .finally(() => clearTimeout(timeout));
    }
    refresh(retry > 0);
    if (compact) {
      return () => {
        disposed = true;
        controller?.abort();
      };
    }
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') refresh(true);
    }, 30000);
    const onFocus = () => refresh(true);
    window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [eventId, retry, isAdmin, compact]);
  if (compact) {
    return data?.sponsors?.length || data?.testDonors?.length ? (
      <span className="niaz-card-sponsors">
        Niaz:{' '}
        {[
          ...(data.sponsors || []).map((s) => s.name),
          ...(data.testDonors || []).map((s) => s.name + ' (TEST donation)')
        ].join(', ')}
      </span>
    ) : null;
  }
  return (
    <section className="card" aria-label="Niaz Sponsor(s)">
      <h3>Niaz Sponsor(s)</h3>
      {error ? (
        <p role="status">{error}</p>
      ) : !data ? (
        <p role="status">Loading sponsorships...</p>
      ) : data.sponsors.length ? (
        <ul>
          {data.sponsors.map((sponsor, index) => (
            <li key={index}>{sponsor.name}</li>
          ))}
        </ul>
      ) : (
        <p>No approved sponsorships listed.</p>
      )}
      {!!data?.testDonors?.length && (
        <p>
          TEST donations (sandbox; no money received):{' '}
          {data.testDonors.map((donor) => donor.name).join(', ')}
        </p>
      )}
      {error && (
        <button type="button" className="btn alt" onClick={() => setRetry((value) => value + 1)}>
          Retry sponsorship details
        </button>
      )}
      <a className="text-link" href={niazOfferUrl(eventId, startAt)} target="_top">
        Offer Niaz sponsorship
      </a>
    </section>
  );
}
