// Small helpers for the Aalim Q&A Board (#509).
export const SISTANI = 'Ayatullah Sistani';
const plain = (text) =>
  String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
/** A question number, when that is all that was typed, such as 1001 or "question 1001". */
export const numberIn = (query) =>
  Number(/^\s*(?:question|number|no\.?|#)?\s*(\d{4,7})\s*$/i.exec(query || '')?.[1]) || null;
/** Every word has to be there; a question number finds that question only. */
export function searchBoard(items, query, topic = '') {
  const number = numberIn(query);
  if (number) return items.filter((item) => item.number === number);
  const words = plain(query).split(' ').filter(Boolean);
  return items.filter((item) => {
    const text = plain([item.question, item.answer, item.topic, item.scholar].join(' '));
    return (!topic || item.topic === topic) && words.every((word) => text.includes(word));
  });
}
export const dateOf = (value) =>
  value
    ? new Date(value).toLocaleDateString('en-AU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Australia/Sydney'
      })
    : '';
export const safeReference = (href) => {
  try {
    return new URL(href).protocol === 'https:' ? href : '';
  } catch {
    return '';
  }
};
