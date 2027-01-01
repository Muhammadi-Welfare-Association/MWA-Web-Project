// Sign-in for the Resident Aalim and the Super Admin (#509), apart from My MWA and the Admin Console, so that it opens
// nothing else and ends when the browser is closed. The server decides who may enter.
import { getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from 'firebase/auth';
import { firebaseConfig } from '@calendar/firebase/firebaseConfig.js';
const name = 'mwa-aalim-board';
let auth = null;
function ready() {
  if (!auth) {
    const app =
      getApps().find((known) => known.name === name) || initializeApp(firebaseConfig, name);
    auth = initializeAuth(app, {
      persistence: browserSessionPersistence,
      popupRedirectResolver: browserPopupRedirectResolver
    });
  }
  return auth;
}
export const watch = (change) => onAuthStateChanged(ready(), change);
export function signIn() {
  const provider = new GoogleAuthProvider();
  // Shows the list of accounts even when another one is already signed in.
  provider.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(ready(), provider);
}
export const leave = () => signOut(ready());
export async function desk(body) {
  const user = ready().currentUser;
  if (!user) throw Object.assign(Error('Sign in again.'), { status: 401 });
  const response = await fetch('/api/aalim-board/desk', {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + (await user.getIdToken()),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    }),
    result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(Error(result.error || 'The page could not be opened. Please try again.'), {
      status: response.status
    });
  return result;
}
