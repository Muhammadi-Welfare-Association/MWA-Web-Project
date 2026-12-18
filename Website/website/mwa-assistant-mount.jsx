// Lazy-load MWA Khadim assistant only when explicitly enabled via VITE_MWA_AI_ENABLED.
if (
  import.meta.env.VITE_MWA_AI_ENABLED === 'true' &&
  typeof window !== 'undefined' &&
  window.top === window.self
) {
  // The server also enforces the Tools & Automation switch; an unreachable status keeps the launcher.
  const switchedOff = async () => {
    try {
      const response = await fetch('/api/khadim-status', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000)
      });
      return response.ok && (await response.json()).enabled === false;
    } catch {
      return false;
    }
  };
  const mountAssistant = async () => {
    if (await switchedOff()) return;
    const [
      { default: React },
      { createRoot },
      { httpsCallable },
      { onAuthStateChanged },
      { auth, functions, firebaseConfigured },
      { default: MwaAssistant },
      { createChatStore }
    ] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('firebase/functions'),
      import('firebase/auth'),
      import('@calendar/firebase/firebase.js'),
      import('./MwaAssistant.jsx'),
      import('./mwa-assistant-session.mjs')
    ]);
    if (!firebaseConfigured || !functions) return;
    const call = httpsCallable(functions, 'mwaAiChat', { timeout: 35000 });
    const ask = async (input) => {
      try {
        return (await call(input)).data;
      } catch (error) {
        if (error.code === 'functions/unauthenticated') {
          throw Error(
            'Browser verification was not accepted. Refresh the page and try again; check whether your browser is blocking Google verification.'
          );
        }
        throw error;
      }
    };
    // Anonymous Firebase sessions are still guests.
    const owner = () =>
      auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser.uid : null;
    const subscribe = (changed) => onAuthStateChanged(auth, () => changed(owner()));
    let storage = null;
    try {
      storage = window.sessionStorage;
    } catch {
      // Storage is blocked: the chat simply stays in page memory.
    }
    const store = createChatStore(storage);
    const root = document.createElement('div');
    root.id = 'mwa-ai-root';
    document.body.append(root);
    createRoot(root).render(React.createElement(MwaAssistant, { ask, subscribe, store }));
  };
  if ('requestIdleCallback' in window)
    window.requestIdleCallback(mountAssistant, { timeout: 2000 });
  else setTimeout(mountAssistant, 400);
}
