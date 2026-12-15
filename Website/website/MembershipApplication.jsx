import React, { useEffect, useRef, useState } from 'react';
import { portalApi } from './community-auth.js';
export default function MembershipApplication({ onSubmitted }) {
  const [pathway, setPathway] = useState('assistance_needed'),
    [query, setQuery] = useState(''),
    [results, setResults] = useState([]),
    [selected, setSelected] = useState([]),
    [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const count = { two_known: 2, one_known: 1, assistance_needed: 0 }[pathway];
  async function search(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setResults([]);
    try {
      const data = await portalApi('/referrer-search', { query });
      if (live.current) setResults(data.items);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await portalApi('/application', {
        pathway,
        referrerMembershipIds: selected.map((row) => row.membershipId),
        declarationAccepted: accepted
      });
      if (live.current) onSubmitted();
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section aria-labelledby="application-title">
      <h2 id="application-title">Apply for MWA membership</h2>
      <p>
        This application is for Ordinary membership. Honorary membership is awarded following
        Executive Committee nomination and a general-meeting resolution; it cannot be applied for.
        Your existing community profile and account will be retained. Applying does not grant
        membership or benefits.
      </p>
      {error && <p role="alert">{error}</p>}
      <fieldset>
        <legend>Referral pathway</legend>
        {[
          ['two_known', 'I know two existing MWA members'],
          ['one_known', 'I know one member and need help with a second'],
          ['assistance_needed', 'I need help finding two referrers']
        ].map(([value, label]) => (
          <label className="membership-choice" key={value}>
            <input
              type="radio"
              name="referralPathway"
              value={value}
              checked={pathway === value}
              disabled={busy}
              onChange={() => {
                setPathway(value);
                setSelected([]);
                setResults([]);
              }}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      {count > 0 && (
        <>
          <form className="membership-actions" onSubmit={search}>
            <label>
              Find a nominee by name, email, mobile or membership number
              <input
                minLength={3}
                maxLength={100}
                required
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <button disabled={busy}>Find nominee</button>
          </form>
          <p>
            Only masked results are shown. The Secretary will check eligibility and manually verify
            each referral.
          </p>
          <ul>
            {results.map((row) => (
              <li key={row.membershipId}>
                {row.label}{' '}
                <button
                  type="button"
                  disabled={
                    busy ||
                    selected.length >= count ||
                    selected.some((p) => p.membershipId === row.membershipId)
                  }
                  onClick={() => setSelected((old) => [...old, row])}
                >
                  Select nominee
                </button>
              </li>
            ))}
          </ul>
          <ul aria-label="Selected nominees">
            {selected.map((row) => (
              <li key={row.membershipId}>
                {row.label}{' '}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setSelected((old) => old.filter((p) => p.membershipId !== row.membershipId))
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        Two referees are mandatory. If you name two existing members, the Secretary will check them
        and you do not need to attend a meeting. If you name fewer than two, or a referee is not
        accepted, please come to MWA personally so the Secretary can meet you and help arrange your
        referees. The Executive Committee decides every application.
      </p>
      <form onSubmit={submit}>
        <label>
          <span>
            <input
              type="checkbox"
              required
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />{' '}
            I confirm my profile and nominations are accurate and request membership review.
          </span>
        </label>
        <div className="membership-actions">
          <button disabled={busy || !accepted || selected.length !== count}>
            Submit membership application
          </button>
        </div>
      </form>
    </section>
  );
}
