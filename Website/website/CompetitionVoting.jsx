import React, { useEffect, useState } from 'react';
import { getToken } from 'firebase/app-check';
import {
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signOut
} from 'firebase/auth';
import { appCheck, auth } from '@calendar/firebase/firebase.js';

export default function CompetitionVoting({ competition }) {
  const id = competition.id,
    key = 'mwa-vote-email-' + id;
  const [ballot, setBallot] = useState(null),
    [user, setUser] = useState(auth.currentUser),
    [email, setEmail] = useState(''),
    [selected, setSelected] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [recorded, setRecorded] = useState(false);
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    let active = true;
    fetch('/api/competitions/ballot?id=' + encodeURIComponent(id), { cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error || 'Voting is unavailable.');
        return data;
      })
      .then((data) => {
        if (active) setBallot(data);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      });
    return () => {
      active = false;
    };
  }, [id]);
  useEffect(() => {
    if (
      new URLSearchParams(location.search).has('myEntries') ||
      !isSignInWithEmailLink(auth, location.href)
    )
      return;
    const saved = localStorage.getItem(key) || '';
    if (saved) void completeLink(saved);
  }, [id]);
  async function completeLink(address) {
    setBusy(true);
    setError('');
    try {
      await signInWithEmailLink(auth, address.trim(), location.href);
      localStorage.removeItem(key);
      history.replaceState({}, '', location.pathname);
      setNotice('Your email is verified. Select an entry to vote.');
    } catch (problem) {
      setError(problem.message || 'The sign-in link could not be completed.');
    } finally {
      setBusy(false);
    }
  }
  async function requestLink(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await sendSignInLinkToEmail(auth, email.trim(), {
        url: location.origin + location.pathname,
        handleCodeInApp: true
      });
      localStorage.setItem(key, email.trim());
      setNotice('A one-time voting sign-in link was sent. Open it from your email inbox.');
    } catch (problem) {
      setError(problem.message || 'The sign-in link could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  async function vote() {
    if (!selected || !user || !appCheck) return;
    setBusy(true);
    setError('');
    try {
      const token = await getToken(appCheck),
        response = await fetch('/api/competitions/vote', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + (await user.getIdToken()),
            'X-Firebase-AppCheck': token.token
          },
          body: JSON.stringify({ id, entryId: selected })
        });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || 'Your vote could not be recorded.');
      setRecorded(true);
      setNotice('Your vote for ' + data.reference + ' was recorded. Thank you.');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-voting" aria-labelledby="competition-voting-title">
      <h2 id="competition-voting-title">Community voting</h2>
      <p>
        Review the shortlisted entries and verify your email before voting. One verified email may
        cast one vote in this competition.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {ballot && (
        <div className="competition-voting-grid">
          {ballot.entries.map((entry) => (
            <label
              key={entry.id}
              className={
                selected === entry.id
                  ? 'competition-voting-entry selected'
                  : 'competition-voting-entry'
              }
            >
              <input
                type="radio"
                name={'vote-' + id}
                value={entry.id}
                checked={selected === entry.id}
                disabled={recorded}
                onChange={() => setSelected(entry.id)}
              />
              {entry.hasImage && (
                <img
                  src={
                    '/api/competitions/ballot-image?' +
                    new URLSearchParams({ id, entryId: entry.id })
                  }
                  alt={'Entry ' + entry.reference}
                  loading="lazy"
                />
              )}
              <strong>{entry.title}</strong>
              <small>{entry.reference}</small>
              <span>{entry.description}</span>
            </label>
          ))}
          {!ballot.entries.length && <p>No entries have been approved for voting yet.</p>}
        </div>
      )}
      {!user && isSignInWithEmailLink(auth, location.href) ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void completeLink(email);
          }}
        >
          <label>
            Enter the email that received your sign-in link
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button type="submit" className="btn" disabled={busy}>
            Complete email verification
          </button>
        </form>
      ) : !user ? (
        <form onSubmit={requestLink}>
          <label>
            Your email for one-time verification
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button type="submit" className="btn" disabled={busy}>
            Email me a voting link
          </button>
        </form>
      ) : (
        <div className="competition-voting-actions">
          <p>
            Verified account: <strong>{user.email}</strong>
          </p>
          <button type="button" className="btn alt" onClick={() => signOut(auth)}>
            Use another email
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || recorded || !selected || !ballot || !user.emailVerified || !appCheck}
            onClick={() => {
              if (window.confirm('Cast your one vote for the selected entry?')) void vote();
            }}
          >
            Cast my vote
          </button>
        </div>
      )}
    </section>
  );
}
