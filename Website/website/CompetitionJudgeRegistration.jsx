import React, { useEffect, useState } from 'react';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { getToken } from 'firebase/app-check';
import {
  isSignInWithEmailLink,
  signInWithEmailAndPassword,
  signInWithEmailLink,
  signOut,
  updatePassword
} from 'firebase/auth';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { appCheck, auth } from '@calendar/firebase/firebase.js';
import CompetitionJudgeWork from './CompetitionJudgeWork.jsx';
import './competition-public.css';

const competitionId = new URLSearchParams(location.search).get('competition') || '';
const savedEmailKey = 'mwa-judge-signin-email';
const incomingLink = isSignInWithEmailLink(auth, location.href) ? location.href : '';
const statement =
  'I have disclosed any personal, family, professional or financial relationship, or other circumstance that could affect my impartiality in this competition.';
const authMessage = (error) =>
  ({
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/invalid-credential': 'The email or password was not accepted.',
    'auth/wrong-password': 'The email or password was not accepted.',
    'auth/weak-password': 'Choose a stronger password.',
    'auth/too-many-requests': 'Too many attempts. Please try again later.',
    'auth/expired-action-code': 'This sign-in link expired. Request another one.',
    'auth/invalid-action-code':
      'This sign-in link is invalid or was already used. Request another one.',
    'auth/operation-not-allowed': 'Email link sign-in is not enabled for this site. Contact MWA.',
    'auth/unauthorized-domain': 'This site is not authorised for email sign-in. Contact MWA.',
    'auth/requires-recent-login': 'Request a new one-time link, then set your password.'
  })[error?.code] ||
  error?.message ||
  'Sign-in could not be completed. Please try again or contact MWA.';

