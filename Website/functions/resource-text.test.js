const test = require('node:test'),
  assert = require('node:assert/strict'),
  { readFileSync } = require('node:fs'),
  { join } = require('node:path');
const Text = require('./resource-text'),
  Documents = require('./mwa-ai-documents'),
  Khadim = require('./mwa-ai');
const starters = require('./resource-starters/index.json');
const at = (str, x, y, size = 11, width = str.length * 5) => ({
  str,
  width,
  transform: [size, 0, 0, size, x, y]
});
test('a clause number stays with its paragraph, and lines of a paragraph are joined', () => {
  assert.deepEqual(
    Text.pageText([
      at('Members may attend', 80, 700),
      at('any meeting.', 80, 686),
      at('16.7', 40, 700, 11, 20),
      at('(a) first', 80, 672),
      at('\u2022', 40, 650, 11, 5),
      at('a point', 60, 650)
    ]),
    ['16.7 Members may attend any meeting.', '(a) first', '- a point']
  );
});
test('headings name sections, and a Part heading says where the next ones belong', () => {
  const marked = Text.markHeadings(
    'Part 4 Board\n33 CASUAL VACANCIES\n33.1 In the event of a vacancy.\n(a) dies, or'
  );
  assert.equal(
    marked,
    '# Part 4 Board\n# 33 CASUAL VACANCIES\n33.1 In the event of a vacancy.\n(a) dies, or'
  );
  assert.deepEqual(Text.sections(marked), [
    {
      title: '33 CASUAL VACANCIES (Part 4 Board)',
      text: '33.1 In the event of a vacancy.\n(a) dies, or'
    }
  ]);
  assert.deepEqual(Text.sections('No heading'), [{ title: 'Introduction', text: 'No heading' }]);
  assert.deepEqual(Text.sections(''), []);
});
test('the prepared documents are complete and in order', () => {
  assert.equal(starters.length, 4);
  const read = (name) => readFileSync(join(__dirname, 'resource-starters', name), 'utf8');
  for (const s of starters) {
    assert.match(s.url, /^https:\/\/muhammadiwelfare\.org\.au\/wp-content\/uploads\//);
    assert.match(s.sha256, /^[a-f0-9]{64}$/);
    assert(Text.sections(read(s.text)).length, s.text);
  }
  const numbers = Text.sections(read('constitution.txt')).map((s) => parseInt(s.title, 10)),
    clauses = [...new Set(numbers.filter(Boolean))];
  assert.deepEqual(
    clauses,
    Array.from({ length: 61 }, (_, i) => i + 1)
  );
});
const documents = [
  {
    id: '1',
    slug: 'mwa-constitution',
    title: 'MWA Constitution',
    description: 'Rules',
    href: '/documents/mwa-constitution.pdf',
    sections: ['45 VOTING']
  },
  {
    id: '2',
    slug: 'poster',
    title: 'Poster',
    description: 'A scan',
    href: '/documents/poster.pdf',
    sections: null
  }
];
test('Khadim is offered approved documents to read and every public document to link', () => {
  const entries = Documents.entries(Khadim.available(), documents),
    prompt = Khadim.prompt(entries, {}, '', documents);
  assert(!entries.some((e) => e.id === 'constitution'));
  assert.equal(entries.find((e) => e.id === 'doc-poster').href, '/documents/poster.pdf');
  assert.match(prompt, /DOCUMENTS: \[\{"id":"mwa-constitution"/);
  assert(!/DOCUMENTS: .*"poster"/.test(prompt));
  // With an empty library nothing about him changes.
  assert(Documents.entries(Khadim.available(), []).some((e) => e.id === 'constitution'));
  assert(!Khadim.prompt(Khadim.available(), {}, '').includes('DOCUMENTS:'));
});
test('only an approved document can be looked up', () => {
  const plan = (over) =>
    Khadim.parseAnswer(
      JSON.stringify({ answer: 'x', language: 'en', lookups: [], destinationIds: [], ...over }),
      Documents.entries(Khadim.available(), documents),
      documents
    ).lookups.map((l) => l.kind + ':' + l.query);
  assert.deepEqual(plan({ document: 'mwa-constitution' }), ['document:mwa-constitution']);
  assert.deepEqual(plan({ document: 'poster' }), []);
  assert.deepEqual(
    plan({ document: 'none', lookups: [{ kind: 'document', query: 'secret' }] }),
    []
  );
});
