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
  existingAdminGoogle
} from './community-auth.js';
import './membership.css';
import MembershipApplication from './MembershipApplication.jsx';
import MembershipPayment from './MembershipPayment.jsx';
import MembershipReinstatement from './MembershipReinstatement.jsx';
import MembershipEligibility from './MembershipEligibility.jsx';
import MembershipRenewal from './MembershipRenewal.jsx';
import MembershipRenewalPayment from './MembershipRenewalPayment.jsx';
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
export default function MyMwa() {
  const [user, setUser] = useState(null),
    [ready, setReady] = useState(false),
    [data, setData] = useState(null),
    [mode, setMode] = useState('signin'),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [profile, setProfile] = useState(empty),
    [privacy, setPrivacy] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [refresh, setRefresh] = useState(0);
  const epoch = useRef(0),
    controller = useRef(null);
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
          controller.current?.abort();
          clearMobileVerifier();
          setUser(u);
          setEmail('');
          setData(null);
          setProfile(empty());
          setPrivacy(false);
          setPassword('');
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
      if (data?.passwordSetupRequired) await updatePassword(communityAuth.currentUser, password);
      await passwordLogin(user.emailVerified ? user.email : user.phoneNumber, password);
      await portalApi('/credential-ready', {});
      setPassword('');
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
  return (
    <main id="my-mwa-main" className="membership-admin admin-console">
      <a href="/" className="btn alt small">
        Home
      </a>
      <div className="eyebrow">MWA · COMMUNITY</div>
      <h1>My MWA</h1>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {(!ready || busy) && <p role="status">Please wait…</p>}
      {ready && !user && communityAuth && (
        <>
          <p>
            Sign in or create a community account. Membership requires a separate application and
            approval.
          </p>
          <nav aria-label="Account options">
            <button
              type="button"
              disabled={busy}
              aria-current={mode === 'signin' ? 'page' : undefined}
              onClick={() => setMode('signin')}
            >
              Sign in
            </button>
            <button
              type="button"
              disabled={busy}
              aria-current={mode === 'register' ? 'page' : undefined}
              onClick={() => setMode('register')}
            >
              Create account
            </button>
            <button type="button" disabled={busy} onClick={() => setMode('verify')}>
              Continue email verification
            </button>
          </nav>
          <form onSubmit={authenticate}>
            <div className="membership-fields">
              <label>
                {mode === 'signin' ? 'Verified email or linked mobile' : 'Email'}
                <input
                  type={mode === 'signin' ? 'text' : 'email'}
                  value={email}
                  autoComplete="username"
                  required
                  maxLength={254}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {mode !== 'register' && (
                <label>
                  Password
                  <input
                    type="password"
                    value={password}
                    autoComplete="current-password"
                    required
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              )}
            </div>
            <div className="membership-actions">
              <button disabled={busy}>
                {mode === 'register'
                  ? 'Create account'
                  : mode === 'verify'
                    ? 'Continue verification'
                    : 'Sign in'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPassword('');
                  setEmail('');
                  setError('');
                }}
              >
                Clear
              </button>
              <button
                type="button"
                disabled={busy || !email.includes('@')}
                onClick={() =>
                  perform(async () => {
                    await sendPasswordResetEmail(communityAuth, email.trim());
                    setNotice(
                      'If recovery is available, check your verified email for instructions.'
                    );
                  })
                }
              >
                Reset password
              </button>
            </div>
          </form>
          <p>
            New registration starts with email verification. You will choose your password after
            activating your community profile. A linked mobile uses the same password.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              perform(async () => {
                await existingAdminGoogle();
                setUser(communityAuth.currentUser);
                setRefresh((n) => n + 1);
              })
            }
          >
            Use existing MWA admin Google sign-in
          </button>
        </>
      )}
      {user && (
        <>
          <p>
            Signed in as{' '}
            {user.emailVerified ? user.email : user.phoneNumber || 'your verified account'}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => perform(() => signOut(communityAuth))}
          >
            Sign out
          </button>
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
                  <h2>Finish secure sign-in</h2>
                  <p>
                    {data.passwordSetupRequired
                      ? 'Your contact and community profile are ready. Choose one password for your verified sign-in identifiers.'
                      : 'Enter your account password to open your profile. Contact verification by itself does not unlock membership information.'}
                  </p>
                  <form onSubmit={finishSignIn}>
                    <label>
                      {data.passwordSetupRequired ? 'Choose your account password' : 'Password'}
                      <input
                        type="password"
                        required
                        value={password}
                        autoComplete={
                          data.passwordSetupRequired ? 'new-password' : 'current-password'
                        }
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>
                    <button disabled={busy}>Open My MWA</button>
                  </form>
                </>
              )}
              {data?.accountStatus === 'needs-profile' && (
                <>
                  <h2>Complete your community profile</h2>
                  <p>
                    Your verified email will be used for this account. If it matches an existing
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
              {data?.accountStatus === 'active' && (
                <>
                  <h2>Welcome, {data.profile?.preferredName || data.profile?.firstName}</h2>
                  {!data.canReadMemberDetails && data.identityAssistancePending && (
                    <p role="status">
                      Identity assistance is pending before final approval. You can still submit or
                      track your application.
                    </p>
                  )}
                  <MembershipStatus
                    data={data}
                    uid={user.uid}
                    onSubmitted={() => setRefresh((n) => n + 1)}
                  />
                </>
              )}
              {data?.accountStatus === 'active' && data.security?.canLinkMobile !== false && (
                <details>
                  <summary>Link a mobile to this account</summary>
                  <p>
                    Verify the mobile with SMS and confirm your password. It will use this same
                    account and password.
                  </p>
                  {user.phoneNumber ? (
                    <form onSubmit={(event) => finishMobile(event, true)}>
                      <p>Verified account mobile: {user.phoneNumber}</p>
                      <label>
                        Account password
                        <input
                          type="password"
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
                          <input
                            type="password"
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
                            <input
                              type="password"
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
              <button type="button" disabled={busy} onClick={() => setRefresh((n) => n + 1)}>
                Refresh status
              </button>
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
