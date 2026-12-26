// Which module permissions open each officers' guide in the Help Centre (#392). Any one is enough.
// This chooses what an officer is shown. It does not protect the guide files, which hold steps only.
export const GUIDE_ACCESS = {
  'calendar-management': ['calendar-management'],
  competitions: ['competitions'],
  'donations-admin': ['donations'],
  enquiries: ['enquiries'],
  'events-bookings': ['events-bookings'],
  expenses: ['expenses'],
  'form-builder': ['form-builder'],
  'form-insights': ['form-insights', 'form-insights-people', 'form-insights-export'],
  media: ['gallery'],
  membership: [
    'membership-admin',
    'membership-community',
    'membership-approval',
    'membership-finance',
    'membership-election',
    'membership-drive',
    'membership-export'
  ],
  'niaz-admin': ['niaz', 'niaz-read', 'niaz-finance'],
  'speakers-reciters': ['speakers-reciters'],
  'social-media': ['social-media'],
  tools: ['tools-automation'],
  'website-cms': ['website-cms']
};
export const guidesFor = (guides, canAccess) =>
  guides.filter((guide) => (GUIDE_ACCESS[guide.id] || []).some(canAccess));
const SMALL = new Set(
  'a an the i my me to do of in on for is it how can what who where when with and or'.split(' ')
);
const ENTITIES = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>' };
export const words = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(nbsp|amp|quot|lt|gt);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim();
/** Pages holding every word asked for; a match in the title comes first. */
export function searchGuides(guides, query) {
  const all = query.toLowerCase().match(/[\p{L}\p{N}@]+/gu) || [],
    wanted = all.filter((word) => !SMALL.has(word)),
    terms = wanted.length ? wanted : all;
  if (!terms.length) return [];
  return guides
    .flatMap((guide) =>
      [{ page: 1, title: 'In brief', body: guide.brief }, ...guide.pages].map((page) => {
        const text = words(page.body),
          title = `${guide.name} ${page.title}`.toLowerCase(),
          body = text.toLowerCase();
        if (!terms.every((t) => title.includes(t) || body.includes(t))) return null;
        const at = Math.max(
            0,
            Math.min(...terms.map((t) => body.indexOf(t)).filter((i) => i >= 0))
          ),
          from = Number.isFinite(at) ? Math.max(0, text.lastIndexOf(' ', Math.max(0, at - 50))) : 0;
        return {
          guide,
          page: page.page,
          title: page.title,
          snippet: (from ? '…' : '') + text.slice(from, from + 150).trim() + '…',
          score: terms.filter((t) => title.includes(t)).length
        };
      })
    )
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, 30);
}
