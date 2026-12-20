import React, { useEffect, useRef, useState } from 'react';
import {
  clearMobileVerifier,
  communityAuth,
  confirmEmailCode,
  confirmMobileLink,
  emailCodeAvailable,
  enableExistingMobile,
  googleConfirmNeeded,
  sendEmailCode,
  sendMobileLinkCode,
  sessionProvider
} from './community-auth.js';
import PasswordInput from './PasswordInput.jsx';
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function act(event, fn) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      // Provider errors carry technical codes; our own messages are written for the person.
      if (live.current)
        setError(
          e.code ? 'Could not complete this step. Check the details and try again.' : e.message
        );
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return { busy, error, act, live };
}
export function CodeField({ label, value, onChange }) {
  return (
    <label>
      {label}
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        title="Six digits"
        maxLength={6}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
function OwnerPassword({ value, onChange }) {
  return (
    <label>
      Your account password
      <PasswordInput
        autoComplete="current-password"
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
const GOOGLE_PROOF = <p>Google will ask you to confirm it is you.</p>;
/** `fixedEmail` proves a new sign-up's own address; `replace` changes one already verified. */
export function VerifyEmail({ fixedEmail, replace = false, google = false, onDone }) {
  const { busy, error, act, live } = useAction(),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [sent, setSent] = useState(''),
    [code, setCode] = useState('');
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(event) =>
          act(event, async () => {
            const address = fixedEmail || email.trim();
            await sendEmailCode(address, fixedEmail ? '' : password, replace);
            if (!live.current) return;
            setCode('');
            setSent(address);
          })
        }
      >
        {!fixedEmail && (
          <div className="membership-fields">
            <label>
              {replace ? 'New email' : 'Email'}
              <input
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setSent('');
                }}
              />
            </label>
            {replace && google ? (
              GOOGLE_PROOF
            ) : (
              <OwnerPassword value={password} onChange={setPassword} />
            )}
          </div>
        )}
        <div className="membership-actions">
          <button disabled={busy}>{sent ? 'Send another code' : 'Email me a 6-digit code'}</button>
        </div>
      </form>
      {sent && (
        <form
          onSubmit={(event) =>
            act(event, async () => {
              const result = await confirmEmailCode(code);
              if (live.current) onDone(result);
            })
          }
        >
          <p role="status">
            We sent a code to {sent}. It lasts 10 minutes. Check your junk folder too.
          </p>
          <CodeField label="Code from the email" value={code} onChange={setCode} />
          <div className="membership-actions">
            <button disabled={busy}>Verify email</button>
          </div>
        </form>
      )}
    </>
  );
}
export function VerifyMobile({ linkedMobile, google, replace = false, onDone }) {
  const { busy, error, act, live } = useAction(),
    [mobile, setMobile] = useState(''),
    [password, setPassword] = useState(''),
    [verification, setVerification] = useState(''),
    [code, setCode] = useState('');
  useEffect(() => () => clearMobileVerifier(), []);
  // Straight after a Google sign-in nothing more is asked; otherwise say Google will open.
  const asksGoogle = google && googleConfirmNeeded(replace),
    withGoogle = (text) =>
      asksGoogle ? 'Confirm with Google and ' + text : text[0].toUpperCase() + text.slice(1),
    proof = google ? (
      asksGoogle && GOOGLE_PROOF
    ) : (
      <OwnerPassword value={password} onChange={setPassword} />
    );
  if (linkedMobile && !verification)
    return (
      <form
        onSubmit={(event) =>
          act(event, async () => {
            const result = await enableExistingMobile(password);
            if (live.current) onDone(result);
          })
        }
      >
        {error && <p role="alert">{error}</p>}
        <p>{linkedMobile} has been verified by SMS. Confirm it is you to finish.</p>
        {proof}
        <div className="membership-actions">
          <button disabled={busy}>{withGoogle('use this mobile')}</button>
        </div>
      </form>
    );
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(event) =>
          act(event, async () => {
            const id = await sendMobileLinkCode(mobile, password, replace);
            if (!live.current) return;
            setCode('');
            setVerification(id);
          })
        }
      >
        <div className="membership-fields">
          <label>
            {replace ? 'New mobile number' : 'Mobile number'}
            <input
              type="tel"
              autoComplete="tel"
              required
              maxLength={40}
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value);
                setVerification('');
              }}
            />
          </label>
          {proof}
        </div>
        <div className="membership-actions">
          <button disabled={busy}>
            {verification ? 'Send another code' : withGoogle('text me a code')}
          </button>
        </div>
      </form>
      <div id="my-mwa-mobile-recaptcha" />
      {verification && (
        <form
          onSubmit={(event) =>
            act(event, async () => {
              const result = await confirmMobileLink(verification, code, password, replace);
              if (live.current) onDone(result);
            })
          }
        >
          <p role="status">Enter the code we sent by SMS.</p>
          <CodeField label="Code from the SMS" value={code} onChange={setCode} />
          <div className="membership-actions">
            <button disabled={busy}>Verify mobile</button>
          </div>
        </form>
      )}
    </>
  );
}
const SKIP = 'mwa-contact-reminder-skipped';
function skipped() {
  try {
    return sessionStorage.getItem(SKIP) === 'yes';
  } catch {
    return false;
  }
}
/** Both contacts with their status, and the step for whichever one is still unverified. */
export default function CommunityContacts({ contacts, isMember, onDone, onUseLink }) {
  const [hidden, setHidden] = useState(skipped),
    [google, setGoogle] = useState(null),
    { email, mobile } = contacts || {};
  useEffect(() => {
    let live = true;
    sessionProvider().then((provider) => live && setGoogle(provider === 'google.com'));
    return () => {
      live = false;
    };
  }, []);
  if (email && mobile) return null;
  const missing = email ? 'mobile' : 'email';
  function skip(value) {
    try {
      if (value) sessionStorage.setItem(SKIP, 'yes');
      else sessionStorage.removeItem(SKIP);
    } catch {
      /* The reminder simply stays open. */
    }
    setHidden(value);
  }
  if (hidden)
    return (
      <p className="my-mwa-contact-reminder">
        Your {missing} is not verified yet.{' '}
        <button type="button" onClick={() => skip(false)}>
          Verify it now
        </button>
      </p>
    );
  return (
    <section className="my-mwa-contacts" aria-labelledby="my-mwa-contacts-title">
      <h3 id="my-mwa-contacts-title">Verify your {missing}</h3>
      <p>
        {isMember
          ? 'This helps us keep your membership contact details up to date.'
          : 'You need a verified email and a verified mobile before you can apply for membership.'}
      </p>
      <ul>
        <li>
          Email: {email || 'not added'} <strong>{email ? 'Verified' : 'Unverified'}</strong>
        </li>
        <li>
          Mobile: {mobile || 'not added'} <strong>{mobile ? 'Verified' : 'Unverified'}</strong>
        </li>
      </ul>
      {missing === 'mobile' ? (
        google !== null && (
          <VerifyMobile
            google={google}
            linkedMobile={communityAuth?.currentUser?.phoneNumber}
            onDone={onDone}
          />
        )
      ) : emailCodeAvailable ? (
        <VerifyEmail onDone={onDone} />
      ) : onUseLink ? (
        <button type="button" onClick={onUseLink}>
          Verify by email link
        </button>
      ) : (
        <p>Adding an email is not available yet. Please contact MWA for assistance.</p>
      )}
      <div className="membership-actions">
        <button type="button" onClick={() => skip(true)}>
          Skip for now
        </button>
      </div>
    </section>
  );
}
