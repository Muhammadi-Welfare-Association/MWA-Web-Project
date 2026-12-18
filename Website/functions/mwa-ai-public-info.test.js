const test = require('node:test'),
  assert = require('node:assert/strict');
const { infoAnswer } = require('./mwa-ai-public-info');
const { publicReader } = require('./mwa-ai-public-reader');
const content = require('./content-model.json').defaults.content;
test('membership answer carries public rules, fees, steps and benefit titles only', async () => {
  const reader = {
    membershipInfo: async () => ({
      fees: { annualFeeCents: 12050, joiningFeeCents: 2000 },
      benefits: [{ title: 'Hall discount', description: 'Details' }]
    })
  };
  const { answer, links } = await infoAnswer(reader, 'membership', content);
  for (const part of [/Aged 18 or over/, /\$120\.50/, /\$20\./, /two referees/, /Hall discount/])
    assert.match(answer, part);
  assert.equal(links[0].href, '/membership');
  reader.membershipInfo = async () => ({ fees: null, benefits: [] });
  const without = await infoAnswer(reader, 'membership', content);
  assert.match(without.answer, /confirmed when your application is approved/);
  assert.doesNotMatch(without.answer, /\$/);
});
test('school and tutoring answers follow the CMS text', async () => {
  const school = await infoAnswer({}, 'school', {
    ...content,
    saturday_school_page_when: 'Every Saturday at 10'
  });
  assert.match(school.answer, /Every Saturday at 10/);
  assert.match(school.answer, /Pre-Kindy/);
  assert.match((await infoAnswer({}, 'tutoring', content)).answer, /HSC preparation/);
});
function listings(rows, seen = []) {
  const query = {
    where(...args) {
      seen.push(args);
      return query;
    },
    orderBy: () => query,
    select(...keys) {
      seen.push(keys);
      return query;
    },
    limit: () => query,
    get: async () => ({ size: rows.length, docs: rows.map((row) => ({ data: () => row })) })
  };
  return { collection: () => query };
}
test('open registrations come through the bounded public reader without extra fields', async () => {
  const seen = [],
    db = listings(
      [
        {
          title: 'Youth camp',
          expiryDate: '2026-12-31',
          expiresAt: '2026-12-31T12:59:59.999Z',
          responses: 'SECRET',
          createdBy: 'SECRET'
        }
      ],
      seen
    );
  const { answer } = await infoAnswer(publicReader(db), 'registrations', content);
  assert.equal(answer, 'Youth camp\nCloses 31 December 2026');
  assert.equal(seen[0][0], 'expiresAt');
  assert.deepEqual(seen[1], ['title', 'description', 'expiryDate', 'expiresAt']);
  const none = await infoAnswer(publicReader(listings([])), 'registrations', content);
  assert.match(none.answer, /No community registrations are open/);
});
test('registration reads need the open-form filter and cannot use other fields', async () => {
  const reader = publicReader(listings([]));
  await assert.rejects(
    reader.collection('registrationListings').select('title').limit(5).get(),
    /public information/
  );
  assert.throws(
    () => reader.collection('registrationListings').where('startAt', '>', '2026-01-01T00:00:00Z'),
    /public information/
  );
});
test('a failed read says so and never invents details', async () => {
  const reader = {
    membershipInfo: async () => {
      throw Error('down');
    }
  };
  const { answer } = await infoAnswer(reader, 'membership', content);
  assert.match(answer, /could not refresh/);
});
