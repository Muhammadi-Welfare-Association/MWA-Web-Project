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
import RegistrationFields from './RegistrationFields.jsx';

export default function CompetitionMyEntries({ competition }) {
  const id = competition.id,
    key = 'mwa-entries-email-' + id;
  const [user, setUser] = useState(auth.currentUser),
    [email, setEmail] = useState(''),
    [items, setItems] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [editing, setEditing] = useState(null),
    [draft, setDraft] = useState({}),
    [withdrawal, setWithdrawal] = useState(null),
    [reason, setReason] = useState('');
  const entryLink =
    typeof location !== 'undefined' && new URLSearchParams(location.search).has('myEntries');
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    if (!entryLink || !isSignInWithEmailLink(auth, location.href)) return;
    const saved = localStorage.getItem(key);
    if (saved) void completeLink(saved);
  }, [id]);
  useEffect(() => {
    if (user) void load(user);
    else {
      setItems(null);
      setEditing(null);
      setWithdrawal(null);
    }
  }, [user, id]);
  async function completeLink(address) {
    setBusy(true);
    setError('');
    try {
      await signInWithEmailLink(auth, address.trim(), location.href);
      localStorage.removeItem(key);
      history.replaceState({}, '', location.pathname);
      setNotice('Your email is verified. Your entries are shown below.');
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
        url: location.origin + location.pathname + '?myEntries=1',
        handleCodeInApp: true
      });
      localStorage.setItem(key, email.trim());
      setNotice('A one-time sign-in link was sent to your email.');
    } catch (problem) {
      setError(problem.message || 'The sign-in link could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  async function request(path, body) {
    if (!user || !appCheck) throw Error('Sign in and refresh the MWA security check.');
    const token = await getToken(appCheck),
      response = await fetch('/api/competitions' + path, {
        method: body ? 'POST' : 'GET',
        cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + (await user.getIdToken()),
          'X-Firebase-AppCheck': token.token,
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Your entries could not be updated.');
    return data;
  }
  async function load(account = user) {
    if (!account || !appCheck) {
      setError('Refresh the page to complete the MWA security check.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const data = await request('/mine?id=' + encodeURIComponent(id));
      setItems(data.items || []);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function save(item, action) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await request('/mine/' + action, {
        id,
        formId: item.formId,
        entryId: item.id,
        editRevision: item.editRevision,
        ...(action === 'edit' ? { answers: draft } : { reason })
      });
      setEditing(null);
      setWithdrawal(null);
      setReason('');
      setNotice(
        action === 'edit'
          ? 'Your changes were saved.'
          : 'Your withdrawal request was sent to the coordinator.'
      );
      await load();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  function startEdit(item) {
    setEditing(item.id);
    setWithdrawal(null);
    setDraft(
      Object.fromEntries(item.fields.map((field) => [field.id, item.answers?.[field.id] ?? '']))
    );
  }
  return (
    <section className="competition-my-entries">
      <h2>My competition entries</h2>
      <p>
        Verify the email you used to enter, or sign in with your verified mobile account, to see
        your own registrations and submissions.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!user && entryLink && isSignInWithEmailLink(auth, location.href) ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void completeLink(email);
          }}
        >
          <label>
            Email that received the link
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button type="submit" className="btn" disabled={busy}>
            Complete sign-in
          </button>
        </form>
      ) : !user ? (
        <form onSubmit={requestLink}>
          <label>
            Your entry email
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button type="submit" className="btn" disabled={busy}>
            Email me a sign-in link
          </button>
        </form>
      ) : (
        <>
          <p>
            Signed in as <strong>{user.email || user.phoneNumber}</strong>
          </p>
          <button type="button" className="btn alt" disabled={busy} onClick={() => void load()}>
            Refresh my entries
          </button>{' '}
          <button
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() => void signOut(auth)}
          >
            Use another contact
          </button>
          {items?.length === 0 && (
            <p>No entries are linked to this verified contact for this competition.</p>
          )}
          {items?.map((item) => (
            <article key={item.id} className="competition-public-card">
              <strong>
                {item.phase === 'registration' ? 'Registration' : 'Submission'} · {item.reference}
              </strong>
              <p>
                Submitted{' '}
                {new Date(item.createdAt).toLocaleString('en-AU', {
                  timeZone: competition.timezone || 'Australia/Sydney'
                })}{' '}
                · Review: {item.reviewStatus}
              </p>
              {item.categoryId && (
                <p>
                  Category:{' '}
                  {competition.categories?.find((category) => category.id === item.categoryId)
                    ?.name || item.categoryId}
                </p>
              )}
              {item.attendanceStatus && <p>Attendance: {item.attendanceStatus}</p>}
              {item.withdrawalRequestedAt && (
                <p role="status">
                  Withdrawal {item.withdrawalDecision || 'requested'} on{' '}
                  {new Date(item.withdrawalRequestedAt).toLocaleDateString('en-AU')}.
                </p>
              )}
              {editing === item.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save(item, 'edit');
                  }}
                >
                  <h3>Edit your answers</h3>
                  <p>Uploaded files and accepted consent cannot be changed here.</p>
                  <RegistrationFields
                    fields={item.fields}
                    answers={draft}
                    onChange={(fieldId, value) =>
                      setDraft((current) => ({ ...current, [fieldId]: value }))
                    }
                  />
                  <div className="registration-actions">
                    <button
                      type="button"
                      className="btn alt"
                      onClick={() =>
                        setDraft(
                          Object.fromEntries(
                            item.fields.map((field) => [field.id, item.answers?.[field.id] ?? ''])
                          )
                        )
                      }
                    >
                      Clear changes
                    </button>
                    <button type="button" className="btn alt" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                    <button type="submit" className="btn" disabled={busy}>
                      Save answers
                    </button>
                  </div>
                </form>
              ) : withdrawal === item.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save(item, 'withdraw');
                  }}
                >
                  <label>
                    Why would you like to withdraw?
                    <textarea
                      required
                      maxLength={1000}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </label>
                  <div className="registration-actions">
                    <button type="button" className="btn alt" onClick={() => setReason('')}>
                      Clear
                    </button>
                    <button type="button" className="btn alt" onClick={() => setWithdrawal(null)}>
                      Cancel
                    </button>
                    <button type="submit" className="btn" disabled={busy || !reason.trim()}>
                      Send request
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <dl>
                    {item.fields
                      ?.filter(
                        (field) => item.answers?.[field.id] != null && item.answers[field.id] !== ''
                      )
                      .map((field) => (
                        <React.Fragment key={field.id}>
                          <dt>{field.label}</dt>
                          <dd>
                            {Array.isArray(item.answers[field.id])
                              ? item.answers[field.id].join(', ')
                              : String(item.answers[field.id])}
                          </dd>
                        </React.Fragment>
                      ))}
                  </dl>
                  {item.files?.map((file) => (
                    <p key={file.fieldId}>Uploaded: {file.name}</p>
                  ))}
                  {item.canEdit &&
                    (!item.withdrawalRequestedAt || item.withdrawalDecision === 'declined') && (
                      <button
                        type="button"
                        className="btn alt"
                        disabled={busy}
                        onClick={() => startEdit(item)}
                      >
                        Edit answers
                      </button>
                    )}
                  {!item.withdrawalRequestedAt && (
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => {
                        setWithdrawal(item.id);
                        setEditing(null);
                        setReason('');
                      }}
                    >
                      Request withdrawal
                    </button>
                  )}
                </>
              )}
            </article>
          ))}
        </>
      )}
      {busy && <p role="status">Checking your entries…</p>}
    </section>
  );
}
