// Keeps the MWA Khadim chat in this browser tab only (#286). Guided form details are never saved.
// A chat is restored only for the same signed-in person, or for a guest if a guest wrote it.
import { safeAssistantHref } from './mwa-assistant-links.mjs';
import { bookingDetails } from './mwa-assistant-actions.mjs';
export const CHAT_KEY = 'mwa-khadim-chat';
export const CHAT_IDLE_MS = 30 * 60 * 1000;
const MAX_MESSAGES = 40;
const isText = (value, size) => typeof value === 'string' && value.length <= size;
function cleanMessage(message) {
  if (!['user', 'model'].includes(message?.role) || !isText(message.text, 4000)) return null;
  const clean = { role: message.role, text: message.text };
  if (message.role === 'user') return clean;
  const list = (value) => (Array.isArray(value) ? value : []);
  return {
    ...clean,
    links: list(message.links)
      .filter((l) => isText(l?.id, 80) && isText(l.title, 200) && safeAssistantHref(l.href))
      .map(({ id, title, href, booking }) => {
        const details = bookingDetails(booking);
        return { id, title, href, ...(details && { booking: details }) };
      }),
    cards: list(message.cards)
      .filter((c) => isText(c?.title, 200) && isText(c.text, 6000))
      .map(({ title, text }) => ({ title, text }))
  };
}
export function createChatStore(storage, now = Date.now) {
  const clear = () => {
    try {
      storage?.removeItem(CHAT_KEY);
    } catch {
      // Nothing was stored.
    }
  };
  return {
    clear,
    load(owner) {
      try {
        const saved = JSON.parse(storage?.getItem(CHAT_KEY) || 'null');
        const age = now() - saved?.at;
        if (
          saved &&
          saved.owner === owner &&
          age >= 0 &&
          age < CHAT_IDLE_MS &&
          Array.isArray(saved.messages)
        )
          return saved.messages.map(cleanMessage).filter(Boolean).slice(-MAX_MESSAGES);
      } catch {
        // An unreadable chat is discarded below.
      }
      clear();
      return [];
    },
    save(owner, messages) {
      try {
        storage?.setItem(
          CHAT_KEY,
          JSON.stringify({
            owner,
            at: now(),
            messages: messages.map(cleanMessage).filter(Boolean).slice(-MAX_MESSAGES)
          })
        );
      } catch {
        // Full or blocked storage: the chat stays in page memory.
      }
    }
  };
}
