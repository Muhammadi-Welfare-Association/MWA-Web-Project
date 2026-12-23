// Home page documents from the Resources Library (#411). Until the library has documents, or if it
// cannot be reached, the four links already on the page stay as they are.
import { facts, safeDocument } from './resource-format.mjs';
export function showResources(section, documents) {
  const found = documents.filter((d) => safeDocument(d.href)),
    featured = found.filter((d) => d.featured).slice(0, 4),
    grid = section.querySelector('.resource-grid');
  if (!found.length || !grid) return false;
  const doc = section.ownerDocument,
    make = (tag, className, text) => {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (text) el.textContent = text;
      return el;
    };
  if (featured.length)
    grid.replaceChildren(
      ...featured.map((d) => {
        const card = make('article', 'resource'),
          words = make('div'),
          link = make('a', '', '↗'),
          icon = make('span', 'doc-icon', 'PDF');
        icon.setAttribute('aria-hidden', 'true');
        words.append(
          make('h3', '', d.title),
          make('p', '', d.description),
          make('small', '', facts(d))
        );
        link.href = d.href;
        link.target = '_blank';
        link.rel = 'noopener';
        link.setAttribute('aria-label', `Open ${d.title} (PDF)`);
        card.append(icon, words, link);
        return card;
      })
    );
  if (!section.querySelector('.resource-all')) {
    const row = make('p', 'resource-all'),
      all = make('a', 'btn alt', 'View all resources');
    all.href = '/resources/';
    row.append(all);
    grid.after(row);
  }
  // The documents now open here, so this older sentence no longer applies.
  const intro = section.querySelector('.section-head>p');
  if (intro)
    intro.textContent = intro.textContent.replace(/\s*Links open the official website\.\s*$/, '');
  return true;
}
const section = typeof document !== 'undefined' && document.querySelector('#resources');
if (section && location.pathname === '/') {
  let documents = [];
  const show = () => showResources(section, documents);
  fetch('/api/resources')
    .then((r) => (r.ok ? r.json() : { documents: [] }))
    .then((result) => {
      documents = result.documents || [];
      show();
    })
    .catch(() => {});
  // Published website text is applied after this and may bring the older sentence back.
  window.addEventListener('mwa-content-rendered', show);
}
