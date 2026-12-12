import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  inMemoryPersistence,
  RecaptchaVerifier,
  setPersistence,
  signInWithPhoneNumber,
  signOut
} from 'firebase/auth';
import { firebaseConfig } from '../firebase/firebaseConfig.js';

const APP_NAME = 'mwa-booking-phone-verification';
let phoneApp = null;
let phoneAuth = null;
let verifier;
let persistenceReady;
let appCheckInitialized = false;

async function ensurePhoneAuth() {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.length <= 10) {
    throw new Error('Mobile SMS verification requires live Firebase configuration.');
  }
  const existingApp = getApps().find((app) => app.name === APP_NAME);
  if (!phoneApp) phoneApp = existingApp || initializeApp(firebaseConfig, APP_NAME);
  if (!phoneAuth) phoneAuth = getAuth(phoneApp);
  if (!existingApp && !appCheckInitialized && import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY) {
    initializeAppCheck(phoneApp, {
      provider: new ReCaptchaEnterpriseProvider(import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY),
      isTokenAutoRefreshEnabled: true
    });
    appCheckInitialized = true;
  }
  if (!persistenceReady) persistenceReady = setPersistence(phoneAuth, inMemoryPersistence);
  await persistenceReady;
}

export function normalizeBookingPhone(value) {
  let phone = String(value || '')
    .trim()
    .replace(/[ ()-]/g, '');
  if (/^04\d{8}$/.test(phone)) phone = '+61' + phone.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(phone))
    throw new Error('Enter a mobile number such as 0412 345 678 or +61 412 345 678.');
  return phone;
}
export async function sendBookingPhoneCode(phoneNumber) {
  phoneNumber = normalizeBookingPhone(phoneNumber);
  await ensurePhoneAuth();
  clearBookingPhoneRecaptcha();
  verifier = new RecaptchaVerifier(phoneAuth, 'booking-phone-recaptcha', { size: 'invisible' });
  try {
    return await signInWithPhoneNumber(phoneAuth, phoneNumber, verifier);
  } catch (error) {
    clearBookingPhoneRecaptcha();
    throw error;
  }
}

export async function confirmBookingPhoneCode(confirmation, code) {
  const result = await confirmation.confirm(code);
  const token = await result.user.getIdToken(true);
  if (phoneAuth) await signOut(phoneAuth);
  clearBookingPhoneRecaptcha();
  return token;
}

export function clearBookingPhoneRecaptcha() {
  if (verifier) {
    verifier.clear();
    verifier = null;
  }
}
