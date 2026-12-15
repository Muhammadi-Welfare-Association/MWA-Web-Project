import React, { useState } from 'react';
import {
  KeyRound,
  LogIn,
  Mail,
  MailCheck,
  RotateCcw,
  Smartphone,
  UserPlus,
  UserRound
} from 'lucide-react';
import { contactChangeAvailable, mobileRegistrationAvailable } from './community-auth.js';
import CommunityMobileEntry from './CommunityMobileEntry.jsx';
import { RecoverAccount } from './ContactSecurity.jsx';
import PasswordInput from './PasswordInput.jsx';
const logo = { width: 18, height: 18, 'aria-hidden': true, focusable: false };
const GoogleLogo = () => (
  <svg viewBox="0 0 48 48" {...logo}>
    <path
      fill="#EA4335"
      d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9c-.6 3-2.3 5.5-4.8 7.2l7.7 6C44.4 38 47 32 47 24.6z"
    />
    <path
      fill="#FBBC05"
      d="M10.5 28.6c-.5-1.5-.8-3-.8-4.6s.3-3.1.8-4.6l-8-6.2C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.9-6.2z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48z"
    />
  </svg>
);
const MicrosoftLogo = () => (
  <svg viewBox="0 0 21 21" {...logo}>
    <path fill="#f25022" d="M1 1h9v9H1z" />
    <path fill="#7fba00" d="M11 1h9v9h-9z" />
    <path fill="#00a4ef" d="M1 11h9v9H1z" />
    <path fill="#ffb900" d="M11 11h9v9h-9z" />
  </svg>
);
const AppleLogo = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...logo}>
    <path d="M16.4 12.8c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9s-1.8-.8-3-.8c-1.5 0-3 .9-3.800 2.300-1.600 2.800-.4 7 1.200 9.200.8 1.100 1.700 2.400 2.900 2.300 1.200 0 1.600-.7 3-.7s1.800.7 3 .7 2-1.100 2.800-2.200c.9-1.300 1.200-2.500 1.300-2.600-.1 0-2.500-1-2.500-3.800zM14.100 5.900c.6-.8 1.100-1.900 1-2.900-.9 0-2.100.6-2.700 1.400-.6.700-1.100 1.800-1 2.800 1 .1 2-.5 2.700-1.300z" />
  </svg>
);
function Toggle({ label, options, value, busy, onChange }) {
  return (
    <div className="my-mwa-auth-tabs" role="group" aria-label={label}>
      {options.map(([id, text, Icon]) => (
        <button
          type="button"
          key={id}
          disabled={busy}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
        >
          <Icon size={16} aria-hidden="true" />
          {text}
        </button>
      ))}
    </div>
  );
}
export default function MyMwaSignIn({
  mode,
  setMode,
  busy,
  error,
  notice,
  onGoogle,
  onSubmit,
  onReset,
  initialMethod = 'mobile'
}) {
  const [method, setMethod] = useState(initialMethod),
    [identifier, setIdentifier] = useState(''),
    [password, setPassword] = useState('');
  const registering = mode === 'register',
    verifying = mode === 'verify',
    recovering = mode === 'recoverMobile',
    lost = mode === 'recoverAccount',
    byEmail = verifying || (!recovering && !lost && method === 'email');
  function change(setter) {
    return (value) => {
      setIdentifier('');
      setPassword('');
      setter(value);
    };
  }
  return (
    <div className="mwa-admin-auth my-mwa-auth">
      <p className="my-mwa-auth-intro">
        Sign in or create a community account. Membership requires a separate application and
        approval.
      </p>
      <section className="login-shell">
        <div className="login-panel">
          <div className="login-hero">
            <div className="login-badge" aria-hidden="true">
              <UserRound size={26} />
            </div>
            <h2 className="login-title">
              {registering
                ? 'Create your account'
                : verifying
                  ? 'Continue verification'
                  : recovering
                    ? 'Recover mobile account'
                    : lost
                      ? 'Recover your account'
                      : 'My MWA sign in'}
            </h2>
            <p className="login-sub">MWA community account</p>
          </div>
          <div className="login-form-area">
            <Toggle
              label="Account options"
              busy={busy}
              value={mode}
              onChange={change(setMode)}
              options={[
                ['signin', 'Sign in', LogIn],
                ['register', 'Create account', UserPlus]
              ]}
            />
            {!verifying && !recovering && !lost && (
              <Toggle
                label={registering ? 'Create account with' : 'Sign in with'}
                busy={busy}
                value={method}
                onChange={change(setMethod)}
                options={[
                  ['mobile', 'Mobile', Smartphone],
                  ['email', 'Email', Mail]
                ]}
              />
            )}
            {error && (
              <div className="err login-err" role="alert">
                {error}
              </div>
            )}
            {notice && (
              <p className="my-mwa-auth-notice" role="status">
                {notice}
              </p>
            )}
            {busy && <p role="status">Please wait…</p>}
            {byEmail && !verifying && (
              <>
                <div className="my-mwa-auth-options">
                  <button type="button" className="btn alt" disabled={busy} onClick={onGoogle}>
                    <GoogleLogo />
                    Continue with Google
                  </button>
                  <button type="button" className="btn alt" disabled>
                    <MicrosoftLogo />
                    Microsoft (coming soon)
                  </button>
                  <button type="button" className="btn alt" disabled>
                    <AppleLogo />
                    Apple (coming soon)
                  </button>
                </div>
                <p className="my-mwa-auth-or">or use another email</p>
              </>
            )}
            {lost ? (
              <RecoverAccount onDone={() => setMode('signin')} />
            ) : recovering || (registering && !byEmail) ? (
              recovering || mobileRegistrationAvailable ? (
                <CommunityMobileEntry key={mode} recovery={recovering} />
              ) : (
                <p role="status">
                  Mobile sign-up is not available yet. Please choose Email instead.
                </p>
              )
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmit({ identifier: identifier.trim(), password });
                  setPassword('');
                }}
              >
                <div className="field">
                  <label htmlFor="my-mwa-username">{byEmail ? 'Email' : 'Mobile number'}</label>
                  <input
                    key={byEmail ? 'email' : 'mobile'}
                    id="my-mwa-username"
                    type={byEmail ? 'email' : 'tel'}
                    value={identifier}
                    autoComplete="username"
                    required
                    maxLength={byEmail ? 254 : 40}
                    onChange={(e) => setIdentifier(e.target.value)}
                  />
                </div>
                {!registering && (
                  <div className="field">
                    <label htmlFor="my-mwa-password">Password</label>
                    <PasswordInput
                      id="my-mwa-password"
                      value={password}
                      autoComplete="current-password"
                      required
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                )}
                {!registering && byEmail && (
                  <div className="my-mwa-auth-links">
                    <button
                      type="button"
                      className="link-btn"
                      disabled={busy || !identifier.includes('@')}
                      title={identifier.includes('@') ? undefined : 'Enter your email first'}
                      onClick={() => onReset(identifier.trim())}
                    >
                      Forgot password?
                    </button>
                  </div>
                )}
                <button className="btn pri login-submit" disabled={busy}>
                  {registering ? 'Create account' : verifying ? 'Continue verification' : 'Sign in'}
                </button>
                {registering && (
                  <p className="muted login-footnote">
                    We verify your email first. You then enter your name and choose a password.
                  </p>
                )}
              </form>
            )}
            {mode === 'signin' && (
              <details className="login-alt">
                <summary>Having trouble signing in?</summary>
                <div className="my-mwa-auth-options">
                  {byEmail ? (
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => change(setMode)('verify')}
                    >
                      <MailCheck size={16} aria-hidden="true" />
                      Continue email verification
                    </button>
                  ) : mobileRegistrationAvailable ? (
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => change(setMode)('recoverMobile')}
                    >
                      <RotateCcw size={16} aria-hidden="true" />
                      Recover mobile-only account
                    </button>
                  ) : (
                    <p>Choose Email, or contact MWA for account assistance.</p>
                  )}
                  {contactChangeAvailable && (
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => change(setMode)('recoverAccount')}
                    >
                      <KeyRound size={16} aria-hidden="true" />I have a recovery code from the
                      Secretary
                    </button>
                  )}
                </div>
              </details>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
