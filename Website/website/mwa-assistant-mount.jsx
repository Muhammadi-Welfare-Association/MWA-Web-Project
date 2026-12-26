import { readStatus } from './mwa-assistant-status.mjs';
// Lazy-load MWA Khadim assistant only when explicitly enabled via VITE_MWA_AI_ENABLED.
if (
  import.meta.env.VITE_MWA_AI_ENABLED === 'true' &&
  typeof window !== 'undefined' &&
  window.top === window.self
) {
  // The server also enforces the Tools & Automation switch; an unreachable status keeps the launcher
  // but offers no voice.
  const mountAssistant = async () => {
    const status = await readStatus();
    if (status?.off) return;
    const [
      { default: React },
      { createRoot },
      { httpsCallable },
      { onAuthStateChanged },
      { auth, functions, firebaseConfigured },
      { default: MwaAssistant },
      { createChatStore },
      { createVoice, voiceSupported }
    ] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('firebase/functions'),
      import('firebase/auth'),
      import('@calendar/firebase/firebase.js'),
      import('./MwaAssistant.jsx'),
      import('./mwa-assistant-session.mjs'),
      import('./mwa-assistant-voice.mjs')
    ]);
    if (!firebaseConfigured || !functions) return;
    const call = httpsCallable(functions, 'mwaAiChat', { timeout: 35000 });
    // A spoken reply streams: the written reply first, then its sound in pieces.
    const ask = async (input, onPart) => {
      try {
        if (input.spoken || input.audio) {
          const { stream, data } = await call.stream(input, { signal: AbortSignal.timeout(85000) });
          data.catch(() => {});
          for await (const part of stream) onPart(part);
          return await data;
        }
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
    // The first call after a quiet spell waits for the service to start, so it starts as the chat opens.
    let readyAt = 0;
    const getReady = () => {
      if (Date.now() - readyAt < 5 * 60000) return;
      readyAt = Date.now();
      call({ mode: 'ready' }).catch(() => {});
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
    const view = createRoot(root),
      voice = voiceSupported() ? createVoice() : null;
    const render = (voiceOn, questionsKept) =>
      view.render(
        React.createElement(MwaAssistant, {
          ask,
          subscribe,
          store,
          voice: voiceOn ? voice : null,
          questionsKept,
          // The Voice switch may have changed since the page loaded; a failed check changes nothing.
          async onOpen() {
            getReady();
            const latest = await readStatus();
            if (latest) render(latest.voice, latest.questions);
          }
        })
      );
    render(Boolean(status?.voice), Boolean(status?.questions));
  };
  if ('requestIdleCallback' in window)
    window.requestIdleCallback(mountAssistant, { timeout: 2000 });
  else setTimeout(mountAssistant, 400);
}
