import React, { useEffect, useRef, useState } from 'react';
import { verifyBeforeUpdateEmail, reload, signOut } from 'firebase/auth';
import { communityAuth, passwordLogin, portalApi } from './community-auth.js';
import PasswordInput from './PasswordInput.jsx';
export default function CommunityEmailContact({
  uid,
  enabled = import.meta.env?.VITE_MWA_EMAIL_CONTACT_ENABLED === 'true',
  embedded
}) {
  const [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [error, setError] = useState(''),
    operation = useRef(null),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, [uid]);
  function current() {
    if (!alive.current || communityAuth.currentUser?.uid !== uid)
      throw Error('Your session changed. Sign in again.');
    return communityAuth.currentUser;
  }
  if (!enabled) return null;
  async function act(complete) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      if (!confirmed || !password)
        throw Error('Confirm your own account action and current password.');
      await reload(current());
      const user = current(),
        identifier = user.emailVerified ? user.email : user.phoneNumber;
      if (!identifier) throw Error('Use account assistance for this contact change.');
      await passwordLogin(identifier, password);
      current();
      if (complete) {
        await portalApi('/email-contact/complete', { confirmed: true, accountUid: uid });
        current();
        setPassword('');
        setConfirmed(false);
        await signOut(communityAuth);
        return;
      }
      const next = email.trim().toLowerCase();
      if (!operation.current || operation.current.email !== next)
        operation.current = { email: next, id: crypto.randomUUID() };
      await portalApi('/email-contact/prepare', {
        accountUid: uid,
        email: next,
        operationId: operation.current.id,
        confirmed: true
      });
      await verifyBeforeUpdateEmail(current(), next);
      current();
      setPassword('');
      setConfirmed(false);
      setNotice(
        'Check the new email for the verification link. After using it, return here and finish with your same account password. Existing accounts are never merged.'
      );
    } catch (e) {
      if (alive.current) setError(e.message || 'The contact change could not be completed.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <details open={embedded || undefined} className={embedded ? 'membership-embedded' : undefined}>
      <summary>Add or change your verified email</summary>
      <p>
        Keep the same account, person ID and password. Verify the new email, then finish here. If
        the address belongs to another person or account, ask the Membership Secretary for
        assistance.
      </p>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act(false);
        }}
      >
        <label>
          New email
          <input
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Current account password
          <PasswordInput
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            disabled={busy}
          />{' '}
          I am changing my own account email.
        </label>
        <div className="membership-actions">
          <button disabled={busy || !confirmed}>Send verification link</button>
          <button
            type="button"
            disabled={busy || !confirmed || !password}
            onClick={() => act(true)}
          >
            I verified the new email — finish change
          </button>
        </div>
      </form>
      <p>
        After completion you will sign in again. An expired request or changed profile may require
        secure assistance.
      </p>
    </details>
  );
}
