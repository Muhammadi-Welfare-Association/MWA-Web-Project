// Attaches a Firebase App Check token to public form submissions (Issue #58).
// Uses the App Check instance the Calendar Firebase module already starts (also used by MWA Khadim),
// loaded only when a form is submitted. Fails open: the server decides (monitor or enforce).
const TOKEN_TIMEOUT_MS = 4000;

export async function appCheckHeaders(load = defaultLoad, timeoutMs = TOKEN_TIMEOUT_MS) {
  try {
    const { appCheck, getToken } = await load();
    if (!appCheck) return {};
    let timer;
    const result = await Promise.race([
      getToken(appCheck),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      })
    ]).finally(() => clearTimeout(timer));
    return result?.token ? { 'X-Firebase-AppCheck': result.token } : {};
  } catch {
    return {};
  }
}

async function defaultLoad() {
  const [{ appCheck }, { getToken }] = await Promise.all([
    import('@calendar/firebase/firebase.js'),
    import('firebase/app-check')
  ]);
  return { appCheck, getToken };
}