export default function CompetitionJudgeRegistration() {
  const session = useAuth();
  const [invitation, setInvitation] = useState(null),
    [hasConflict, setHasConflict] = useState(null),
    [details, setDetails] = useState(''),
    [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [showUpdate, setShowUpdate] = useState(false);
  const [mode, setMode] = useState('link'),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [offerPassword, setOfferPassword] = useState(false);

  async function request(path, body) {
    const user = auth.currentUser;
    if (!user) throw Error('Sign in with the invited email address.');
    const response = await fetch('/api/competitions/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + (await user.getIdToken()),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store'
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Judging invitation is unavailable.');
    return data.invitation;
  }
  async function completeLink(value) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await signInWithEmailLink(auth, value.trim(), incomingLink);
      try {
        localStorage.removeItem(savedEmailKey);
      } catch {}
      history.replaceState(
        {},
        '',
        location.pathname + '?competition=' + encodeURIComponent(competitionId)
      );
      setEmail('');
      await result.user.getIdToken(true);
      const assigned = await request('judge-invitation?id=' + encodeURIComponent(competitionId));
      setInvitation(assigned);
      setOfferPassword(true);
      setNotice(
        'Your email is verified. You may set a password below, or continue with your judging declaration.'
      );
    } catch (problem) {
      setError(authMessage(problem));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!incomingLink) return;
    let stored = '';
    try {
      stored = localStorage.getItem(savedEmailKey) || '';
    } catch {}
    if (stored) {
      setEmail(stored);
      void completeLink(stored);
    }
  }, []);
  useEffect(() => {
    if (session.loading) return;
    window.mwaPageReady?.();
    const user = session.user;
    if (!user || !user.emailVerified || (incomingLink && offerPassword)) return;
    let active = true;
    setBusy(true);
    setError('');
    request('judge-invitation?id=' + encodeURIComponent(competitionId))
      .then((result) => {
        if (active) setInvitation(result);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [session.loading, session.user?.uid, session.user?.emailVerified]);
  async function sendLink(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (!appCheck)
        throw Error('The MWA security check is unavailable. Refresh the page and try again.');
      const attestation = await getToken(appCheck);
      const response = await fetch('/api/competitions/judge-auth/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': attestation.token },
        body: JSON.stringify({ competitionId, email: email.trim() })
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || 'Could not send a sign-in link.');
      localStorage.setItem(savedEmailKey, email.trim());
      setNotice(
        'If this email has an active judge invitation, a one-time sign-in link has been sent. Open it from your inbox.'
      );
    } catch (problem) {
      setError(authMessage(problem));
    } finally {
      setBusy(false);
    }
  }
  async function signInPassword(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
      setPassword('');
    } catch (problem) {
      setError(authMessage(problem));
    } finally {
      setBusy(false);
    }
  }
  async function savePassword(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (password.length < 12) throw Error('Use at least 12 characters.');
      await updatePassword(auth.currentUser, password);
      setPassword('');
      setOfferPassword(false);
      setNotice(
        'Password saved. You can use it to sign in on future visits, or continue using one-time email links.'
      );
    } catch (problem) {
      setError(authMessage(problem));
    } finally {
      setBusy(false);
    }
  }
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await request('judge-declaration', {
        id: competitionId,
        hasConflict,
        details,
        agree
      });
      setInvitation(result);
      setShowUpdate(false);
      setNotice(
        result.status === 'accepted'
          ? 'Your declaration is recorded. MWA will notify you when judging opens.'
          : 'Your conflict has been recorded. Judging access is on hold while the coordinator reviews it.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="competitions-main" className="competition-public wrap competition-judge-registration">
      <a className="competition-public-back" href="/competitions/" aria-label="All competitions">
        <ArrowLeft size={20} />
      </a>
      <div className="eyebrow">MWA · COMPETITION JUDGING</div>
      <h1>Judge registration</h1>
      <section className="competition-public-detail">
        <ShieldCheck size={32} aria-hidden="true" />
        <p>
          Use the email address invited by the competition coordinator. The one-time link verifies
          your email; afterward you may set a password for future visits. Signing in alone does not
          grant access to entries.
        </p>
        {error && (
          <p className="competition-error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {!session.user || (incomingLink && !offerPassword && !invitation) ? (
          <div className="competition-judge-signin">
            {incomingLink ? (
              <>
                <h2>Complete email sign-in</h2>
                <p>
                  Enter the email address that received this link. For your security it is not
                  included in the link.
                </p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void completeLink(email);
                  }}
                >
                  <label>
                    Invited email
                    <input
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn" disabled={busy}>
                    Complete sign-in
                  </button>
                </form>
              </>
            ) : (
              <>
                <div className="registration-actions">
                  <button
                    type="button"
                    className={mode === 'link' ? 'btn' : 'btn alt'}
                    onClick={() => {
                      setMode('link');
                      setError('');
                    }}
                  >
                    One-time email link
                  </button>
                  <button
                    type="button"
                    className={mode === 'password' ? 'btn' : 'btn alt'}
                    onClick={() => {
                      setMode('password');
                      setError('');
                    }}
                  >
                    I already set a password
                  </button>
                </div>
                <form onSubmit={mode === 'link' ? sendLink : signInPassword}>
                  <label>
                    Invited email
                    <input
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </label>
                  {mode === 'password' && (
                    <label>
                      Password
                      <input
                        type="password"
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </label>
                  )}
                  <button type="submit" className="btn" disabled={busy}>
                    {mode === 'link' ? 'Email me a sign-in link' : 'Sign in with password'}
                  </button>
                </form>
              </>
            )}
          </div>
        ) : (
          <>
            <p>
              Signed in as <strong>{session.user.email}</strong>.{' '}
              <button type="button" className="btn alt" onClick={() => signOut(auth)}>
                Use a different account
              </button>
            </p>
            {offerPassword && (
              <div className="competition-judge-signin">
                <h2>Set a password (optional)</h2>
                <p>
                  This lets you sign in without requesting an email link next time. You can also
                  keep using one-time links.
                </p>
                <form onSubmit={savePassword}>
                  <label>
                    New password
                    <input
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      required
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn" disabled={busy}>
                    Save password
                  </button>
                  <button
                    type="button"
                    className="btn alt"
                    onClick={() => {
                      setOfferPassword(false);
                      setPassword('');
                    }}
                  >
                    Skip for now
                  </button>
                </form>
              </div>
            )}
            {busy && <p role="status">Checking your invitation…</p>}
            {invitation && (
              <>
                <h2>{invitation.competitionName}</h2>
                <p>
                  Status: <strong>{invitation.status.replaceAll('-', ' ')}</strong>
                </p>
                {invitation.status === 'accepted' && !showUpdate && (
                  <button
                    type="button"
                    className="btn alt"
                    onClick={() => {
                      setHasConflict(true);
                      setShowUpdate(true);
                    }}
                  >
                    Declare a new conflict
                  </button>
                )}
                {invitation.status === 'invited' ||
                (invitation.status === 'accepted' && showUpdate) ? (
                  <form onSubmit={submit} className="competition-judge-declaration">
                    <fieldset disabled={busy}>
                      <legend>Conflict of interest declaration</legend>
                      <p>
                        Disclose any circumstance that could affect your impartiality, including
                        relationships with participants or an interest in an entry.
                      </p>
                      <label className="competition-judge-radio">
                        <input
                          type="radio"
                          name="conflict"
                          checked={hasConflict === false}
                          onChange={() => setHasConflict(false)}
                        />{' '}
                        I have no conflict to declare
                      </label>
                      <label className="competition-judge-radio">
                        <input
                          type="radio"
                          name="conflict"
                          checked={hasConflict === true}
                          onChange={() => setHasConflict(true)}
                        />{' '}
                        I need to declare a conflict
                      </label>
                      {hasConflict && (
                        <label>
                          Describe the conflict *
                          <textarea
                            required
                            maxLength={1500}
                            value={details}
                            onChange={(event) => setDetails(event.target.value)}
                          />
                        </label>
                      )}
                      <label className="competition-judge-radio">
                        <input
                          type="checkbox"
                          required
                          checked={agree}
                          onChange={(event) => setAgree(event.target.checked)}
                        />
                        {statement}
                      </label>
                      <div className="registration-actions">
                        <button
                          type="button"
                          className="btn alt"
                          onClick={() => {
                            setHasConflict(null);
                            setDetails('');
                            setAgree(false);
                          }}
                        >
                          Clear
                        </button>
                        <a className="btn alt" href="/competitions/">
                          Cancel
                        </a>
                        <button
                          className="btn"
                          type="submit"
                          disabled={
                            hasConflict === null || !agree || (hasConflict && !details.trim())
                          }
                        >
                          Submit declaration
                        </button>
                      </div>
                    </fieldset>
                  </form>
                ) : (
                  <p>
                    {invitation.status === 'conflict-review'
                      ? 'Your declared conflict is awaiting coordinator review. You cannot access entries.'
                      : invitation.status === 'accepted'
                        ? 'Your judge registration is recorded. Your workspace opens below during an assessment stage.'
                        : 'Contact MWA about this invitation.'}
                  </p>
                )}
                {invitation.status === 'accepted' && (
                  <CompetitionJudgeWork competitionId={competitionId} />
                )}
              </>
            )}
          </>
        )}
      </section>
    </main>
  );
}
