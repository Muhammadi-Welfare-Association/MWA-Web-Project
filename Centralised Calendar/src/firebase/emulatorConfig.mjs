// Dev-only opt-in Firebase Emulator Suite configuration (#153).
// Never activates unless BOTH Vite DEV mode and VITE_USE_FIREBASE_EMULATORS=true are set.

export const EMULATOR_HOSTS = Object.freeze({
  host: '127.0.0.1',
  authPort: 9099,
  authUrl: 'http://127.0.0.1:9099',
  firestorePort: 8080,
  functionsPort: 5001
});

export function shouldUseEmulators(env) {
  return env?.DEV === true && String(env?.VITE_USE_FIREBASE_EMULATORS || '').trim() === 'true';
}
