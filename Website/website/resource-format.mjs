// Shared wording for the Resources Library (#411).
export const fileSize = (bytes) =>
  bytes >= 1048576
    ? (bytes / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB'
    : Math.max(1, Math.round(bytes / 1024)) + ' KB';
export const day = (date) =>
  date
    ? new Date(date.length === 10 ? date + 'T12:00:00Z' : date).toLocaleDateString('en-AU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Australia/Sydney'
      })
    : '';
export const facts = (doc) =>
  [
    'PDF',
    doc.pages && doc.pages + (doc.pages === 1 ? ' page' : ' pages'),
    fileSize(doc.size),
    day(doc.date)
  ]
    .filter(Boolean)
    .join(' · ');
/** Documents holding every word asked for, title matches first. */
export function searchDocuments(documents, query, category = '') {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return documents
    .filter((d) => !category || d.category === category)
    .map((d) => {
      const title = d.title.toLowerCase(),
        all = `${title} ${d.description} ${d.category}`.toLowerCase();
      return terms.every((t) => all.includes(t))
        ? { d, score: terms.filter((t) => title.includes(t)).length }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .map(({ d }) => d);
}
// Only documents on this website are opened.
export const safeDocument = (href) => /^\/documents\/[a-z0-9-]{1,70}\.pdf$/.test(href || '');
