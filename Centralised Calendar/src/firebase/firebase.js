import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { initializeApp } from 'firebase/app';
import { getAuth, browserLocalPersistence, setPersistence } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import { firebaseConfig, FUNCTIONS_REGION } from './firebaseConfig';

export const firebaseConfigured = !!firebaseConfig.apiKey && firebaseConfig.apiKey.length > 10;

const app = firebaseConfigured ? initializeApp(firebaseConfig) : null;
const appCheckKey = import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY;
if (app && appCheckKey) {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(appCheckKey),
    isTokenAutoRefreshEnabled: true
  });
}

export const auth = app ? getAuth(app) : { currentUser: null };
export const db = app ? getFirestore(app) : null;
export const functions = app ? getFunctions(app, FUNCTIONS_REGION) : null;

if (app && auth) {
  setPersistence(auth, browserLocalPersistence).catch(() => {});
}

export default app;
