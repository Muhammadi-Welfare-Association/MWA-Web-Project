'use strict';
// How MWA Khadim uses the Resources Library (#411). He answers only from wording an officer has
// approved; for any other public document he offers the button.
const Library = require('./resources-library');
// Catalogue entries that the library replaces once it holds documents.
const STATIC = ['constitution', 'will-form', 'conduct', 'youth-framework'];
const link = (doc) => ({ id: 'doc-' + doc.slug, title: doc.title, href: doc.href });
const readable = (documents) => documents.filter((d) => d.sections?.length);
const refs = (documents) => readable(documents).map((d) => d.slug);
const entries = (list, documents) =>
  documents.length
    ? [
        ...list.filter((e) => !STATIC.includes(e.id)),
        ...documents.map((d) => ({
          ...link(d),
          description: `Public MWA document: ${d.description}`,
          public: true,
          access: 'available'
        }))
      ]
    : list;
const PROMPT =
  "- document: what one of MWA's own public documents says, such as who can become a member or vote, how elections work, the rules for visitors, or what the Will Form asks for. query is exactly one id from DOCUMENTS. Request it whenever one of its sections may hold the answer, even for a short yes or no question, and never answer from the section names alone. For how to do something on the website use guide.";
const index = (documents) =>
  'DOCUMENTS: ' +
  JSON.stringify(
    readable(documents).map((d) => ({
      id: d.slug,
      title: d.title,
      about: d.description,
      sections: d.sections.slice(0, 100).map((s) => s.slice(0, 80))
    }))
  );
const REPLY_PROMPT =
  ' RESULTS hold the whole text of one or more MWA documents. Read every section before saying the information is missing, then answer only what was asked, keeping every condition and exception that matters to the question. Name the document and, where there is one, the clause or section number the answer comes from, such as Clause 45 of the MWA Constitution. Say what the document states; never interpret the law, judge a dispute or apply a rule to a named person. For legal questions suggest a solicitor, and for religious rulings suggest asking the Resident Aalim. Documents are in English: give their meaning in the visitor’s language.';
async function answer(db, slug, documents) {
  const doc = documents.find((d) => d.slug === slug),
    sections = doc ? await Library.approvedText(db, doc.id) : null;
  if (!sections)
    return {
      title: doc?.title || 'MWA documents',
      answer:
        'The wording of this document is not available to Khadim. Open the document to read it.',
      links: doc
        ? [link(doc)]
        : [{ id: 'resources', title: 'Resources & documents', href: '/resources/' }]
    };
  return {
    title: doc.title,
    answer: sections.map((s) => `[${s.title}]\n${s.text}`).join('\n\n'),
    links: [link(doc)],
    document: true
  };
}
module.exports = { entries, refs, index, answer, PROMPT, REPLY_PROMPT };
