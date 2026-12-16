import React, { useEffect, useRef, useState } from 'react';
import {
  sendMobileSignInCode,
  confirmMobileSignIn,
  clearMobileVerifier
} from './community-auth.js';
export default function CommunityMobileEntry({ recovery = false }) {
  const [phone, setPhone] = useState(''),
    [code, setCode] = useState(''),
    [verification, setVerification] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      clearMobileVerifier();
    };
  }, []);
  async function send(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const id = await sendMobileSignInCode(phone);
      if (live.current) {
        setVerification(id);
        setNotice('Enter the SMS code sent to your mobile.');
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function verify(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await confirmMobileSignIn(verification, code);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section>
      <h2>{recovery ? 'Verify your mobile for account recovery' : 'Register using your mobile'}</h2>
      <p>
        Verify your own mobile with SMS. You will use one password for this account. Existing
        identity conflicts require Secretary assistance; SMS alone does not open member-only
        information.
      </p>
      {recovery && (
        <p>
          Mobile recovery is available for mobile-only accounts. Accounts with a verified email use
          email recovery.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={send}>
        <fieldset disabled={busy}>
          <legend>Mobile verification</legend>
          <label>
            Mobile number
            <input
              type="tel"
              autoComplete="tel"
              required
              maxLength={40}
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setVerification('');
                setCode('');
              }}
            />
          </label>
          <button>
            {verification ? 'Send another verification code' : 'Send mobile verification code'}
          </button>
        </fieldset>
      </form>
      <div id="my-mwa-entry-recaptcha" />
      {verification && (
        <form onSubmit={verify}>
          <fieldset disabled={busy}>
            <legend>Confirm your mobile</legend>
            <label>
              SMS verification code
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={8}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <button>Verify mobile and continue</button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
