'use strict';
// How-to answers for MWA Khadim, taken only from guides MWA has approved (#310). The file below is
// made by Website/guides/build.mjs and never holds a draft. Khadim reads these words and nothing
// inside any module.
const approved = require('./generated/khadim-guides.json');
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
        'MWA does not have an approved guide for this yet, so the steps cannot be given. Please contact MWA for help.',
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
      }
    ],
    guide: true
  };
}
module.exports = { index, guideAnswer };
