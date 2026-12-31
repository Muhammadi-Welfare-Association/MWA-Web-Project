import React, { useEffect, useRef, useState } from 'react';
import MembershipConsentBox from './MembershipConsentBox.jsx';
import { consentFields } from './membership-consent-prompt.js';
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
  clearMobileVerifier,
  contactChangeAvailable,
  emailCodeAvailable,
  googleSignIn,
  membershipClaimAvailable,
  sessionProvider,
  mobileRegistrationAvailable
} from './community-auth.js';
import {
  Activity,
  ClipboardList,
  HandHeart,
  MicVocal,
  ArrowLeft,
  IdCard,
  LogOut,
  Mail,
  Receipt,
  RefreshCw,
  Smartphone
} from 'lucide-react';
import './membership.css';
import './my-mwa.css';
import MembershipApplication from './MembershipApplication.jsx';
import MembershipWithdraw from './MembershipWithdraw.jsx';
import MembershipOwnReceipts from './MembershipOwnReceipts.jsx';
import MembershipPayment from './MembershipPayment.jsx';
import MembershipReinstatement from './MembershipReinstatement.jsx';
import MembershipEligibility from './MembershipEligibility.jsx';
import MembershipRenewal from './MembershipRenewal.jsx';
import MembershipRenewalPayment from './MembershipRenewalPayment.jsx';
import MyMwaSignIn from './MyMwaSignIn.jsx';
import CommunityContacts, { VerifyEmail, VerifyMobile } from './CommunityContacts.jsx';
import {
  ChangeContact,
  ContactNotice,
  MembershipClaim,
  MembershipReclaim
} from './ContactSecurity.jsx';
import {
  communityIdentity,
  maskMobile,
  publishCommunityIdentity
} from './community-identity-display.mjs';
import CommunityEmailContact from './CommunityEmailContact.jsx';
import MembershipOwnHistory from './MembershipOwnHistory.jsx';
import MembershipOwnActivity from './MembershipOwnActivity.jsx';
import MyMwaReciting from './MyMwaReciting.jsx';
import { MyMwaVolunteerCalls, MyMwaVolunteering } from './MyMwaVolunteering.jsx';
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
              <p>
                Application status:{' '}
                {data.application.state === 'withdrawn'
                  ? 'withdrawn by you'
                  : data.application.state === 'rejected'
                    ? 'not approved'
                    : data.application.state.replaceAll('_', ' ')}
              </p>
              {data.application.reapply?.allowed && (
                <p>You can start a new application below if you would like to apply again.</p>
              )}
              {data.application.reapply?.reason === 'after-refusal' && (
                <p>
                  You can apply again from {data.application.reapply.from}. Please contact the
                  Membership Secretary if you would like to talk about it.
                </p>
              )}
              {['withdrawal-limit', 'review'].includes(data.application.reapply?.reason) && (
                <p>Please contact the Membership Secretary about applying again.</p>
              )}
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
              {data.application.canWithdraw && (
                <MembershipWithdraw
                  applicationId={data.application.applicationId}
                  onWithdrawn={onSubmitted}
                />
              )}
            </>
          ) : null}
          {(!data.application || data.application.reapply?.allowed) &&
            data.action === 'apply' &&
            (data.contacts && !(data.contacts.email && data.contacts.mobile) ? (
              <p>
                Once your email and mobile are both verified, you can apply for MWA membership here.
              </p>
            ) : (
              <MembershipApplication key={uid} onSubmitted={onSubmitted} />
            ))}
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
    [password, setPassword] = useState(''),
    [passwordAgain, setPasswordAgain] = useState(''),
    [credentialConfirmed, setCredentialConfirmed] = useState(false),
    [profile, setProfile] = useState(empty),
    [privacy, setPrivacy] = useState(false),
    [membershipConsent, setMembershipConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [refresh, setRefresh] = useState(0),
    [view, setView] = useState('membership'),
    [reciting, setReciting] = useState(null),
    [volunteering, setVolunteering] = useState(null),
    [notMine, setNotMine] = useState(false);
  const epoch = useRef(0),
    controller = useRef(null),
    credentialRetry = useRef(null);
  const [google, setGoogle] = useState(false),
    nextNotice = useRef('');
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
          setData(null);
          setProfile(empty());
          setPrivacy(false);
          setPassword('');
          setPasswordAgain('');
          setCredentialConfirmed(false);
          setNotMine(false);
          setBusy(false);
          setError('');
          setNotice(nextNotice.current);
          nextNotice.current = '';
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
  useEffect(() => {
    if (!ready || (user && busy && !data)) return;
    publishCommunityIdentity(communityIdentity(user, data));
  }, [ready, busy, user?.uid, user?.emailVerified, data]);
  useEffect(() => {
    let live = true;
    sessionProvider().then((provider) => live && setGoogle(provider === 'google.com'));
    return () => {
      live = false;
    };
  }, [user?.uid, refresh]);
  /** A contact was verified: show the result, or ask for a fresh sign-in with the new contact. */
  function contactDone(result) {
    if (result?.signInRequired) {
      nextNotice.current = result.message || 'Your email is verified. Please sign in again.';
      setMode('signin');
      signOut(communityAuth);
      return;
    }
    setNotice(result?.message || 'Your contact is verified.');
    setView('membership');
    setUser(communityAuth.currentUser);
    setRefresh((n) => n + 1);
  }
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
  async function authenticate({ identifier, password: entered }) {
    await perform(async () => {
      await communityReady;
      if (mode === 'register') {
        // A random placeholder: nobody can set the real password until the email is proven.
        const bootstrap =
          'mWA!7' +
          Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
            byte.toString(16).padStart(2, '0')
          ).join('');
        const result = await createUserWithEmailAndPassword(communityAuth, identifier, bootstrap);
        if (!emailCodeAvailable) {
          await sendEmailVerification(result.user);
          setNotice('Check your email for the verification link.');
        }
      } else if (mode === 'verify') {
        await signInWithEmailAndPassword(communityAuth, identifier, entered);
      } else {
        await passwordLogin(identifier, entered);
        setData(null);
        setUser(communityAuth.currentUser);
        setRefresh((n) => n + 1);
      }
    });
  }
  async function withGoogle() {
    await perform(async () => {
      await googleSignIn();
      setUser(communityAuth.currentUser);
      setRefresh((n) => n + 1);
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
      const result = await portalApi('/activate', {
        profile,
        privacyAccepted: privacy,
        ...consentFields(membershipConsent)
      });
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
  // Reciting appears only for someone with an approved or past programme.
  const recitingUid = data?.accountStatus === 'active' ? user?.uid : null;
  useEffect(() => {
    setReciting(null);
    if (!recitingUid) return undefined;
    const abort = new AbortController();
    portalApi('/reciting?accountUid=' + encodeURIComponent(recitingUid), null, abort.signal)
      .then((value) => {
        if (abort.signal.aborted || value?.accountUid !== recitingUid) return;
        if (value.events.length || value.past.length) setReciting(value);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [recitingUid]);
  // Volunteering appears for someone with a job to come or an open call to join (#482); Volunteer calls only for a Lead (#473).
  useEffect(() => {
    setVolunteering(null);
    if (!recitingUid) return undefined;
    const abort = new AbortController();
    portalApi('/volunteering?accountUid=' + encodeURIComponent(recitingUid), null, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted && value?.accountUid === recitingUid) setVolunteering(value);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [recitingUid, refresh]);
  const active = data?.accountStatus === 'active',
    hasVolunteering = volunteering?.calls.length > 0 || volunteering?.open?.length > 0,
    reclaim = membershipClaimAvailable && !notMine ? data?.reclaim : null,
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
        <MyMwaSignIn
          mode={mode}
          setMode={setMode}
          busy={busy}
          error={error}
          notice={notice}
          onGoogle={withGoogle}
          onSubmit={authenticate}
          onReset={(address) =>
            perform(async () => {
              await sendPasswordResetEmail(communityAuth, address);
              setNotice('If recovery is available, check your verified email for instructions.');
            })
          }
        />
      )}
      {user && (
        <>
          <p>
            Signed in as{' '}
            {user.emailVerified
              ? user.email
              : maskMobile(user.phoneNumber) || `${user.email} (unverified)`}
          </p>
          <div className="mwa-module-menu my-mwa-menu" role="group" aria-label="My MWA">
            {[
              [true, 'membership', 'My membership', IdCard],
              [active && historyEnabled, 'history', 'Payments', Receipt],
              [active && activityEnabled, 'activity', 'Activity', Activity],
              [active && reciting, 'reciting', 'Reciting', MicVocal],
              [active && hasVolunteering, 'volunteering', 'Volunteering', HandHeart],
              [active && volunteering?.lead, 'volunteer-calls', 'Volunteer calls', ClipboardList],
              [
                contactChangeAvailable ? active && data.contacts?.email : emailEnabled && !google,
                'email',
                'Email',
                Mail
              ],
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
          {view === 'email' && !contactChangeAvailable && (
            <CommunityEmailContact key={user.uid} uid={user.uid} embedded />
          )}
          {active && <ContactNotice notice={data.contactNotice} />}
          {!user.emailVerified && !user.phoneNumber && emailCodeAvailable ? (
            <>
              <h2>Verify your email</h2>
              <p>
                {user.email} <strong>Unverified</strong>
              </p>
              <p>Enter the code we email you to continue creating your account.</p>
              <VerifyEmail fixedEmail={user.email} onDone={reloadUser} />
            </>
          ) : !user.emailVerified && !user.phoneNumber ? (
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
              {data?.accountStatus === 'password-required' && data.useGoogle && (
                <>
                  <h2>Continue with Google</h2>
                  <p>This account signs in with Google. SMS alone does not open it.</p>
                  <button type="button" disabled={busy} onClick={withGoogle}>
                    Continue with Google
                  </button>
                </>
              )}
              {data?.accountStatus === 'password-required' && !data.useGoogle && (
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
                    <MembershipConsentBox
                      checked={membershipConsent}
                      onChange={setMembershipConsent}
                    />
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
                  {!data.identityAssistancePending && (
                    <CommunityContacts
                      contacts={data.contacts}
                      isMember={data.canReadMemberDetails}
                      onDone={contactDone}
                      onUseLink={emailEnabled ? () => setView('email') : undefined}
                    />
                  )}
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
                  {reclaim ? (
                    <MembershipReclaim
                      data={reclaim}
                      onDone={() => setRefresh((n) => n + 1)}
                      onDecline={() => setNotMine(true)}
                    />
                  ) : (
                    <MembershipStatus
                      data={data.reclaim ? { ...data, action: 'apply' } : data}
                      uid={user.uid}
                      onSubmitted={() => setRefresh((n) => n + 1)}
                    />
                  )}
                  {membershipClaimAvailable &&
                    !reclaim &&
                    !data.canReadMemberDetails &&
                    !data.application && (
                      <MembershipClaim
                        request={data.identityRequest}
                        onDone={() => setRefresh((n) => n + 1)}
                      />
                    )}
                </>
              )}
              {active && view === 'email' && contactChangeAvailable && (
                <section className="membership-embedded">
                  <h2>Email</h2>
                  <ChangeContact field="email" data={data} google={google} onDone={contactDone} />
                </section>
              )}
              {active && view === 'history' && (
                <>
                  <MembershipOwnReceipts key={'receipts-' + user.uid} uid={user.uid} />
                  <MembershipOwnHistory key={user.uid} uid={user.uid} embedded />
                </>
              )}
              {active && view === 'activity' && (
                <MembershipOwnActivity key={user.uid} uid={user.uid} embedded />
              )}
              {active && view === 'reciting' && reciting && (
                <MyMwaReciting data={reciting} onChange={setReciting} />
              )}
              {active && view === 'volunteering' && hasVolunteering && (
                <MyMwaVolunteering data={volunteering} onChange={setVolunteering} />
              )}
              {active && view === 'volunteer-calls' && volunteering?.lead && (
                <MyMwaVolunteerCalls key={user.uid} uid={user.uid} />
              )}
              {active && view === 'mobile' && data.security?.canLinkMobile !== false && (
                <section className="membership-embedded">
                  <h2>Mobile sign-in</h2>
                  {data.contacts?.mobile ? (
                    <ChangeContact
                      field="mobile"
                      data={data}
                      google={google}
                      onDone={contactDone}
                    />
                  ) : (
                    <VerifyMobile
                      google={google}
                      linkedMobile={user.phoneNumber}
                      onDone={contactDone}
                    />
                  )}
                </section>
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
