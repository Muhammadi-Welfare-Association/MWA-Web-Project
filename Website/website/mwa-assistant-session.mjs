// Keeps the MWA Khadim chat in this browser tab only (#286). Guided form details are never saved.
// A chat is restored only for the same signed-in person, or for a guest if a guest wrote it.
import { safeAssistantHref, safeSourceHref } from './mwa-assistant-links.mjs';
import { bookingDetails } from './mwa-assistant-actions.mjs';
export const CHAT_KEY = 'mwa-khadim-chat';
export const CHAT_IDLE_MS = 30 * 60 * 1000;
const MAX_MESSAGES = 40;
const isText = (value, size) => typeof value === 'string' && value.length <= size;
// The taqleed step or answer, kept with the chat so that Khadim asks only once (#432).
// An open question, such as whether to ask the Resident Aalim, is kept beside that answer (#509).
const taqleedOf = (value) => {
  const state = ['follows', 'accepts', 'declined', 'board'].includes(value?.state) && {
      state: value.state
    },
    step = ['taqleed', 'offer', 'board', 'send'].includes(value?.step) &&
      isText(value.question, 1000) && { step: value.step, question: value.question };
  return state || step ? { ...state, ...step } : null;
};
// A question that was left open earlier must not be answered by a later yes.
const stateOnly = (taqleed) => (taqleed ? { state: taqleed.state } : null);
/** What to send with the next question: the answer already given, or the question still open. */
export const taqleedFrom = (messages) => {
  const last = messages.at(-1);
  return (
    (last?.role === 'model' && last.taqleed?.step && last.taqleed) ||
    stateOnly(messages.findLast((m) => m.taqleed?.state)?.taqleed)
  );
};
const DAY = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
/** The time beside a name, and the date above the first message and whenever the day changes (#437). */
export function whenSaid(messages, index, locale = 'en-AU') {
  const at = messages[index]?.at;
  if (!at) return { time: '', day: '' };
  const day = (value) => new Date(value).toLocaleDateString(locale, DAY),
    before = messages.slice(0, index).findLast((m) => m.at);
  return {
    time: new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
    day: before && day(before.at) === day(at) ? '' : day(at)
  };
}
function cleanMessage(message) {
  if (!['user', 'model'].includes(message?.role) || !isText(message.text, 4000)) return null;
  const clean = {
    role: message.role,
    text: message.text,
    ...(Number.isSafeInteger(message.at) && message.at > 0 && { at: message.at })
  };
  if (message.role === 'user') return clean;
  const list = (value) => (Array.isArray(value) ? value : []);
  const taqleed = taqleedOf(message.taqleed),
    sources = list(message.sources)
      .filter((s) => isText(s?.title, 200) && safeSourceHref(s.href))
      .slice(0, 5)
      .map(({ title, href }) => ({ title, href }));
  return {
    ...clean,
    ...(taqleed && { taqleed }),
    ...(sources.length && { sources }),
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
