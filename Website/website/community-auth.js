import { getApps, initializeApp } from 'firebase/app';
import { getAuth, browserLocalPersistence, setPersistence } from 'firebase/auth';
import {
  signInWithCustomToken,
  signInWithCredential,
  PhoneAuthProvider,
  RecaptchaVerifier,
  linkWithCredential,
  updatePhoneNumber,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  GoogleAuthProvider,
  signInWithPopup
} from 'firebase/auth';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } from 'firebase/app-check';
import { firebaseConfig } from '@calendar/firebase/firebaseConfig.js';
const name = 'mwa-community-portal';
const app =
  firebaseConfig.apiKey?.length > 10
    ? getApps().find((app) => app.name === name) || initializeApp(firebaseConfig, name)
    : null;
export const communityAuth = app ? getAuth(app) : null;
const siteKey = import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY;
const appCheck =
  app && siteKey
    ? initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(siteKey),
        isTokenAutoRefreshEnabled: true
      })
    : null;
export const communityReady = communityAuth
  ? setPersistence(communityAuth, browserLocalPersistence)
  : Promise.resolve();
export const emailCodeAvailable = import.meta.env.VITE_MWA_EMAIL_CODE_ENABLED === 'true';
// Replacing an email relies on emailed codes, so both have to be switched on.
export const contactChangeAvailable =
  emailCodeAvailable && import.meta.env.VITE_MWA_CONTACT_CHANGE_ENABLED === 'true';
export const membershipClaimAvailable =
  import.meta.env.VITE_MWA_MEMBERSHIP_CLAIM_ENABLED === 'true';
// A Google sign-in made on this page in the last few minutes counts as the owner being present, so
// adding a contact straight after signing in does not open Google again (#330). Kept in memory
// only: a reload, another account or replacing a verified contact asks Google again.
const RECENT_GOOGLE_MS = 5 * 60 * 1000;
let recentGoogle = null;
function rememberGoogle(result) {
  const credential = GoogleAuthProvider.credentialFromResult(result);
  recentGoogle = credential ? { uid: result.user.uid, credential, at: Date.now() } : null;
  return credential;
}
function recentGoogleProof() {
  const uid = communityAuth?.currentUser?.uid;
  return recentGoogle &&
    uid &&
    recentGoogle.uid === uid &&
    Date.now() - recentGoogle.at < RECENT_GOOGLE_MS
    ? recentGoogle.credential
    : null;
}
/** Whether adding a contact will open Google first. */
export const googleConfirmNeeded = (replace = false) => replace || !recentGoogleProof();
export async function googleSignIn() {
  await communityReady;
  const result = await signInWithPopup(communityAuth, new GoogleAuthProvider());
  rememberGoogle(result);
  return result;
}
export async function passwordLogin(identifier, password) {
  await communityReady;
  if (!appCheck || !communityAuth)
    throw Error('Website verification is not configured for My MWA.');
  const checked = await getToken(appCheck),
    response = await fetch('/api/my-mwa/password-login', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': checked.token },
      body: JSON.stringify({ identifier, password })
    }),
    data = await response.json();
  if (!response.ok) throw Error(data.error || 'Sign-in could not be completed.');
  return signInWithCustomToken(communityAuth, data.customToken);
}
/** How this session was opened: 'google.com', 'custom' (MWA password), 'phone' or 'password'. */
export async function sessionProvider() {
  return (await communityAuth?.currentUser?.getIdTokenResult())?.signInProvider || '';
}
let googleProof = null;
/** Prove the owner is present before changing a sign-in contact. Run directly from a click. */
async function confirmOwner(identifier, password, replace = false) {
  const user = communityAuth.currentUser,
    uid = user.uid;
  googleProof = null;
  if ((await sessionProvider()) === 'google.com')
    googleProof =
      (!replace && recentGoogleProof()) ||
      rememberGoogle(await reauthenticateWithPopup(user, new GoogleAuthProvider()));
  else await passwordLogin(identifier, password);
  if (communityAuth.currentUser?.uid !== uid) throw Error('Your session changed.');
}
export async function sendEmailCode(email, password, replace = false) {
  // Replacing an email confirms the current sign-in. A mobile-first account confirms its password;
  // a new email sign-up has nothing to confirm yet.
  if (replace) await confirmOwner(communityAuth.currentUser.email, password, true);
  else if (password) await passwordLogin(communityAuth.currentUser.phoneNumber, password);
  return portalApi('/email-code/send', { email });
}
export const confirmEmailCode = (code) => portalApi('/email-code/confirm', { code });
let mobileVerifier = null;
let pendingMobile = '';
export function clearMobileVerifier() {
  mobileVerifier?.clear();
  mobileVerifier = null;
  pendingMobile = '';
}
export const mobileRegistrationAvailable =
  import.meta.env.VITE_MWA_MOBILE_REGISTRATION_ENABLED === 'true';
