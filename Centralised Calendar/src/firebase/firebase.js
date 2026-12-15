import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  browserLocalPersistence,
  setPersistence,
  connectAuthEmulator
} from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { firebaseConfig, FUNCTIONS_REGION } from './firebaseConfig';
import { EMULATOR_HOSTS, shouldUseEmulators } from './emulatorConfig.mjs';

export const firebaseConfigured = !!firebaseConfig.apiKey && firebaseConfig.apiKey.length > 10;
export const usingFirebaseEmulators = import.meta.env.DEV && shouldUseEmulators(import.meta.env);

const app = firebaseConfigured ? initializeApp(firebaseConfig) : null;
const appCheckKey = import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY;
// Shared with the Website's public forms (app-check-headers.js) so one App Check instance serves both.
export const appCheck =
  app && appCheckKey && !usingFirebaseEmulators
    ? initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(appCheckKey),
        isTokenAutoRefreshEnabled: true
      })
    : null;

export const auth = app ? getAuth(app) : { currentUser: null };
export const db = app ? getFirestore(app) : null;
export const functions = app ? getFunctions(app, FUNCTIONS_REGION) : null;

if (import.meta.env.DEV && app && usingFirebaseEmulators && !globalThis.__mwaEmulatorsConnected) {
  connectAuthEmulator(auth, EMULATOR_HOSTS.authUrl);
  connectFirestoreEmulator(db, EMULATOR_HOSTS.host, EMULATOR_HOSTS.firestorePort);
  connectFunctionsEmulator(functions, EMULATOR_HOSTS.host, EMULATOR_HOSTS.functionsPort);
  globalThis.__mwaEmulatorsConnected = true;
}

if (app && auth) {
  setPersistence(auth, browserLocalPersistence).catch(() => {});
}

export default app;
