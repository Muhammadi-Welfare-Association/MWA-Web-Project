'use strict';
// How-to answers for MWA Khadim, taken only from guides MWA has approved (#310). The file below is
// made by Website/guides/build.mjs and never holds a draft. Khadim reads these words and nothing
// inside any module.
const approved = require('./generated/khadim-guides.json');
// The form to offer beside a guide, so that the button does what the visitor asked about.
const FORMS = { 'venue-booking': [require('./mwa-ai-venues').BOOK] };
const OFFICERS =
  'These steps are for MWA officers who already have access to this module. Khadim cannot open it or see anything in it.';
/** The list Gemini chooses from: guide/page and what that page covers. */
function index(guides = approved) {
  return guides.flatMap((guide) =>
    guide.topics.map(
      (topic) =>
        `${guide.id}/${topic.page}: ${guide.name}${guide.audience === 'officers' ? ' (for officers)' : ''} - ${topic.title}${topic.about ? ' (' + topic.about + ')' : ''}`
    )
  );
}
function guideAnswer(query, guides = approved) {
  const [id, page] = String(query).split('/'),
    guide = guides.find((g) => g.id === id),
    topic = guide?.topics.find((t) => String(t.page) === page);
  if (!topic)
    return {
      title: 'MWA guides',
      answer:
        "Sorry, I don't have access to this information. Kindly contact the MWA team directly.",
      links: [{ id: 'contact', title: 'Contact MWA', href: '/#contact' }]
    };
  return {
    title: `${guide.name}: ${topic.title}`,
    answer: (guide.audience === 'officers' ? OFFICERS + '\n' : '') + topic.text,
    links: [
      {
        id: 'guide-' + guide.id,
        title: guide.name + ' guide',
        href: `/guides/${guide.id}.pdf#page=${topic.page}`
      },
      ...(FORMS[guide.id] || [])
    ],
    guide: true
  };
}
/** Every page reference Gemini may name. */
const pages = (guides = approved) =>
  guides.flatMap((guide) => guide.topics.map((topic) => guide.id + '/' + topic.page));
/**
 * Every page of the guides these pages belong to. The answer is often on the page next door, so the
 * wording step reads the whole guide and names the page it used.
 */
function whole(refs, guides = approved) {
  const ids = [...new Set(refs.map((ref) => String(ref).split('/')[0]))],
    chosen = guides.filter((guide) => ids.includes(guide.id));
  return {
    pages: pages(chosen),
    text: chosen
      .map((guide) =>
        [
          `GUIDE ${guide.name}.${guide.audience === 'officers' ? ' ' + OFFICERS : ''}`,
          ...guide.topics.map((t) => `[page ${guide.id}/${t.page}] ${t.title}\n${t.text}`)
        ].join('\n\n')
      )
      .join('\n\n')
  };
}
module.exports = { index, guideAnswer, pages, whole };
