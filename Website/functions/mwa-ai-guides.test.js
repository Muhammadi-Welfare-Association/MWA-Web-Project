const test = require('node:test'),
  assert = require('node:assert/strict');
const { index, guideAnswer } = require('./mwa-ai-guides');
const { clean, grounded } = require('./mwa-ai-lookups');
const { prompt, available } = require('./mwa-ai');
const topics = [{ page: 3, title: 'Send it', text: '1. Press Send.' }];
const guides = [
  { id: 'venue', name: 'Venue booking', audience: 'public', topics },
  { id: 'niaz', name: 'Niaz', audience: 'officers', topics }
];
test('Gemini chooses a page; the server gives its words and a link to it', () => {
  assert.deepEqual(index(guides), [
    'venue/3: Venue booking - Send it',
    'niaz/3: Niaz (for officers) - Send it'
  ]);
  const result = guideAnswer('venue/3', guides);
  assert.equal(result.answer, '1. Press Send.');
  assert.equal(result.links[0].href, '/guides/venue.pdf#page=3');
  assert.match(guideAnswer('niaz/3', guides).answer, /already have access[^]*Press Send/);
});
test('without an approved page Khadim says so and gives no steps', () => {
  for (const query of ['venue/9', 'other/1', '', '../x', 'venue'])
    assert.match(
      guideAnswer(query, guides).answer,
      /^Sorry, I don't have access to this information\. Kindly contact the MWA team directly\.$/
    );
});
test('the prompt forbids guessed steps and the restricted topics', () => {
  const text = prompt(available(), {});
  assert.match(text, /only from a guide lookup/);
  assert.match(text, /ask the Super Admin or Secretary/);
  assert.match(text, /GUIDES: \[/);
});
test('guide is an allowed lookup, and step numbers are not treated as facts', () => {
  assert.equal(clean([{ kind: 'guide', query: 'venue/3' }]).length, 1);
  assert(grounded('1. Open it\n2. Wait 6 hours', 'Open it, wait 6 hours'));
  assert(!grounded('1. Open it\n2. Wait 7 hours', 'Open it, wait 6 hours'));
});
test('step numbers are only counting, but any other figure must come from the guide', () => {
  const { grounded } = require('./mwa-ai-lookups.js');
  assert.ok(
    grounded('Do this: 1. Press Send. 2. Wait 6 hours. 3. Read it.', 'Press Send. Wait 6 hours.')
  );
  assert.ok(grounded('1۔ بھیجیں 2۔ انتظار کریں', 'Press Send.'));
  assert.ok(!grounded('1. Press Send. 2. The fee is 90. Then wait.', 'Press Send.'));
  assert.ok(!grounded('The limit is 5. Then wait.', 'Press Send.'));
});
test('a venue booking page offers the booking form beside the guide', () => {
  const guide = (id) => [
    { id, name: 'Sample', audience: 'public', topics: [{ page: 2, title: 'A', text: 'B' }] }
  ];
  const ids = (id) => guideAnswer(id + '/2', guide(id)).links.map((l) => l.id);
  assert.deepEqual(ids('venue-booking'), ['guide-venue-booking', 'book']);
  assert.deepEqual(ids('website'), ['guide-website']);
});
