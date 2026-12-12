import { getApps, initializeApp } from 'firebase/app';
import { getAuth, browserLocalPersistence, setPersistence } from 'firebase/auth';
import {
  signInWithCustomToken,
  signInWithCredential,
  PhoneAuthProvider,
  RecaptchaVerifier,
  linkWithCredential,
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
export async function existingAdminGoogle() {
  await communityReady;
  return signInWithPopup(communityAuth, new GoogleAuthProvider());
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
export async function sendMobileLinkCode(mobile, password) {
  if (!communityAuth?.currentUser) throw Error('Sign in first.');
  const uid = communityAuth.currentUser.uid,
    email = communityAuth.currentUser.email;
  await passwordLogin(email, password);
  if (communityAuth.currentUser.uid !== uid) throw Error('Your session changed.');
  let number = String(mobile || '')
    .trim()
    .replace(/[\s().-]/g, '');
  if (/^04\d{8}$/.test(number)) number = '+61' + number.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(number))
    throw Error('Use an Australian mobile or include the country code.');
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
export async function confirmMobileLink(verificationId, code, password) {
  if (!communityAuth?.currentUser) throw Error('Sign in first.');
  const uid = communityAuth.currentUser.uid,
    requestedMobile = pendingMobile;
  try {
    const email = communityAuth.currentUser.email;
    await linkWithCredential(
      communityAuth.currentUser,
      PhoneAuthProvider.credential(verificationId, code)
    );
    if (communityAuth.currentUser.uid !== uid) throw Error('Your session changed.');
    await passwordLogin(email, password);
    if (communityAuth.currentUser.uid !== uid) throw Error('Your session changed.');
    return await portalApi('/link-mobile', {});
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
  await passwordLogin(identifier, password);
  if (communityAuth.currentUser.uid !== uid) throw Error('Your session changed.');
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