export async function sendMobileSignInCode(mobile) {
  await communityReady;
  if (!mobileRegistrationAvailable || !appCheck || !communityAuth)
    throw Error('Mobile registration is not available yet.');
  if (communityAuth.currentUser)
    throw Error('Use the existing account linking controls, or sign out before SMS recovery.');
  let number = String(mobile || '')
    .trim()
    .replace(/[\s().-]/g, '');
  if (/^04\d{8}$/.test(number)) number = '+61' + number.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(number))
    throw Error('Use an Australian mobile or include the country code.');
  clearMobileVerifier();
  mobileVerifier = new RecaptchaVerifier(communityAuth, 'my-mwa-entry-recaptcha', {
    size: 'invisible'
  });
  try {
    return await new PhoneAuthProvider(communityAuth).verifyPhoneNumber(number, mobileVerifier);
  } catch (e) {
    clearMobileVerifier();
    throw e;
  }
}
export async function confirmMobileSignIn(verificationId, code) {
  if (!mobileRegistrationAvailable || !communityAuth || communityAuth.currentUser)
    throw Error('Start mobile verification while signed out.');
  try {
    return await signInWithCredential(
      communityAuth,
      PhoneAuthProvider.credential(verificationId, code)
    );
  } finally {
    clearMobileVerifier();
  }
}
export async function sendMobileLinkCode(mobile, password, replace = false) {
  if (!communityAuth?.currentUser) throw Error('Sign in first.');
  await confirmOwner(communityAuth.currentUser.email, password, replace);
  let number = String(mobile || '')
    .trim()
    .replace(/[\s().-]/g, '');
  if (/^04\d{8}$/.test(number)) number = '+61' + number.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(number))
    throw Error('Use an Australian mobile or include the country code.');
  // Ask the server first, so nobody waits for an SMS that cannot be used.
  if (replace) await portalApi('/mobile-change/prepare', {});
  clearMobileVerifier();
  pendingMobile = number;
  mobileVerifier = new RecaptchaVerifier(communityAuth, 'my-mwa-mobile-recaptcha', {
    size: 'invisible'
  });
  try {
    return await new PhoneAuthProvider(communityAuth).verifyPhoneNumber(number, mobileVerifier);
  } catch (e) {
    clearMobileVerifier();
    throw e;
  }
}
export async function confirmMobileLink(verificationId, code, password, replace = false) {
  if (!communityAuth?.currentUser) throw Error('Sign in first.');
  const uid = communityAuth.currentUser.uid,
    requestedMobile = pendingMobile;
  try {
    const email = communityAuth.currentUser.email;
    const credential = PhoneAuthProvider.credential(verificationId, code);
    if (replace) await updatePhoneNumber(communityAuth.currentUser, credential);
    else await linkWithCredential(communityAuth.currentUser, credential);
    if (communityAuth.currentUser.uid !== uid) throw Error('Your session changed.');
    // Linking leaves an SMS session; return to the Google or password session that owns the account.
    if (googleProof) await reauthenticateWithCredential(communityAuth.currentUser, googleProof);
    else await passwordLogin(email, password);
    if (communityAuth.currentUser.uid !== uid) throw Error('Your session changed.');
    return await portalApi(replace ? '/mobile-change/complete' : '/link-mobile', {});
  } catch (error) {
    if (
      [
        'auth/credential-already-in-use',
        'auth/phone-number-already-exists',
        'auth/account-exists-with-different-credential'
      ].includes(error.code) &&
      communityAuth.currentUser?.uid === uid
    )
      return portalApi('/contact-assistance', { mobile: requestedMobile });
    throw error;
  } finally {
    clearMobileVerifier();
  }
}
export async function enableExistingMobile(password) {
  const uid = communityAuth.currentUser?.uid,
    identifier = communityAuth.currentUser?.emailVerified
      ? communityAuth.currentUser.email
      : communityAuth.currentUser?.phoneNumber;
  if (!uid || !identifier) throw Error('Sign in again.');
  await confirmOwner(identifier, password);
  return portalApi('/link-mobile', {});
}
export async function portalApi(path, body, signal) {
  await communityReady;
  const user = communityAuth?.currentUser;
  if (!user) throw Error('Sign in to My MWA.');
  if (!appCheck) throw Error('Website verification is not configured for My MWA.');
  const checked = await getToken(appCheck);
  const response = await fetch('/api/my-mwa' + path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken(true)),
      'X-Firebase-AppCheck': checked.token,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'My MWA request failed.');
  return data;
}
/** Signed-out account recovery: the in-person code and the new mailbox are the proof. */
export async function recoverAccount(step, body) {
  if (!appCheck) throw Error('Website verification is not configured for My MWA.');
  const checked = await getToken(appCheck),
    response = await fetch('/api/my-mwa/recovery/' + step, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': checked.token },
      body: JSON.stringify(body)
    }),
    data = await response.json();
  if (!response.ok) throw Error(data.error || 'Account recovery failed.');
  return data;
}
export async function verifyMembershipCard(token, signal) {
  if (!appCheck) throw Error('Website verification is not configured.');
  const checked = await getToken(appCheck),
    response = await fetch('/api/my-mwa/card/verify', {
      method: 'POST',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
      headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': checked.token },
      body: JSON.stringify({ token })
    });
  const data = await response.json();
  if (!response.ok) throw Error('Membership verification is unavailable.');
  return data;
}
