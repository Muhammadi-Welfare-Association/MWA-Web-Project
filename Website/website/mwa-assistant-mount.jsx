// Lazy-load MWA Khadim assistant only when explicitly enabled via VITE_MWA_AI_ENABLED.
if (
  import.meta.env.VITE_MWA_AI_ENABLED === 'true' &&
  typeof window !== 'undefined' &&
  window.top === window.self
) {
  const mountAssistant = async () => {
    const [
      { default: React },
      { createRoot },
      { httpsCallable },
      { onAuthStateChanged },
      { auth, functions, firebaseConfigured },
      { default: MwaAssistant },
      { watchAssistantIdentity }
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
    const subscribe = (clear) => {
      const changed = watchAssistantIdentity(() => ({ uid: auth.currentUser?.uid }), clear);
      return onAuthStateChanged(auth, changed);
    };
    const root = document.createElement('div');
    root.id = 'mwa-ai-root';
    document.body.append(root);
    createRoot(root).render(React.createElement(MwaAssistant, { ask, subscribe }));
  };
  if ('requestIdleCallback' in window)
    window.requestIdleCallback(mountAssistant, { timeout: 2000 });
  else setTimeout(mountAssistant, 400);
}
