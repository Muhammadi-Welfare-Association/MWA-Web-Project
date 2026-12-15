import React, { useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updatePassword
} from 'firebase/auth';
import {
  communityAuth,
  communityReady,
  portalApi,
  passwordLogin,
  sendMobileLinkCode,
  confirmMobileLink,
  clearMobileVerifier,
  enableExistingMobile,
  existingAdminGoogle,
  mobileRegistrationAvailable
} from './community-auth.js';
import {
  Activity,
  ArrowLeft,
  IdCard,
  LogOut,
  Mail,
  Receipt,
  RefreshCw,
  LogIn,
  MailCheck,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  UserPlus,
  UserRound
} from 'lucide-react';
import './membership.css';
import './my-mwa.css';
import MembershipApplication from './MembershipApplication.jsx';
import MembershipPayment from './MembershipPayment.jsx';
import MembershipReinstatement from './MembershipReinstatement.jsx';
import MembershipEligibility from './MembershipEligibility.jsx';
import MembershipRenewal from './MembershipRenewal.jsx';
import MembershipRenewalPayment from './MembershipRenewalPayment.jsx';
import CommunityMobileEntry from './CommunityMobileEntry.jsx';
import CommunityEmailContact from './CommunityEmailContact.jsx';
import MembershipOwnHistory from './MembershipOwnHistory.jsx';
import MembershipOwnActivity from './MembershipOwnActivity.jsx';
import { MembershipCard, MembershipCardVerification } from './MembershipCard.jsx';
import PasswordInput from './PasswordInput.jsx';
const empty = () => ({ firstName: '', lastName: '', preferredName: '', suburb: '' });
export function MembershipStatus({ data, uid, onSubmitted }) {
  if (
    data.action === 'renew-existing-membership' &&
    !data.canReadMemberDetails &&
    data.renewalPayment
  )
    return (
      <section>
        <h3>Renew your existing membership</h3>
        <p>Member-only benefits remain unavailable while the membership is suspended.</p>
        <MembershipRenewalPayment data={data.renewalPayment} onUpdated={onSubmitted} />
      </section>
    );
  if (data.reinstatement?.eligible && !data.canReadMemberDetails)
    return <MembershipReinstatement data={data.reinstatement} onUpdated={onSubmitted} />;
  return (
    <section>
      {data.canReadMemberDetails && data.kind === 'member' ? (
        <>
          <h3>Your membership</h3>
          <p>Membership number: {data.membership.membershipNumber}</p>
          <p>Status: {data.membership.status}</p>
          <p>
            Category:{' '}
            {data.membership.category === 'ordinary'
              ? 'Ordinary Member'
              : data.membership.category === 'honorary'
                ? 'Honorary Member'
                : 'Requires review'}
          </p>
          {data.membership.category === 'honorary' && (
            <p>
              Honorary membership is awarded and fee-exempt. It does not carry general-meeting
              voting or Association office-holding rights.
            </p>
          )}
          <p>
            {data.financialStatus === 'paid-current-period'
              ? 'Payment is verified for your current membership period.'
              : 'Financial eligibility has not yet been confirmed.'}{' '}
            Any benefits remain subject to approved eligibility rules.
          </p>
          <MembershipEligibility data={data.governance} onRefresh={onSubmitted} />
          {data.renewalPayment ? (
            <MembershipRenewalPayment data={data.renewalPayment} onUpdated={onSubmitted} />
          ) : (
            <MembershipRenewal data={data.renewal} />
          )}
          {data.benefits?.length > 0 && (
            <section aria-label="Your eligible membership benefits">
              {data.benefits.map((benefit) => (
                <article key={benefit.id}>
                  <h4>{benefit.title}</h4>
                  <p>{benefit.description}</p>
                  {benefit.url && <a href={benefit.url}>View benefit</a>}
                </article>
              ))}
            </section>
          )}
        </>
      ) : (
        <>
          <h3>Become an MWA member</h3>
          <p>Your community account is active. You are not yet an approved MWA member.</p>
          <p>
            Member-only details and benefits become available only after the required approval and
            eligibility checks.
          </p>
          {data.application ? (
            <>
              <p>Application status: {data.application.state.replaceAll('_', ' ')}</p>
              {data.application.state === 'approved_pending_payment' && (
                <p>
                  EC approval is recorded. Membership activation is awaiting verified payment
                  {data.application.paymentDue
                    ? ` of ${new Intl.NumberFormat('en-AU', { style: 'currency', currency: data.application.paymentDue.currency || 'AUD' }).format(data.application.paymentDue.totalCents / 100)}`
                    : ''}
                  . Member-only access and benefits are not active.{' '}
                  {data.application.paymentDue &&
                    ` Period: ${data.application.paymentDue.periodStartDate} to ${data.application.paymentDue.periodEndDate}.`}
                </p>
              )}
              {data.application.state === 'approved_pending_payment' &&
                data.application.feeReviewRequired && (
                  <p>
                    Your EC approval is retained. An authorised financial officer must review and
                    issue the new financial year's fee before you pay. Your account remains the
                    same.
                  </p>
                )}
              {data.application.state === 'approved_pending_payment' &&
                !data.application.feeReviewRequired && (
                  <MembershipPayment
                    methods={data.application.paymentMethods}
                    onUpdated={onSubmitted}
                  />
                )}
              {data.application.state === 'pending_referral_verification' &&
                data.application.inPersonReviewRequired === false && (
                  <p>
                    MWA is checking your two referees. You do not need to do anything now. The
                    Executive Committee decides your application after both are verified.
                  </p>
                )}
              {data.application.inPersonReviewRequired !== false &&
                !['approved_pending_payment', 'rejected', 'withdrawn'].includes(
                  data.application.state
                ) && (
                  <p>
                    Please come to MWA personally to meet the Secretary, who will get to know you
                    and help organise your two referees. Approval must wait until both referees are
                    entered and verified.
                  </p>
                )}
            </>
          ) : (
            data.action === 'apply' && <MembershipApplication key={uid} onSubmitted={onSubmitted} />
          )}
          {data.action === 'contact-secretary' && (
            <p>Please contact the Membership Secretary about your membership record.</p>
          )}
        </>
      )}
    </section>
  );
}
function MyMwaAccount() {
  const [user, setUser] = useState(null),
    [ready, setReady] = useState(false),
    [data, setData] = useState(null),
    [mode, setMode] = useState('signin'),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [passwordAgain, setPasswordAgain] = useState(''),
    [credentialConfirmed, setCredentialConfirmed] = useState(false),
    [profile, setProfile] = useState(empty),
    [privacy, setPrivacy] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [refresh, setRefresh] = useState(0),
    [view, setView] = useState('membership');
  const epoch = useRef(0),
    controller = useRef(null),
    credentialRetry = useRef(null);
  const [mobile, setMobile] = useState(''),
    [sms, setSms] = useState(''),
    [verificationId, setVerificationId] = useState('');
  const [mobilePassword, setMobilePassword] = useState('');
  useEffect(() => {
    window.mwaPageReady?.();
    if (!communityAuth) {
      setError('My MWA authentication is not configured.');
      setReady(true);
      return;
    }
    let off,
      active = true;
    communityReady
      .then(() => {
        if (!active) return;
        off = onAuthStateChanged(communityAuth, (u) => {
          epoch.current++;
          if (credentialRetry.current?.uid !== u?.uid) credentialRetry.current = null;
          controller.current?.abort();
          clearMobileVerifier();
          setUser(u);
          setEmail('');
          setData(null);
          setProfile(empty());
          setPrivacy(false);
          setPassword('');
          setPasswordAgain('');
          setCredentialConfirmed(false);
          setMobilePassword('');
          setMobile('');
          setSms('');
          setVerificationId('');
          setBusy(false);
          setError('');
          setNotice('');
          setReady(true);
          setRefresh((n) => n + 1);
        });
      })
      .catch(() => {
        if (active) {
          setError('My MWA sign-in is unavailable.');
          setReady(true);
        }
      });
    return () => {
      active = false;
      epoch.current++;
      off?.();
      controller.current?.abort();
      clearMobileVerifier();
    };
  }, []);
  useEffect(() => {
    if (!user?.emailVerified && !user?.phoneNumber) return;
    const stamp = epoch.current,
      abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setData(null);
    setError('');
    portalApi('/session', null, abort.signal)
      .then((result) => {
        if (stamp === epoch.current) setData(result);
      })
      .catch((e) => {
        if (stamp === epoch.current && e.name !== 'AbortError') setError(e.message);
      })
      .finally(() => {
        if (stamp === epoch.current) setBusy(false);
      });
    return () => abort.abort();
  }, [user?.uid, user?.emailVerified, user?.phoneNumber, refresh]);
  async function perform(fn) {
    const stamp = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn(stamp);
    } catch {
      if (stamp === epoch.current)
        setError('Could not complete this step. Check your details or try account recovery.');
    } finally {
      if (stamp === epoch.current) setBusy(false);
    }
  }
  async function authenticate(event) {
    event.preventDefault();
    await perform(async () => {
      await communityReady;
      if (mode === 'register') {
        const bootstrap =
          'mWA!7' +
          Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
            byte.toString(16).padStart(2, '0')
          ).join('');
        const result = await createUserWithEmailAndPassword(communityAuth, email.trim(), bootstrap);
        setPassword('');
        await sendEmailVerification(result.user);
        setNotice('Check your email for the verification link.');
      } else if (mode === 'verify') {
        await signInWithEmailAndPassword(communityAuth, email.trim(), password);
        setPassword('');
      } else {
        await passwordLogin(email.trim(), password);
        setPassword('');
        setData(null);
        setUser(communityAuth.currentUser);
        setRefresh((n) => n + 1);
      }
    });
  }
  async function reloadUser() {
    await perform(async (stamp) => {
      await user.reload();
      await user.getIdToken(true);
      if (stamp === epoch.current) {
        setUser(communityAuth.currentUser);
        setRefresh((n) => n + 1);
        if (!communityAuth.currentUser.emailVerified)
          setNotice('Email verification is still pending.');
      }
    });
  }
  async function activate(event) {
    event.preventDefault();
    const stamp = epoch.current;
    setBusy(true);
    setError('');
    try {
      const result = await portalApi('/activate', { profile, privacyAccepted: privacy });
      if (stamp === epoch.current) {
        setData(result);
        setRefresh((n) => n + 1);
      }
    } catch (e) {
      if (stamp === epoch.current) setError(e.message);
    } finally {
      if (stamp === epoch.current) setBusy(false);
    }
  }
  async function finishSignIn(event) {
    event.preventDefault();
    await perform(async () => {
      const uid = communityAuth.currentUser.uid,
        identifier = user.emailVerified ? user.email : user.phoneNumber,
        changing = data?.passwordSetupRequired || (mode === 'recoverMobile' && !user.emailVerified);
      if (changing) {
        if (password !== passwordAgain || !credentialConfirmed || password.length < 12)
          throw Error(
            'Confirm matching passwords of at least 12 characters and your own account action.'
          );
        if (!user.emailVerified && user.phoneNumber) {
          const body = {
            action: data?.passwordSetupRequired ? 'setup' : 'recover',
            confirmed: credentialConfirmed,
            password
          };
          if (
            credentialRetry.current?.uid !== uid ||
            credentialRetry.current.action !== body.action
          )
            credentialRetry.current = { uid, action: body.action, id: crypto.randomUUID() };
          await portalApi('/mobile-password', { ...body, operationId: credentialRetry.current.id });
        } else if (data?.passwordSetupRequired)
          await updatePassword(communityAuth.currentUser, password);
      }
      await passwordLogin(identifier, password);
      if (communityAuth.currentUser.uid !== uid)
        throw Error('Your session changed. Sign in again.');
      credentialRetry.current = null;
      await portalApi('/credential-ready', {});
      setPassword('');
      setPasswordAgain('');
      setCredentialConfirmed(false);
      setData(null);
      setUser(communityAuth.currentUser);
      setRefresh((n) => n + 1);
    });
  }
  async function finishMobile(event, existing = false) {
    event.preventDefault();
    try {
      await perform(async () => {
        const result = existing
          ? await enableExistingMobile(mobilePassword)
          : await confirmMobileLink(verificationId, sms, mobilePassword);
        setMobilePassword('');
        setSms('');
        setVerificationId('');
        setNotice(result.message || 'Mobile linked to your existing account.');
        setUser(communityAuth.currentUser);
        setRefresh((n) => n + 1);
      });
    } finally {
      setMobilePassword('');
    }
  }
  const active = data?.accountStatus === 'active',
    historyEnabled = import.meta.env?.VITE_MWA_OWN_HISTORY_ENABLED === 'true',
    activityEnabled = import.meta.env?.VITE_MWA_OWN_ACTIVITY_ENABLED === 'true',
    emailEnabled = import.meta.env?.VITE_MWA_EMAIL_CONTACT_ENABLED === 'true';
  return (
    <main id="my-mwa-main" className="membership-admin admin-console">
      <a href="/" className="mwa-admin-back" aria-label="Back to Home" title="Back to Home">
        <ArrowLeft size={22} aria-hidden="true" />
      </a>
      <div className="eyebrow">MWA · COMMUNITY</div>
      <h1>My MWA</h1>
      {!(ready && !user && communityAuth) && error && <p role="alert">{error}</p>}
      {!(ready && !user && communityAuth) && notice && <p role="status">{notice}</p>}
      {(!ready || busy) && !(ready && !user && communityAuth) && <p role="status">Please wait…</p>}
      {ready && !user && communityAuth && (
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
                  {mode === 'register'
                    ? 'Create your account'
                    : mode === 'verify'
                      ? 'Continue verification'
                      : mode === 'mobile'
                        ? 'Register with mobile'
                        : mode === 'recoverMobile'
                          ? 'Recover mobile account'
                          : 'My MWA sign in'}
                </h2>
                <p className="login-sub">MWA community account</p>
              </div>
              <div className="login-form-area">
                <div className="my-mwa-auth-tabs" role="group" aria-label="Account options">
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={mode === 'signin'}
                    onClick={() => setMode('signin')}
                  >
                    <LogIn size={16} aria-hidden="true" />
                    Sign in
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={mode === 'register'}
                    onClick={() => setMode('register')}
                  >
                    <UserPlus size={16} aria-hidden="true" />
                    Create account
                  </button>
                </div>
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
                {['mobile', 'recoverMobile'].includes(mode) ? (
                  <CommunityMobileEntry key={mode} recovery={mode === 'recoverMobile'} />
                ) : (
                  <form onSubmit={authenticate}>
                    <div className="field">
                      <label htmlFor="my-mwa-username">
                        {mode === 'signin' ? 'Verified email or mobile' : 'Email'}
                      </label>
                      <input
                        id="my-mwa-username"
                        type={mode === 'signin' ? 'text' : 'email'}
                        value={email}
                        autoComplete="username"
                        required
                        maxLength={254}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </div>
                    {mode !== 'register' && (
                      <div className="field">
                        <label htmlFor="my-mwa-password">Password</label>
                        <PasswordInput
                          id="my-mwa-password"
                          value={password}
                          autoComplete="current-password"
                          required
                          onChange={(e) => {
                            setPassword(e.target.value);
                            credentialRetry.current = null;
                            setCredentialConfirmed(false);
                          }}
                        />
                      </div>
                    )}
                    {mode !== 'register' && (
                      <div className="my-mwa-auth-links">
                        <button
                          type="button"
                          className="link-btn"
                          disabled={busy || !email.includes('@')}
                          title={email.includes('@') ? undefined : 'Enter your email first'}
                          onClick={() =>
                            perform(async () => {
                              await sendPasswordResetEmail(communityAuth, email.trim());
                              setNotice(
                                'If recovery is available, check your verified email for instructions.'
                              );
                            })
                          }
                        >
                          Forgot password?
                        </button>
                      </div>
                    )}
                    <button className="btn pri login-submit" disabled={busy}>
                      {mode === 'register'
                        ? 'Create account'
                        : mode === 'verify'
                          ? 'Continue verification'
                          : 'Sign in'}
                    </button>
                    {mode === 'register' && (
                      <p className="muted login-footnote">
                        Email registration starts with verification. You will choose your password
                        after activating your community profile. A linked mobile uses the same
                        password.
                      </p>
                    )}
                  </form>
                )}
                <details className="login-alt">
                  <summary>Other sign-in options</summary>
                  <div className="my-mwa-auth-options">
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      aria-pressed={mode === 'verify'}
                      onClick={() => setMode('verify')}
                    >
                      <MailCheck size={16} aria-hidden="true" />
                      Continue email verification
                    </button>
                    {mobileRegistrationAvailable && (
                      <>
                        <button
                          type="button"
                          className="btn alt"
                          disabled={busy}
                          aria-pressed={mode === 'mobile'}
                          onClick={() => setMode('mobile')}
                        >
                          <Smartphone size={16} aria-hidden="true" />
                          Register with mobile
                        </button>
                        <button
                          type="button"
                          className="btn alt"
                          disabled={busy}
                          aria-pressed={mode === 'recoverMobile'}
                          onClick={() => setMode('recoverMobile')}
                        >
                          <RotateCcw size={16} aria-hidden="true" />
                          Recover mobile-only account
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() =>
                        perform(async () => {
                          await existingAdminGoogle();
                          setUser(communityAuth.currentUser);
                          setRefresh((n) => n + 1);
                        })
                      }
                    >
                      <ShieldCheck size={16} aria-hidden="true" />
                      Use existing MWA admin Google sign-in
                    </button>
                  </div>
                </details>
              </div>
            </div>
          </section>
        </div>
      )}
      {user && (
        <>
          <p>
            Signed in as{' '}
            {user.emailVerified ? user.email : user.phoneNumber || 'your verified account'}
          </p>
          <div className="mwa-module-menu my-mwa-menu" role="group" aria-label="My MWA">
            {[
              [true, 'membership', 'My membership', IdCard],
              [active && historyEnabled, 'history', 'Payments', Receipt],
              [active && activityEnabled, 'activity', 'Activity', Activity],
              [emailEnabled, 'email', 'Email', Mail],
              [
                active && data.security?.canLinkMobile !== false,
                'mobile',
                'Mobile sign-in',
                Smartphone
              ]
            ]
              .filter(([show]) => show)
              .map(([, id, label, Icon]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={view === id}
                  onClick={() => setView(id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  {label}
                </button>
              ))}
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => setRefresh((n) => n + 1)}
            >
              <RefreshCw size={16} aria-hidden="true" />
              Refresh
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() =>
                perform(async () => {
                  await signOut(communityAuth);
                  setView('membership');
                })
              }
            >
              <LogOut size={16} aria-hidden="true" />
              Sign out
            </button>
          </div>
          {view === 'email' && <CommunityEmailContact key={user.uid} uid={user.uid} embedded />}
          {!user.emailVerified && !user.phoneNumber ? (
            <>
              <h2>Verify your email</h2>
              <p>
                Use the verification link before activating your profile. Existing community or
                membership information is not shown at this step.
              </p>
              <div className="membership-actions">
                <button type="button" disabled={busy} onClick={reloadUser}>
                  I have verified my email
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    perform(async () => {
                      await sendEmailVerification(user);
                      setNotice('Check your email for the verification link.');
                    })
                  }
                >
                  Send verification email
                </button>
              </div>
            </>
          ) : (
            <>
              {data?.accountStatus === 'password-required' && (
                <>
                  <h2>
                    {mode === 'recoverMobile' && !user.emailVerified
                      ? 'Recover your account password'
                      : 'Finish secure sign-in'}
                  </h2>
                  <p>
                    {data.passwordSetupRequired || (mode === 'recoverMobile' && !user.emailVerified)
                      ? 'Your contact and community profile are ready. Choose one password for your verified sign-in identifiers.'
                      : 'Enter your account password to open your profile. Contact verification by itself does not unlock membership information.'}
                  </p>
                  <form onSubmit={finishSignIn}>
                    <label>
                      {data.passwordSetupRequired ||
                      (mode === 'recoverMobile' && !user.emailVerified)
                        ? 'Choose your account password'
                        : 'Password'}
                      <PasswordInput
                        required
                        value={password}
                        autoComplete={
                          data.passwordSetupRequired ||
                          (mode === 'recoverMobile' && !user.emailVerified)
                            ? 'new-password'
                            : 'current-password'
                        }
                        onChange={(e) => {
                          setPassword(e.target.value);
                          credentialRetry.current = null;
                          setCredentialConfirmed(false);
                        }}
                      />
                    </label>
                    {(data.passwordSetupRequired ||
                      (mode === 'recoverMobile' && !user.emailVerified)) && (
                      <>
                        <label>
                          Confirm your account password
                          <PasswordInput
                            autoComplete="new-password"
                            required
                            minLength={12}
                            maxLength={128}
                            value={passwordAgain}
                            onChange={(e) => {
                              setPasswordAgain(e.target.value);
                              credentialRetry.current = null;
                              setCredentialConfirmed(false);
                            }}
                          />
                        </label>
                        <label>
                          <span>
                            <input
                              type="checkbox"
                              required
                              checked={credentialConfirmed}
                              onChange={(e) => setCredentialConfirmed(e.target.checked)}
                            />
                            I am setting or recovering my own account password.
                          </span>
                        </label>
                      </>
                    )}
                    <button disabled={busy}>Open My MWA</button>
                  </form>
                  {mobileRegistrationAvailable && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        perform(async () => {
                          setMode('recoverMobile');
                          await signOut(communityAuth);
                        })
                      }
                    >
                      Verify mobile again for recovery
                    </button>
                  )}
                  {mode === 'recoverMobile' && user.emailVerified && (
                    <>
                      <p>This account has a verified email. Use email password recovery.</p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          perform(async () => {
                            await sendPasswordResetEmail(communityAuth, user.email);
                            setNotice(
                              'Check your verified email for password recovery instructions.'
                            );
                          })
                        }
                      >
                        Send password recovery email
                      </button>
                    </>
                  )}
                </>
              )}
              {data?.accountStatus === 'needs-profile' && (
                <>
                  <h2>Complete your community profile</h2>
                  <p>
                    Your verified contact will be used for this account. If it matches an existing
                    identity, the Membership Secretary will assist with linking it.
                  </p>
                  <form onSubmit={activate}>
                    <div className="membership-fields">
                      {[
                        ['firstName', 'First name'],
                        ['lastName', 'Last name'],
                        ['preferredName', 'Preferred name'],
                        ['suburb', 'Suburb']
                      ].map(([key, label]) => (
                        <label key={key}>
                          {label}
                          <input
                            required={['firstName', 'lastName'].includes(key)}
                            value={profile[key]}
                            maxLength={key === 'suburb' ? 100 : 160}
                            onChange={(e) =>
                              setProfile((old) => ({ ...old, [key]: e.target.value }))
                            }
                          />
                        </label>
                      ))}
                    </div>
                    <p>
                      Your contact will be used to manage your account and membership application.
                      Creating an account does not consent to membership-drive messages.
                    </p>
                    <label>
                      <span>
                        <input
                          type="checkbox"
                          required
                          checked={privacy}
                          onChange={(e) => setPrivacy(e.target.checked)}
                        />{' '}
                        I acknowledge this use of my profile and contact details.
                      </span>
                    </label>
                    <div className="membership-actions">
                      <button disabled={busy || !privacy}>Activate community profile</button>
                    </div>
                  </form>
                </>
              )}
              {data?.accountStatus === 'assisted-review' && (
                <>
                  <h2>Identity assistance</h2>
                  <p>
                    {data.reviewStatus === 'recovery-required'
                      ? 'Your request requires account recovery. Contact the Membership Secretary to recover the existing account; no account has been reassigned.'
                      : data.reviewStatus === 'rejected'
                        ? 'Your identity request was not accepted. Contact the Membership Secretary for assistance.'
                        : 'The Membership Secretary needs to review your identity before a profile can be linked.'}{' '}
                    No existing profile, membership details or benefits are available during review.
                  </p>
                </>
              )}
              {active && view === 'membership' && (
                <>
                  <h2>Welcome, {data.profile?.preferredName || data.profile?.firstName}</h2>
                  {!data.canReadMemberDetails && data.identityAssistancePending && (
                    <p role="status">
                      Identity assistance is pending before final approval. You can still submit or
                      track your application.
                    </p>
                  )}
                  {data.canReadMemberDetails &&
                    data.kind === 'member' &&
                    data.financialStatus === 'paid-current-period' && (
                      <MembershipCard key={user.uid} uid={user.uid} />
                    )}
                  <MembershipStatus
                    data={data}
                    uid={user.uid}
                    onSubmitted={() => setRefresh((n) => n + 1)}
                  />
                </>
              )}
              {active && view === 'history' && (
                <MembershipOwnHistory key={user.uid} uid={user.uid} embedded />
              )}
              {active && view === 'activity' && (
                <MembershipOwnActivity key={user.uid} uid={user.uid} embedded />
              )}
              {active && view === 'mobile' && data.security?.canLinkMobile !== false && (
                <details open className="membership-embedded">
                  <summary>Link a mobile to this account</summary>
                  <h2>Mobile sign-in</h2>
                  <p>
                    Verify the mobile with SMS and confirm your password. It will use this same
                    account and password.
                  </p>
                  {user.phoneNumber ? (
                    <form onSubmit={(event) => finishMobile(event, true)}>
                      <p>Verified account mobile: {user.phoneNumber}</p>
                      <label>
                        Account password
                        <PasswordInput
                          value={mobilePassword}
                          autoComplete="current-password"
                          onChange={(e) => setMobilePassword(e.target.value)}
                          required
                        />
                      </label>
                      <button disabled={busy}>Enable verified mobile for sign-in</button>
                    </form>
                  ) : (
                    <>
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          perform(async () => {
                            setVerificationId(await sendMobileLinkCode(mobile, mobilePassword));
                            setNotice('Enter the SMS verification code.');
                          });
                        }}
                      >
                        <label>
                          Mobile
                          <input
                            type="tel"
                            value={mobile}
                            onChange={(e) => setMobile(e.target.value)}
                            required
                          />
                        </label>
                        <label>
                          Account password
                          <PasswordInput
                            value={mobilePassword}
                            autoComplete="current-password"
                            onChange={(e) => setMobilePassword(e.target.value)}
                            required
                          />
                        </label>
                        <button disabled={busy}>Send SMS code</button>
                      </form>
                      <div id="my-mwa-mobile-recaptcha" />
                      {verificationId && (
                        <form onSubmit={finishMobile}>
                          <label>
                            SMS code
                            <input
                              inputMode="numeric"
                              value={sms}
                              onChange={(e) => setSms(e.target.value)}
                              required
                            />
                          </label>
                          <label>
                            Account password
                            <PasswordInput
                              value={mobilePassword}
                              autoComplete="current-password"
                              onChange={(e) => setMobilePassword(e.target.value)}
                              required
                            />
                          </label>
                          <button disabled={busy}>Verify and link mobile</button>
                        </form>
                      )}
                    </>
                  )}
                </details>
              )}
            </>
          )}
        </>
      )}
      <p>
        <a href="/#contact">Get account assistance</a>
      </p>
    </main>
  );
}

export default function MyMwa() {
  const hash = typeof window === 'undefined' ? '' : window.location.hash,
    marker = '#verify-card=';
  return hash.startsWith(marker) ? (
    <MembershipCardVerification token={hash.slice(marker.length, marker.length + 65)} />
  ) : (
    <MyMwaAccount />
  );
}
